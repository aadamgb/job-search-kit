#!/usr/bin/env bash
# Start the job tracker and open it in your browser.
cd "$(dirname "$0")"
(sleep 1 && xdg-open http://127.0.0.1:8765 >/dev/null 2>&1) &
python3 server.py "$@"
