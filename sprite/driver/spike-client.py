#!/usr/bin/env python3
"""THROWAWAY SPIKE (ticket 19) client for the driver server on the Brain.

  spike-client.py session <directory>              -> create a Workspace-placed Session
  spike-client.py shell <sessionID> <command>      -> Session shell (`!` in the UI), wait, print output
  spike-client.py prompt <sessionID> <text>        -> one turn, wait, print tool calls + timings
  spike-client.py messages <sessionID>             -> snapshots and tools per message
  spike-client.py get <path> [directory]           -> raw GET (directory sets x-opencode-directory)
  spike-client.py post <path> <json> [directory]   -> raw POST
  spike-client.py traces [n]                       -> last spawns the driver ran on the Sandbox
"""
import base64, json, os, sys, time, urllib.request, urllib.error

BASE = "http://127.0.0.1:8090"
PASSWORD = open(os.path.expanduser("~/spike-xdg/password")).read().strip()
AUTH = "Basic " + base64.b64encode(f"opencode:{PASSWORD}".encode()).decode()


def call(method, path, body=None, directory=None):
    headers = {"authorization": AUTH, "content-type": "application/json"}
    if directory:
        headers["x-opencode-directory"] = directory
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            text = response.read().decode()
            status = response.status
    except urllib.error.HTTPError as error:
        text, status = error.read().decode(), error.code
    ms = int((time.time() - started) * 1000)
    try:
        return status, json.loads(text) if text else None, ms
    except json.JSONDecodeError:
        return status, text, ms


def messages(session):
    return call("GET", f"/api/session/{session}/message")[1]["data"]


def wait_idle(session, before):
    for _ in range(300):
        ms = messages(session)
        if sum(1 for m in ms if m["type"] == "idle") > before:
            return ms
        time.sleep(1)
    return messages(session)


def idles(session):
    return sum(1 for m in messages(session) if m["type"] == "idle")


def describe(ms):
    for m in sorted(ms, key=lambda m: m["time"]["created"]):
        snap = m.get("snapshot")
        tools = []
        for part in m.get("content", []):
            if part.get("type") == "tool":
                t = part.get("time", {})
                state = part["state"]
                out = json.dumps(state.get("content"))[:160]
                tools.append(f"{part['name']}[{state.get('status')} {t.get('completed', 0) - t.get('ran', t.get('created', 0))}ms] {json.dumps(state.get('input'))[:120]} => {out}")
            if part.get("type") == "text" and m["type"] == "assistant":
                tools.append(f"text: {part['text'][:160]!r}")
        snapline = f" snap {snap['start'][:8]}->{snap['end'][:8]} files={snap.get('files')}" if snap else ""
        print(f"- {m['type']}{' ' + m.get('outcome', '') if m['type'] == 'idle' else ''}{snapline}")
        for line in tools:
            print(f"    {line}")
        if m["type"] == "shell":
            print("    " + json.dumps(m)[:400])


cmd, args = sys.argv[1], sys.argv[2:]
if cmd == "session":
    print(json.dumps(call("POST", "/spike/session", {"directory": args[0]})[1]))
elif cmd == "shell":
    before = idles(args[0])
    status, body, ms = call("POST", f"/api/session/{args[0]}/shell", {"command": args[1]})
    print(f"http={status} {ms}ms {body if status >= 300 else ''}")
    time.sleep(1.5)
    describe(messages(args[0])[:3])
elif cmd == "prompt":
    before = idles(args[0])
    started = time.time()
    status, body, ms = call("POST", f"/api/session/{args[0]}/prompt", {"text": args[1], "model": {"providerID": "opencode", "id": "cat-jam-free"}})
    if status >= 300:
        print(f"http={status} {body}")
        sys.exit(1)
    ms = wait_idle(args[0], before)
    print(f"turn {int((time.time() - started) * 1000)}ms")
    describe(ms)
elif cmd == "messages":
    describe(messages(args[0]))
elif cmd == "get":
    status, body, ms = call("GET", args[0], directory=args[1] if len(args) > 1 else None)
    print(f"http={status} {ms}ms {json.dumps(body)[:1500] if not isinstance(body, str) else body[:1500]}")
elif cmd == "post":
    status, body, ms = call("POST", args[0], json.loads(args[1]), directory=args[2] if len(args) > 2 else None)
    print(f"http={status} {ms}ms {json.dumps(body)[:1500] if not isinstance(body, str) else body[:1500]}")
elif cmd == "delete":
    status, body, ms = call("DELETE", args[0], directory=args[1] if len(args) > 1 else None)
    print(f"http={status} {ms}ms {body}")
elif cmd == "traces":
    for t in call("GET", f"/spike/traces?n={args[0] if args else 30}")[1]:
        print(f"{t.get('ms', '?'):>6}ms code={t.get('code')} {t['command'][:150]}")
