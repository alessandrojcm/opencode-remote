#!/usr/bin/env python3
"""Raw S3 checks against Tigris, independent of Litestream.

    s3probe.py buckets
    s3probe.py ls <prefix>
    s3probe.py get <key> [--ssec]      # GetObject, optionally with the SSE-C key
    s3probe.py head <key> [--ssec]
    s3probe.py put-ssec <key>          # tiny PutObject with SSE-C
    s3probe.py rm <prefix>

Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY; the SSE-C key
from ~/probe/ssec.key. Never prints either.
"""
import base64, hashlib, os, sys
import boto3
from botocore.config import Config

BUCKET = os.environ.get("BUCKET", "ls-probe-cuppari")
s3 = boto3.client("s3", endpoint_url="https://fly.storage.tigris.dev", region_name="auto",
                  config=Config(s3={"addressing_style": "virtual"}))

def ssec():
    key = base64.b64decode(open(os.path.expanduser("~/probe/ssec.key")).read().strip())
    return {"SSECustomerAlgorithm": "AES256", "SSECustomerKey": key}

cmd, args = sys.argv[1], sys.argv[2:]
extra = ssec() if "--ssec" in args else {}
args = [a for a in args if a != "--ssec"]
try:
    if cmd == "buckets":
        print([b["Name"] for b in s3.list_buckets()["Buckets"]])
    elif cmd == "ls":
        n = total = 0
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=args[0] if args else ""):
            for o in page.get("Contents", []):
                n += 1; total += o["Size"]
                if n <= 15: print(o["Key"], o["Size"])
        print("objects", n, "bytes", total)
    elif cmd == "get":
        r = s3.get_object(Bucket=BUCKET, Key=args[0], **extra)
        body = r["Body"].read()
        print("OK", len(body), "bytes", "sse:", r.get("SSECustomerAlgorithm"), "head16:", body[:16].hex())
    elif cmd == "head":
        r = s3.head_object(Bucket=BUCKET, Key=args[0], **extra)
        print("OK", r["ContentLength"], "sse:", r.get("SSECustomerAlgorithm"), r.get("ServerSideEncryption"))
    elif cmd == "put-ssec":
        s3.put_object(Bucket=BUCKET, Key=args[0], Body=b"hello sse-c", **ssec())
        print("PUT OK")
    elif cmd == "rm":
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=args[0]):
            for o in page.get("Contents", []):
                s3.delete_object(Bucket=BUCKET, Key=o["Key"])
        print("deleted", args[0])
except Exception as e:
    print("ERROR", type(e).__name__, str(e)[:300])
    sys.exit(1)
