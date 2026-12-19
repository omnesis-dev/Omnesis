#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
# Real installer variants. Tool quarantine is NEVER allowed on a personal Mac.
set -euo pipefail
umask 077
MODE="${1:-}"
case "$MODE" in isolation|missing-node|missing-homebrew) ;; *) echo 'unsupported macOS variant' >&2; exit 2 ;; esac
HERE="$(cd "$(dirname "$0")" && pwd)"
PYTHON="$(command -v python3)"
"$PYTHON" "$HERE/macos-variants-tools.py" guard
: "${E2E_WORK:?set E2E_WORK under RUNNER_TEMP}"
"$PYTHON" - "$E2E_WORK" <<'PY'
import os,re,sys
from pathlib import Path
work=Path(sys.argv[1]).resolve();temp=Path(os.environ['RUNNER_TEMP']).resolve()
assert work.is_relative_to(temp) and work!=temp,'evidence must stay in runner temp'
assert re.fullmatch(r'[A-Za-z0-9_./-]+',str(work)),'runner scratch must have a plain absolute path'
PY
# shellcheck source=scripts/install-e2e/lib.sh
. "$HERE/lib.sh"
SESSION="$E2E_WORK/macos-$MODE"
mkdir "$SESSION"
mkdir "$SESSION/guards" "$SESSION/tmp"
PHASE=setup
COMMIT=unresolved
CHILD_PID=''
QUARANTINE="$SESSION/quarantine"
BASELINE="$SESSION/services-before"
/bin/launchctl list | awk '$3 ~ /^dev\.omnesis\.(gateway|collector)$/ {print}' | sort >"$BASELINE"
PHASE_STARTED=0
PHASE_DEADLINE=0
# end_phase <word>, and phase <name> <seconds>: every phase says when it starts
# and ends, and its commands share one deadline. A test shortens a phase with
# E2E_PHASE_LIMITS="name=seconds ...".
#
# The slowest hosted runs measured, in seconds (arm64, then Intel where it runs):
# setup 5, 7; prepare-homebrew 6; quarantine 1; actual-prerequisite-absence 447;
# restore-original-tools 1; client-only 466, 861; no-service 51, 83;
# foreground-restart-and-raw-data 45, 76. A deadline is at least twice the
# slowest, and each mode's deadlines together stay inside the job's 90 minutes.
end_phase() {
  [ "$PHASE_DEADLINE" = 0 ] || log "$(date -u +%Y-%m-%dT%H:%M:%SZ) phase $PHASE $1 after $((SECONDS - PHASE_STARTED))s"
}
phase() {
  local limit="$2" entry
  for entry in ${E2E_PHASE_LIMITS:-}; do
    [ "${entry%%=*}" != "$1" ] || limit="${entry#*=}"
  done
  end_phase ended
  PHASE="$1"
  PHASE_STARTED=$SECONDS
  PHASE_DEADLINE=$((SECONDS + limit))
  log "$(date -u +%Y-%m-%dT%H:%M:%SZ) phase $PHASE started (deadline ${limit}s)"
}
write_result() {
  "$PYTHON" - "$E2E_WORK/result.json" "$MODE" "$1" "$PHASE" "$SESSION" "$COMMIT" "$HERE/macos-native-probes.py" \
    "$HERE/macos-variants-runtime.py" <<'PY'
import importlib.util,json,sys
from pathlib import Path
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module
result={'mode':sys.argv[2],'passed':sys.argv[3]=='0','last_phase':sys.argv[4],'source_commit':sys.argv[6],
 'scope':'real isolated client/no-service foreground runtime' if sys.argv[2]=='isolation' else 'real prerequisite absence, exact restoration and successful rerun',
 'stopped_by':{'124':'deadline','130':'interruption','143':'interruption'}.get(sys.argv[3]),
 'model_inference':'excluded','secret_store':'file'}
runtime=Path(sys.argv[5])/'runtime-result.json'
if runtime.exists():result['runtime']=json.loads(runtime.read_text())
probes=Path(sys.argv[5])/'native-startup-probes.json'
if probes.is_file() and not probes.is_symlink():
    # Only fixed stage names and bounded numeric status cross the artifact seam.
    try:
        module=load('native_probe_summary',sys.argv[7])
        rows=json.loads(probes.read_text())
        valid=isinstance(rows,list) and len(rows)==len(module.STAGES)
        for row,stage in zip(rows,module.STAGES):
            valid=valid and isinstance(row,dict) and set(row)=={'stage','exit','signal','timeout'}
            valid=valid and row.get('stage')==stage and type(row.get('timeout')) is bool
            valid=valid and (row.get('exit') is None or (type(row.get('exit')) is int and 0<=row['exit']<=255))
            valid=valid and (row.get('signal') is None or (type(row.get('signal')) is int and 1<=row['signal']<=64))
        if valid:result['native_startup_probes']=rows
    except Exception:
        pass
failure=Path(sys.argv[5])/'cli-failure.json'
if failure.is_file() and not failure.is_symlink():
    # A failed isolated CLI step crosses the same seam: allowlisted names and
    # bounded integers only, never the CLI's own output.
    try:
        runtime=load('isolated_cli_failure',sys.argv[8])
        body=json.loads(failure.read_text())
        def bounded(value,high,nullable=True):
            return (nullable and value is None) or (type(value) is int and 0<=value<=high)
        valid=isinstance(body,dict) and set(body)=={'command','exit','signal','timeout','elapsed_ms','error_class','gateway_health_after_ms'}
        valid=valid and body['command'] in (*runtime.CLI_FAILURE_COMMANDS,'other') and body['error_class'] in runtime.CLI_FAILURE_CLASSES
        valid=valid and bounded(body['exit'],255) and (body['signal'] is None or (type(body['signal']) is int and 1<=body['signal']<=64))
        valid=valid and type(body['timeout']) is bool and bounded(body['elapsed_ms'],3600000,False) and bounded(body['gateway_health_after_ms'],60000)
        if valid:
            result['cli_failure']=body
            text=lambda value:'none' if value is None else str(value).lower()
            health=text(body['gateway_health_after_ms'])+('ms' if body['gateway_health_after_ms'] is not None else '')
            print(f"[install-e2e] isolated CLI failure: {body['command']} exit={text(body['exit'])} signal={text(body['signal'])}"
                  f" timeout={text(body['timeout'])} class={body['error_class']} elapsed={body['elapsed_ms']}ms health_after={health}",file=sys.stderr)
    except Exception:
        pass
Path(sys.argv[1]).write_text(json.dumps(result,indent=2)+'\n')
PY
}
installer_failure_diagnostics() {
  if [ "$1" != 1 ] || ! command -v node >/dev/null 2>&1 ||
     ! node --version >/dev/null 2>&1 || ! redact </dev/null >/dev/null 2>&1; then
    printf '[install-e2e] installer diagnostics unavailable after restoration\n' >&2
    return 0
  fi
  # Enforce the byte bound with fixed-size reads, independent of host tail tools.
  local label byte_tail='import sys
tail = b""
while True:
    chunk = sys.stdin.buffer.read(8192)
    if not chunk:
        break
    tail = (tail + chunk)[-8192:]
sys.stdout.buffer.write(tail)
'
  # Redact complete lines before byte truncation, which must never expose a
  # token fragment stripped of its field name. Post-setup daemon logs stay private.
  # Save the console on fd3; tool and pipeline-coordinator stderr stay private.
  for label in client absence no-service; do
    if [ -s "$SESSION/$label.private.log" ] && [ ! -L "$SESSION/$label.private.log" ]; then
      printf '[install-e2e] redacted %s installer tail\n' "$label" >&2
      if ! { tail -n 50 "$SESSION/$label.private.log" | redact | "$PYTHON" -c "$byte_tail" >&3; } 3>&2 2>/dev/null; then
        printf '[install-e2e] installer diagnostic filtering unavailable\n' >&2
      fi
    fi
  done
  # Only the first gateway health failure can opt in to daemon diagnostics:
  # no collector has started and no source has been added at this boundary.
  if [ ! -L "$SESSION/startup-failure.json" ] && "$PYTHON" - "$SESSION/startup-failure.json" <<'PYDIAG'
import json,sys
from pathlib import Path
try:
    body=json.loads(Path(sys.argv[1]).read_text())
except (OSError,ValueError):
    raise SystemExit(1)
raise SystemExit(0 if body=={'phase':'gateway-health','cycle':1,'before_sources':True} else 1)
PYDIAG
  then
    if [ -f "$SESSION/gateway.private.log" ] && [ ! -L "$SESSION/gateway.private.log" ]; then
      printf '[install-e2e] redacted gateway pre-readiness tail\n' >&2
      if ! { tail -n 50 "$SESSION/gateway.private.log" | redact | "$PYTHON" -c "$byte_tail" >&3; } 3>&2 2>/dev/null; then
        printf '[install-e2e] startup diagnostic filtering unavailable\n' >&2
      fi
    fi
  fi
}
cleanup() {
  local status=$? restored=1
  # An errexit inside a redirected installer function keeps that redirection
  # active during EXIT. Restore the original console before diagnostics.
  exec 1>&3 2>&4
  exec 3>&- 4>&-
  trap - EXIT
  # A cancelled job is sent SIGTERM a few seconds after SIGINT, and is killed
  # soon after: finish the cleanup, and leave a result before its slow parts.
  trap '' INT TERM
  set +e
  end_phase "$([ "$status" = 0 ] && echo ended || echo stopped)"
  case "$status" in 124|130|143) write_result "$status" ;; esac
  if [ -n "$CHILD_PID" ]; then kill -TERM "$CHILD_PID" 2>/dev/null; wait "$CHILD_PID"; CHILD_PID=''; fi
  if [ -e "$SESSION/quarantine-attempted" ]; then
    owned 120 "$PYTHON" "$HERE/macos-variants-tools.py" restore --directory "$QUARANTINE" 4>&2 || { status=1; restored=0; PHASE=tool-restoration-failed; }
  fi
  if ! /bin/launchctl list | awk '$3 ~ /^dev\.omnesis\.(gateway|collector)$/ {print}' | sort >"$SESSION/services-after"; then
    status=1; PHASE=host-services-unavailable
  fi
  cmp -s "$BASELINE" "$SESSION/services-after" || { status=1; PHASE=host-services-changed; }
  if [ -s "$SESSION/forbidden-commands" ]; then status=1; PHASE=forbidden-host-command; fi
  if [ "$status" -ne 0 ]; then installer_failure_diagnostics "$restored"; fi
  write_result "$status" || { [ "$status" -ne 0 ] || status=1; }
  printf '[install-e2e] macOS %s %s (phase %s)\n' "$MODE" "$([ "$status" = 0 ] && echo passed || echo failed)" "$PHASE"
  exit "$status"
}
# owned <seconds> <command...>: run a command in a session of its own and stop
# it, its processes listed on the console, at the deadline (status 124) or when
# this script is interrupted. bash runs a trap during `wait`, but only after a
# foreground command ends, so whatever can block runs through here.
owned() {
  local seconds="$1" status=0
  shift
  "$PYTHON" "$HERE/macos-variants-command.py" --phase "$PHASE" --deadline "$seconds" --report-fd 4 -- "$@" &
  CHILD_PID=$!
  wait "$CHILD_PID" || status=$?
  CHILD_PID=''
  return "$status"
}
# Run a command within the phase's deadline. Reaching it ends the script even
# where the caller expects the command to fail.
supervised() {
  local remaining=$((PHASE_DEADLINE - SECONDS)) status=0
  [ "$remaining" -gt 0 ] || remaining=0
  owned "$remaining" "$@" || status=$?
  [ "$status" != 124 ] || exit 124
  return "$status"
}
exec 3>&1 4>&2
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cat >"$SESSION/guards/security" <<SHGUARD
#!/bin/sh
printf '%s\n' security >> '$SESSION/forbidden-commands'
exit 125
SHGUARD
cat >"$SESSION/guards/launchctl" <<SHGUARD
#!/bin/sh
case "\$1" in list|print|print-disabled) exec /bin/launchctl "\$@" ;; esac
printf '%s\n' launchctl >> '$SESSION/forbidden-commands'
exit 125
SHGUARD
chmod 700 "$SESSION/guards/security" "$SESSION/guards/launchctl"
phase setup 300
supervised node "$E2E_DIR/fixture.mjs" init --source "$E2E_ROOT" --out "$SESSION/fixture" >"$SESSION/fixture-init.private.json"
COMMIT="$(json_get "$SESSION/fixture/fixture.json" 'j.candidate')"
SOURCE="$SESSION/source"
ORIGINAL_PATH="$PATH"
PORT="$("$PYTHON" -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')"
child_command() {
  local home="$1"; shift
  supervised /usr/bin/env -i \
    HOME="$home" USER="$(id -un)" LOGNAME="$(id -un)" \
    PATH="$SESSION/guards:$ORIGINAL_PATH" TMPDIR="$SESSION/tmp" LANG=C.UTF-8 \
    OMNESIS_CONFIG_DIR="$home/config" OMNESIS_SECRET_STORE=file OMNESIS_MDNS_DISABLE=1 \
    OMNESIS_REPO_URL="file://$SESSION/fixture/omnesis.git" OMNESIS_GATEWAY_URL="https://localhost:$PORT" \
    OMNESIS_GATEWAY_PORT="$PORT" OMNESIS_BIND=127.0.0.1 OMNESIS_NO_PROMPT=1 \
    OMNESIS_EXPERIMENTAL=0 OMNESIS_DEV_MODE=0 "${ISOLATION_ENV[@]}" NODE_OPTIONS=--max-old-space-size=3072 \
    npm_config_cache="$SESSION/npm-cache" npm_config_jobs=2 CMAKE_BUILD_PARALLEL_LEVEL=2 MAKEFLAGS=-j2 \
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1 "$@"
}
install_client() {
  child_command "$SESSION/client" sh "$E2E_ROOT/scripts/install.sh" --method source --commit "$COMMIT" \
    --source-dir "$SOURCE" --client-only --no-model --no-keyring --no-prompt --no-modify-path
}
assert_client() {
  test "$(git -C "$SOURCE" rev-parse HEAD)" = "$COMMIT"
  child_command "$SESSION/client" "$SESSION/client/.local/bin/omnesis" --version >/dev/null
  test ! -e "$SESSION/client/config/token"
  test ! -e "$SESSION/client/config/collector-token"
  test ! -e "$SESSION/client/config/omnesis.db"
  test ! -d "$SESSION/client/Library/LaunchAgents"
  "$PYTHON" "$HERE/macos-variants-runtime.py" --check-models "$SESSION/client/config"
}
prepare_missing_node_brew() {
  local brew repo
  brew="$(command -v brew)" || { echo 'Homebrew preparation requires the existing executable' >&2; return 1; }
  # Hosted images can ship Brew older than its OpenSSL sibling-lock fix.
  # Update the engine before hiding tools, then freeze it during the proof.
  child_command "$SESSION/client" "$brew" update || return "$?"
  repo="$("$brew" --repository)" || return "$?"
  if ! git -C "$repo" merge-base --is-ancestor 16f166d36cddcb485be5a3f2ed5b25dc445d1580 HEAD; then
    echo 'Homebrew preparation did not establish the required formula-lock fix' >&2
    return 1
  fi
}
if [ "$MODE" != isolation ]; then
  if [ "$MODE" = missing-node ]; then
    phase prepare-homebrew 300
    prepare_missing_node_brew
  fi
  phase quarantine 120
  : >"$SESSION/quarantine-attempted"
  supervised "$PYTHON" "$HERE/macos-variants-tools.py" quarantine --directory "$QUARANTINE" --mode "$MODE"
  phase actual-prerequisite-absence 1800
  if [ "$MODE" = missing-homebrew ]; then
    if install_client >"$SESSION/absence.private.log" 2>&1; then echo 'missing prerequisites unexpectedly installed' >&2; exit 1; fi
    grep -F 'Homebrew was not found' "$SESSION/absence.private.log" >/dev/null
    test ! -e "$SESSION/client/.local/bin/omnesis"
    test ! -e "$SOURCE/.git"
    test ! -e "$SESSION/client/config/token"
    test ! -e "$SESSION/client/config/collector-token"
    test ! -e "$SESSION/client/config/omnesis.db"
    test ! -d "$SESSION/client/Library/LaunchAgents"
  else
    BREW=/opt/homebrew/bin/brew
    [ -x "$BREW" ] || BREW=/usr/local/bin/brew
    if supervised "$BREW" list --versions node@24 >/dev/null 2>&1; then echo 'quarantined formula still installed' >&2; exit 1; fi
    install_client >"$SESSION/absence.private.log" 2>&1
    grep -F 'Installing Node 24 via Homebrew' "$SESSION/absence.private.log" >/dev/null
    supervised "$BREW" list --versions node@24 >/dev/null
    assert_client
  fi
  phase restore-original-tools 120
  supervised "$PYTHON" "$HERE/macos-variants-tools.py" restore --directory "$QUARANTINE"
fi
phase client-only 1800
install_client >"$SESSION/client.private.log" 2>&1
assert_client
if [ "$MODE" = isolation ]; then
  phase no-service 900
  child_command "$SESSION/server" sh "$E2E_ROOT/scripts/install.sh" --method source --commit "$COMMIT" \
    --source-dir "$SOURCE" --no-service --no-hardened --no-tls --no-model --no-keyring --no-prompt --no-modify-path \
    --port "$PORT" >"$SESSION/no-service.private.log" 2>&1
  test ! -d "$SESSION/server/Library/LaunchAgents"
  phase foreground-restart-and-raw-data 1500
  child_command "$SESSION/server" "$PYTHON" "$HERE/macos-variants-runtime.py" "$SESSION" "$SESSION/server/.local/bin/omnesis"
  test -s "$SESSION/runtime-result.json"
fi
end_phase ended
PHASE_DEADLINE=0
PHASE=verified
