#!/usr/bin/env python3
"""Long-lived writer that holds the database open the way OpenCode does.

    writer.py <db> <control-dir>

Pragmas match OpenCode's packages/core/src/database/database.ts (WAL,
synchronous=NORMAL, busy_timeout=5000, default wal_autocheckpoint).
Idle until a file <control-dir>/burst appears containing "<seconds> <rows/s>";
then writes that many part rows (~3 KB each) per second, one transaction per
row like a streaming turn, and deletes the file. Logs each burst with the
-wal size before and after.
"""
import json, os, random, sqlite3, sys, time

path, ctl = sys.argv[1], sys.argv[2]
burst = os.path.join(ctl, "burst")
db = sqlite3.connect(path, isolation_level=None, timeout=5)
for p in ("journal_mode = WAL", "synchronous = NORMAL", "busy_timeout = 5000", "cache_size = -64000", "wal_checkpoint(PASSIVE)"):
    db.execute(f"PRAGMA {p}").fetchall()
rnd = random.Random()
words = [f"w{n}" for n in range(5000)]

def wal():
    try:
        return os.path.getsize(path + "-wal")
    except FileNotFoundError:
        return 0

def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)

db.execute("CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)")
log("writer up", "wal", wal())
n = 0
while True:
    if os.path.exists(burst):
        with open(burst) as f:
            secs, rate = (float(x) for x in f.read().split())
        os.remove(burst)
        before, t0, rows = wal(), time.time(), 0
        while time.time() - t0 < secs:
            tick = time.time()
            for _ in range(int(rate)):
                n += 1
                db.execute("BEGIN")
                db.execute(
                    "INSERT OR REPLACE INTO part VALUES (?,?,?,?,?)",
                    (f"prt_live_{os.getpid()}_{n}", "msg_live", "ses_live", n,
                     json.dumps({"type": "text", "text": " ".join(rnd.choice(words) for _ in range(500))})),
                )
                db.execute("COMMIT")
                rows += 1
            time.sleep(max(0, 1 - (time.time() - tick)))
        log("burst", f"{secs:.0f}s", "rows", rows, "wal", before, "->", wal())
    time.sleep(1)
