#!/usr/bin/env bash
#
# 重新构建 taskify、安装全局命令，并重启系统服务 taskifyd。
#
# 用法:
#   ./scripts/reload.sh          # 重启前交互确认
#   ./scripts/reload.sh --yes    # 不确认（会终止运行中的任务）
#
# 环境变量:
#   TASKIFY_SERVICE    默认 taskifyd.service
#   TASKIFY_PORT       默认 7420，用于健康检查
#   TASKIFY_STATE_DIR  默认 ~/.local/state/taskify，用于读取 token
#
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SERVICE="${TASKIFY_SERVICE:-taskifyd.service}"
PORT="${TASKIFY_PORT:-7420}"
STATE_DIR="${TASKIFY_STATE_DIR:-$HOME/.local/state/taskify}"
ASSUME_YES=0

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_INFO=$'\033[1;36m'
  C_WARN=$'\033[1;33m'
  C_ERR=$'\033[1;31m'
else
  C_RESET=''
  C_INFO=''
  C_WARN=''
  C_ERR=''
fi

log()  { printf '%s==> %s%s\n' "$C_INFO" "$*" "$C_RESET"; }
warn() { printf '%swarning:%s %s\n' "$C_WARN" "$C_RESET" "$*" >&2; }
die()  { printf '%serror:%s %s\n' "$C_ERR" "$C_RESET" "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Usage: $(basename "$0") [--yes]

Rebuild taskify, install it globally with npm, then restart the systemd unit.

Options:
  -y, --yes    skip the "this kills running tasks" confirmation
  -h, --help   show this help

Environment:
  TASKIFY_SERVICE     systemd unit (default: taskifyd.service)
  TASKIFY_PORT        health-check port (default: 7420)
  TASKIFY_STATE_DIR   state dir with the token file (default: ~/.local/state/taskify)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -y|--yes) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (use --help)" ;;
  esac
done

[ "$(id -u)" -eq 0 ] && die "run this as your normal user, not as root; it calls sudo only for systemctl"
command -v npm >/dev/null 2>&1 || die "npm not found in PATH"
command -v systemctl >/dev/null 2>&1 || die "systemctl not found"

systemctl cat "$SERVICE" >/dev/null 2>&1 || die "systemd unit $SERVICE not found"

log "1/4 installing dependencies"
npm install --no-audit --no-fund

log "2/4 building"
npm run build

log "3/4 installing taskify globally"
npm install -g . --no-audit --no-fund

NPM_PREFIX="$(npm prefix -g)"
TASKIFY_BIN="$NPM_PREFIX/bin/taskify"
[ -x "$TASKIFY_BIN" ] || die "expected executable not found after install: $TASKIFY_BIN"
log "installed taskify $("$TASKIFY_BIN" --version) at $TASKIFY_BIN"

if systemctl cat "$SERVICE" 2>/dev/null | grep -q 'network-online.target'; then
  warn "$SERVICE still waits for network-online.target; boot/restart can be delayed by the network wait-online services."
  warn "remove Wants=network-online.target and After=network-online.target from the unit; keep only After=network.target."
fi

if [ "$ASSUME_YES" -ne 1 ]; then
  warn "restarting $SERVICE terminates all running tasks (known limitation of the in-process PTY design)."
  if [ -t 0 ]; then
    read -r -p "Continue? [y/N] " answer
    case "$answer" in
      y|Y|yes|YES) ;;
      *) echo "aborted"; exit 1 ;;
    esac
  else
    die "non-interactive shell; re-run with --yes"
  fi
fi

log "4/4 reloading systemd and restarting $SERVICE"
sudo systemctl daemon-reload
sudo systemctl restart "$SERVICE"

log "waiting for $SERVICE to become ready"
ready=0
if command -v curl >/dev/null 2>&1 && [ -r "$STATE_DIR/token" ]; then
  token="$(tr -d '\n' < "$STATE_DIR/token")"
  for _ in $(seq 1 50); do
    if systemctl is-active --quiet "$SERVICE" &&
      curl -fsS --max-time 1 \
        -H "Authorization: Bearer $token" \
        "http://127.0.0.1:$PORT/v1/info" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.2
  done
else
  for _ in $(seq 1 50); do
    if systemctl is-active --quiet "$SERVICE"; then
      ready=1
      break
    fi
    sleep 0.2
  done
fi

if [ "$ready" -ne 1 ]; then
  warn "$SERVICE did not become ready; recent logs:"
  sudo journalctl -u "$SERVICE" -n 40 --no-pager || true
  exit 1
fi

log "done"
systemctl --no-pager --full status "$SERVICE" || true
