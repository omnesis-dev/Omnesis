# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# shellcheck shell=bash disable=SC2034 # sourced: the variables are for the caller
# Shared helpers for the install/update lane (sourced, never executed).
# Written for bash 3.2, the version macOS ships.
#
# The caller sets E2E_WORK (a scratch directory that outlives the step) before
# sourcing. Everything the lane writes lives under it: the fixture, the
# scoped test token, snapshots, the secrets list the redactor reads.

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
E2E_ROOT="$(cd "$E2E_DIR/../.." && pwd)"
# Installation fixtures may launch real services and production images. These
# settings keep every gateway they start a test instance that never reports
# installation telemetry: the installer records OMNESIS_TELEMETRY and
# OMNESIS_TEST_INSTANCE in the config directory's .env, which the installed
# service reads and a Docker install's compose file interpolates. A process
# started with a fresh environment (sudo, env -i) is handed them explicitly
# with "${ISOLATION_ENV[@]}".
ISOLATION_ENV=(OMNESIS_RUNTIME_MODE=test OMNESIS_TELEMETRY=off OMNESIS_TEST_INSTANCE=1)
export "${ISOLATION_ENV[@]}"
: "${E2E_WORK:?set E2E_WORK to the scratch directory of the lane}"
mkdir -p "$E2E_WORK"
export INSTALL_E2E_SECRETS_FILE="$E2E_WORK/secrets"
touch "$INSTALL_E2E_SECRETS_FILE"
chmod 600 "$INSTALL_E2E_SECRETS_FILE"

OMNESIS="$HOME/.local/bin/omnesis"
CONFIG_DIR="${OMNESIS_CONFIG_DIR:-$HOME/.config/omnesis}"
TOKEN_FILE="$E2E_WORK/probe-token"

log() { printf '[install-e2e] %s\n' "$*"; }
# To stderr, so a failure inside a command substitution is still seen.
die() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}
group() { printf '::group::%s\n' "$*"; }
endgroup() { printf '::endgroup::\n'; }

# A fresh keyring passphrase in $PASSPHRASE_FILE, readable by this user only
# and masked like every other secret. Not for use inside $(…): the mask has
# to reach the runner on stdout.
PASSPHRASE_FILE="$E2E_WORK/keyring.pass"
new_passphrase_file() {
  local pass
  pass="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  secret "$pass"
  (umask 077 && printf '%s\n' "$pass" >"$PASSPHRASE_FILE")
}

# Register a value this run must never publish: masked by the runner from
# here on, and by the redactor in anything it filters.
secret() {
  [ -n "$1" ] || return 0
  printf '::add-mask::%s\n' "$1"
  printf '%s\n' "$1" >>"$INSTALL_E2E_SECRETS_FILE"
}

redact() { node "$E2E_DIR/redact.mjs"; }

# Run a command with its output redacted, keeping the command's exit status.
redacted() {
  set +e
  "$@" 2>&1 | redact
  local status=${PIPESTATUS[0]}
  set -e
  return "$status"
}

# The value of a JavaScript expression over a JSON file, e.g.
#   json_get file.json 'j.version'
#   json_get file.json 'j.devices.find((d) => d.name === a)' "$name"
# The expression is always a literal written here. A value from outside (a
# device name, anything read from the mailbox) is passed as `a`, as data,
# never spliced into the expression.
json_get() {
  node -e '
    const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const v = (0, eval)("(j, a) => " + process.argv[2])(j, process.argv[3]);
    if (v === undefined || v === null) process.exit(3);
    process.stdout.write(typeof v === "string" ? v : JSON.stringify(v));
  ' "$1" "$2" "${3:-}"
}

# expect_shape <what> <extended regex> <value>: refuse a value, typically
# read from the other job's mailbox, that is not shaped as it must be.
expect_shape() {
  printf '%s' "$3" | grep -Eqx -- "$2" || die "$1 is not in the expected form"
}
VERSION_SHAPE='[0-9]+\.[0-9]+\.[0-9]+'
CODE_SHAPE='[0-9A-F]{10}'
NAME_SHAPE='[A-Za-z0-9][A-Za-z0-9._-]{0,127}'


fixture() { node "$E2E_DIR/fixture.mjs" "$@"; }
probe() { node "$E2E_DIR/probe.mjs" "$@"; }
mailbox() { node "$E2E_DIR/mailbox.mjs" "$@"; }

