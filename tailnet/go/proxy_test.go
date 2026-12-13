package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"syscall/js"
	"testing"
	"time"
)

const upstreamHost = "upstream.test"

// upstreamRequest is what the upstream server saw of one request.
type upstreamRequest struct {
	method, host, requestURI string
	header                   http.Header
	body                     string
}

// proxyHarness serves proxyHandler over in-memory connections, with the
// node's upstream transport dialing an in-memory TLS server instead of the host.
type proxyHarness struct {
	front    *chanListener
	node     *node
	upstream *http.Transport

	mu       sync.Mutex
	dialed   []string
	requests []upstreamRequest
}

// newProxyHarness runs proxyHandler with decide as its JS decide function.
// upstream serves the forwarded requests; if it is nil, every upstream dial
// fails.
func newProxyHarness(t *testing.T, decide func(req js.Value) js.Value, upstream http.HandlerFunc) *proxyHarness {
	t.Helper()
	h := &proxyHarness{front: newChanListener()}

	ca := newTestCA(t)
	roots := x509.NewCertPool()
	roots.AddCert(ca.cert)
	var upstreamLn *chanListener
	if upstream != nil {
		upstreamLn = newChanListener()
		srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			h.mu.Lock()
			h.requests = append(h.requests, upstreamRequest{
				method: r.Method, host: r.Host, requestURI: r.RequestURI,
				header: r.Header.Clone(), body: string(body),
			})
			h.mu.Unlock()
			upstream(w, r)
		})}
		cert := serverCert(t, ca, upstreamHost)
		go srv.Serve(tls.NewListener(upstreamLn, &tls.Config{
			Certificates: []tls.Certificate{cert},
			NextProtos:   []string{"http/1.1"},
		}))
		t.Cleanup(func() { srv.Close() })
	}

	h.upstream = newUpstreamTransport()
	h.upstream.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		h.mu.Lock()
		h.dialed = append(h.dialed, addr)
		h.mu.Unlock()
		if upstreamLn == nil {
			return nil, fmt.Errorf("dial %s: connection refused", addr)
		}
		c, s := net.Pipe()
		go upstreamLn.deliver(s, netip.AddrPort{})
		return c, nil
	}
	h.upstream.TLSClientConfig = &tls.Config{RootCAs: roots, NextProtos: []string{"http/1.1"}}
	t.Cleanup(h.upstream.CloseIdleConnections)

	fn := js.FuncOf(func(_ js.Value, a []js.Value) any { return decide(a[0]) })
	t.Cleanup(fn.Release)
	n := &node{listeners: map[uint16]portListener{}, upstream: h.upstream}
	h.node = n
	srv := newFrontServer(n.proxyHandler(fn.Value))
	go srv.Serve(h.front)
	t.Cleanup(func() { srv.Close() })
	return h
}

// dial opens a raw connection to the proxy.
func (h *proxyHarness) dial() net.Conn {
	c, s := net.Pipe()
	go h.front.deliver(s, netip.AddrPort{})
	c.SetDeadline(time.Now().Add(10 * time.Second))
	return c
}

func (h *proxyHarness) client(t *testing.T) *http.Client {
	tr := &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) {
		return h.dial(), nil
	}}
	t.Cleanup(tr.CloseIdleConnections)
	return &http.Client{Transport: tr, Timeout: 10 * time.Second}
}

// raw sends request verbatim and reads one response.
func (h *proxyHarness) raw(t *testing.T, request string) *http.Response {
	t.Helper()
	c := h.dial()
	t.Cleanup(func() { c.Close() })
	if _, err := io.WriteString(c, request); err != nil {
		t.Fatal(err)
	}
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func (h *proxyHarness) dials() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.dialed)
}

func (h *proxyHarness) upstreamRequests() []upstreamRequest {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.requests)
}

func serverCert(t *testing.T, ca *testCA, host string) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: host},
		DNSNames:     []string{host},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca.cert, &key.PublicKey, ca.key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func resolved(v js.Value) js.Value { return js.Global().Get("Promise").Call("resolve", v) }

