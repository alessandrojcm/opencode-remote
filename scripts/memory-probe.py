#!/usr/bin/env python3
"""THROWAWAY SPIKE: Facet Brain memory headroom probes (see SPIKE.md, "Memory headroom").

usage: scripts/memory-probe.py <base-url> [--token T] <command> [options]

  memory                         isolate ids of supervisor, bundler and facet
  headroom --target T            add ballast in steps until the target's isolate is reset;
                                 prints the largest ballast held. T: facet|supervisor|bundler
  series --bundler B --runs N    N plugin swaps; counts memory resets and isolate changes
  load --sessions N [--dirs K]   N Sessions with one short turn each (K Project directories)
  reset-turn --target T          reset T's isolate while a turn runs and a held SSE stream is open
"""
import argparse, json, sys, threading, time, urllib.error, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEMORY_RESET = "exceeded its memory limit"


class Client:
    def __init__(self, base, token):
        self.base = base.rstrip("/") + "/spike/facet"
        # workers.dev rejects urllib's default User-Agent (error 1010).
        self.headers = {"user-agent": "curl/8.7.1", **({"authorization": f"Bearer {token}"} if token else {})}

    def call(self, method, route, body=None, timeout=180):
        data = json.dumps(body).encode() if body is not None else None
        headers = dict(self.headers, **({"content-type": "application/json"} if data else {}))
        request = urllib.request.Request(self.base + route, data=data, method=method, headers=headers)
        started = time.time()
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                text = response.read().decode()
                status = response.status
        except urllib.error.HTTPError as error:
            text, status = error.read().decode(), error.code
        except Exception as error:  # timeouts, resets
            return 0, {"error": f"client: {error}"}, int((time.time() - started) * 1000)
        try:
            payload = json.loads(text)
        except ValueError:
            payload = {"error": f"non-JSON {status}: {text[:200]}"}
        return status, payload, int((time.time() - started) * 1000)


def short(value):
    return (value or "")[:8]


def memory(client, targets="supervisor,bundler,facet"):
    _, payload, _ = client.call("GET", f"/memory?targets={targets}")
    return payload


def headroom(client, target, step, limit, hold, quiet=False, kind="heap"):
    """Ballast in `step` MiB increments until the target errors. Returns (held MiB before the failure, failure)."""
    client.call("POST", f"/ballast/release?target={target}")
    held, first_isolate, failure = 0, None, None
    while held < limit:
        status, payload, ms = client.call("POST", f"/ballast?target={target}&mb={step}&holdMs={hold}&kind={kind}")
        if status == 200 and payload.get("ok"):
            isolate = payload.get("isolateId")
            first_isolate = first_isolate or isolate
            if isolate != first_isolate:
                failure = f"isolate changed silently ({short(first_isolate)} -> {short(isolate)}) at {payload.get('heldMb')} MiB"
                break
            held = payload["heldMb"]
            if not quiet:
                print(f"    +{step} MiB -> {held} MiB held ({ms} ms)", flush=True)
            continue
        failure = payload.get("error", f"HTTP {status}")
        break
    client.call("POST", f"/ballast/release?target={target}")
    return held, failure, first_isolate


def cmd_headroom(client, args):
    print("before:", json.dumps(memory(client)))
    for run in range(args.repeat):
        if args.target == "facet":
            client.call("GET", "/activation")  # booted Brain, not a bare isolate
        held, failure, isolate = headroom(client, args.target, args.step, args.limit, args.hold, quiet=args.quiet, kind=args.kind)
        reset = failure is not None and MEMORY_RESET in failure
        print(f"  run {run + 1}: {args.target} isolate {short(isolate)} held {held} MiB, then {'RESET' if reset else 'stopped'}: {(failure or 'limit reached')[:160]}", flush=True)
        after = memory(client)
        print("  after:", json.dumps({k: {"isolate": short(v.get("isolateId")), "error": v.get("error")} for k, v in after.items() if isinstance(v, dict)}), flush=True)


def plugin_source(tag):
    return (ROOT / "plugins/v1.js").read_text().replace("revision v1", f"revision {tag}")


def cmd_series(client, args):
    rows = []
    for index in range(args.runs):
        source = plugin_source(f"{args.bundler}-{int(time.time())}-{index}")
        status, payload, ms = client.call("POST", "/plugin", {"source": source, "mode": "cold", "bundler": args.bundler, "graceful": args.graceful})
        failed = payload.get("failed") or {}
        error = payload.get("error") or (failed.get("result") or {}).get("error") or ""
        facet = ((payload.get("swap") or {}).get("result") or {}).get("isolateId")
        row = {"i": index + 1, "status": status, "activated": payload.get("activated"), "bundleMs": payload.get("bundleMs"), "downtimeMs": payload.get("downtimeMs"),
               "supervisor": short(payload.get("supervisorIsolate")), "facet": short(facet), "error": error[:120], "ms": ms}
        rows.append(row)
        print("  " + json.dumps(row), flush=True)
        if args.probe_every and (index + 1) % args.probe_every == 0:
            held, failure, _ = headroom(client, "supervisor", args.step, args.limit, args.hold, quiet=True)
            print(f"    supervisor headroom after {index + 1} swaps: {held} MiB ({(failure or '')[:80]})", flush=True)
    resets = [row for row in rows if MEMORY_RESET in row["error"]]
    downtimes = sorted(row["downtimeMs"] for row in rows if row["activated"] and row["downtimeMs"] is not None)
    print(f"summary: {len(rows)} swaps, {sum(1 for r in rows if r['activated'])} activated, {len(resets)} memory resets, "
          f"{len({r['supervisor'] for r in rows})} supervisor isolates, downtime p50 {downtimes[len(downtimes) // 2] if downtimes else None} ms")