# This machine's resolver configuration as the system reads it: `scutil --dns`
# on macOS, /etc/resolv.conf elsewhere.
resolver_config() {
  if [ "$(uname -s)" = Darwin ]; then
    scutil --dns 2>&1 || true
  else
    cat /etc/resolv.conf 2>&1 || true
  fi
}

# The processes listening on port 53 on this machine. Lima forwards a DNS
# port the VM listens on to the host's.
port_53_listeners() {
  sudo -n lsof -nP -iTCP:53 -sTCP:LISTEN -iUDP:53 2>/dev/null || lsof -nP -iTCP:53 -sTCP:LISTEN -iUDP:53 2>&1 || true
}

# Saved by colima-up.sh before Colima starts, so a later diagnosis can show
# what changed in the host's resolver configuration since.
RESOLVER_BEFORE_COLIMA="$E2E_WORK/resolver-before-colima"

# What a lookup of $1 gets from each part of this machine's name resolution,
# printed while it fails: the resolver configuration (and what changed in it
# since Colima started), each configured nameserver and a public resolver asked
# directly with dig, past the system's resolver daemon, and what listens on
# port 53, and, with Colima running, its VM's resolver and lookup. A
# nameserver that answers dig while the system lookup times out points at this
# machine's resolver; one that does not, at the runner's network.
name_resolution_diagnostics() {
  local host="$1" server answer status
  group "Name resolution while $host does not answer"
  {
    if [ -f "$RESOLVER_BEFORE_COLIMA" ]; then
      if resolver_config | diff -u "$RESOLVER_BEFORE_COLIMA" - >"$E2E_WORK/resolver-diff"; then
        echo "--- the resolver configuration is as it was before Colima started"
      else
        echo "--- the resolver configuration changed since Colima started"
        cat "$E2E_WORK/resolver-diff"
      fi
    fi
    echo "--- the resolver configuration"
    resolver_config
    echo "--- $host asked directly (dig, 3 s per server)"
    if command -v dig >/dev/null 2>&1; then
      for server in $(awk '$1 == "nameserver" { print $2 }' /etc/resolv.conf 2>/dev/null | sort -u) 1.1.1.1; do
        status=0
        answer="$(dig +time=3 +tries=1 +short "@$server" "$host" A 2>&1)" || status=$?
        printf '@%s: dig exit %s: %s\n' "$server" "$status" "$(printf '%s' "$answer" | tr '\n' ' ')"
      done
    else
      echo "dig is not installed"
    fi
    echo "--- listening on port 53"
    port_53_listeners
    if command -v colima >/dev/null 2>&1 && colima status >/dev/null 2>&1; then
      echo "--- the resolver of Colima's VM, and its lookup of $host (30 s)"
      perl -e 'alarm shift; exec @ARGV' 30 colima ssh -- sh -c "cat /etc/resolv.conf; getent hosts $host || echo 'getent: no answer'" || true
    fi
  } 2>&1 | redact
  endgroup
}

# Seconds a step waits out a registry outage before it fails the lane: eight
# times the installer's own ~70 s of registry retries, while a passing D2 run
# takes 30 to 60 minutes of its 150-minute limit.
REGISTRY_WAIT_SECONDS="${REGISTRY_WAIT_SECONDS:-600}"

# outlast_outage <what> <host> <retryable ERE> <command...>: run the command;
# while it fails with output matching <retryable>, the mark of <host> being
# unreachable, run it again every 5 s. Any other failure ends the lane at
# once. The first such failure prints the name-resolution diagnostics while
# the outage lasts; one lasting REGISTRY_WAIT_SECONDS ends the lane with them
# printed again. An outage is timed from the failure that began it, and an
# attempt that ran for over 30 s before failing (a pull that downloaded
# layers) begins a new one. The output of the last attempt stays in
# $OUTAGE_ATTEMPT_LOG.
OUTAGE_ATTEMPT_LOG="$E2E_WORK/outage-attempt.log"
outlast_outage() {
  local what="$1" host="$2" retryable="$3" began=0 attempt_start now detail
  local out="$OUTAGE_ATTEMPT_LOG"
  shift 3
  while :; do
    attempt_start="$(date +%s)"
    if "$@" >"$out" 2>&1; then
      if [ "$began" != 0 ]; then
        log "$what succeeded, after $host was out for $(($(date +%s) - began))s"
      else
        log "$what succeeded"
      fi
      return 0
    fi
    now="$(date +%s)"
    detail="$(redact <"$out" | tail -n 1)"
    if ! grep -Eq -- "$retryable" "$out"; then
      redact <"$out" | tail -n 40
      die "$what failed (${detail:-no output})"
    fi
    if [ "$began" = 0 ] || [ $((now - attempt_start)) -gt 30 ]; then
      began="$now"
      log "$what failed (${detail:-no output}); waiting up to ${REGISTRY_WAIT_SECONDS}s for $host to answer"
      name_resolution_diagnostics "$host"
    elif [ $((now - began)) -ge "$REGISTRY_WAIT_SECONDS" ]; then
      name_resolution_diagnostics "$host"
      die "$what failed for $((now - began))s (${detail:-no output}); the name resolution printed above shows where it stopped"
    else
      log "$what still fails after $((now - began))s (${detail:-no output})"
    fi
    sleep 5
  done
}