func jsHeaderList(hs [][2]string) []any {
	l := make([]any, len(hs))
	for i, kv := range hs {
		l[i] = []any{kv[0], kv[1]}
	}
	return l
}

func forwardTo(url string, hs [][2]string) js.Value {
	return resolved(js.ValueOf(map[string]any{
		"forward": map[string]any{"url": url, "headers": jsHeaderList(hs), "label": "test"},
	}))
}

func respondWith(status int, hs [][2]string, body string) js.Value {
	r := js.ValueOf(map[string]any{"status": status, "headers": jsHeaderList(hs)})
	if body != "" {
		r.Set("body", toJSBytes([]byte(body)))
	}
	return resolved(js.ValueOf(map[string]any{"respond": r}))
}

// requestHeaders reads the headers decide was given.
func requestHeaders(req js.Value) http.Header {
	h := http.Header{}
	hl := req.Get("headers")
	for i := 0; i < hl.Length(); i++ {
		h.Add(hl.Index(i).Index(0).String(), hl.Index(i).Index(1).String())
	}
	return h
}

func readBody(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestProxy(t *testing.T) {
	t.Run("forward", func(t *testing.T) {
		var seen http.Header
		h := newProxyHarness(t, func(req js.Value) js.Value {
			seen = requestHeaders(req)
			return forwardTo("https://"+upstreamHost+"/brain/path?token=SECRET&x=1", [][2]string{
				{"x-brain-auth", "tok"},
				{"content-type", "text/plain"},
				{"x-multi", "a"},
				{"X-MULTI", "b"},
				// Hop-by-hop: the proxy's to manage, whatever decide says.
				{"connection", "close"},
				{"keep-alive", "timeout=5"},
				{"proxy-authorization", "Basic eA=="},
				{"proxy-connection", "keep-alive"},
				{"te", "trailers"},
				{"trailer", "X-T"},
				{"transfer-encoding", "chunked"},
				{"upgrade", "websocket"},
			})
		}, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") })

		req, _ := http.NewRequest("POST", "http://node.test/orig?caller=1", strings.NewReader("hello body"))
		req.Header.Set("Authorization", "Bearer caller")
		req.Header.Set("Cookie", "session=caller")
		req.Header.Set("X-Forwarded-For", "203.0.113.9")
		req.Header.Set("X-Forwarded-Host", "caller.example")
		req.Header.Set("Forwarded", "for=203.0.113.9")
		req.Header.Set("X-Caller", "1")
		req.Header.Set("Te", "trailers")
		resp, err := h.client(t).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if body := readBody(t, resp); resp.StatusCode != 200 || body != "ok" {
			t.Fatalf("response = %d %q", resp.StatusCode, body)
		}
		if seen.Get("Authorization") != "Bearer caller" {
			t.Errorf("decide did not see the caller's headers: %v", seen)
		}

		if d := h.dials(); len(d) != 1 || d[0] != upstreamHost+":443" {
			t.Errorf("dials = %v, want [%s:443]", d, upstreamHost)
		}
		reqs := h.upstreamRequests()
		if len(reqs) != 1 {
			t.Fatalf("upstream saw %d requests", len(reqs))
		}
		got := reqs[0]
		if got.method != "POST" || got.body != "hello body" {
			t.Errorf("method, body = %q, %q", got.method, got.body)
		}
		if got.host != upstreamHost {
			t.Errorf("Host = %q, want %q", got.host, upstreamHost)
		}
		if got.requestURI != "/brain/path?token=SECRET&x=1" {
			t.Errorf("request URI = %q", got.requestURI)
		}
		want := http.Header{
			"X-Brain-Auth": {"tok"},
			"Content-Type": {"text/plain"},
			"X-Multi":      {"a", "b"},
		}
		// Message framing is the transport's to add.
		gotHeader := got.header.Clone()
		gotHeader.Del("Content-Length")
		var diffs []string
		for k, v := range gotHeader {
			if !slices.Equal(v, want[k]) {
				diffs = append(diffs, fmt.Sprintf("%s: got %q, want %q", k, v, want[k]))
			}
		}
		for k, v := range want {
			if _, ok := gotHeader[k]; !ok {
				diffs = append(diffs, fmt.Sprintf("%s: missing, want %q", k, v))
			}
		}
		slices.Sort(diffs)
		for _, d := range diffs {
			t.Errorf("upstream header %s", d)
		}
	})

	t.Run("respond", func(t *testing.T) {
		h := newProxyHarness(t, func(js.Value) js.Value {
			return respondWith(403, [][2]string{{"x-reason", "nope"}, {"content-type", "text/plain"}}, "denied")
		}, func(w http.ResponseWriter, r *http.Request) { t.Error("upstream reached") })
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatal(err)
		}
		if body := readBody(t, resp); resp.StatusCode != 403 || body != "denied" {
			t.Errorf("response = %d %q, want 403 \"denied\"", resp.StatusCode, body)
		}
		if resp.Header.Get("X-Reason") != "nope" || resp.Header.Get("Content-Type") != "text/plain" {
			t.Errorf("headers = %v", resp.Header)
		}
		if d := h.dials(); len(d) != 0 {
			t.Errorf("upstream dialed: %v", d)
		}
	})

	t.Run("upstream_response", func(t *testing.T) {
		release := make(chan struct{})
		h := newProxyHarness(t, func(js.Value) js.Value {
			return forwardTo("https://"+upstreamHost+"/events", nil)
		}, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "max-age=60")
			w.Header().Add("Set-Cookie", "a=1")
			w.Header().Add("Set-Cookie", "b=2")
			io.WriteString(w, "data: one\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-release:
			case <-time.After(10 * time.Second):
			}
			io.WriteString(w, "data: two\n\n")
		})
		resp, err := h.client(t).Get("http://node.test/events")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if v := resp.Header.Values("Set-Cookie"); len(v) != 0 {
			t.Errorf("Set-Cookie reached the client: %q", v)
		}
		if v := resp.Header.Values("Cache-Control"); !slices.Equal(v, []string{"no-store"}) {
			t.Errorf("Cache-Control = %q, want [no-store]", v)
		}
		first := make(chan string, 1)
		go func() {
			b := make([]byte, len("data: one\n\n"))
			n, _ := io.ReadFull(resp.Body, b)
			first <- string(b[:n])
		}()
		select {
		case got := <-first:
			if got != "data: one\n\n" {
				t.Errorf("first chunk = %q", got)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("first event not delivered while upstream was still writing")
		}
		close(release)
		rest, _ := io.ReadAll(resp.Body)
		if string(rest) != "data: two\n\n" {
			t.Errorf("rest = %q", rest)
		}
	})

	t.Run("upgrade", func(t *testing.T) {
		shortFrontTimeouts(t)
		h := newProxyHarness(t, func(req js.Value) js.Value {
			in := requestHeaders(req)
			return forwardTo("https://"+upstreamHost+"/ws", [][2]string{
				{"x-brain-auth", "tok"},
				{"sec-websocket-key", in.Get("Sec-Websocket-Key")},
				{"sec-websocket-version", in.Get("Sec-Websocket-Version")},
			})
		}, func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Upgrade") != "websocket" || !strings.EqualFold(r.Header.Get("Connection"), "upgrade") {
				http.Error(w, "not an upgrade", http.StatusBadRequest)
				return
			}
			conn, brw, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nhello")
			brw.Flush()
			buf := make([]byte, 4)
			if _, err := io.ReadFull(brw, buf); err != nil {
				return
			}
			conn.Write(append([]byte("echo:"), buf...))
		})

		c := h.dial()
		defer c.Close()
		io.WriteString(c, "GET /ws HTTP/1.1\r\nHost: node.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"+
			"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer caller\r\n\r\n")
		br := bufio.NewReader(c)
		resp, err := http.ReadResponse(br, nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusSwitchingProtocols {
			t.Fatalf("status = %d, want 101", resp.StatusCode)
		}
		b := make([]byte, 5)
		if _, err := io.ReadFull(br, b); err != nil || string(b) != "hello" {
			t.Fatalf("upstream->client = %q, %v", b, err)
		}
		// Quiet for longer than both server timeouts: an upgraded connection has none.
		time.Sleep(3 * idleTimeout)
		io.WriteString(c, "ping")
		b = make([]byte, 9)
		if _, err := io.ReadFull(br, b); err != nil || string(b) != "echo:ping" {
			t.Fatalf("client->upstream->client = %q, %v", b, err)
		}
		reqs := h.upstreamRequests()
		if len(reqs) != 1 {
			t.Fatalf("upstream saw %d requests", len(reqs))
		}
		if v := reqs[0].header.Get("Authorization"); v != "" {
			t.Errorf("caller Authorization leaked on upgrade: %q", v)
		}
		if reqs[0].header.Get("X-Brain-Auth") != "tok" || reqs[0].header.Get("Sec-Websocket-Version") != "13" {
			t.Errorf("upstream headers = %v", reqs[0].header)
		}
	})

	t.Run("decide_rejects", func(t *testing.T) {
		h := newProxyHarness(t, func(js.Value) js.Value {
			return js.Global().Get("Promise").Call("reject", js.Global().Get("Error").New("boom https://"+upstreamHost+"/?token=SECRET"))
		}, func(http.ResponseWriter, *http.Request) { t.Error("upstream reached") })
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatal(err)
		}
		if body := readBody(t, resp); resp.StatusCode != 500 || strings.Contains(body, "SECRET") {
			t.Errorf("response = %d %q, want 500 without the rejection's text", resp.StatusCode, body)
		}
		if d := h.dials(); len(d) != 0 {
			t.Errorf("upstream dialed: %v", d)
		}
	})

	for name, target := range map[string]string{
		"forward_http":        "http://" + upstreamHost + "/x",
		"forward_unparseable": "https://bad host/x",
		"forward_no_scheme":   upstreamHost + "/x",
	} {
		t.Run(name, func(t *testing.T) {
			h := newProxyHarness(t, func(js.Value) js.Value { return forwardTo(target, nil) },
				func(http.ResponseWriter, *http.Request) { t.Error("upstream reached") })
			resp, err := h.client(t).Get("http://node.test/x")
			if err != nil {
				t.Fatal(err)
			}
			if body := readBody(t, resp); resp.StatusCode != 500 {
				t.Errorf("response = %d %q, want 500", resp.StatusCode, body)
			}
			if d := h.dials(); len(d) != 0 {
				t.Errorf("upstream dialed: %v", d)
			}
		})
	}

	// A decision that is neither forward nor respond is a JS bug; the
	// caller should still get an answer.
	t.Run("decide_malformed", func(t *testing.T) {
		h := newProxyHarness(t, func(js.Value) js.Value {
			return resolved(js.Global().Get("Object").New())
		}, nil)
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatalf("no response for a decision without forward or respond: %v", err)
		}
		if body := readBody(t, resp); resp.StatusCode != 500 {
			t.Errorf("response = %d %q, want 500", resp.StatusCode, body)
		}
	})

	// The JS side guards the host; this records what it is given.
	t.Run("request_url", func(t *testing.T) {
		var mu sync.Mutex
		var urls []string
		h := newProxyHarness(t, func(req js.Value) js.Value {
			mu.Lock()
			urls = append(urls, req.Get("url").String())
			mu.Unlock()
			return respondWith(204, nil, "")
		}, nil)
		for _, tc := range []struct{ name, request string }{
			{"origin", "GET /a?b=1 HTTP/1.1\r\nHost: node.test\r\n\r\n"},
			{"double_slash", "GET //evil.example/x HTTP/1.1\r\nHost: node.test\r\n\r\n"},
			{"absolute", "GET https://evil.example/x?y=1 HTTP/1.1\r\nHost: node.test\r\n\r\n"},
			{"userinfo_host", "GET /x HTTP/1.1\r\nHost: evil.example@node.test\r\n\r\n"},
		} {
			mu.Lock()
			before := len(urls)
			mu.Unlock()
			resp := h.raw(t, tc.request)
			resp.Body.Close()
			mu.Lock()
			got := "(decide not called)"
			if len(urls) > before {
				got = urls[len(urls)-1]
			}
			mu.Unlock()
			t.Logf("%-14s %d decide url=%q", tc.name, resp.StatusCode, got)
		}
	})

	t.Run("upstream_unreachable", func(t *testing.T) {
		h := newProxyHarness(t, func(js.Value) js.Value {
			return forwardTo("https://"+upstreamHost+"/p?token=SECRET", nil)
		}, nil)
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatal(err)
		}
		body := readBody(t, resp)
		if resp.StatusCode != http.StatusBadGateway || strings.TrimSpace(body) != "Brain unavailable" {
			t.Errorf("response = %d %q, want 502 \"Brain unavailable\"", resp.StatusCode, body)
		}
		if strings.Contains(body, "SECRET") || strings.Contains(body, upstreamHost) {
			t.Errorf("body leaks the target: %q", body)
		}
		if resp.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("Cache-Control = %q", resp.Header.Get("Cache-Control"))
		}
		if d := h.dials(); len(d) == 0 {
			t.Error("upstream never dialed")
		}
	})

	// A TLS failure goes through the same ErrorHandler. (An untrusted
	// certificate can't be tested here: over unbuffered net.Pipe the
	// client's alert and the server's flight deadlock.)
	t.Run("upstream_hangs_up_in_handshake", func(t *testing.T) {
		h := newProxyHarness(t, func(js.Value) js.Value {
			return forwardTo("https://"+upstreamHost+"/p?token=SECRET", nil)
		}, nil)
		h.upstream.DialContext = func(context.Context, string, string) (net.Conn, error) {
			c, s := net.Pipe()
			s.Close()
			return c, nil
		}
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatal(err)
		}
		body := readBody(t, resp)
		if resp.StatusCode != http.StatusBadGateway || strings.Contains(body, "SECRET") {
			t.Errorf("response = %d %q, want 502 without the target", resp.StatusCode, body)
		}
	})
}