def cmd_load(client, args):
    client.call("POST", "/model/script", {"chunks": 3, "delayMs": 10})
    dirs = [f"/projects/load/p{index}" for index in range(args.dirs)]
    status, payload, ms = client.call("POST", "/load", {"sessions": args.sessions, "directories": dirs, "waitMs": 120_000}, timeout=300)
    print(json.dumps({"status": status, "ms": ms, **(payload.get("result") or payload)}))


def cmd_memory(client, args):
    print(json.dumps(memory(client), indent=2))


def cmd_reset_turn(client, args):
    client.call("POST", "/model/script", {"chunks": args.chunks, "delayMs": 250})
    client.call("GET", "/activation")
    events, started = [], time.time()

    def stamp():
        return int((time.time() - started) * 1000)

    def stream(route):
        request = urllib.request.Request(client.base + route, headers=client.headers)
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                for raw in response:
                    line = raw.decode().rstrip()
                    if line.startswith("event: ") or line.startswith("data: {\"type\":\"subscribed") or "epoch-ended" in line:
                        events.append((stamp(), route, line[:160]))
                    elif line.startswith("data: "):
                        try:
                            kind = json.loads(line[6:]).get("type")
                        except ValueError:
                            kind = line[6:40]
                        if kind and (str(kind).startswith("session.execution") or kind in ("session.step.started", "session.step.ended")):
                            events.append((stamp(), route, f"data {kind}"))
            events.append((stamp(), route, "EOF"))
        except Exception as error:
            events.append((stamp(), route, f"stream error: {error}"))

    for route in ("/events/held", "/events"):
        threading.Thread(target=stream, args=(route,), daemon=True).start()
    time.sleep(1.5)
    _, turn, _ = client.call("POST", "/turn", {"text": f"reset-{args.target}"})
    session = (turn.get("result") or {}).get("sessionID")
    print(f"+{stamp()} ms turn started, session {session}")
    time.sleep(2)
    print(f"+{stamp()} ms forcing a {args.target} reset")
    held, failure, isolate = headroom(client, args.target, args.step, args.limit, 50, quiet=True, kind=args.kind)
    print(f"+{stamp()} ms {args.target} isolate {short(isolate)} reset after {held} MiB: {(failure or 'no failure')[:140]}")
    if args.passive:
        # No supervisor call: does anything bring the turn back by itself (the held stream re-subscribes)?
        time.sleep(args.passive)
        print(f"+{stamp()} ms after {args.passive} s passive wait")
    active = None
    for _ in range(60):
        _, status, _ = client.call("GET", f"/turn?id={session}")
        active = status.get("active")
        if active is None and "error" not in status:
            break
        time.sleep(1)
    print(f"+{stamp()} ms turn settled: active={active} error={status.get('error')}")
    context = status.get("context")
    for message in context if isinstance(context, list) else []:
        text = message.get("text") or " ".join(part.get("text", "") for part in message.get("content", []) if isinstance(part, dict))
        print("   ", message.get("type"), repr(text[:100]))
    _, log, _ = client.call("GET", "/model/log")
    for entry in log if isinstance(log, list) else []:
        print(f"    model {entry['seq']} {entry.get('lastUser')!r} -> {entry.get('outcome')} chunks {entry.get('chunksSent')}")
    time.sleep(1)
    print("  streams:")
    for at, route, line in events:
        print(f"    +{at} ms {route:13} {line}")
    print("after:", json.dumps(memory(client)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("base")
    parser.add_argument("--token", default=None)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("memory", "headroom", "series", "load", "reset-turn"):
        command = sub.add_parser(name)
        command.add_argument("--target", default="facet", choices=["facet", "supervisor", "bundler"])
        command.add_argument("--step", type=int, default=4)
        command.add_argument("--limit", type=int, default=256)
        command.add_argument("--hold", type=int, default=200)
        command.add_argument("--repeat", type=int, default=1)
        command.add_argument("--quiet", action="store_true")
        command.add_argument("--bundler", default="do", choices=["do", "local"])
        command.add_argument("--runs", type=int, default=10)
        command.add_argument("--graceful", action="store_true")
        command.add_argument("--probe-every", type=int, default=0)
        command.add_argument("--sessions", type=int, default=10)
        command.add_argument("--dirs", type=int, default=0)
        command.add_argument("--passive", type=int, default=0)
        command.add_argument("--chunks", type=int, default=60)
        command.add_argument("--kind", default="heap", choices=["heap", "buffer"])
    args = parser.parse_args()
    client = Client(args.base, args.token)
    {"memory": cmd_memory, "headroom": cmd_headroom, "series": cmd_series, "load": cmd_load, "reset-turn": cmd_reset_turn}[args.command](client, args)


if __name__ == "__main__":
    main()