# await_registry <host>: before an installer step that reads the registry from
# this machine, wait until <host> resolves and answers HTTPS here, asked the
# way the installer's curl asks it. The installer gives a registry about 70 s,
# the right budget on a user's machine; a runner's resolver can stay out for
# longer.
await_registry() {
  outlast_outage "reaching $1" "$1" . curl -sS -o /dev/null --max-time 10 "https://$1/v2/"
}

# pull_image <host> <image reference>: pull into the Docker daemon, pulling
# again while the daemon cannot look up a registry name (Docker's
# "dial tcp: lookup <name> ..."), as when the resolver of Colima's VM times
# out. Any other pull failure ends the lane.
pull_image() {
  outlast_outage "pulling $2" "$1" 'dial tcp: lookup ' docker pull --quiet "$2"
}

# The doctor checks that, when they do not pass, stand in for a section whose
# gateway read failed.
# A section read that way has no verdict of its own, so a snapshot holding one
# cannot show which of that section's checks fail.
DOCTOR_UNREAD_CHECKS='["index.unavailable","models.unavailable","sources.unavailable","gateway.config-revision"]'

# doctor_json <file>: `omnesis doctor --json` into <file>, read again (up to
# three times, five seconds apart) while the report is missing or a section of
# it could not be read, as happens while a gateway on a starved machine takes
# seconds to answer. The last report stands either way.
doctor_json() {
  local file="$1" attempt
  for attempt in 1 2 3; do
    "$OMNESIS" doctor --json >"$file" 2>/dev/null || true
    [ "$(json_get "$file" 'j.checks.every((c) => c.status === "pass" || !JSON.parse(a).includes(c.id))' "$DOCTOR_UNREAD_CHECKS" 2>/dev/null)" = true ] &&
      return 0
    [ "$attempt" = 3 ] || sleep 5
  done
  log "doctor could not read every section: $(json_get "$file" 'j.checks.filter((c) => c.status !== "pass" && JSON.parse(a).includes(c.id)).map((c) => c.id).join(" ")' "$DOCTOR_UNREAD_CHECKS" 2>/dev/null || echo "no report")"
}

# docker_gateway_diagnostics: what the gateway container of the Docker install
# at $CONFIG_DIR is doing, redacted: its state and restart count, and the tail
# of its log. A daemon that dies inside the container stops it
# (scripts/docker/supervisor.mjs logs "<daemon> exited (<signal or code>)")
# and Docker restarts it, so a command that failed in that window met a
# starting gateway or none. When the log holds that line, it is raised as the
# error that names the cause.
docker_gateway_diagnostics() {
  local id log="$E2E_WORK/gateway-container.log" exited
  log "the gateway container of $CONFIG_DIR/docker-compose.yml:"
  for id in $(docker ps -a --filter "label=com.docker.compose.project.config_files=$CONFIG_DIR/docker-compose.yml" \
    --filter label=com.docker.compose.service=gateway -q 2>/dev/null); do
    docker inspect --format '{{.Name}} {{.State.Status}}, started {{.State.StartedAt}}, restarts {{.RestartCount}}, exit code {{.State.ExitCode}}' "$id" 2>&1 | redact
    docker logs --tail 200 "$id" >"$log" 2>&1 || true
    redact <"$log"
    exited="$(sed -n 's/^\[docker\] \([a-z]* exited ([^)]*)\).*/\1/p' "$log" | tail -n 1)"
    [ -z "$exited" ] || printf '::error::in the gateway container, the %s\n' "$exited"
  done
}

