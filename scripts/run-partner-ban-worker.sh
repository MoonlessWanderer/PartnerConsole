#!/usr/bin/env bash
set -euo pipefail
python="${1:?Pass the executable for the installed Python virtual environment.}"
shift
child=
stopping=0

request_stop() {
  stopping=1
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null || true
  fi
}
trap request_stop TERM INT

while (( !stopping )); do
  "$python" -m app.partner_ban_worker "$@" &
  child=$!
  if (( stopping )); then request_stop; fi
  if wait "$child"; then code=0; else code=$?; fi
  if (( stopping )); then
    # A trapped signal interrupts bash's wait before the worker has exited.
    wait "$child" 2>/dev/null || true
    break
  fi
  printf 'Partner blocking worker exited (%s); restarting in 3 seconds.\n' "$code" >&2
  sleep 3 &
  child=$!
  if (( stopping )); then request_stop; fi
  wait "$child" 2>/dev/null || true
  child=
done
