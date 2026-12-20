# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# shellcheck shell=bash disable=SC2034 # sourced: the variables are for the caller
# Tailnet helpers for the two-machine lane (sourced after lib.sh).
#
# The tailnet's own name must never reach a public log: the MagicDNS suffix
# is registered as a secret as soon as it is known, so the runner masks it and
# the redactor drops it. Node names are neutral and per run.

MAILBOX_PORT="${E2E_MAILBOX_PORT:-8765}"

# Read one field of `tailscale status --json` without printing the status.
ts_field() {
  tailscale status --json | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d));
    process.stdin.on("end", () => {
      const j = JSON.parse(s);
      const v = (0, eval)("(j) => " + process.argv[1])(j);
      if (v === undefined || v === null || v === "") process.exit(3);
      process.stdout.write(String(v));
    });' "$1"
}

# Mask the tailnet's DNS suffix and this node's tailnet address, and export
# TS_SUFFIX / TS_SELF_IP for the caller.
ts_register() {
  TS_SUFFIX="$(ts_field 'j.MagicDNSSuffix')" || die "the tailnet has no MagicDNS suffix (is MagicDNS on?)"
  secret "$TS_SUFFIX"
  TS_SELF_IP="$(tailscale ip -4 | head -1)"
  secret "$TS_SELF_IP"
  export TS_SUFFIX TS_SELF_IP
}

# Wait until a peer answers `tailscale ping`, for up to $2 seconds, trying
# every E2E_TS_POLL_SECONDS (default 5).
#
# A pong relayed through DERP counts: the lane needs the peer reachable, not
# a direct path. By default `tailscale ping` stops only on a direct path, and
# with -c 1 it fails ("direct connection not established") when its one pong
# came through a relay. Two hosted runners whose NATs never let a direct path
# form would then wait out the whole bound on a peer answering every ping.
ts_wait_peer() {
  local host="$1" deadline=$(($(date +%s) + $2)) every="${E2E_TS_POLL_SECONDS:-5}" out
  until out="$(tailscale ping --until-direct=false -c 1 --timeout 5s "$host" 2>&1)"; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      ts_peer_state "$host"
      log "last ping: $(printf '%s\n' "$out" | tail -n 1 | without_addresses)"
      die "peer $host never answered tailscale ping"
    fi
    sleep "$every"
  done
  case "$out" in
    *"via DERP("*) log "peer $host answers on the tailnet (relayed through DERP)" ;;
    *"via peer-relay("*) log "peer $host answers on the tailnet (through a peer relay)" ;;
    *) log "peer $host answers on the tailnet (direct)" ;;
  esac
}

# How this node sees a peer, in one line without addresses: whether it is in
# the network map, online, on a direct path, and its DERP home region.
ts_peer_state() {
  local status
  status="$(tailscale status --json 2>/dev/null)" || {
    log "tailscale status failed"
    return 0
  }
  log "$(printf '%s' "$status" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d));
    process.stdin.on("end", () => {
      const j = JSON.parse(s);
      const host = process.argv[1];
      const label = (name) => String(name ?? "").split(".")[0].toLowerCase();
      const peers = Object.values(j.Peer ?? {});
      const p = peers.find(
        (p) => label(p.DNSName) === host.toLowerCase() || String(p.HostName ?? "").toLowerCase() === host.toLowerCase(),
      );
      const self = j.BackendState ? `; this node is ${j.BackendState}` : "";
      if (!p) {
        process.stdout.write(`peer ${host} is not in the local network map (${peers.length} peers listed${self})`);
        return;
      }
      const parts = [p.Online ? "online" : "offline", p.CurAddr ? "direct path" : "no direct path"];
      if (p.Relay) parts.push(`DERP home ${p.Relay}`);
      process.stdout.write(`peer ${host} is in the local network map: ${parts.join(", ")}${self}`);
    });' "$1" | without_addresses)"
}

# Redact, and drop any IP address (a peer's public endpoint is not the
# tailnet's, so the redactor alone would keep it).
without_addresses() {
  sed -E 's/[0-9]{1,3}(\.[0-9]{1,3}){3}(:[0-9]+)?/<addr>/g; s/\[?[0-9A-Fa-f]{1,4}(:[0-9A-Fa-f]{0,4}){2,7}\]?(:[0-9]+)?/<addr>/g' | redact
}

# Whether the output of a failed `tailscale cert` describes a bad moment at
# Tailscale's control plane or Let's Encrypt, which a later order can get past.
# tailscaled wraps every failure of an order in a 500, so the causes no new
# order fixes are named first: a rate limit (each order counts against it) and
# a tailnet without HTTPS certificates.
ts_cert_transient() {
  case "$1" in
    *rateLimited* | *"does not support getting TLS certs"* | *"access denied"*) return 1 ;;
    *"Internal Server Error"* | *"Bad Gateway"* | *"Service Unavailable"* | *"Gateway Timeout"* | *"status: invalid"* | *"timed out"* | *timeout*) return 0 ;;
  esac
  return 1
}

