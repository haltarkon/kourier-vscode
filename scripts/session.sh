#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# The inner session of run-hidden.sh, inside the nested KWin: one VS Code, window A at once,
# window B when .run/open-b appears; ends when .run/stop appears.
export XDG_SESSION_TYPE=wayland
run=$KV_RUN
if [ -n "${KOURIER_KEYRING:-}" ]; then
  # a release engine needs a Secret Service: a private, throwaway keyring in this run's own D-Bus session
  printf '%s' "$(head -c 12 /dev/urandom | base64)" | gnome-keyring-daemon --unlock --components=secrets --daemonize > "$run/keyring.log" 2>&1
fi
code_() {
  code --user-data-dir "$run/udd" --extensions-dir "$run/exts" \
    --disable-workspace-trust --skip-welcome --skip-release-notes --disable-telemetry \
    --remote-debugging-port="$KV_PORT" --ozone-platform=wayland "$@" >> "$run/code.log" 2>&1
}
code_ --new-window "$run/ws-a" "$run/ws-a/main.rs" &
until [ -e "$run/stop" ]; do
  if [ -e "$run/open-b" ] && [ ! -e "$run/opened-b" ]; then
    touch "$run/opened-b"
    code_ --new-window "$run/ws-b" &
  fi
  sleep 0.5
done
pkill -TERM -P $$ 2>/dev/null
sleep 2
