#!/usr/bin/env python3
"""Generate a synthetic OpenCode-shaped SQLite database (no real data).

    gen_db.py <path> <target-gb>

Tables mimic opencode.db's shape loosely: session, message, part, each with a
JSON text body. Bodies are pseudo-random words, so they compress roughly like
chat text rather than like random bytes.
"""
import json, os, random, sqlite3, sys, time

path, target_gb = sys.argv[1], float(sys.argv[2])
target = int(target_gb * 1024**3)
rnd = random.Random(42)
alphabet = "abcdefghijklmnopqrstuvwxyz"
words = ["".join(rnd.choice(alphabet) for _ in range(rnd.randint(2, 10))) for _ in range(20000)]

def text(n):
    return " ".join(rnd.choice(words) for _ in range(n))

if os.path.exists(path):
    os.remove(path)
db = sqlite3.connect(path)
db.executescript("""
PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=4096;
CREATE TABLE session (id TEXT PRIMARY KEY, project TEXT, title TEXT, time_created INTEGER, data TEXT);
CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
CREATE INDEX part_session ON part(session_id);
CREATE INDEX message_session ON message(session_id);
""")
start, s, m, p = time.time(), 0, 0, 0
while True:
    s += 1
    sid = f"ses_{s:08d}"
    db.execute("INSERT INTO session VALUES (?,?,?,?,?)", (sid, f"/projects/p{s % 7}", text(6), s, json.dumps({"tokens": s})))
    rows_m, rows_p = [], []
    for _ in range(rnd.randint(10, 60)):
        m += 1
        mid = f"msg_{m:010d}"
        rows_m.append((mid, sid, m, json.dumps({"role": rnd.choice(["user", "assistant"]), "model": "x/y", "cost": rnd.random()})))
        for _ in range(rnd.randint(1, 6)):
            p += 1
            rows_p.append((f"prt_{p:011d}", mid, sid, p, json.dumps({"type": "text", "text": text(rnd.randint(50, 900))})))
    db.executemany("INSERT INTO message VALUES (?,?,?,?)", rows_m)
    db.executemany("INSERT INTO part VALUES (?,?,?,?,?)", rows_p)
    if s % 50 == 0:
        db.commit()
        size = os.path.getsize(path)
        print(f"{time.time()-start:6.0f}s sessions={s} parts={p} size={size/1024**3:.2f}GB", flush=True)
        if size >= target:
            break
db.commit()
db.execute("PRAGMA journal_mode=WAL")
db.close()
print("done", os.path.getsize(path), flush=True)