// Each node pools its own upstream connections, and closing it drops them:
// a reset Durable Object cannot use sockets its predecessor opened.
func TestUpstreamConnectionsBelongToTheNode(t *testing.T) {
	a, b := &node{}, &node{}
	if a.upstreamTransport() != a.upstreamTransport() {
		t.Error("a node made a second transport")
	}
	if a.upstreamTransport() == b.upstreamTransport() {
		t.Error("two nodes share an upstream transport")
	}

	h := newProxyHarness(t, func(js.Value) js.Value {
		return forwardTo("https://"+upstreamHost+"/x", nil)
	}, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ok") })
	get := func() {
		t.Helper()
		resp, err := h.client(t).Get("http://node.test/x")
		if err != nil {
			t.Fatal(err)
		}
		readBody(t, resp)
	}
	get()
	get()
	if n := len(h.dials()); n != 1 {
		t.Fatalf("%d upstream dials for two requests, want 1 pooled connection", n)
	}
	h.node.closeUpstream()
	get()
	if n := len(h.dials()); n != 2 {
		t.Fatalf("%d upstream dials after closing the node's pool, want 2", n)
	}
}

// A host dial that never settles must still return once its context ends.
func TestHostDialHonoursContext(t *testing.T) {
	previous := host
	t.Cleanup(func() { host = previous })
	host = js.Global().Get("Object").New()
	never := js.FuncOf(func(js.Value, []js.Value) any {
		return js.Global().Get("Promise").New(js.FuncOf(func(js.Value, []js.Value) any { return nil }))
	})
	t.Cleanup(never.Release)
	host.Set("dialTCP", never)

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := hostDial(ctx, "tcp", "upstream.test:443")
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("hostDial = %v, want context.DeadlineExceeded", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("hostDial ignored its context")
	}
}