# Order this node's certificate from tailscaled into $1 (certificate) and $2
# (key) for the MagicDNS name $3, each attempt bounded by
# E2E_TS_CERT_TIMEOUT_SECONDS (default 120).
#
# The order goes through Tailscale's control plane and Let's Encrypt, and
# either can answer a server error or turn one order down on a bad moment
# (a 500 wrapping "403 ... authorizations for these identifiers not valid"),
# while the same order succeeds seconds later. Such a failure, or an attempt
# that hangs to its bound, is tried again after each wait in
# E2E_TS_CERT_RETRY_SECONDS, the waits the installer uses for the same
# order; any other failure names a cause no retry fixes and ends the lane at
# once. Every failed attempt's output is printed redacted.
ts_cert() {
  local cert="$1" key="$2" fqdn="$3" wait status attempt=0 detail
  local limit="${E2E_TS_CERT_TIMEOUT_SECONDS:-120}" out="$E2E_WORK/tailscale-cert.log"
  for wait in "" ${E2E_TS_CERT_RETRY_SECONDS-10 30}; do
    if [ -n "$wait" ]; then
      ts_cert_transient "$(cat "$out")" ||
        die "tailscale cert failed with an error a retry does not fix (${detail:-no output})"
      log "tailscale cert failed on attempt $attempt (${detail:-no output}); trying again in ${wait}s"
      sleep "$wait"
    fi
    attempt=$((attempt + 1))
    status=0
    timeout "$limit" sudo tailscale cert --cert-file "$cert" --key-file "$key" "$fqdn" >"$out" 2>&1 || status=$?
    if [ "$status" = 0 ]; then
      redact <"$out"
      [ "$attempt" = 1 ] || log "tailscale cert succeeded on attempt $attempt"
      return 0
    fi
    [ "$status" != 124 ] || printf 'tailscale cert timed out after %ss\n' "$limit" >>"$out"
    redact <"$out" | tail -n 20
    detail="$(redact <"$out" | tail -n 1)"
  done
  die "tailscale cert failed $attempt times (${detail:-no output})"
}

# After a native gateway install whose output is in $1: when the installer gave
# up on the Tailscale certificate because the service kept refusing the order,
# run the recovery it prints for that, `omnesis tls provision`, after each wait
# in E2E_TS_PROVISION_WAIT_SECONDS. Returns 0 once a run succeeded, and 1 when
# there is nothing to recover: the installer got its certificate, or never
# reported a failed order, which the caller's own checks judge.
#
# The installer's three orders end within about 90 seconds, and the service can
# answer inconsistently for longer. The defaults spread three more runs over
# seven minutes of waiting. With each run bounded by
# E2E_TS_PROVISION_TIMEOUT_SECONDS (default 180) the whole recovery ends within
# 16 minutes, inside the collector's 30-minute wait for its pairing code and
# the step's limit. Three is also few: every certificate issued counts against
# Let's Encrypt's weekly limit for the tailnet's domain.
#
# An error no retry fixes ends the lane, and so does an installer that gave up
# on a transient one without trying again itself.
ts_recover_cert() {
  local reason wait status attempt=0 detail
  local limit="${E2E_TS_PROVISION_TIMEOUT_SECONDS:-180}" out="$E2E_WORK/tls-provision.log"
  reason="$(sed -n 's/.*tailscale cert failed: \(.*\)\. Continuing with the self-signed cert\..*/\1/p' "$1" | tail -n 1)"
  [ -n "$reason" ] || return 1
  detail="$(printf '%s\n' "$reason" | redact)"
  ts_cert_transient "$reason" ||
    die "the installer got no Tailscale certificate, for a reason a retry does not fix ($detail)"
  grep -q 'tailscale cert failed: .*trying again in' "$1" ||
    die "the installer gave up on a transient certificate failure without trying again ($detail)"
  for wait in ${E2E_TS_PROVISION_WAIT_SECONDS-60 120 240}; do
    attempt=$((attempt + 1))
    log "no Tailscale certificate yet ($detail); running omnesis tls provision in ${wait}s (attempt $attempt)"
    sleep "$wait"
    status=0
    timeout "$limit" "$OMNESIS" tls provision </dev/null >"$out" 2>&1 || status=$?
    [ "$status" != 124 ] || printf 'omnesis tls provision timed out after %ss\n' "$limit" >>"$out"
    redact <"$out"
    if [ "$status" = 0 ]; then
      log "omnesis tls provision succeeded on attempt $attempt, after the installer's own orders were refused"
      return 0
    fi
    # The line tailscaled answered with, without the advice printed after it.
    detail="$(redact <"$out" | grep -E 'Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout|timed out|denied|acme:error' | tail -n 1)" || detail=""
    ts_cert_transient "$(cat "$out")" ||
      die "omnesis tls provision failed with an error a retry does not fix (${detail:-see its output above})"
  done
  die "the gateway got no Tailscale certificate: the installer's orders were refused, then omnesis tls provision failed $attempt times (${detail:-see its output above})"
}

