#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Starts VS Code with this extension in a private nested KWin (no window on the desktop, no
# sound), against a fixture engine: `--fixture --arrivals`, nothing contacts a network.
#   KOURIER_ENGINE=/path/to/kourier-engine scripts/run-hidden.sh     (returns at once)
#   KOURIER_LINK=1 ...                     no account at the start: Add Account links the fake one
#   KOURIER_ARRIVALS_UNREAD=1 ...          the arrivals are unread and notify (toasts)
#   KOURIER_MEDIA=1 ...                    the engine gets --fixture-media (pictures, albums, GIF, voice, video, files)
#   KOURIER_TEST_REATTACH_DELAY_MS=4000 ...  hold the reattach after an engine restart (a picture of the restart line)
#   KOURIER_GRACE=60 ...                   the engine's idle grace in seconds (default 20; a reattach hold longer than it lets the engine idle out)
#   KOURIER_RUN_TIMEOUT=2400 ...           the scope's time limit in seconds (default 1200; the whole check-x4c.mjs takes about 18 minutes)
#   KOURIER_CDP_PORT=9441 ...              another CDP port (default 9431)
#   KOURIER_TEST_HANDOFF_MS=5000 ...       a hand-off of a chat without a tab lets go of its copy after 5 s (default 10 minutes)
#   KOURIER_CODICON_PATH=/nonexistent ...  pretend VS Code's icon font is missing (the text badges)
#   KOURIER_BUSY=1 ...                     --fixture-busy: a history transfer runs, so a restart for WhatsApp asks first (X4d busy question)
#   KOURIER_HOLD=1 ...                     --hold-link next to the arrivals (a link's QR stays; the X4d pair-code flow)
#   KOURIER_LINK=hold ...                  the same, and its first QR code stays (for pictures)
#   KOURIER_UPLOADS=1 ...                  --fixture-uploads: the uploads of the lowest plain direct chat stay open (the upload bar and its X)
#   KOURIER_TEST_OPEN_DIALOG='["/abs/a","/abs/b"]' ...   the paperclip's and Attach File's open dialog answers these paths (under the test-hooks gate)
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
elif [ -n "${KOURIER_BUSY:-}" ]; then
  args='"--fixture"'   # no arrivals: the busy question's fixture is the plain one the engine's own test uses
else
  args="\"--fixture\", \"--arrivals\", \"$arrivals\""
  # KOURIER_ARRIVALS_UNREAD=1: the arrivals stay unread and notify (the toast checks of X3)
  [ -n "${KOURIER_ARRIVALS_UNREAD:-}" ] && args="$args, \"--arrivals-unread\""
fi
[ -n "${KOURIER_BUSY:-}" ] && args="$args, \"--fixture-busy\""
[ -n "${KOURIER_UPLOADS:-}" ] && args="$args, \"--fixture-uploads\""
[ -n "${KOURIER_MEDIA:-}" ] && args="$args, \"--fixture-media\""
# KOURIER_HOLD=1: a link's first QR code stays (the pair-code flow is driven from it)
[ -n "${KOURIER_HOLD:-}" ] && [ -z "${KOURIER_LINK:-}" ] && args="$args, \"--hold-link\""
cat > "$run/udd/User/settings.json" <<JSON
{
  "kourier.enginePath": "$engine",
  "kourier.engineArgs": [$args, "--grace", "${KOURIER_GRACE:-20}"],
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
# Test hooks of the extension (read only under the gate KOURIER_TEST_HOOKS=1): openExternal is never called, its calls are written to a file; Save As
# writes into a scratch directory instead of opening the file dialog.
mkdir -p "$run/saveas"
: > "$run/open.log"
export KOURIER_TEST_HOOKS=${KOURIER_TEST_HOOKS:-1}
export KOURIER_OPEN_LOG=$run/open.log KOURIER_TEST_SAVE_AS=$run/saveas
export KV_RUN=$run KV_PORT=$port KV_HERE=$here
systemctl --user stop kourier-vscode-run.scope 2>/dev/null
systemctl --user reset-failed kourier-vscode-run.scope 2>/dev/null
setsid systemd-run --user --scope -q --unit=kourier-vscode-run -p MemoryMax=6G -p MemorySwapMax=0 \
  timeout "${KOURIER_RUN_TIMEOUT:-1200}" dbus-run-session -- kwin_wayland --virtual --no-lockscreen --width 1500 --height 950 \
  --xwayland --socket wayland-kv --exit-with-session "$here/scripts/session.sh" \
  > "$run/kwin.log" 2>&1 < /dev/null &
echo "started (pid $!), CDP on 127.0.0.1:$port, logs in $run"
