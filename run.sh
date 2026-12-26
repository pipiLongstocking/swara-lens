#!/usr/bin/env bash
# Swara Lens: sets itself up on the first run, then starts and opens your browser.
#   ./run.sh               start the app
#   ./run.sh --port 9000   use another port
#   ./run.sh --no-open     don't open the browser
set -euo pipefail
cd "$(dirname "$0")"

PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  for c in python3.13 python3.12 python3.11 python3.10 python3; do
    if command -v "$c" >/dev/null 2>&1; then PY="$c"; break; fi
  done
fi
if [ -z "$PY" ] || ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'; then
  echo "Swara Lens needs Python 3.10 or newer: https://www.python.org/downloads/" >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  echo "First run: setting up. This downloads about 1 GB of libraries, once."
  "$PY" -m venv .venv
fi
if [ ! -f .venv/.installed ] || [ requirements.txt -nt .venv/.installed ]; then
  .venv/bin/python -m pip install --quiet --upgrade pip
  .venv/bin/python -m pip install -r requirements.txt
  touch .venv/.installed
fi
[ -f demo/analysis.json ] || .venv/bin/python -m swaralens demo

exec .venv/bin/python -m swaralens serve "$@"
