#!/bin/sh
set -eu

require_command() {
    command -v "$1" >/dev/null 2>&1 || {
        echo "Required command not found: $1" >&2
        exit 1
    }
}

: "${MEGA_EMAIL:?Set the MEGA_EMAIL environment variable.}"
: "${MEGA_PASSWORD:?Set the MEGA_PASSWORD environment variable.}"
: "${MEGA_TARGET_PATH:?Set MEGA_TARGET_PATH to an ISO/CSO path in your MEGA drive.}"

case "$MEGA_TARGET_PATH" in
    /*.iso|/*.ISO|/*.cso|/*.CSO) ;;
    *) echo "MEGA_TARGET_PATH must be an absolute MEGA path ending in .iso or .cso." >&2; exit 1 ;;
esac

require_command mega-login
require_command mega-get
require_command PPSSPPSDL
require_command xvfb-run
require_command ffmpeg
require_command cloudflared
require_command curl
require_command pulseaudio
require_command pactl
require_command python3

umask 077
SESSION_TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
export PSP_SESSION_TOKEN="$SESSION_TOKEN"
export PSP_PORT="${PSP_PORT:-8765}"
RUNTIME_DIR=$(mktemp -d)
MEGA_LOG="$RUNTIME_DIR/mega.log"
GAME_FILE="$RUNTIME_DIR/game$(printf '%s' "$MEGA_TARGET_PATH" | sed 's/.*\(\.[^.]*\)$/\1/')"
SERVER_PID=
EMU_PID=
TUNNEL_PID=
PULSE_SINK_ID=

cleanup() {
    for pid in "$SERVER_PID" "$EMU_PID" "$TUNNEL_PID"; do
        if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi
    done
    if [ -n "$PULSE_SINK_ID" ]; then pactl unload-module "$PULSE_SINK_ID" >/dev/null 2>&1 || true; fi
    mega-logout >/dev/null 2>&1 || true
    rm -rf "$RUNTIME_DIR"
}
trap cleanup EXIT INT TERM

# MegaCMD owns authentication and decrypts the downloaded file locally.
mega-login "$MEGA_EMAIL" "$MEGA_PASSWORD" >"$MEGA_LOG" 2>&1 || {
    echo "MEGAcmd login failed; check the configured repository secrets." >&2
    exit 1
}
mega-get "$MEGA_TARGET_PATH" "$GAME_FILE" >>"$MEGA_LOG" 2>&1 || {
    echo "Could not download/decrypt the selected MEGA file." >&2
    exit 1
}

pulseaudio --start --exit-idle-time=-1
PULSE_SINK_ID=$(pactl load-module module-null-sink sink_name=psp)
xvfb-run -a -s "-screen 0 480x272x24 -nolisten tcp" sh -c '
    export PULSE_SINK=psp
    python3 "$1/server.py" &
    server_pid=$!
    attempt=0
    until curl --fail --silent "http://127.0.0.1:$PSP_PORT/health" >/dev/null; do
        if ! kill -0 "$server_pid" 2>/dev/null; then
            wait "$server_pid" || true
            echo "Cloud PSP bridge failed to initialize." >&2
            exit 1
        fi
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 30 ]; then
            kill "$server_pid" 2>/dev/null || true
            echo "Timed out waiting for the virtual gamepad and cloud bridge." >&2
            exit 1
        fi
        sleep 1
    done
    PPSSPPSDL --fullscreen --escape-exit --auto-frameskip --frameskip 1 "$2"
    result=$?
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    exit "$result"
' sh "$(dirname "$0")" "$GAME_FILE" >/dev/null 2>&1 &
EMU_PID=$!
cloudflared tunnel --url "http://127.0.0.1:$PSP_PORT" --no-autoupdate >"$RUNTIME_DIR/tunnel.log" 2>&1 &
TUNNEL_PID=$!

TUNNEL_URL=
i=0
while [ "$i" -lt 60 ]; do
    TUNNEL_URL=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$RUNTIME_DIR/tunnel.log" | head -n 1 || true)
    [ -n "$TUNNEL_URL" ] && break
    kill -0 "$TUNNEL_PID" 2>/dev/null || { echo "cloudflared exited before creating a tunnel." >&2; exit 1; }
    i=$((i + 1))
    sleep 1
done
[ -n "$TUNNEL_URL" ] || { echo "Timed out waiting for the public tunnel." >&2; exit 1; }

TOPIC=${NTFY_TOPIC:-"mega-cloud-psp-$(python3 -c 'import secrets; print(secrets.token_hex(12))')"}
case "$TOPIC" in
    ""|*[!A-Za-z0-9_-]*) echo "NTFY_TOPIC may contain only letters, digits, underscores, and hyphens." >&2; exit 1 ;;
esac
PAYLOAD=$(TUNNEL_URL="$TUNNEL_URL" PSP_SESSION_TOKEN="$PSP_SESSION_TOKEN" python3 -c 'import json,os; print(json.dumps({"url":os.environ["TUNNEL_URL"],"token":os.environ["PSP_SESSION_TOKEN"]}))')
curl --fail --silent --show-error -H 'Content-Type: application/json' --data-binary "$PAYLOAD" "https://ntfy.sh/$TOPIC" >/dev/null
echo "Cloud PSP session is live. Subscribe to ntfy topic: $TOPIC"
echo "Session token was published only to ntfy and is not printed."
wait "$EMU_PID"
