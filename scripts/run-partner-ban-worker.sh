#!/usr/bin/env bash
set -euo pipefail
python="${1:?Pass the executable for the installed Python virtual environment.}"
worker="${2:-partner-ban}"
case "$worker" in
  partner-ban) module=app.partner_ban_worker ;;
  presence) module=app.presence_worker ;;
  *) echo "Unknown background worker." >&2; exit 2 ;;
esac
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
  "$python" -m "$module" &
  child=$!
  if (( stopping )); then request_stop; fi
  if wait "$child"; then code=0; else code=$?; fi
  if (( stopping )); then
    # A trapped signal interrupts bash's wait before the worker has exited.
    wait "$child" 2>/dev/null || true
    break
  fi
  printf '%s worker exited (%s); restarting in 3 seconds.\n' "$worker" "$code" >&2
  sleep 3 &
  child=$!
  if (( stopping )); then request_stop; fi
  wait "$child" 2>/dev/null || true
  child=
done