# run_cli <output file> <omnesis arguments…>: the CLI's standard output into
# the file and its error output into <output file>.stderr (owner-only). On
# failure, print that error output, redacted and bounded, and the gateway
# container's state when the install is a Docker one, then return the
# command's status for the caller to name what failed.
run_cli() {
  local out="$1" status=0
  shift
  (umask 077 && : >"$out.stderr")
  "$OMNESIS" "$@" >"$out" 2>"$out.stderr" || status=$?
  [ "$status" != 0 ] || return 0
  {
    log "omnesis $1 exited $status:"
    redact <"$out.stderr" | tail -c 4096
    [ ! -f "$CONFIG_DIR/docker-compose.yml" ] || docker_gateway_diagnostics
  } >&2
  return "$status"
}

# Write the CLI's JSON view of this host (services, doctor, backups) next to
# a snapshot name, for `probe snapshot` to fold in.
host_json() {
  local name="$1"
  "$OMNESIS" service status --json >"$E2E_WORK/$name.services.json" 2>/dev/null || true
  doctor_json "$E2E_WORK/$name.doctor.json"
  "$OMNESIS" backup --list --json >"$E2E_WORK/$name.backups.json" 2>/dev/null || true
}

# snapshot <name> <gateway url> [extra probe flags…]
snapshot() {
  local name="$1" url="$2"
  shift 2
  host_json "$name"
  probe snapshot --url "$url" --token-file "$TOKEN_FILE" \
    --services "$E2E_WORK/$name.services.json" \
    --doctor "$E2E_WORK/$name.doctor.json" \
    --backups "$E2E_WORK/$name.backups.json" \
    "$@" >"$E2E_WORK/$name.json"
  log "snapshot $name: version $(json_get "$E2E_WORK/$name.json" 'j.version'), $(json_get "$E2E_WORK/$name.json" 'j.docTotal') documents"
}

# Mint the lane's own read+admin token on the gateway host, so the probe can
# read the HTTP API without touching the installer's (keyring-sealed) token.
mint_probe_token() {
  local device out token
  "$OMNESIS" whoami --json >"$E2E_WORK/whoami.json" 2>/dev/null || die "omnesis whoami failed on the gateway"
  device="$(json_get "$E2E_WORK/whoami.json" 'j.deviceId')" || die "could not resolve the gateway's own device id"
  # Keep stdout private: a partially successful command may already have
  # printed the minted token before failing. Preserve stderr separately so
  # a CI failure still carries its cause, redacted and bounded for the log.
  (umask 077 && : >"$E2E_WORK/probe-token.stderr")
  if ! out="$("$OMNESIS" tokens create --device "$device" --scopes read,admin --name install-e2e-probe --ttl 1d 2>"$E2E_WORK/probe-token.stderr")"; then
    redact <"$E2E_WORK/probe-token.stderr" | tail -c 4096 >&2
    die "could not mint the probe token"
  fi
  token="$(printf '%s\n' "$out" | sed -n 's/^ *Token: *//p' | head -1)"
  [ -n "$token" ] || die "the probe token was not printed"
  secret "$token"
  (umask 077 && printf '%s\n' "$token" >"$TOKEN_FILE")
}

# assert_gateway_telemetry_off <gateway url>: the running gateway, whichever
# release it is, reports installation telemetry forced off, so a test install
# fails here at once rather than by a timed report to production minutes
# later. Needs the probe token (mint_probe_token).
assert_gateway_telemetry_off() {
  probe telemetry --url "$1" --token-file "$TOKEN_FILE" ||
    die "the installed gateway at $1 does not run with installation telemetry off"
}