# The address and certificate fingerprint another machine joins this gateway
# with, as the installed CLI states them: JOIN_URL from the line
# `omnesis devices pair --kind collector` prints, FINGERPRINT from the
# certificate the gateway reports serving. For a gateway whose certificate
# arrived after its installer printed the join line. The pairing code in that
# output is never shown or used, and expires on its own.
ts_cli_join_line() {
  local status="$E2E_WORK/tls-status.json"
  "$OMNESIS" tls status --json >"$status" || die "omnesis tls status failed after the certificate was provisioned"
  [ "$(json_get "$status" 'j.ownership')" = tailscale ] ||
    die "the gateway does not report serving a Tailscale certificate"
  FINGERPRINT="sha256:$(json_get "$status" 'j.served.fingerprintSha256')" ||
    die "the gateway reports no certificate fingerprint"
  JOIN_URL="$(NO_COLOR=1 "$OMNESIS" devices pair --kind collector 2>/dev/null |
    sed -n 's/^ *omnesis pair .*--gateway-url \([^ ]*\).*/\1/p')" ||
    die "omnesis devices pair failed after the certificate was provisioned"
}

# Make sure a MagicDNS name resolves through the system resolver, which is
# what the installer, curl and the CLI use. Returns non-zero when it does not.
resolves() {
  node -e 'require("node:dns").lookup(process.argv[1], (err) => process.exit(err ? 1 : 0))' "$1"
}

ts_wait_resolves() {
  local fqdn="$1" deadline=$(($(date +%s) + $2))
  until resolves "$fqdn"; do
    [ "$(date +%s)" -lt "$deadline" ] || die "$fqdn does not resolve through the system resolver"
    sleep 3
  done
}

# The Mac's name resolution, after the Tailscale action has run.
#
# On macOS the action points the Ethernet service's DNS at MagicDNS
# (100.100.100.100) whenever the tailnet has MagicDNS on. The standalone
# tailscaled then forwards every non-tailnet name to the nameservers it read
# from /etc/resolv.conf, and it reads that file again on every change to its
# network map: any node joining or leaving the tailnet, including the other
# lane's. By then the file lists only 100.100.100.100, which tailscaled skips,
# so it is left with no upstream and answers SERVFAIL for every public name.
# npm, git and the runner's own connection to GitHub all lose DNS mid-job.
#
# So the collector joins with --accept-dns=false (the workflow passes it),
# gets back the Ethernet settings the workflow saved before the action ran
# (none saved, or none set, means the DHCP ones), and reaches the one tailnet
# name it needs, the gateway's, through a pinned /etc/hosts entry
# (ts_pin_host).
ts_restore_system_dns() {
  [ "$(uname -s)" = Darwin ] || return 0
  local servers domains
  servers="$(saved_dns_values "$E2E_WORK/dns-servers" '^[0-9A-Fa-f:.]+$')"
  domains="$(saved_dns_values "$E2E_WORK/dns-search-domains" '^[A-Za-z0-9.-]+$')"
  # shellcheck disable=SC2086 # one argument per saved value
  sudo networksetup -setdnsservers Ethernet ${servers:-Empty}
  # shellcheck disable=SC2086
  sudo networksetup -setsearchdomains Ethernet ${domains:-Empty}
  flush_dns_cache
}

# The lines of a saved `networksetup -get…` listing that match $2, space
# separated. The "There aren't any … set" line matches neither pattern.
saved_dns_values() {
  grep -E "$2" "$1" 2>/dev/null | tr '\n' ' ' || true
}

flush_dns_cache() {
  [ "$(uname -s)" = Darwin ] || return 0
  sudo dscacheutil -flushcache
  sudo killall -HUP mDNSResponder 2>/dev/null || true
}

# Pin a peer's tailnet address under a name in /etc/hosts. The address is
# masked before anything could print it.
ts_pin_host() {
  local node="$1" name="$2" ip
  ip="$(tailscale ip -4 "$node" 2>/dev/null | head -1)" || true
  [ -n "$ip" ] || die "peer $node has no tailnet address"
  secret "$ip"
  printf '%s %s\n' "$ip" "$name" | sudo tee -a /etc/hosts >/dev/null
  flush_dns_cache
}

# Fail fast when this machine can no longer resolve or reach the public
# hosts the lane depends on, instead of letting npm retry for minutes or the
# runner lose its connection to GitHub. Each host gets about a minute.
ts_check_internet() {
  local host tries
  for host in registry.npmjs.org github.com; do
    tries=0
    until resolves "$host" && curl -sS -o /dev/null --max-time 10 "https://$host/" 2>/dev/null; do
      tries=$((tries + 1))
      if [ "$tries" -ge 6 ]; then
        if grep -q '^nameserver 100\.100\.100\.100' /etc/resolv.conf 2>/dev/null; then
          die "cannot resolve or reach $host after joining the tailnet: the system resolver is MagicDNS (100.100.100.100)"
        fi
        die "cannot resolve or reach $host after joining the tailnet"
      fi
      sleep 5
    done
  done
  log "public DNS and HTTPS still work"
}
