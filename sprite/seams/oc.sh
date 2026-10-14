#!/usr/bin/env bash
# oc.py against the ticket 22 server on the Brain.
exec env OC=http://127.0.0.1:${SPIKE_PORT:-8092} OC_PASSWORD_FILE=$HOME/spike-seams-xdg/password python3 "$(dirname "$0")/oc.py" "$@"
