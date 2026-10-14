#!/usr/bin/env python3
"""THROWAWAY SPIKE (ticket 20, extended for ticket 22) client for any OpenCode server.

  OC=http://127.0.0.1:8091 OC_PASSWORD_FILE=... oc.py <cmd> ...
  session <directory> [title]        -> create a Session at a directory, print its id
  list [directory]                   -> list root Sessions this server sees
  prompt <sessionID> <text>          -> one turn, wait for idle, print timings and tools
  messages <sessionID>               -> describe messages
  get <path> [directory]             -> raw GET (truncated)
  json <path> [directory]            -> raw GET, full JSON body only
  post <path> <json> [directory]     -> raw POST
  delete <path> [json] [directory]   -> raw DELETE
  db [reset]                         -> libSQL round-trip counters (ticket 20 server only)
  shell <sessionID> <command>        -> Session shell (`!`), wait, describe
  stats [reset]                      -> remote calls by seam (ticket 22 server only)
  recent [n]                         -> the last remote calls (ticket 22 server only)
"""
import base64, json, os, sys, time, urllib.request, urllib.error

BASE = os.environ.get("OC", "http://127.0.0.1:8091")
PASSWORD = open(os.path.expanduser(os.environ["OC_PASSWORD_FILE"])).read().strip()
AUTH = "Basic " + base64.b64encode(f"opencode:{PASSWORD}".encode()).decode()
MODEL = os.environ.get("OC_MODEL", "opencode/mimo-v2.6-flash-free")


def call(method, path, body=None, directory=None):
    headers = {"authorization": AUTH, "content-type": "application/json"}
    if directory:
        headers["x-opencode-directory"] = directory
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            text, status = response.read().decode(), response.status
    except urllib.error.HTTPError as error:
        text, status = error.read().decode(), error.code
    ms = int((time.time() - started) * 1000)
    try:
        return status, json.loads(text) if text else None, ms
    except json.JSONDecodeError:
        return status, text, ms


def messages(session):
    return call("GET", f"/api/session/{session}/message?limit=200")[1]["data"]


def idles(session):
    return sum(1 for m in messages(session) if m["type"] == "idle")


def wait_idle(session, before):
    for _ in range(600):
        ms = messages(session)
        if sum(1 for m in ms if m["type"] == "idle") > before:
            return ms
        time.sleep(0.5)
    return messages(session)


def describe(ms):
    for m in sorted(ms, key=lambda m: m["time"]["created"]):
        lines = []
        for part in m.get("content", []):
            if part.get("type") == "tool":
                state = part["state"]
                t = part.get("time", {})
                took = t.get("completed", 0) - t.get("ran", t.get("created", 0))
                out = json.dumps(state.get("content") or state.get("error"))[:200]
                lines.append(f"{part['name']}[{state.get('status')} {took}ms] {json.dumps(state.get('input'))[:120]} => {out}")
            if part.get("type") == "text" and m["type"] == "assistant":
                lines.append(f"text: {part['text'][:300]!r}")
        snap = m.get("snapshot")
        snapline = f" snap {str(snap.get('start'))[:8]}->{str(snap.get('end'))[:8]} files={snap.get('files')}" if snap else ""
        print(f"- {m['type']}{' ' + m.get('outcome', '') if m['type'] == 'idle' else ''}{snapline}")
        if m["type"] == "shell":
            lines.append(json.dumps(m)[:600])
        for line in lines:
            print(f"    {line}")


cmd, args = sys.argv[1], sys.argv[2:]
if cmd == "session":
    body = {"location": {"directory": args[0]}, "title": args[1] if len(args) > 1 else None,
            "permissions": [{"action": "*", "resource": "*", "effect": "allow"}]}
    status, info, ms = call("POST", "/api/session", body, directory=args[0])
    info = info.get("data", info) if isinstance(info, dict) else info
    print(info["id"] if status < 300 else f"http={status} {info}", f"({ms}ms)", file=sys.stderr)
    if status < 300:
        print(info["id"])
elif cmd == "list":
    q = "?limit=200" + (f"&directory={args[0]}" if args else "")
    status, body, ms = call("GET", "/api/session" + q)
    for s in body["data"]:
        print(s["id"], s.get("title"), s["location"]["directory"], s.get("projectID"))
    print(f"{len(body['data'])} sessions ({ms}ms)", file=sys.stderr)
elif cmd == "prompt":
    before = idles(args[0])
    started = time.time()
    model = MODEL.split("/", 1)
    call("POST", f"/api/session/{args[0]}/model", {"model": {"providerID": model[0], "id": model[1]}})
    started = time.time()
    status, body, ms = call("POST", f"/api/session/{args[0]}/prompt", {"text": args[1]})
    if status >= 300:
        print(f"http={status} {body}")
        sys.exit(1)
    accepted = time.time()
    # Block on the server's wait route rather than polling, so the turn's DB counters stay clean.
    call("POST", f"/api/experimental/session/{args[0]}/wait")
    finished = time.time()
    ms = wait_idle(args[0], before)
    print(f"turn {int((finished - started) * 1000)}ms (prompt accepted in {int((accepted - started) * 1000)}ms)")
    describe(ms[:int(os.environ.get("OC_DESCRIBE", "6"))])
elif cmd == "messages":
    describe(messages(args[0]))
elif cmd in ("get", "post", "delete"):
    has_body = cmd == "post" or (cmd == "delete" and len(args) > 1 and args[1][:1] in "{[")
    body = json.loads(args[1]) if has_body else None
    directory = args[2] if has_body and len(args) > 2 else (args[1] if not has_body and len(args) > 1 else None)
    status, body, ms = call(cmd.upper(), args[0], body, directory=directory)
    print(f"http={status} {ms}ms")
    print(json.dumps(body, indent=1)[:4000] if not isinstance(body, str) else body[:4000])
elif cmd == "json":
    print(json.dumps(call("GET", args[0], directory=args[1] if len(args) > 1 else None)[1]))
elif cmd == "shell":
    status, body, ms = call("POST", f"/api/session/{args[0]}/shell", {"command": args[1]})
    print(f"http={status} {ms}ms {body if status >= 300 else ''}")
    time.sleep(float(os.environ.get("OC_SHELL_WAIT", "2")))
    describe(messages(args[0])[:3])
elif cmd == "stats":
    print(json.dumps(call("DELETE" if args[:1] == ["reset"] else "GET", "/spike/stats")[1], indent=1))
elif cmd == "recent":
    for r in call("GET", f"/spike/recent?n={args[0] if args else 50}")[1]:
        print(f"{r['ms']:>6}ms {r['seam']:<11} {r['key']:<24} {r.get('error') or ''} {(r.get('detail') or '')[:110]}")
elif cmd == "db":
    print(json.dumps(call("DELETE" if args[:1] == ["reset"] else "GET", "/spike/db")[1]))
