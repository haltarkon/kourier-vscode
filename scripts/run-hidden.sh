#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Starts VS Code with this extension in a private nested KWin (no window on the desktop, no
# sound), against a fixture engine: `--fixture --arrivals`, nothing contacts a network.
#   KOURIER_ENGINE=/path/to/kourier-engine scripts/run-hidden.sh     (returns at once)
#   KOURIER_LINK=1 ...                     no account at the start: Add Account links the fake one
#   KOURIER_ARRIVALS_UNREAD=1 ...          the arrivals are unread and notify (toasts)
#   KOURIER_LINK=hold ...                  the same, and its first QR code stays (for pictures)
#   scripts/cdp.mjs --title ws-a shot a.png                           (drive it)
#   touch .run/stop                                                   (end it; or systemctl --user stop kourier-vscode-run.scope)
# Everything lives in .run/ (gitignored): user data, extensions, the socket, the logs.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
run=$here/.run
engine=${KOURIER_ENGINE:?set KOURIER_ENGINE to a kourier-engine binary}
arrivals=${KOURIER_ARRIVALS:-60:5000}
port=${KOURIER_CDP_PORT:-9431}
rm -rf "$run" && mkdir -p "$run"/{config,data,cache,udd/User,exts,ws-a,ws-b,sock} || exit 1
chmod 700 "$run/sock"
if [ -n "${KOURIER_LINK:-}" ]; then
  args='"--fixture", "--fixture-link"'
  [ "$KOURIER_LINK" = hold ] && args="$args, \"--hold-link\""
else
  args="\"--fixture\", \"--arrivals\", \"$arrivals\""
  # KOURIER_ARRIVALS_UNREAD=1: the arrivals stay unread and notify (the toast checks of X3)
  [ -n "${KOURIER_ARRIVALS_UNREAD:-}" ] && args="$args, \"--arrivals-unread\""
fi
cat > "$run/udd/User/settings.json" <<JSON
{
  "kourier.enginePath": "$engine",
  "kourier.engineArgs": [$args, "--grace", "20"],
  "kourier.socketPath": "$run/sock/engine.sock",
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "window.restoreWindows": "none",
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoCheckUpdates": false,
  "chat.disableAIFeatures": true,
  "security.workspace.trust.enabled": false,
  "window.titleBarStyle": "custom",
  "window.dialogStyle": "custom",
  "git.openRepositoryInParentFolders": "never"
}
JSON
# The extension as an installed one (a development host would be the only window: VS Code
# reuses it for a second --extensionDevelopmentPath start): a link in the run's extensions
# directory and its entry in extensions.json.
ext=$(node -p 'const p = require(process.argv[1]); `${p.publisher}.${p.name}-${p.version}`' "$here/package.json") || exit 1
ln -s "$here" "$run/exts/$ext"
cat > "$run/exts/extensions.json" <<JSON
[{"identifier": {"id": "${ext%-*}"}, "version": "${ext##*-}",
  "location": {"\$mid": 1, "path": "$run/exts/$ext", "scheme": "file"},
  "relativeLocation": "$ext", "metadata": {"installedTimestamp": $(date +%s000), "source": "vsix",
  "pinned": true, "targetPlatform": "undefined", "updated": false, "isPreReleaseVersion": false}}]
JSON
printf 'fn main() {\n    println!("hello");\n}\n' > "$run/ws-a/main.rs"
printf '# notes\n' > "$run/ws-b/notes.md"
export XDG_CONFIG_HOME=$run/config XDG_DATA_HOME=$run/data XDG_CACHE_HOME=$run/cache
export KWIN_WAYLAND_NO_PERMISSION_CHECKS=1
export PULSE_SERVER=unix:/nonexistent/pulse PIPEWIRE_REMOTE=/nonexistent ALSA_CONFIG_PATH=/dev/null
unset PULSE_RUNTIME_PATH
export KOURIER_DESKTOP=0 KOURIER_DEV_KEYRING=passphrase
export KV_RUN=$run KV_PORT=$port KV_HERE=$here
systemctl --user stop kourier-vscode-run.scope 2>/dev/null
systemctl --user reset-failed kourier-vscode-run.scope 2>/dev/null
setsid systemd-run --user --scope -q --unit=kourier-vscode-run -p MemoryMax=6G -p MemorySwapMax=0 \
  timeout 1200 dbus-run-session -- kwin_wayland --virtual --no-lockscreen --width 1500 --height 950 \
  --xwayland --socket wayland-kv --exit-with-session "$here/scripts/session.sh" \
  > "$run/kwin.log" 2>&1 < /dev/null &
echo "started (pid $!), CDP on 127.0.0.1:$port, logs in $run"
