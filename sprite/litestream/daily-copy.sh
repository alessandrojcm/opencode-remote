#!/usr/bin/env bash
# Time the fallback Brain backup on the Sprite: VACUUM INTO, zstd, age, upload,
# then the reverse (download, decrypt, decompress, quick_check).
#
#   daily-copy.sh <db> <s3-key> [zstd-level]
# Needs ~/probe/aws.env and ~/probe/age.key (a throwaway age identity).
set -euo pipefail
db=$1; key=$2; level=${3:-3}
work=/home/sprite/probe/work; mkdir -p "$work"; rm -f "$work"/*
. /home/sprite/probe/aws.env
recipient=$(age-keygen -y /home/sprite/probe/age.key)
t() { local s=$(date +%s.%N); "$@"; printf '%-10s %6.1fs\n' "$label" "$(echo "$(date +%s.%N) - $s" | bc)"; }
size() { stat -c %s "$1" | numfmt --to=iec; }

label=vacuum   t sqlite3 "$db" "VACUUM INTO '$work/copy.db'"
echo "  copy.db $(size "$work/copy.db")"
label=zstd+age t bash -c "zstd -q -T0 -$level -c '$work/copy.db' | age -r '$recipient' > '$work/copy.db.zst.age'"
echo "  copy.db.zst.age $(size "$work/copy.db.zst.age")"
label=upload   t python3 -c "
import boto3,sys
boto3.client('s3',endpoint_url='https://fly.storage.tigris.dev',region_name='auto').upload_file('$work/copy.db.zst.age','ls-probe-cuppari','$key')"
rm -f "$work/copy.db"
label=download t python3 -c "
import boto3
boto3.client('s3',endpoint_url='https://fly.storage.tigris.dev',region_name='auto').download_file('ls-probe-cuppari','$key','$work/restored.zst.age')"
label=decrypt+unzstd t bash -c "age -d -i /home/sprite/probe/age.key '$work/restored.zst.age' | zstd -q -d -T0 -o '$work/restored.db'"
label=quick_check t sqlite3 "$work/restored.db" "PRAGMA quick_check" 
echo "  restored rows: $(sqlite3 "$work/restored.db" 'select count(*) from part')  source rows: $(sqlite3 "$db" 'select count(*) from part')"
rm -f "$work"/*