# assert_container_telemetry_off <config dir> <version>: every running gateway
# container of the Docker install at <config dir> was started with
# OMNESIS_TELEMETRY=off. Releases before 0.9.0 have no telemetry and pass.
assert_container_telemetry_off() {
  local compose="$1/docker-compose.yml" version="$2" era=0 ids id
  node -e 'const m = /^(\d+)\.(\d+)\.\d+/.exec(process.argv[1]);
    process.exit(!m ? 2 : Number(m[1]) > 0 || Number(m[2]) >= 9 ? 0 : 1)' "$version" || era=$?
  [ "$era" != 2 ] || die "cannot tell whether the installed version '$version' has installation telemetry"
  [ "$era" = 0 ] || return 0
  ids="$(docker ps --filter "label=com.docker.compose.project.config_files=$compose" \
    --filter label=com.docker.compose.service=gateway -q)"
  [ -n "$ids" ] || die "no gateway container of $compose is running"
  for id in $ids; do
    docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" | grep -qx 'OMNESIS_TELEMETRY=off' ||
      die "the gateway container of $compose does not run with OMNESIS_TELEMETRY=off"
  done
  log "the gateway container of $compose runs with installation telemetry off"
}

# An invented Obsidian vault: three notes, one carrying a word nothing else
# in the corpus does, so a keyword search has exactly one right answer.
SEARCH_WORD="brindlewick"
SEARCH_TITLE="Harbor lantern checklist"
make_vault() {
  local vault="$1"
  mkdir -p "$vault/.obsidian" "$vault/Projects"
  cat >"$vault/$SEARCH_TITLE.md" <<EOF
# $SEARCH_TITLE

Trim the wick, polish the lens, and log the $SEARCH_WORD reading before dusk.
EOF
  cat >"$vault/Projects/Garden Plan.md" <<'EOF'
# Garden Plan

Tomatoes along the south fence; basil in the raised bed by the shed.
EOF
  cat >"$vault/Reading List.md" <<'EOF'
# Reading List

- A field guide to coastal birds
- Notes on bread baking at altitude
EOF
}

# snapshot_with_hit <name> <gateway url> [extra probe flags…]: a snapshot
# taken once keyword search finds the seeded note. A synced document reaches
# the search index shortly after the sync reports it, so this polls.
snapshot_with_hit() {
  local name="$1" url="$2" deadline=$(($(date +%s) + 180))
  shift 2
  while :; do
    if snapshot "$name" "$url" --query "$SEARCH_WORD" "$@" &&
      [ "$(json_get "$E2E_WORK/$name.json" 'j.search.titles.includes(a)' "$SEARCH_TITLE")" = true ]; then
      return 0
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then
      log "search for $SEARCH_WORD returned: $(json_get "$E2E_WORK/$name.json" 'j.search.titles' || echo none)"
      die "keyword search does not find the seeded note ($name)"
    fi
    sleep 5
  done
}

# wait_collector_live <gateway url> <collector name> [seconds]: after an
# update or a rollback restarts the daemons, the collector reconnects a few
# seconds after the command that restarted it returns.
wait_collector_live() {
  local url="$1" name="$2" deadline=$(($(date +%s) + ${3:-180})) file="$E2E_WORK/devices.json"
  while :; do
    if probe snapshot --url "$url" --token-file "$TOKEN_FILE" >"$file" 2>/dev/null &&
      [ "$(json_get "$file" '(j.devices.find((d) => d.name === a) || {}).online === true' "$name")" = true ]; then
      return 0
    fi
    [ "$(date +%s)" -lt "$deadline" ] || die "collector $name did not reconnect to the gateway"
    sleep 3
  done
}

# add_vault <collector device name> <vault path> → prints the new source id
add_vault() {
  local device="$1" vault="$2" out id
  out="$("$OMNESIS" sources add obsidian-notes "$vault" --device "$device" 2>&1)" || true
  printf '%s\n' "$out" | redact >&2
  id="$(printf '%s\n' "$out" | sed -n 's/^ *Source: *//p' | head -1)"
  [ -n "$id" ] || die "adding the obsidian-notes source failed"
  printf '%s\n' "$id"
}

# The name of a collector the gateway lists as connected, waiting up to $2
# seconds for one: the installer returns once the gateway is healthy, and its
# collector connects moments later.
live_collector_name() {
  local url="$1" deadline=$(($(date +%s) + ${2:-120})) file="$E2E_WORK/devices.json" name
  while :; do
    if probe snapshot --url "$url" --token-file "$TOKEN_FILE" >"$file" 2>/dev/null &&
      name="$(json_get "$file" '(j.devices.find((d) => d.kind === "collector" && d.online) || {}).name')"; then
      printf '%s\n' "$name"
      return 0
    fi
    [ "$(date +%s)" -lt "$deadline" ] || return 1
    sleep 3
  done
}
