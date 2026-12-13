package main

// A streaming HTTPS reverse proxy on a tailnet port. Not part of upstream
// tailnet-do: serveHTTP and serveHTTPS buffer whole bodies, which breaks
// server-sent events, and cannot pass a WebSocket upgrade through.
//
// JS decides what happens to each request (see proxyHandler); Go does the
// proxying with httputil.ReverseProxy, which flushes as bytes arrive and
// splices upgraded connections. Upstream connections are TCP through the
// host's cloudflare:sockets dialer with TLS done here, because the Workers
// fetch API cannot hand back a raw upgraded stream.

import (
	"context"
	"crypto/tls"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"syscall/js"
	"time"

	// js/wasm has no system roots; this registers Mozilla's as the fallback.
	_ "golang.org/x/crypto/x509roots/fallback"
)

// newUpstreamTransport returns the transport one node proxies through. Each
// node has its own: a Durable Object that resets keeps its isolate, and the
// pooled sockets of the instance it replaces belong to that instance's I/O,
// which the new one cannot use.
func newUpstreamTransport() *http.Transport {
	return &http.Transport{
		DialContext:         hostDial, // setting a dialer also turns off Go's fetch-based transport on js/wasm
		TLSClientConfig:     &tls.Config{NextProtos: []string{"http/1.1"}},
		TLSNextProto:        map[string]func(string, *tls.Conn) http.RoundTripper{}, // HTTP/1.1 only, so upgrades work
		TLSHandshakeTimeout: 20 * time.Second,
		MaxIdleConns:        16,
		IdleConnTimeout:     90 * time.Second,
		// Send exactly the headers decide chose: no added Accept-Encoding, no decompressing streams.
		DisableCompression: true,
		// No ResponseHeaderTimeout: the first request to a paused Brain waits for it to wake.
	}
}

// Hop-by-hop headers are the proxy's to manage, whatever JS returns.
var hopByHop = map[string]bool{
	"Connection": true, "Keep-Alive": true, "Proxy-Connection": true, "Proxy-Authenticate": true,
	"Proxy-Authorization": true, "Te": true, "Trailer": true, "Transfer-Encoding": true, "Upgrade": true,
}

type forwardKey struct{}

type forward struct {
	target *url.URL
	header http.Header
	label  string
}

// proxyHTTPS serves port behind TLS (HTTP/1.1 only, so WebSocket upgrades
// work) and hands every request to decide.
func (n *node) proxyHTTPS(port uint16, decide js.Value) func() (*certInfo, error) {
	return n.serveTLS(port, n.proxyHandler(decide), []string{"http/1.1"})
}

// proxyHandler asks decide(request, whois) for each request.
// request is {method, url, headers: [[name, value]...]}; whois is null for
// an unknown peer. decide returns a Promise of either
//
//	{forward: {url, headers: [[name, value]...], label}}
//
// to proxy to url with exactly those headers (hop-by-hop ones excepted), or
//
//	{respond: {status, headers, body: Uint8Array?}}
//
// to answer without contacting any upstream. label is what the proxy logs
// for the request; nothing else about it is logged.
func (n *node) proxyHandler(decide js.Value) http.Handler {
	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			f := pr.In.Context().Value(forwardKey{}).(*forward)
			upgrade := pr.Out.Header.Get("Upgrade")
			pr.Out.URL = f.target
			pr.Out.Host = f.target.Host
			pr.Out.Header = f.header
			if upgrade != "" { // ReverseProxy re-added these before Rewrite; keep them
				pr.Out.Header.Set("Connection", "Upgrade")
				pr.Out.Header.Set("Upgrade", upgrade)
			}
		},
		Transport:     n.upstreamTransport(),
		FlushInterval: -1,
		ModifyResponse: func(r *http.Response) error {
			r.Header.Del("Set-Cookie")
			r.Header.Set("Cache-Control", "no-store")
			return nil
		},
		// Errors can carry the upstream URL, and with it the credential.
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "Brain unavailable", http.StatusBadGateway)
		},
		ErrorLog: log.New(io.Discard, "", 0),
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		req := js.Global().Get("Object").New()
		req.Set("method", r.Method)
		req.Set("url", "https://"+r.Host+r.URL.RequestURI())
		harr := js.Global().Get("Array").New()
		for k, vs := range r.Header {
			for _, v := range vs {
				harr.Call("push", js.ValueOf([]any{k, v}))
			}
		}
		req.Set("headers", harr)
		who := js.Null()
		if ap, err := netip.ParseAddrPort(r.RemoteAddr); err == nil {
			who = n.whois(ap)
		}

		res, err := await(decide.Invoke(req, who))
		if err != nil || res.Type() != js.TypeObject {
			// Not the error itself: it can quote the request URL, credential included.
			logf("proxy: decide failed")
			http.Error(w, "Relay error", http.StatusInternalServerError)
			return
		}

		if fv := res.Get("forward"); fv.Truthy() {
			target, err := url.Parse(fv.Get("url").String())
			if err != nil || target.Scheme != "https" {
				http.Error(w, "Relay error", http.StatusInternalServerError)
				return
			}
			h := http.Header{}
			if hl := fv.Get("headers"); hl.Truthy() {
				for i := 0; i < hl.Length(); i++ {
					k := http.CanonicalHeaderKey(hl.Index(i).Index(0).String())
					if !hopByHop[k] {
						h.Add(k, hl.Index(i).Index(1).String())
					}
				}
			}
			f := &forward{target: target, header: h, label: fv.Get("label").String()}
			rec := &statusRecorder{ResponseWriter: w}
			rp.ServeHTTP(rec, r.WithContext(context.WithValue(r.Context(), forwardKey{}, f)))
			logf("proxy: %s %d %dms", f.label, rec.status, time.Since(started).Milliseconds())
			return
		}

		rv := res.Get("respond")
		if rv.Type() != js.TypeObject || rv.Get("status").Type() != js.TypeNumber {
			logf("proxy: decide returned neither forward nor respond")
			http.Error(w, "Relay error", http.StatusInternalServerError)
			return
		}
		if hl := rv.Get("headers"); hl.Truthy() {
			for i := 0; i < hl.Length(); i++ {
				w.Header().Add(hl.Index(i).Index(0).String(), hl.Index(i).Index(1).String())
			}
		}
		w.WriteHeader(rv.Get("status").Int())
		if b := rv.Get("body"); b.Truthy() {
			w.Write(fromJSBytes(b))
		}
	})
}

// upstreamTransport returns the node's transport, creating it on first use.
func (n *node) upstreamTransport() *http.Transport {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.upstream == nil {
		n.upstream = newUpstreamTransport()
	}
	return n.upstream
}

// closeUpstream drops the node's pooled upstream connections.
func (n *node) closeUpstream() {
	n.mu.Lock()
	upstream := n.upstream
	n.mu.Unlock()
	if upstream != nil {
		upstream.CloseIdleConnections()
	}
}

// statusRecorder notes the status for the log line. Unwrap lets
// ReverseProxy reach the connection's Flusher and Hijacker.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }
