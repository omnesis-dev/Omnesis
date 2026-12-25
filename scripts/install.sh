#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# Omnesis installer.
#
#   curl -fsSL https://omnesis.dev/install.sh | sh
#
# A fresh interactive run without arguments asks which installation method
# to use. Pass a flag to skip that menu. Automation still defaults to source.
#
# What a source install does, in order:
#   1. Detect OS/arch (macOS + Linux; everything else gets an honest refusal).
#   2. Ensure Node >=24.22.1 <25 or >=26.12.1.
#      Uses Homebrew on macOS, NodeSource via apt/dnf on Linux, or the
#      distro's own Node 24 LTS package via pacman on Arch Linux.
#   3. Install the `omnesis` CLI from the newest stable source tag. `--method
#      package` installs the published npm package instead, and `--method auto`
#      prefers the package when the registry serves it.
#   4. Provision TLS: if Tailscale is up, offer a trusted certificate for this
#      machine's MagicDNS name (Yes by default; without a terminal it is
#      issued unless --no-tls), mint it via `tailscale cert` and point the
#      gateway at it; `--mkcert` opts into a local CA instead; otherwise the
#      gateway's self-signed cert stands, and the closing banner says loudly
#      what that means. Under --docker the host issues the certificate into
#      the config directory the containers mount and registers a host job
#      (launchd agent or systemd timer) that renews it.
#   5. Initialize the OS keyring root key when a durable keyring is already
#      available. When it is not, ask whether to continue without encryption
#      at rest, arm the passphrase backend now, or stop.
#   6. Register + start gateway and collector as user services
#      (`omnesis service install` → launchd / systemd user units). On Linux
#      with systemd, `--hardened` instead prints the one root command that
#      installs the gateway as a dedicated account with its own state, running
#      from a copy of Omnesis only root can change; the installer never runs it.
#   7. Migrate initial credential/token files into wrapped secret files when
#      keyring init succeeded.
#   8. Download the embedding model with progress (`omnesis model install`).
#   9. On an interactive gateway install where a Codex command is already on
#      PATH, offer to sign Omnesis into Codex and assign Luna to the agent.
#      When the agent is still unassigned and a Claude Code command is on
#      PATH, offer to assign Claude Code (Haiku) instead, running the
#      operator's own `claude auth login` if it is signed out; Omnesis never
#      handles Claude credentials.
#  10. Print the next step (add a source), then the optional follow-ons a
#      gateway host can offer: a phone, a browser, another machine. On a
#      terminal the portal address carries a one-time login code.
#
# Roles, one per invocation. With no role flag this is the gateway machine and
# every step above runs. `--client-only` installs the CLI alone. `--collector`
# installs the CLI, then pairs this machine with a gateway running elsewhere
# and registers the collector service against it. `--openclaw` and `--hermes`
# install the CLI, then connect an agent harness already installed here to a
# gateway running elsewhere. `--docker` runs the daemons as containers rather
# than as user services and takes the role flags that still mean something
# there: `--docker --collector --gateway-url … --code …` makes a container
# collector for a gateway elsewhere. The harness roles stay native — a plugin
# runs inside the harness process, so there is no container for it.
#
# Re-running on a machine this installer already set up, for the role it
# already has, updates that install in place: the installer makes the recorded
# checkout fetchable and runs the machine's own `omnesis update` (to the newest
# stable release, or --version / --edge), which rebuilds, restarts the services
# and rolls back on failure. Certificate, keyring, embedding model and pairing
# stay as they are; the update refreshes service definitions as `omnesis
# update` always does. A plain re-run updates any machine with a gateway or
# collector service, so turning a collector machine into a gateway takes
# --reconfigure. `--reconfigure`, --collector or --client-only on a machine
# with another role, a first install that never registered its services,
# --commit, --method package|auto, or a flag that sets one of the kept choices
# (--code, --gateway-url, --trust-fingerprint, --mkcert, --embedder, --port,
# --keyring-passphrase-file, --hardened) runs the full install instead. Flags
# that only skip a setup step (--no-tls, --no-service, --no-keyring,
# --no-model) have nothing to skip on an update. The harness roles already
# refresh an existing connection.
#
# A harness role on a machine that already runs Omnesis — a checkout this
# installer recorded, or a gateway or collector service registered for this
# account — installs nothing: it runs `omnesis connect` with the CLI that is
# already there, and leaves its checkout, launcher, services and keyring as
# they are. When that CLI predates the connect this installer runs, the run
# offers the machine's own `omnesis update` first (which restarts its services
# and rolls back on failure), or stops and says to run it.
#
# The two required choices (which embedding model, and what to do about a
# keyring it cannot use) are read from /dev/tty, because under `curl | sh`
# stdin is the script itself. An ordinary gateway may optionally offer Codex
# or Claude Code agent setup, and a self-signed or mkcert gateway may ask which
# certificate-covered address another machine should use. With no terminal,
# optional setup is skipped and the address keeps its safe default; pass flags
# for either required choice instead of accepting a silent default.
#
# Flags (env-var equivalents in parens):
#   --source                       same as --method source
#   --recommend                    print local options without making changes
#   --method npm|brew|apt          install on a fresh host and run setup as this
#                                  user. brew adds the official tap, apt adds
#                                  the signed repository and updates indexes
#   --method auto|package|source   (OMNESIS_INSTALL_METHOD, default source;
#                                  auto prefers the package when the registry
#                                  serves it and falls back to source)
#   --channel stable|beta          (package installs) npm dist-tag to track
#   --registry <url>               (package installs) npm registry to install from
#   --version <x.y.z>              install an exact release (package, source tag,
#                                  or Docker image)
#   --commit <40-hex-sha>          install an exact pushed source commit
#                                  (source only; intentionally advanced)
#   --edge                         install the current main branch instead
#                                  (source only)
#   --prepare-source               stage a fresh checkout for update --method source
#                                  without changing the current launcher or services
#   --replace-source-wrapper       after a healthy package install, replace a
#                                  verified installer-owned source launcher at
#                                  ~/.local/bin/omnesis without prompting
#   --source-dir <dir>             (OMNESIS_SOURCE_DIR, default ~/omnesis)
#   --port <port>                  gateway port (default 7600)
#   --mkcert                       use mkcert for TLS instead of Tailscale
#   --client-only                  install the CLI without local gateway services,
#                                 TLS provisioning, or an embedding model
#   --collector                    make this machine a collector for a gateway
#                                  running elsewhere: install the CLI, pair with
#                                  that gateway, and register the collector
#                                  service. One role per invocation.
#   --openclaw                     connect the OpenClaw installed on this machine
#   --hermes                       connect the Hermes installed on this machine.
#                                  Either one: install the CLI, then run
#                                  `omnesis connect`, which pairs an agent device
#                                  with the gateway and installs the plugin and
#                                  skill, then restarts the harness (asking
#                                  first on a terminal) and reports whether its
#                                  Omnesis skill is ready. The harness itself is
#                                  never installed here; a machine without one
#                                  is refused. Neither role touches the keyring:
#                                  the harness keeps its credentials in its own
#                                  home.
#   --gateway-url <url>            (role flags above) the gateway to pair with.
#                                  Omitted, the LAN is browsed for one and the
#                                  hit is confirmed before anything is paired.
#   --trust-fingerprint sha256:…   (role flags above) verify the gateway's
#                                  certificate against this fingerprint instead
#                                  of trusting whatever answers
#   --code <code>                  (role flags above) the pairing code, for
#                                  automation. Omitted, it is asked for on the
#                                  terminal, so a single-use code stays out of
#                                  shell history.
#   --access-client-id <id>        (--collector) the Cloudflare Access service
#                                  token's client id, for a gateway behind
#                                  Cloudflare Access. Needs --gateway-url and
#                                  --access-client-secret-file.
#   --access-client-secret-file <file>
#                                  (--collector) a file holding that token's
#                                  client secret. It is saved like the device
#                                  token, bound to --gateway-url, and sent on
#                                  every request and WebSocket upgrade to it.
#   --code-file <path>             (--collector) read the pairing code from a
#                                  file only its owner can read, so it is on no
#                                  command line (OMNESIS_PAIRING_CODE_FILE)
#   --docker                       run the gateway and collector as containers on
#                                  this machine instead of as user services. The
#                                  daemons come from published, version-tagged
#                                  images and `omnesis` becomes a wrapper that
#                                  runs the CLI inside one of them. `--version`
#                                  pins an exact released image. `--edge` is
#                                  refused because the installer resolves images
#                                  cut at releases, not branch images.
#   --combined                     (--docker) gateway and collector in one container
#   --gateway-only                 run only the gateway (native or Docker)
#   --docker-network host|bridge   (--docker) host enables Linux LAN discovery
#   --build                        (--docker) build the images from the checkout
#                                  this script came from instead of pulling the
#                                  published ones
#   --tls-cert <path>              (--docker) serve this certificate from the
#                                  gateway container instead of a self-signed
#                                  one; needs --tls-key. Both files must live
#                                  inside the config directory, the one path the
#                                  containers see. The collector dials the
#                                  gateway by the certificate's DNS name.
#   --tls-key <path>               (--docker) the private key of --tls-cert
#   --tls-ca <path>                (--docker) the CA that issued --tls-cert when
#                                  it is a private one (mkcert's rootCA.pem):
#                                  the containers trust it when they dial the
#                                  gateway. Also inside the config directory.
#   --no-service                   skip service registration
#   --no-modify-path               print the line that puts the omnesis command
#                                  on PATH instead of adding it to your shell
#                                  profile
#   --hardened                     (Linux with systemd) run the gateway as a
#                                  dedicated system account instead of yours: a
#                                  fresh gateway with its own state under
#                                  /var/lib/omnesis-gateway, running from a copy
#                                  of Omnesis only root can change. The one root
#                                  command that installs it is printed, never
#                                  run. Refused while a gateway service of yours
#                                  is registered.
#   --no-hardened                  keep the gateway under your account without
#                                  being asked (the default)
#   --embedder <id>                (OMNESIS_EMBEDDER_ID) embedding model to
#                                  install; skips the question
#   --no-model                     skip the embedding-model download
#   --no-tls                       skip TLS provisioning: no Tailscale
#                                  certificate is offered or issued, and the
#                                  gateway serves its self-signed one (under
#                                  --docker too). A certificate an earlier run
#                                  set up is left as it is.
#   --no-keyring                   skip opportunistic keyring init/migrate
#   --keyring-passphrase-file <p>  arm encryption at rest from this passphrase
#                                  file (absolute path) when no OS keyring is
#                                  usable; skips the question
#   --reconfigure                  on a machine this installer already set up,
#                                  run the full install again (certificate,
#                                  keyring, model, pairing, services) instead of
#                                  updating the existing install in place
#   --dry-run                      (OMNESIS_DRY_RUN=1) validate this invocation,
#                                  print the read-only install plan, and exit
#                                  before installing or changing anything
#   --no-prompt                    (OMNESIS_NO_PROMPT=1) never ask on /dev/tty;
#                                  optional choices take their safe default and
#                                  required choices fail with the flag they need
#
# Security posture: runs as your user, except APT installation, optional Linux
# prerequisites and Tailscale operator setup that need sudo/doas. `--hardened`
# prints the root command it needs and runs none. Read the script before
# piping it to sh.
#
# Everything is wrapped in main() invoked on the last line, so a truncated
# download executes nothing.

set -eu

# Overridable for forks and local testing.
REPO_URL="${OMNESIS_REPO_URL:-https://github.com/omnesis-dev/Omnesis}"
CLI_PKG="omnesis"
ORIGINAL_PATH="${PATH:-}"
# Long downloads get one shared stall budget. Short probes (gateway health and
# registry discovery) keep their smaller, purpose-specific deadlines.
NETWORK_TIMEOUT_SECONDS="${OMNESIS_NETWORK_TIMEOUT_SECONDS:-300}"
DRY_RUN="${OMNESIS_DRY_RUN:-0}"
NO_PROMPT="${OMNESIS_NO_PROMPT:-0}"
# Fallback when the CLI's bundled catalog cannot be read (an older CLI on an
# upgrade). The catalog, not this line, is what the question offers.
EMBEDDER_ID="nomic-embed-text-v1.5.Q8_0"
CODEX_AGENT_MODEL="gpt-5.6-luna"
CLAUDE_CODE_AGENT_MODEL="haiku"

# Default stays `source`: a checkout works from the first tagged release on,
# with no dependency on a registry having the version. `--method auto` is the
# opt-in that prefers the package when one is actually published.
METHOD="${OMNESIS_INSTALL_METHOD:-source}"
CHANNEL="${OMNESIS_INSTALL_CHANNEL:-stable}"
REGISTRY="${OMNESIS_INSTALL_REGISTRY:-}"
PIN_VERSION=""
PIN_COMMIT=""
EDGE="${OMNESIS_INSTALL_EDGE:-0}"
PREPARE_SOURCE=0
REPLACE_SOURCE_WRAPPER=0
# Whether this run moved an existing source checkout to a build its running
# services are not on yet.
SOURCE_MOVED=0
SOURCE_DIR="${OMNESIS_SOURCE_DIR:-$HOME/omnesis}"
# Whether this run named its checkout (--source-dir or OMNESIS_SOURCE_DIR).
# When it did not, an install an earlier run recorded is used instead.
SOURCE_DIR_EXPLICIT=0
[ -z "${OMNESIS_SOURCE_DIR:-}" ] || SOURCE_DIR_EXPLICIT=1
# A re-run on this machine's existing source install updates it in place;
# --reconfigure runs the full installer on it instead.
UPDATE_EXISTING=0
RECONFIGURE_FLAG=0
GATEWAY_PORT="7600"
GATEWAY_PORT_EXPLICIT=0
# How long to wait for the freshly registered gateway to answer /health. A
# first boot builds indexes, so a slow machine may need longer than the default.
GATEWAY_WAIT_SECONDS="${OMNESIS_GATEWAY_WAIT_SECONDS:-60}"
# How long a gateway that is up but not yet answering may keep starting. A
# first boot applies every database migration, which on a small or busy
# machine outlasts the wait above; 0 turns the extra wait off.
GATEWAY_STARTUP_MAX_SECONDS="${OMNESIS_GATEWAY_STARTUP_MAX_SECONDS:-600}"
GATEWAY_STARTUP_POLL_SECONDS="${OMNESIS_GATEWAY_STARTUP_POLL_SECONDS:-15}"
WANT_SERVICE=1
# Add the launcher's directory to the shell profile when it is not on PATH.
MODIFY_PATH=1
WANT_HARDENED=0
HARDENED_FLAG=0
NO_HARDENED_FLAG=0
ACCOUNT_CHOICE_DEFERRED=0
WANT_MODEL=1
WANT_TLS=1
WANT_KEYRING=1
CLIENT_ONLY=0
# Whether --client-only was typed, as opposed to implied by a role that already
# installs the CLI that way: only the typed flag contradicts such a role.
CLIENT_ONLY_FLAG=0
# The collector role: a client install, plus pairing and the collector service.
COLLECTOR=0
# The harness roles: a client install, plus `omnesis connect <harness>`. Empty,
# or the harness name, which is also what `connect` is invoked with.
HARNESS=""
# The harness home `connect` resolves, and what it already holds there: an
# integration, which makes this run a refresh rather than a fresh pairing, or a
# marker from a connect that did not finish, which makes it a resume.
HARNESS_HOME=""
HARNESS_REFRESH=0
HARNESS_RESUME=0
# Set when a harness role runs on a machine that already runs Omnesis: what was
# found there, the checkout this installer recorded (empty for an install it
# did not record), and that the role connects with the CLI already there.
HARNESS_EXISTING=0
HARNESS_EXISTING_WHAT=""
HARNESS_EXISTING_ROOT=""
PAIR_GATEWAY_URL=""
PAIR_GATEWAY_URL_FLAG=0
PAIR_FINGERPRINT=""
PAIR_FINGERPRINT_FLAG=0
PAIR_CODE=""
PAIR_CODE_FLAG=0
# A Cloudflare Access service token for a gateway behind Cloudflare Access.
ACCESS_CLIENT_ID=""
ACCESS_CLIENT_SECRET_FILE=""
# A file holding the pairing code, and the private copy `omnesis pair` reads it
# from, so the code reaches no command line.
PAIR_CODE_FILE="${OMNESIS_PAIRING_CODE_FILE:-}"
PAIR_CODE_FILE_FLAG=0
PAIR_CODE_TMP=""
# How long to wait for the freshly registered collector to be accepted by the
# gateway. It builds nothing, so this is a network wait, not a boot wait.
COLLECTOR_WAIT_SECONDS="${OMNESIS_COLLECTOR_WAIT_SECONDS:-240}"
# How long to listen for an mDNS advertisement when no --gateway-url was given.
DISCOVER_MS="${OMNESIS_DISCOVER_MS:-4000}"
COLLECTOR_DEVICE_NAME=""
COLLECTOR_ONLINE=0
# Set when this machine has no supervisor to register the collector with, as
# opposed to a run that was told not to register one.
COLLECTOR_SERVICE_REFUSED=0
USE_MKCERT=0
MKCERT_EXPLICIT=0
NO_TLS_FLAG=0
LOG_LEVEL="${OMNESIS_LOG_LEVEL:-info}"
# The Docker role: containers instead of user services.
DOCKER=0
DOCKER_BUILD_FLAG=0
DOCKER_COMBINED=0
DOCKER_GATEWAY_ONLY=0
SETUP_INSTALLED=0
RESUME_PAIRED=0
DOCKER_NETWORK=bridge
DOCKER_NETWORK_FLAG=0
DOCKER_DAEMON_UID=""
DOCKER_DAEMON_GID=""
# A certificate the gateway container serves instead of minting its own, with
# its key and, for a private CA, the CA the containers verify it against.
TLS_CERT_PATH=""
# The store listing of the browser extension; the portal's Sources card and
# pairing dialog link the same address (packages/gateway/portal/js/lib/extension-links.js).
CHROME_WEB_STORE_URL="https://chromewebstore.google.com/detail/omnesis-browser-capture/akojepkcdbncipjdonhnnfmjacknplmn"
TLS_KEY_PATH=""
TLS_CA_PATH=""
TLS_FILES_FLAG=0
# What the certificate carries, once inspected: the name the collector dials
# the gateway by, every DNS name it covers (the gateway container answers to
# all of them on the compose network), and its fingerprint.
TLS_PRIMARY_NAME=""
TLS_ALIAS_NAMES=""
TLS_FINGERPRINT=""
# Without one, the host names the gateway's own certificate is to cover, and
# the one the banner's join line prints.
DOCKER_EXTRA_NAMES=""
DOCKER_JOIN_HOST=""
DOCKER_DEVICE_NAME=""
# A checkout to build the images from, when this script came from one. Only a
# fallback: the images are published per release and are normally pulled.
DOCKER_BUILD_CONTEXT="${OMNESIS_DOCKER_BUILD_CONTEXT:-}"
# Overridable for forks and local testing, like REPO_URL above.
IMAGE_REPO="${OMNESIS_IMAGE_REPO:-ghcr.io/omnesis-dev}"
IMAGE_TAG=""
COMPOSE_FILE=""
DOCKER_SOCKET=""
DOCKER_SOCKET_MOUNT=""
DOCKER_SOCKET_GID=""
RECOVERY_CODE_SHOWN=0
# Which container the CLI wrapper runs in — the gateway on a full stack, the
# collector on a host that only collects.
DOCKER_CLI_SERVICE="gateway"
# The compose project every command in this install acts on. Compose commands
# name a project, not a file, so two installs sharing one name would tear each
# other's containers down; the name therefore derives from the config
# directory the install lives in.
COMPOSE_PROJECT=""
# `fixed` publishes the OAuth callback ports on the host ports the providers
# are registered against, which is the only way a redirect can come back.
# `ephemeral` publishes them on ports the kernel picks, for a host that will
# never complete an OAuth flow and only needs the containers to start.
OAUTH_HOST_PORTS="${OMNESIS_OAUTH_HOST_PORTS:-fixed}"
# Flags that only matter as "was this typed", to separate a contradiction on
# the command line from an environment variable that happens to be exported.
METHOD_FLAG=0
SOURCE_DIR_FLAG=0
NO_SERVICE_FLAG=0
CONFIG_DIR="${OMNESIS_CONFIG_DIR:-$HOME/.config/omnesis}"
CONFIG_DIR_EXPLICIT=0
[ -z "${OMNESIS_CONFIG_DIR:-}" ] || CONFIG_DIR_EXPLICIT=1
# The launcher a native install writes, and the command the operator types to
# run it. Both are ~/.local/bin/omnesis, except for a native collector beside
# a Docker install (plan_beside_docker), which keeps that name for the Docker
# install's launcher and gets one of its own.
NATIVE_LAUNCHER="$HOME/.local/bin/omnesis"
NATIVE_CMD="omnesis"
BESIDE_DOCKER=0
BESIDE_DOCKER_DIR=""
BESIDE_DOCKER_GATEWAY=0
# The second line of every launcher docker_render_wrapper writes.
DOCKER_LAUNCHER_MARKER="# Omnesis in Docker — written by install.sh --docker."
# The command a native collector beside a Docker install answers to.
BESIDE_SHIM="$HOME/.local/bin/omnesis-collector"
BESIDE_SHIM_MARKER="# Omnesis native collector beside a Docker install — written by install.sh."
KEYRING_READY=0
# Whether this host's live-storage keys exist for the process it runs; a
# collector-only install mints its own, since no gateway boots beside it.
STORAGE_KEYS_READY=0
# When set, a machine with no usable OS keyring arms the passphrase backend
# from this file so encryption at rest still works.
KEYRING_PASSPHRASE_FILE="${OMNESIS_KEYRING_PASSPHRASE_FILE:-}"
# Whether --keyring-passphrase-file was typed, as opposed to an id the
# environment happens to carry: only the flag contradicts --client-only.
KEYRING_PASSPHRASE_FLAG=0
KEYRING_BACKEND=""
KEYRING_CRED_FILE=""
# Embedding model: chosen from the CLI's bundled catalog, or named up front.
# EMBEDDER_FLAG separates "--embedder was typed" from "the environment happens
# to carry an id", so an exported id loses quietly to --no-model instead of
# turning a valid command line into an error.
EMBEDDER_EXPLICIT=0
EMBEDDER_FLAG=0
if [ -n "${OMNESIS_EMBEDDER_ID:-}" ]; then
  EMBEDDER_ID="$OMNESIS_EMBEDDER_ID"
  EMBEDDER_EXPLICIT=1
fi
EMBEDDER_CHOSEN=0
# Set when this machine already serves embeddings from something the catalog
# does not contain, so nothing is downloaded and nothing is reassigned.
EMBEDDER_KEPT=0
EXISTING_CLI=""
# Set when ~/.local/bin is missing from PATH, so the banner can repeat the fix.
PATH_HINT_DIR=""
# Set once the gateway answers /health, so the banner only claims what is true.
GATEWAY_HEALTHY=0
# A name for the gateway that resolves from OTHER machines and is covered by
# the certificate this run provisioned. Separate from PORTAL_HOST, which names
# the gateway for a browser on this machine and is better off as localhost
# whenever the certificate allows it.
BANNER_HOST=""
# A freshly minted mkcert certificate is eligible for the same address picker
# as the gateway's self-signed certificate. These carry its cert, default, and
# any selection from an earlier mkcert run into the post-start chooser.
MKCERT_ADDRESS_CERT=""
MKCERT_ADDRESS_DEFAULT=""
MKCERT_ADDRESS_PREVIOUS=""
# Why this gateway has no trusted certificate, for the closing warning: absent
# (no Tailscale here), declined, disabled (the tailnet's HTTPS certificates are
# off), failed, nomagicdns, or skipped (--no-tls). Empty when it has one.
TLS_TRUST_REASON=""
# A Docker gateway's Tailscale certificate is renewed by a job on this host.
TS_RENEW_WANTED=0
TS_RENEW_KIND=""
PORTAL_LOGIN_URL=""
PORTAL_LOGIN_MINUTES=10

# Colour only on a terminal that wants it: a log, a pipe or an agent reading
# the output gets plain text.
if [ -t 1 ] && [ -t 2 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
  C_RESET="$(printf '\033[0m')"; C_BOLD="$(printf '\033[1m')"
  C_GREEN="$(printf '\033[0;32m')"; C_YELLOW="$(printf '\033[0;33m')"; C_RED="$(printf '\033[0;31m')"
  C_BOLD_YELLOW="$(printf '\033[1;33m')"; C_BOLD_RED="$(printf '\033[1;31m')"
else
  C_RESET=""; C_BOLD=""; C_GREEN=""; C_YELLOW=""; C_RED=""; C_BOLD_YELLOW=""; C_BOLD_RED=""
fi

info()  { printf ''"$C_GREEN"'[omnesis]'"$C_RESET"' %s\n' "$*"; }
warn()  { printf ''"$C_BOLD_YELLOW"'[omnesis]'"$C_RESET"' %s\n' "$*" >&2; }
fail()  { printf ''"$C_RED"'[omnesis]'"$C_RESET"' %s\n' "$*" >&2; exit 1; }

stage() {
  echo ""
  printf ''"$C_BOLD"'%s'"$C_RESET"'\n' "$1"
}

show_install_plan() {
  if [ "$DOCKER" = 1 ]; then
    if [ "$COLLECTOR" = 1 ]; then PLAN_ROLE="Docker collector"
    elif [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then PLAN_ROLE="Docker gateway"
    elif [ "$DOCKER_COMBINED" = 1 ]; then PLAN_ROLE="Docker gateway and collector in one container"
    else PLAN_ROLE="Docker gateway and collector"; fi
    if [ -n "$PIN_VERSION" ]; then PLAN_RELEASE="release $PIN_VERSION"
    else PLAN_RELEASE="newest complete stable image release (resolved during install)"; fi
    if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
      docker_build_tag
      PLAN_DELIVERY="containers built from $DOCKER_BUILD_CONTEXT (version $BUILD_VERSION, image tag $IMAGE_TAG)"
    else
      PLAN_DELIVERY="published containers; $PLAN_RELEASE"
    fi
    PLAN_TARGET="$CONFIG_DIR"
  else
    if [ "$UPDATE_EXISTING" = 1 ]; then PLAN_ROLE="update of this machine's existing install"
    elif [ "$HARNESS_EXISTING" = 1 ]; then
      PLAN_ROLE="$(harness_label "$HARNESS") integration for another gateway, using this machine's existing Omnesis"
    elif [ "$COLLECTOR" = 1 ]; then PLAN_ROLE="collector for another gateway"
    elif [ -n "$HARNESS" ]; then PLAN_ROLE="$(harness_label "$HARNESS") integration for another gateway"
    elif [ "$CLIENT_ONLY" = 1 ]; then PLAN_ROLE="CLI only"
    elif [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then PLAN_ROLE="gateway only"
    elif [ "$WANT_HARDENED" = 1 ]; then PLAN_ROLE="dedicated-account gateway"
    elif [ "$ACCOUNT_CHOICE_DEFERRED" = 1 ]; then
      PLAN_ROLE="gateway and collector; account choice deferred to the real install"
    else PLAN_ROLE="gateway and collector"; fi
    case "$METHOD" in
      auto) PLAN_DELIVERY="auto: package when the registry serves it, otherwise source" ;;
      package)
        if [ -n "$PIN_VERSION" ]; then PLAN_DELIVERY="npm package; version $PIN_VERSION"
        else PLAN_DELIVERY="npm package; channel $(dist_tag)"; fi
        ;;
      source)
        if [ -n "$PIN_COMMIT" ]; then PLAN_RELEASE="commit $(printf '%.12s' "$PIN_COMMIT")"
        elif [ "$EDGE" = 1 ]; then PLAN_RELEASE="current main branch"
        elif [ -n "$PIN_VERSION" ]; then PLAN_RELEASE="release v$PIN_VERSION"
        else PLAN_RELEASE="newest stable source release (resolved during install)"; fi
        PLAN_DELIVERY="source; $PLAN_RELEASE"
        ;;
    esac
    if [ "$METHOD" = package ]; then PLAN_TARGET="user-writable npm prefix (resolved during install)"
    elif [ "$METHOD" = auto ]; then PLAN_TARGET="npm prefix or $SOURCE_DIR (resolved during install)"
    else PLAN_TARGET="$SOURCE_DIR"; fi
    if [ "$HARNESS_EXISTING" = 1 ]; then
      PLAN_DELIVERY="none; the CLI already installed here ($HARNESS_EXISTING_WHAT)"
      PLAN_TARGET="$OMNESIS_BIN"
    fi
    if [ "$BESIDE_DOCKER" = 1 ] && [ "$BESIDE_DOCKER_GATEWAY" = 1 ]; then
      # The gateway is right here, in the Docker install, not another machine.
      PLAN_ROLE="collector for this machine's Docker gateway, installed beside it (Docker install: $BESIDE_DOCKER_DIR; command: $NATIVE_CMD, config: $CONFIG_DIR)"
    elif [ "$BESIDE_DOCKER" = 1 ]; then
      PLAN_ROLE="$PLAN_ROLE, installed beside this machine's Docker collector (Docker install: $BESIDE_DOCKER_DIR; command: $NATIVE_CMD, config: $CONFIG_DIR)"
    fi
  fi

  if [ "$SETUP_INSTALLED" = 1 ]; then
    PLAN_DELIVERY="installed CLI (no download or rebuild)"
    PLAN_TARGET="$OMNESIS_BIN"
  fi
  stage "Install plan"
  printf '  Platform:  %s/%s\n' "$PLATFORM" "$ARCH"
  printf '  Role:      %s\n' "$PLAN_ROLE"
  printf '  Delivery:  %s\n' "$PLAN_DELIVERY"
  printf '  Target:    %s\n' "$PLAN_TARGET"
  if [ "$CLIENT_ONLY" != 1 ] && [ "$DOCKER" != 1 ] && [ "$UPDATE_EXISTING" = 0 ]; then
    printf '  Gateway:   https://localhost:%s\n' "$GATEWAY_PORT"
  fi
  if [ "$NO_PROMPT" = 1 ]; then printf '  Prompts:   disabled\n'; fi
  if [ "$DRY_RUN" = 1 ]; then printf '  Dry run:   yes; no machine changes will be made\n'; fi
}

# ── asking the operator something ────────────────────────────────────────────
#
# Under `curl -fsSL … | sh` stdin is the script, so a prompt has to read the
# controlling terminal directly. Opening /dev/tty is also the only reliable
# test that one exists: the device node is world-readable even in a systemd
# unit or a container build, where opening it fails with ENXIO. The probe runs
# in a subshell because a failed redirection on a special built-in is fatal to
# the shell itself, which would end the install instead of answering "no".

have_tty() { ( : </dev/tty ) 2>/dev/null; }

# --no-prompt makes a terminal run take exactly the same safe branches as a
# headless one. Required choices still fail and name the explicit flag; this is
# deliberately not a blanket "yes" to security-sensitive questions.
is_promptable() {
  [ "$NO_PROMPT" = 0 ] && have_tty
}

# Write a prompt to the terminal and echo the answer on stdout. An operator
# who closes the input (Ctrl-D) gets the empty answer, which every caller
# reads as "take the offered default".
ask_tty() {
  printf '%s' "$1" >/dev/tty
  if IFS= read -r ASK_REPLY </dev/tty; then :; else ASK_REPLY=""; fi
  printf '%s' "$ASK_REPLY"
}

# The file a PATH line belongs in, for the shell this operator actually runs.
shell_profile_file() {
  case "${SHELL:-}" in
    */zsh)  printf '%s' "$HOME/.zshrc" ;;
    */bash) if [ "${PLATFORM:-}" = darwin ]; then printf '%s' "$HOME/.bash_profile"; else printf '%s' "$HOME/.bashrc"; fi ;;
    */fish) printf '%s' "$HOME/.config/fish/config.fish" ;;
    *)      printf '%s' "$HOME/.profile" ;;
  esac
}

# The line that puts a directory on PATH, in that shell's own syntax.
path_export_line() {
  case "${SHELL:-}" in
    */fish) printf 'fish_add_path %s' "$1" ;;
    *)      printf 'export PATH="%s:$PATH"' "$1" ;;
  esac
}

# Print the exact two lines that fix a missing PATH entry.
# Print the line that would put a directory on PATH, for the operator to add.
print_manual_path_hint() {
  PATH_HINT_PROFILE="$(shell_profile_file)"
  warn "$1 is not on your PATH. Add it:"
  warn "  echo '$(path_export_line "$1")' >> $PATH_HINT_PROFILE"
}

# Append a PATH line ($2) to a shell profile ($1) under a marker, unless the
# profile already carries it, or puts the directory ($3) on PATH a way of its
# own. Succeeds when the profile ends up with the directory on PATH.
profile_has_path_line() {
  if [ -f "$1" ] && grep -qxF "$2" "$1" 2>/dev/null; then
    return 0
  fi
  if [ -f "$1" ] && profile_puts_on_path "$1" "$3"; then
    return 0
  fi
  mkdir -p "$(dirname "$1")" 2>/dev/null || return 1
  { printf '\n# Added by the Omnesis installer\n%s\n' "$2" >> "$1"; } 2>/dev/null
}

# Whether profile $1 already puts directory $2 on PATH, as its operator wrote
# it: a PATH assignment or fish_add_path naming the directory spelled out, or
# through $HOME, ${HOME} or ~. A PATH that lacks the directory in this run is no
# proof the profile lacks it — a piped or SSH-run installer may never have read
# that profile — and a second line for it is only noise there.
profile_puts_on_path() {
  case "$2" in
    "$HOME"/*) PROFILE_DIR_REL="${2#"$HOME"/}" ;;
    *) PROFILE_DIR_REL="" ;;
  esac
  awk -v plain="$2" -v rel="$PROFILE_DIR_REL" -v q="'" '
    # The directory, ending where a PATH entry ends: not a prefix of another.
    function ends(c) { return c == "" || c == ":" || c == "\"" || c == q || c == " " || c == "\t" || c == ";" || c == ")" }
    function names(line, dir,   at, rest, after) {
      rest = line
      while ((at = index(rest, dir)) > 0) {
        after = substr(rest, at + length(dir), 1)
        if (after == "/") after = substr(rest, at + length(dir) + 1, 1)
        if (ends(after)) return 1
        rest = substr(rest, at + 1)
      }
      return 0
    }
    /^[[:space:]]*#/ { next }
    /PATH|fish_add_path|path[+]?=/ {
      if (names($0, plain)) { found = 1; exit }
      if (rel != "" && (names($0, "$HOME/" rel) || names($0, "${HOME}/" rel) || names($0, "~/" rel))) { found = 1; exit }
    }
    END { exit found ? 0 : 1 }
  ' "$1" 2>/dev/null
}

# The directory holding the omnesis command is not on PATH. Put it in the
# shell profile, so every new terminal finds the command, and say how to use it
# in this one — a piped installer cannot change the shell that ran it. With
# --no-modify-path, or a profile this run cannot write, print the line instead.
print_path_hint() {
  PATH_HINT_PROFILE="$(shell_profile_file)"
  PATH_HINT_LINE="$(path_export_line "$1")"
  if [ "$MODIFY_PATH" = 1 ] && profile_has_path_line "$PATH_HINT_PROFILE" "$PATH_HINT_LINE" "$1"; then
    info "New terminals find the omnesis command: $1 is on PATH through $PATH_HINT_PROFILE."
    info "To use it in this terminal, run: $PATH_HINT_LINE"
  else
    print_manual_path_hint "$1"
  fi
}

NODESOURCE_TMP_DIR=""
REGISTRY_TMP_DIR=""
SOURCE_WRAPPER_TMP=""
SOURCE_WRAPPER_EXPECTED_TMP=""
PACKAGE_WRAPPER_TMP=""
PACKAGE_SERVICE_REBOUND=1
UPDATE_LOCK_HELPER_TMP=""
INSTALL_UPDATE_LOCK_ID=""
INSTALL_UPDATE_HEARTBEAT_PID=""
SOURCE_CHECKOUT_TMP=""
NPM_TRUST_DIR=""

cleanup_temp_files() {
  CLEANUP_STATUS=$?
  # Set only inside docker_install, so the function exists whenever it is.
  [ "$CLEANUP_STATUS" = 0 ] || [ "${DOCKER_UNDO:-0}" != 1 ] || docker_undo_fresh_install
  if [ -n "${NODESOURCE_TMP_DIR:-}" ] && [ -d "$NODESOURCE_TMP_DIR" ]; then
    rm -rf "$NODESOURCE_TMP_DIR"
  fi
  # A .env rewrite interrupted between its two steps.
  if [ -n "${ENV_TMP:-}" ] && [ -f "$ENV_TMP" ]; then
    rm -f "$ENV_TMP"
  fi
  if [ -n "${REGISTRY_TMP_DIR:-}" ] && [ -d "$REGISTRY_TMP_DIR" ]; then
    rm -rf "$REGISTRY_TMP_DIR"
  fi
  if [ -n "${SOURCE_WRAPPER_TMP:-}" ] && [ -f "$SOURCE_WRAPPER_TMP" ]; then
    rm -f "$SOURCE_WRAPPER_TMP"
  fi
  if [ -n "${SOURCE_WRAPPER_EXPECTED_TMP:-}" ] && [ -f "$SOURCE_WRAPPER_EXPECTED_TMP" ]; then
    rm -f "$SOURCE_WRAPPER_EXPECTED_TMP"
  fi
  if [ -n "${PACKAGE_WRAPPER_TMP:-}" ] && [ -f "$PACKAGE_WRAPPER_TMP" ]; then
    rm -f "$PACKAGE_WRAPPER_TMP"
  fi
  if [ -n "${PAIR_CODE_TMP:-}" ] && [ -f "$PAIR_CODE_TMP" ]; then
    rm -f "$PAIR_CODE_TMP"
  fi
  if [ -n "${UPDATE_LOCK_HELPER_TMP:-}" ] && [ -f "$UPDATE_LOCK_HELPER_TMP" ]; then
    rm -f "$UPDATE_LOCK_HELPER_TMP"
  fi
  if [ -n "${SOURCE_CHECKOUT_TMP:-}" ] && [ -d "$SOURCE_CHECKOUT_TMP" ]; then
    rm -rf "$SOURCE_CHECKOUT_TMP"
  fi
  if [ -n "${NPM_TRUST_DIR:-}" ] && [ -d "$NPM_TRUST_DIR" ]; then
    rm -rf "$NPM_TRUST_DIR"
  fi
  # run_nodesource_setup cleans up mid-run; the next npm makes a fresh one.
  NPM_TRUST_DIR=""
  if [ -n "${INSTALL_UPDATE_HEARTBEAT_PID:-}" ]; then
    kill "$INSTALL_UPDATE_HEARTBEAT_PID" >/dev/null 2>&1 || true
    wait "$INSTALL_UPDATE_HEARTBEAT_PID" 2>/dev/null || true
    INSTALL_UPDATE_HEARTBEAT_PID=""
  fi
  if [ -n "${INSTALL_UPDATE_LOCK_ID:-}" ] && [ -f "${UPDATE_LOCK_HELPER:-}" ]; then
    node "$UPDATE_LOCK_HELPER" release "$CONFIG_DIR" "$INSTALL_UPDATE_LOCK_ID" >/dev/null 2>&1 || true
    INSTALL_UPDATE_LOCK_ID=""
  fi
}

trap cleanup_temp_files 0
trap 'cleanup_temp_files; exit 130' HUP INT TERM

# ── Step 1: platform ─────────────────────────────────────────────────────────

detect_platform() {
  OS="$(uname -s)"
  ARCH="$(uname -m)"
  case "$OS" in
    Darwin) PLATFORM=darwin ;;
    Linux)  PLATFORM=linux ;;
    *) fail "Unsupported OS: $OS. Omnesis supports macOS and Linux (Windows is community-driven, see the docs)." ;;
  esac
  case "$ARCH" in
    x86_64|amd64)  ARCH=amd64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) fail "Unsupported architecture: $ARCH" ;;
  esac
  info "Detected $PLATFORM/$ARCH"
}

ensure_supported_linux_libc() {
  [ "$PLATFORM" = linux ] || return 0
  LIBC_REPORT="$(getconf GNU_LIBC_VERSION 2>/dev/null || true)"
  case "$LIBC_REPORT" in
    "glibc "*) ;;
    *)
      LIBC_DETAIL="$(ldd --version 2>&1 || true)"
      case "$LIBC_DETAIL" in
        *musl*|*MUSL*|*Musl*) info "musl libc found"; return 0 ;;
        *) fail "Could not determine the host libc. Omnesis requires glibc 2.35 or newer on glibc-based Linux outside Docker." ;;
      esac
      ;;
  esac

  GLIBC_VERSION="${LIBC_REPORT#glibc }"
  case "$GLIBC_VERSION" in
    *.*) ;;
    *) fail "Could not read the host glibc version ($LIBC_REPORT). Omnesis requires glibc 2.35 or newer on Linux outside Docker." ;;
  esac
  GLIBC_MAJOR="${GLIBC_VERSION%%.*}"
  GLIBC_REST="${GLIBC_VERSION#*.}"
  GLIBC_MINOR="${GLIBC_REST%%.*}"
  case "$GLIBC_MAJOR" in
    ""|*[!0-9]*) fail "Could not read the host glibc version ($LIBC_REPORT). Omnesis requires glibc 2.35 or newer on Linux outside Docker." ;;
  esac
  case "$GLIBC_MINOR" in
    ""|*[!0-9]*) fail "Could not read the host glibc version ($LIBC_REPORT). Omnesis requires glibc 2.35 or newer on Linux outside Docker." ;;
  esac
  if [ "$GLIBC_MAJOR" -lt 2 ] || { [ "$GLIBC_MAJOR" -eq 2 ] && [ "$GLIBC_MINOR" -lt 35 ]; }; then
    fail "glibc $GLIBC_VERSION is too old. Omnesis requires glibc 2.35 or newer on Linux outside Docker; use Docker or upgrade the host OS."
  fi
  info "glibc $GLIBC_VERSION found"
}

# ── Step 2: prerequisites ────────────────────────────────────────────────────

resolve_sudo() {
  SUDO=""
  if [ "$(id -u)" -ne 0 ]; then
    if command -v sudo >/dev/null 2>&1; then SUDO="sudo"
    elif command -v doas >/dev/null 2>&1; then SUDO="doas"
    else return 1
    fi
  fi
  return 0
}

run_privileged() {
  if [ -z "$SUDO" ]; then
    "$@"
  elif [ "$NO_PROMPT" = 1 ]; then
    "$SUDO" -n "$@"
  else
    "$SUDO" "$@"
  fi
}

# Preserve unattended apt behavior through sudo/doas, which commonly strips
# caller environment variables. We intentionally do not set NEEDRESTART_MODE:
# its non-prompting `a` mode automatically restarts unrelated services.
apt_get() {
  run_privileged env DEBIAN_FRONTEND=noninteractive apt-get "$@"
}

# Arch Linux and Arch Linux ARM. No -y: refreshing the package databases
# without a full upgrade is a partial upgrade, which Arch does not support.
# A stale database makes the install fail, and the message says to upgrade.
pacman_install() {
  run_privileged pacman -S --needed --noconfirm "$@"
}

configure_network_budget() {
  GIT_HTTP_LOW_SPEED_LIMIT="${GIT_HTTP_LOW_SPEED_LIMIT:-1}"
  GIT_HTTP_LOW_SPEED_TIME="${GIT_HTTP_LOW_SPEED_TIME:-$NETWORK_TIMEOUT_SECONDS}"
  NPM_CONFIG_FETCH_RETRIES="${NPM_CONFIG_FETCH_RETRIES:-3}"
  NPM_CONFIG_FETCH_TIMEOUT="${NPM_CONFIG_FETCH_TIMEOUT:-$((NETWORK_TIMEOUT_SECONDS * 1000))}"
  export GIT_HTTP_LOW_SPEED_LIMIT GIT_HTTP_LOW_SPEED_TIME
  export NPM_CONFIG_FETCH_RETRIES NPM_CONFIG_FETCH_TIMEOUT
}

# Fixed executable-script endpoints may not redirect. The protocol floor and
# retry/stall budget protect the transport; the caller still validates the
# response before execution.
download_https_script() {
  DOWNLOAD_URL="$1"
  DOWNLOAD_TARGET="$2"
  curl -fsS --max-redirs 0 --proto '=https' --tlsv1.2 \
    --connect-timeout "$NETWORK_TIMEOUT_SECONDS" \
    --speed-limit 1 --speed-time "$NETWORK_TIMEOUT_SECONDS" \
    --retry 3 --retry-delay 1 --retry-connrefused \
    -o "$DOWNLOAD_TARGET" "$DOWNLOAD_URL"
}

# A source install needs git for its checkout. Published packages do not.
ensure_git() {
  command -v git >/dev/null 2>&1 && return 0
  if [ "$PLATFORM" = darwin ]; then
    fail "git is required. Run 'xcode-select --install' (or 'brew install git') and re-run."
  fi
  resolve_sudo || fail "git is required. Install it for your distro and re-run."
  if command -v apt-get >/dev/null 2>&1; then
    info "Installing git (apt)..."
    set -x; apt_get update -qq; apt_get install -y -qq git; set +x
  elif command -v dnf >/dev/null 2>&1; then
    info "Installing git (dnf)..."
    set -x; run_privileged dnf install -y git; set +x
  elif command -v pacman >/dev/null 2>&1; then
    info "Installing git (pacman)..."
    set -x; pacman_install git || { set +x; fail "Could not install git. Run 'sudo pacman -Syu git' and re-run."; }; set +x
  else
    fail "git is required. Install it for your distro and re-run."
  fi
}

# Native SQLite modules compile on platforms without a matching prebuilt
# binary. Check the C/C++ compilers, make, and Python before npm creates a partial
# dependency tree, including executables on PATH that cannot actually run.
source_build_tools_ready() {
  command -v make >/dev/null 2>&1 && make --version >/dev/null 2>&1 &&
    command -v cc >/dev/null 2>&1 && cc --version >/dev/null 2>&1 &&
    command -v c++ >/dev/null 2>&1 && c++ --version >/dev/null 2>&1 &&
    command -v python3 >/dev/null 2>&1 && python3 --version >/dev/null 2>&1
}

ensure_source_build_tools() {
  [ "$PLATFORM" = linux ] || return 0
  source_build_tools_ready && return 0
  resolve_sudo || fail "A source build needs make, C/C++ compilers, and Python 3. Install your distro's build tools and re-run."
  if command -v apt-get >/dev/null 2>&1; then
    info "Installing source build tools (apt)..."
    apt_get update -qq && apt_get install -y -qq build-essential python3 || \
      fail "Could not install build-essential and Python 3. Install them for your distro and re-run."
  elif command -v dnf >/dev/null 2>&1; then
    info "Installing source build tools (dnf)..."
    run_privileged dnf install -y gcc-c++ make python3 || \
      fail "Could not install C/C++ compilers, make, and Python 3. Install them for your distro and re-run."
  elif command -v pacman >/dev/null 2>&1; then
    info "Installing source build tools (pacman)..."
    pacman_install base-devel python || \
      fail "Could not install base-devel and Python 3. Run 'sudo pacman -Syu base-devel python' and re-run."
  else
    fail "A source build needs make, C/C++ compilers, and Python 3. Install them for your distro and re-run."
  fi
  source_build_tools_ready || fail "Source build tools are still unavailable after installation. Check make, cc, c++, and python3 on PATH, then re-run."
}


# Homebrew puts itself on PATH from the login shell's profile, so a shell that
# never read that profile — a command run over SSH, a scheduled job — can miss
# a Homebrew that is installed and working. HOMEBREW_PREFIX (exported by
# `brew shellenv`) and Homebrew's standard prefixes find it anyway.
find_brew() {
  if command -v brew >/dev/null 2>&1; then
    command -v brew
    return 0
  fi
  for BREW_PREFIX_CANDIDATE in "${HOMEBREW_PREFIX:-}" /opt/homebrew /usr/local; do
    if [ -n "$BREW_PREFIX_CANDIDATE" ] && [ -x "$BREW_PREFIX_CANDIDATE/bin/brew" ]; then
      printf '%s\n' "$BREW_PREFIX_CANDIDATE/bin/brew"
      return 0
    fi
  done
  return 1
}

# Both the published runtime and source tooling must satisfy mandatory
# production dependencies. Keep this aligned with the root package engines.
node_install_compatible() {
  CHECK_NODE="${1:-node}"
  command -v "$CHECK_NODE" >/dev/null 2>&1 || return 1
  "$CHECK_NODE" -e 'const version = process.versions.node; const [major, minor, patch] = version.split(".").map(Number); process.exit(/^\d+\.\d+\.\d+$/.test(version) && ((major === 24 && (minor > 22 || (minor === 22 && patch >= 1))) || (major === 26 && (minor > 12 || (minor === 12 && patch >= 1))) || major > 26) ? 0 : 1)' 2>/dev/null
}

ensure_node() {
  NODE_INSTALL_REQUIREMENT="${1:-runtime}"
  NODE_INSTALL_RANGE=">=24.22.1 <25 || >=26.12.1"
  if node_install_compatible; then
    # A source install checks twice, for the runtime and then for the build;
    # the same Node is reported once.
    NODE_FOUND_VERSION="$(node --version)"
    [ "$NODE_FOUND_VERSION" = "${NODE_REPORTED_VERSION:-}" ] || info "Node $NODE_FOUND_VERSION found"
    NODE_REPORTED_VERSION="$NODE_FOUND_VERSION"
    # In this shell, so cleanup_temp_files removes it; see with_npm_trust.
    : "${NPM_TRUST_DIR:=$(mktemp -d)}"
    return
  fi

  if [ "$PLATFORM" = darwin ]; then
    BREW="$(find_brew)" || fail "Node $NODE_INSTALL_RANGE is required, and Homebrew was not found on PATH, in /opt/homebrew or in /usr/local. Install Node 24 from https://nodejs.org (or Homebrew from https://brew.sh) and re-run."
    # node@24 is keg-only: an installed one is not on PATH, so look in its
    # prefix before installing it again.
    NODE_PREFIX="$("$BREW" --prefix node@24)"
    if [ -x "$NODE_PREFIX/bin/node" ] &&
       node_install_compatible "$NODE_PREFIX/bin/node"; then
      info "Using Homebrew's node@24 at $NODE_PREFIX"
    elif [ -x "$NODE_PREFIX/bin/node" ]; then
      info "Upgrading Node 24 via Homebrew..."
      "$BREW" upgrade node@24 || \
        fail "Homebrew could not upgrade Node 24 on this Mac. Install Node $NODE_INSTALL_RANGE from https://nodejs.org, ensure node and npm select it on PATH, and re-run. Homebrew may not provide a compatible bottle for this Mac."
      NODE_PREFIX="$("$BREW" --prefix node@24)"
    else
      info "Installing Node 24 via Homebrew..."
      "$BREW" install node@24 || \
        fail "Homebrew could not install Node 24 on this Mac. Install Node $NODE_INSTALL_RANGE from https://nodejs.org, ensure node and npm select it on PATH, and re-run. Homebrew may not provide a compatible bottle for this Mac."
      NODE_PREFIX="$("$BREW" --prefix node@24)"
    fi
    # node@24 is keg-only. This script puts it on PATH for itself; the omnesis
    # launcher and the service units find it on their own afterwards.
    PATH="$NODE_PREFIX/bin:$PATH"
    export PATH
  else
    # Linux: NodeSource repo via the native package manager (needs sudo,
    # like the git prerequisite above).
    resolve_sudo || fail "Node $NODE_INSTALL_RANGE is required. Install it (e.g. https://github.com/nodesource/distributions) and re-run — no sudo/doas available to do it for you."
    if command -v apt-get >/dev/null 2>&1; then
      info "Installing Node 24 via NodeSource (apt)... commands shown as they run"
      run_nodesource_setup https://deb.nodesource.com/setup_24.x
      set -x; apt_get install -y nodejs; set +x
    elif command -v dnf >/dev/null 2>&1; then
      info "Installing Node 24 via NodeSource (dnf)... commands shown as they run"
      run_nodesource_setup https://rpm.nodesource.com/setup_24.x
      set -x; run_privileged dnf install -y nodejs; set +x
    elif command -v pacman >/dev/null 2>&1; then
      # Arch packages Node 24 LTS itself; NodeSource has no pacman repository.
      info "Installing Node 24 LTS (pacman)... commands shown as they run"
      set -x; pacman_install nodejs-lts-krypton npm || { set +x; fail "Could not install Node 24 (nodejs-lts-krypton). Run 'sudo pacman -Syu nodejs-lts-krypton npm' (it replaces an older nodejs package) and re-run."; }; set +x
    else
      fail "Node $NODE_INSTALL_RANGE is required. Install it for your distro (https://nodejs.org) and re-run. (Immutable/declarative distros: add nodejs_24 to your system config.)"
    fi
  fi

  node_install_compatible || fail "Node install did not produce Node $NODE_INSTALL_RANGE on PATH. Select a supported Node binary and re-run."
  info "Node $(node --version) ready"
  # After run_nodesource_setup, whose cleanup would remove it.
  : "${NPM_TRUST_DIR:=$(mktemp -d)}"
}

verify_secure_nodesource_path() {
  PATH_TO_CHECK="$1"
  EXPECTED_MODE="$2"
  STAT_VALUE="$(stat -c '%u:%a' "$PATH_TO_CHECK" 2>/dev/null || true)"
  EXPECTED_VALUE="$(id -u):$EXPECTED_MODE"
  [ "$STAT_VALUE" = "$EXPECTED_VALUE" ] || fail "Unsafe NodeSource temp path permissions for $PATH_TO_CHECK (got $STAT_VALUE, expected $EXPECTED_VALUE)."
}

run_nodesource_setup() {
  NODESOURCE_URL="$1"
  TMP_PARENT="${TMPDIR:-/tmp}"
  NODESOURCE_TMP_DIR="$(mktemp -d "$TMP_PARENT/omnesis-nodesource.XXXXXX")" || fail "Could not create a private temporary directory for NodeSource setup."
  chmod 700 "$NODESOURCE_TMP_DIR"
  verify_secure_nodesource_path "$NODESOURCE_TMP_DIR" 700

  NODESOURCE_SETUP="$NODESOURCE_TMP_DIR/setup.sh"
  download_https_script "$NODESOURCE_URL" "$NODESOURCE_SETUP" || \
    fail "Could not download the NodeSource setup script from $NODESOURCE_URL. Check your network connection and retry."
  [ -s "$NODESOURCE_SETUP" ] || fail "NodeSource returned an empty setup script. Refusing to execute it."
  NODESOURCE_MAGIC="$(od -An -tx1 -N2 "$NODESOURCE_SETUP" | tr -d '[:space:]')"
  [ "$NODESOURCE_MAGIC" = 2321 ] || \
    fail "NodeSource returned content without a shell-script shebang. Refusing to execute it."
  chmod 600 "$NODESOURCE_SETUP"
  verify_secure_nodesource_path "$NODESOURCE_SETUP" 600

  set -x; run_privileged env DEBIAN_FRONTEND=noninteractive bash "$NODESOURCE_SETUP"; set +x
  cleanup_temp_files
}

# ── Step 3: install the CLI ──────────────────────────────────────────────────

# Total memory this machine will actually let a process use, in MiB. A
# container's cgroup ceiling is the real limit and can be far below what
# /proc/meminfo reports, so the smaller of the two wins. Empty when neither
# can be read.
usable_memory_mb() {
  # A test (or an operator on a machine that misreports itself) can state the
  # number outright rather than have this derive one.
  case "${OMNESIS_BUILD_MEMORY_MB:-}" in
    ''|*[!0-9]*) ;;
    *) printf '%s' "$OMNESIS_BUILD_MEMORY_MB"; return 0 ;;
  esac
  MEM_MB=""
  if [ "$PLATFORM" = darwin ]; then
    MEM_BYTES="$(sysctl -n hw.memsize 2>/dev/null || true)"
    case "$MEM_BYTES" in ''|*[!0-9]*) ;; *) MEM_MB=$((MEM_BYTES / 1048576)) ;; esac
  else
    MEM_KB="$(awk '/^MemTotal:/ { print $2; exit }' /proc/meminfo 2>/dev/null || true)"
    case "$MEM_KB" in ''|*[!0-9]*) ;; *) MEM_MB=$((MEM_KB / 1024)) ;; esac
    for LIMIT_FILE in /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory/memory.limit_in_bytes; do
      [ -r "$LIMIT_FILE" ] || continue
      LIMIT_BYTES="$(cat "$LIMIT_FILE" 2>/dev/null || true)"
      case "$LIMIT_BYTES" in ''|*[!0-9]*) continue ;; esac
      LIMIT_MB=$((LIMIT_BYTES / 1048576))
      if [ "$LIMIT_MB" -gt 0 ] && { [ -z "$MEM_MB" ] || [ "$LIMIT_MB" -lt "$MEM_MB" ]; }; then
        MEM_MB="$LIMIT_MB"
      fi
    done
  fi
  printf '%s' "$MEM_MB"
}

# NODE_OPTIONS for the workspace build. Node sizes its old-space heap from the
# memory it believes it has and settles near 2 GB on a small or containerized
# host — not enough for `tsc --build` across every project reference, which
# then dies with a heap OOM on a machine that had memory to spare. Claim half
# of what this machine can really use instead, never less than 3 GB, and never
# override a value the operator set themselves.
#
# This is the shell copy of the policy the managed updater applies to its own
# builds (packages/cli/src/update/build-heap.ts); a test runs the arithmetic
# of both against the same table, so a change to one has to be made to the
# other.
build_node_options() {
  case "${NODE_OPTIONS:-}" in
    *max-old-space-size*) printf '%s' "$NODE_OPTIONS"; return 0 ;;
  esac
  BUILD_MEM_MB="$(usable_memory_mb)"
  case "$BUILD_MEM_MB" in ''|*[!0-9]*) printf '%s' "${NODE_OPTIONS:-}"; return 0 ;; esac
  BUILD_HEAP_MB=$((BUILD_MEM_MB / 2))
  [ "$BUILD_HEAP_MB" -le 8192 ] || BUILD_HEAP_MB=8192
  # A smaller machine still gets this much and lets the OS page. With this heap
  # the build compiles one project per process (scripts/build-projects.mjs),
  # and the largest project peaks well inside it. require_source_build_memory
  # refuses a machine too small even for that before anything is installed.
  [ "$BUILD_HEAP_MB" -ge 3072 ] || BUILD_HEAP_MB=3072
  printf '%s' "${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=$BUILD_HEAP_MB"
}

# A source step the kernel killed exits 137 — 128 plus SIGKILL — and leaves no
# error of its own above: on a machine this small, almost always for want of
# memory. $1 is the step's exit status, $2 names the step, $3 is the message
# for any other failure.
source_step_failed() {
  [ "$1" != 137 ] || fail "$2 was killed, most likely because this machine ran out of memory. Stop the Omnesis collector and gateway if they run here, add swap or free memory, then re-run this installer; it continues from the checkout it already made."
  fail "$3"
}

# node-gyp builds a native module against Node's headers, which it fetches once
# per Node version into its cache and trusts from then on, as long as the
# version stamp it writes there is present. Two things break that directory.
# `npm ci` runs several native modules' `node-gyp rebuild` at once, and on a
# cold cache each fetches the headers into the same directory: one copies a
# file over while another reads it, or removes the whole directory after an
# error of its own, and the reader fails on an empty or missing common.gypi.
# And a fetch killed part-way can leave the stamp beside files that never got
# their bytes, which fails every later build the same way. So before each
# `npm ci`: discard this Node version's header directory unless it is whole,
# and fetch the headers once, alone, with npm's own node-gyp. Nothing else in
# the cache is touched, and a fetch that fails leaves `npm ci` to fetch the
# headers itself, as it always did. The updater runs the same script before
# its own `npm ci` (packages/cli/src/update/node-gyp-headers.ts); a test keeps
# the copies identical.
prepare_node_gyp_headers() {
  ( cd "$1" && with_npm_trust node -e 'const fs = require("fs"), os = require("os"), path = require("path");
const option = (name) => ["npm_package_config_node_gyp_", "npm_config_"].map((prefix) =>
  Object.entries(process.env).find(([key]) => key.toLowerCase() === prefix + name)?.[1]).find(Boolean) || "";
if (option("nodedir")) process.exit(0);
const cache = option("devdir").replace(/^~/, os.homedir()) || (process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Caches", "node-gyp")
  : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "node-gyp"));
const dir = path.join(cache, process.versions.node);
const whole = () => ["installVersion", "include/node/node.h", "include/node/node_api.h",
  "include/node/common.gypi", "include/node/config.gypi"].every((file) => {
  try {
    const text = fs.readFileSync(path.join(dir, file), "utf8").trim();
    return text !== "" && (!file.endsWith(".gypi") || text.endsWith("}"));
  } catch {
    return false;
  }
});
if (whole()) process.exit(0);
if (fs.existsSync(dir)) console.error("The node-gyp headers for Node " + process.versions.node + " in " + dir + " are incomplete; fetching them again.");
fs.rmSync(dir, { recursive: true, force: true });
const gyp = process.argv[1];
if (gyp && fs.existsSync(gyp)) {
  require("child_process").spawnSync(process.execPath, [gyp, "install", "--ensure"], { stdio: "ignore", timeout: 180000 });
}
if (!whole()) fs.rmSync(dir, { recursive: true, force: true });' "$(npm config get node-gyp 2>/dev/null)" ) || true
}

# A source install builds the whole workspace on this machine, and that build
# needs a 3 GB heap. Refuse a machine that cannot hold it before Node, git or a
# checkout are installed, instead of failing minutes into the build with a heap
# trace. OMNESIS_BUILD_MEMORY_MB states the memory outright, for a machine with
# swap to spare or one that misreports itself.
require_source_build_memory() {
  SOURCE_BUILD_MEMORY_MB="$(usable_memory_mb)"
  case "$SOURCE_BUILD_MEMORY_MB" in ''|*[!0-9]*) return 0 ;; esac
  [ "$SOURCE_BUILD_MEMORY_MB" -lt 3584 ] || return 0
  fail "Building Omnesis from source needs about 3.5 GB of memory, and this machine can use ${SOURCE_BUILD_MEMORY_MB} MB. Install on a machine with more memory, or, if this one has swap to spare, re-run with OMNESIS_BUILD_MEMORY_MB=4096 to build anyway."
}


# npm reaches the registry with Node's bundled CA store and checks no
# revocation, so a root Mozilla has removed from NSS stays trusted by npm until
# Node ships a newer store. Every npm the installer runs, the node-gyp header
# fetch, and the npm ci of the source launcher it writes preload a filter that
# drops those roots. It is PRELOAD_SOURCE in packages/core/src/tls-distrust.ts,
# which a test holds this copy to. It filters the default store only, so a ca
# or cafile the user configured for npm still wins.
npm_trust_preload() {
  cat <<'EOF'
import { createHash } from "node:crypto";
import tls from "node:tls";
const distrusted = new Set([
  "86a1ecba089c4a8d3bbe2734c612ba341d813e043cf9e8a862cd5c57a36bbe6b",
  "125609aa301da0a249b97a8239cb6a34216f44dcac9f3954b14292f2e8c8608f",
  "bc4d809b15189d78db3e1d8cf4f9726a795da1643ca5f1358e1ddb0edc0d7eb3",
]);
const keep = (pem) => !distrusted.has(createHash("sha256").update(Buffer.from(pem.replace(/-----(?:BEGIN|END) CERTIFICATE-----|\s/gu, ""), "base64")).digest("hex"));
if (typeof tls.setDefaultCACertificates === "function") {
  const current = tls.getCACertificates("default");
  if (!current.every(keep)) tls.setDefaultCACertificates(current.filter(keep));
}
EOF
}

# Run a command with the preload. ensure_node makes NPM_TRUST_DIR (private,
# 0700) in the installer's own shell, so cleanup_temp_files removes it; this
# covers a call before that.
with_npm_trust() {
  [ -n "${NPM_TRUST_DIR:-}" ] || NPM_TRUST_DIR="$(mktemp -d)" ||
    fail "Could not create a private temporary directory for npm's certificate filter."
  NPM_TRUST_PRELOAD="$NPM_TRUST_DIR/distrust-roots.mjs"
  [ -f "$NPM_TRUST_PRELOAD" ] || npm_trust_preload >"$NPM_TRUST_PRELOAD"
  # NODE_OPTIONS splits on spaces, so a TMPDIR holding one goes in encoded.
  NPM_TRUST_URL="file://$(printf '%s' "$NPM_TRUST_PRELOAD" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g')"
  NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$NPM_TRUST_URL" "$@"
}

# `npm run` reaches no registry, so a build keeps exactly the NODE_OPTIONS it
# was given.
npm() {
  [ "${1:-}" != run ] || { command npm "$@"; return; }
  # Expose glibc CPU affinity macros to smart-whisper during native builds.
  if [ "${PLATFORM:-}" = linux ] && [ "${1:-}" = ci ]; then
    CFLAGS="${CFLAGS:+$CFLAGS }-D_GNU_SOURCE" with_npm_trust command npm "$@"
    return
  fi
  with_npm_trust command npm "$@"
}

npm_flags() {
  # shellcheck disable=SC2086
  [ -n "$REGISTRY" ] && printf -- '--registry %s' "$REGISTRY" || true
}

registry_has_package() {
  # A probe, not an install: a registry that does not serve the CLI, or that
  # cannot be reached at all, must answer "no" quickly rather than stall the
  # installer, so retries are off and the timeout is short.
  # shellcheck disable=SC2046
  if ! PACKAGE_EXPECTED_VERSION="$(npm view "$CLI_PKG@$(dist_tag)" version \
    --fetch-retries 0 --fetch-timeout 10000 $(npm_flags) 2>/dev/null)"; then
    PACKAGE_EXPECTED_VERSION=""
    return 1
  fi
  [ -n "$PACKAGE_EXPECTED_VERSION" ]
}

dist_tag() {
  if [ -n "$PIN_VERSION" ]; then printf '%s' "$PIN_VERSION"
  elif [ "$CHANNEL" = beta ]; then printf 'beta'
  else printf 'latest'; fi
}

# Split in two on purpose. The flag combinations are rejected before anything
# is installed, so a typo costs nothing; the registry probe needs npm, so it
# runs after Node is in place.
validate_method() {
  # Edge always names the source main branch. Normalize before validation and
  # planning so `auto` cannot make package-only selectors look meaningful.
  if [ "$METHOD" = auto ] && { [ "$EDGE" = 1 ] || [ -n "$PIN_COMMIT" ]; }; then METHOD=source; fi
  case "$CHANNEL" in stable|beta) ;; *) fail "Unknown --channel: $CHANNEL (expected stable|beta)" ;; esac
  if [ -n "$PIN_VERSION" ]; then
    printf '%s\n' "$PIN_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || \
      fail "Invalid --version '$PIN_VERSION' (expected X.Y.Z)."
  fi
  if [ -n "$PIN_COMMIT" ]; then
    case "$PIN_COMMIT" in
      *[!0-9a-f]*) fail "Invalid --commit '$PIN_COMMIT' (expected a full 40-character lowercase commit id)." ;;
    esac
    [ "${#PIN_COMMIT}" -eq 40 ] || \
      fail "Invalid --commit '$PIN_COMMIT' (expected a full 40-character lowercase commit id)."
  fi
  [ "$EDGE" = 0 ] || [ -z "$PIN_VERSION" ] || \
    fail "--edge and --version cannot be used together."
  [ -z "$PIN_COMMIT" ] || { [ "$EDGE" = 0 ] && [ -z "$PIN_VERSION" ]; } || \
    fail "--commit cannot be used with --edge or --version."
  [ "$REPLACE_SOURCE_WRAPPER" = 0 ] || [ "$METHOD" != source ] || \
    fail "--replace-source-wrapper needs a package install. Use --method package, or use --method auto without --edge."
  case "$METHOD" in
    auto) ;;
    source)
      # A dist-tag and a registry select a published package. A source install
      # resolves releases from git instead, so honoring the flag is impossible
      # and ignoring it would install something other than what was asked for.
      [ "$CHANNEL" = stable ] || \
        fail "--channel $CHANNEL selects an npm dist-tag and needs --method package. A source install has no channel; use --edge to follow the main branch."
      [ -z "$REGISTRY" ] || \
        fail "--registry selects an npm registry and needs --method package. A source install resolves releases from the git repository."
      ;;
    package)
      [ -z "$PIN_COMMIT" ] || fail "--commit is source-only; use --method source."
      if [ "$EDGE" = 1 ]; then
        fail "--edge follows the main branch and is source-only. Drop --method package or drop --edge."
      fi
      ;;
    *) fail "Unknown --method: $METHOD (expected auto|package|source)" ;;
  esac
}

resolve_method() {
  [ "$METHOD" = auto ] || return 0

  # One probe, one decision. Asking twice would let a transient failure between
  # the two answers turn the beta refusal below into a silent stable fallback.
  if registry_has_package; then HAS_PACKAGE=1; else HAS_PACKAGE=0; fi

  if [ "$HAS_PACKAGE" = 1 ]; then
    info "Registry serves $CLI_PKG@$(dist_tag) — installing the package."
    METHOD=package
  elif [ "$CHANNEL" = beta ]; then
    # A source checkout has no beta, so falling back would quietly install the
    # newest stable release under a flag that asked for a prerelease.
    fail "No published $CLI_PKG@beta on the registry, and a source install has no beta channel. Use --edge to follow the main branch."
  else
    info "No published $CLI_PKG@$(dist_tag) — installing from the tagged source instead."
    METHOD=source
  fi
}

prepare_node_for_install() {
  ensure_node
  resolve_method
  [ "$METHOD" != source ] || ensure_node source
}

ensure_writable_prefix() {
  # Keep the install root-free: if the global prefix isn't writable, use
  # ~/.npm-global for our packages.
  PREFIX_DIR="$(npm prefix -g 2>/dev/null || echo /usr/local)"
  package_prefix_layout_is_safe "$PREFIX_DIR" || \
    fail "npm global prefix $PREFIX_DIR contains a symlink or non-directory package path; refusing to write through it."
  if ! package_prefix_directories_are_writable "$PREFIX_DIR"; then
    NPM_CONFIG_PREFIX="$HOME/.npm-global"
    export NPM_CONFIG_PREFIX
    mkdir -p "$NPM_CONFIG_PREFIX"
    package_prefix_layout_is_safe "$NPM_CONFIG_PREFIX" || \
      fail "Fallback npm prefix $NPM_CONFIG_PREFIX contains a symlink or non-directory package path."
    warn "npm global prefix $PREFIX_DIR is not writable — installing under $NPM_CONFIG_PREFIX instead (no sudo)."
  fi
}

package_prefix_layout_is_safe() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const prefix = process.argv[1];
try {
  const root = fs.lstatSync(prefix);
  if (!root.isDirectory() || root.isSymbolicLink()) process.exit(1);
  for (const relative of ["bin", "lib", "lib/node_modules", "lib/node_modules/omnesis"]) {
    const candidate = path.join(prefix, relative);
    try {
      const stat = fs.lstatSync(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()) process.exit(1);
    } catch (error) {
      if (error?.code !== "ENOENT") process.exit(1);
    }
  }
} catch { process.exit(1); }
' "$1"
}

package_prefix_directories_are_writable() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
try {
  for (const relative of ["", "bin", "lib", "lib/node_modules", "lib/node_modules/omnesis"]) {
    const candidate = path.join(process.argv[1], relative);
    try { fs.accessSync(candidate, fs.constants.W_OK | fs.constants.X_OK); }
    catch (error) { if (error?.code === "ENOENT") continue; process.exit(1); }
  }
} catch { process.exit(1); }
' "$1"
}

same_path_entry() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
function canonical(candidate) {
  const absolute = path.resolve(candidate);
  let existing = absolute;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return absolute;
    existing = parent;
  }
  return path.resolve(fs.realpathSync(existing), path.relative(existing, absolute));
}
process.exit(canonical(process.argv[1]) === canonical(process.argv[2]) ? 0 : 1);
' "$1" "$2"
}

package_entry_owned_by_prefix() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
try {
  const lexicalRoot = path.join(process.argv[2], "lib", "node_modules", "omnesis");
  const rootStat = fs.lstatSync(lexicalRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) process.exit(1);
  const lexicalModulesRoot = path.dirname(lexicalRoot);
  const modulesStat = fs.lstatSync(lexicalModulesRoot);
  if (!modulesStat.isDirectory() || modulesStat.isSymbolicLink()) process.exit(1);
  const canonicalPrefix = fs.realpathSync(process.argv[2]);
  const modulesRoot = fs.realpathSync(lexicalModulesRoot);
  if (modulesRoot !== path.join(canonicalPrefix, "lib", "node_modules")) process.exit(1);
  const packageRoot = fs.realpathSync(lexicalRoot);
  if (packageRoot !== path.join(modulesRoot, process.argv[3])) process.exit(1);
  const executable = fs.realpathSync(process.argv[1]);
  const relative = path.relative(packageRoot, executable);
  process.exit(relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? 0 : 1);
} catch { process.exit(1); }
' "$1" "$2" "$CLI_PKG"
}

package_wrapper_prefix() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const candidate = process.argv[1];
const sq = String.fromCharCode(39);
const escapedSq = sq + "\"" + sq + "\"" + sq;
const quote = (value) => sq + value.replaceAll(sq, escapedSq) + sq;
const unquote = (value) => {
  if (!value.startsWith(sq) || !value.endsWith(sq)) return null;
  return value.slice(1, -1).split(escapedSq).join(sq);
};
try {
  const stat = fs.lstatSync(candidate);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) process.exit(1);
  const content = fs.readFileSync(candidate, "utf8");
  const lines = content.split("\n");
  if (lines.length !== 5 || lines[0] !== "#!/bin/sh" || lines[2] !== "export NPM_CONFIG_PREFIX" || lines[4] !== "") process.exit(1);
  const prefixKey = "NPM_CONFIG_PREFIX=";
  const execKey = "exec ";
  if (!lines[1].startsWith(prefixKey) || !lines[3].startsWith(execKey) || !lines[3].endsWith(" \"$@\"")) process.exit(1);
  const prefix = unquote(lines[1].slice(prefixKey.length));
  const binary = unquote(lines[3].slice(execKey.length, -5));
  if (!prefix || !path.isAbsolute(prefix) || binary !== path.join(prefix, "bin", "omnesis")) process.exit(1);
  const expected = `#!/bin/sh\nNPM_CONFIG_PREFIX=${quote(prefix)}\nexport NPM_CONFIG_PREFIX\nexec ${quote(binary)} \"$@\"\n`;
  if (content !== expected) process.exit(1);
  process.stdout.write(prefix);
} catch { process.exit(1); }
' "$1"
}

# ffmpeg-static fetches its binary in an install script. It is an optional
# dependency, so when that download fails npm removes it and exits 0, and every
# voice note then fails to decode. The rest of the install is fine, so this says
# so rather than stopping. $1 is the tree that was installed.
warn_if_ffmpeg_missing() {
  if [ "$CLIENT_ONLY" = 1 ] || [ "$COLLECTOR" = 1 ]; then return 0; fi
  [ -n "$(find "$1" -type f -path '*/node_modules/ffmpeg-static/package.json' -print -quit 2>/dev/null)" ] && return 0
  warn "ffmpeg's download failed during this install, so voice notes can't be transcribed on this machine yet. Everything else works. To fetch it, run the installer again: curl -fsSL https://omnesis.dev/install.sh | sh"
}

# For a few minutes after a version is published, npm's registry can list it
# in the package's metadata while the version's tarball still answers 404, and
# a dependency's metadata can lag behind a release that requires its new
# version (ETARGET). A global install resolves the newest dependency in each
# caret range, so it meets this whenever one of them was published moments
# earlier, and the same install succeeds once the registry catches up. npm
# retries a dropped connection or a timeout on its own, but never a 404.
#
# The registry usually catches up within seconds, but npm's CDN keeps a 404
# for a tarball for up to five minutes (it sends `cache-control: public,
# max-age=300`). Once a 404 is in that cache, every attempt in the next five
# minutes gets it again, even after the tarball arrives. The pauses below, one
# after each failed attempt, start short for the common case and add up to
# five and a half minutes, so the last attempt asks after any cached 404 has
# expired. A version that really is missing still fails within about six
# minutes, with npm's own error. packages/cli/src/update/npm-publish-lag.ts
# waits the same pauses for `omnesis update`.
NPM_PUBLISH_LAG_WAITS="30 60 120 120"
# One attempt more than there are pauses.
NPM_PUBLISH_LAG_ATTEMPTS=5

# The pause in seconds after failed attempt $1, or nothing after the last.
npm_publish_lag_wait() {
  printf '%s\n' "$NPM_PUBLISH_LAG_WAITS" | awk -v attempt="$1" '{ print $attempt }'
}

# Whether the npm logs in directory $1 show a version the registry lists but
# does not serve yet. packages/cli/src/update/npm-publish-lag.ts matches the
# same lines for `omnesis update`.
npm_publish_lag() {
  cat "$1"/*.log 2>/dev/null | grep -Eq '404 Not Found - GET [^ ]+\.tgz|code ETARGET'
}

# `npm install -g` with its arguments in "$@", tried again while npm reports a
# version it lists but does not serve yet. Any other failure returns npm's
# exit code at once. The cause is read from the debug log npm writes into a
# private directory, so the terminal keeps npm's output as it is. The logs are
# kept after a failure that wrote them, where npm's error says they are.
npm_install_global() {
  NPM_LOG_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/omnesis-npm-logs.XXXXXX")" ||
    fail "Could not create a private temporary directory for npm's logs."
  NPM_INSTALL_ATTEMPT=1
  while :; do
    NPM_LOG_DIR="$NPM_LOG_ROOT/attempt-$NPM_INSTALL_ATTEMPT"
    NPM_INSTALL_STATUS=0
    npm install -g "$@" --logs-dir "$NPM_LOG_DIR" || NPM_INSTALL_STATUS=$?
    if [ "$NPM_INSTALL_STATUS" = 0 ]; then
      rm -rf "$NPM_LOG_ROOT"
      return 0
    fi
    if ! npm_publish_lag "$NPM_LOG_DIR"; then
      rmdir "$NPM_LOG_ROOT" 2>/dev/null || true
      return "$NPM_INSTALL_STATUS"
    fi
    NPM_RETRY_WAIT="$(npm_publish_lag_wait "$NPM_INSTALL_ATTEMPT")"
    if [ -z "$NPM_RETRY_WAIT" ]; then
      warn "npm still could not download a version it lists after $NPM_PUBLISH_LAG_ATTEMPTS attempts. A version published in the last few minutes can do this; wait a few minutes and run the installer again."
      return "$NPM_INSTALL_STATUS"
    fi
    warn "npm lists a version it does not serve yet, which happens for a few minutes after one is published (attempt $NPM_INSTALL_ATTEMPT of $NPM_PUBLISH_LAG_ATTEMPTS); retrying in ${NPM_RETRY_WAIT}s."
    sleep "$NPM_RETRY_WAIT"
    NPM_INSTALL_ATTEMPT=$((NPM_INSTALL_ATTEMPT + 1))
  done
}

# A new checkout or a different npm prefix is still updating the original
# library. Compare against its owner before replacing any launcher.
require_forward_install() {
  if [ -z "$1" ] || [ -z "$2" ] || { [ "$1" != "$2" ] && ! version_is_newer "$2" "$1"; }; then
    fail "Cannot verify a forward update to $2. Downgrades are not supported."
  fi
}

check_recorded_source_version() {
  PRIOR_SOURCE="$(recorded_source_root)" || return 0
  PRIOR_COMMIT="$(source_last_completed_commit "$PRIOR_SOURCE" HEAD)"
  require_forward_install "$(source_version_at "$PRIOR_COMMIT" "$PRIOR_SOURCE")" "$1"
}

install_package() {
  ensure_writable_prefix
  PACKAGE_PREFIX="$(npm prefix -g)"
  PACKAGE_BIN_DIR="$PACKAGE_PREFIX/bin"
  SOURCE_WRAPPER="$HOME/.local/bin/omnesis"
  PACKAGE_PREFIX_COLLISION=0
  PACKAGE_ENTRY_MANAGED=0
  PACKAGE_WRAPPER_MANAGED=0
  SOURCE_WRAPPER_PRESENT=0
  if [ -e "$SOURCE_WRAPPER" ] || [ -L "$SOURCE_WRAPPER" ]; then SOURCE_WRAPPER_PRESENT=1; fi
  if [ "$SOURCE_WRAPPER_PRESENT" = 1 ] &&
     EXISTING_PACKAGE_PREFIX="$(package_wrapper_prefix "$SOURCE_WRAPPER")" &&
     package_entry_owned_by_prefix "$EXISTING_PACKAGE_PREFIX/bin/omnesis" "$EXISTING_PACKAGE_PREFIX"; then
    NPM_CONFIG_PREFIX="$EXISTING_PACKAGE_PREFIX"
    export NPM_CONFIG_PREFIX
    PACKAGE_PREFIX="$(npm prefix -g)"
    PACKAGE_BIN_DIR="$PACKAGE_PREFIX/bin"
    PACKAGE_WRAPPER_MANAGED=1
  fi
  if same_path_entry "$PACKAGE_BIN_DIR/omnesis" "$SOURCE_WRAPPER"; then
    if package_entry_owned_by_prefix "$SOURCE_WRAPPER" "$PACKAGE_PREFIX"; then
      PACKAGE_ENTRY_MANAGED=1
    else
      PACKAGE_PREFIX_COLLISION=1
      NPM_CONFIG_PREFIX="$HOME/.npm-global"
      export NPM_CONFIG_PREFIX
      mkdir -p "$NPM_CONFIG_PREFIX"
      PACKAGE_PREFIX="$(npm prefix -g)"
      PACKAGE_BIN_DIR="$PACKAGE_PREFIX/bin"
      ! same_path_entry "$PACKAGE_BIN_DIR/omnesis" "$SOURCE_WRAPPER" || \
        fail "The npm package prefix would overwrite $SOURCE_WRAPPER before it can be verified. Choose a different npm prefix and retry."
      warn "npm global prefix shares the reserved source-launcher path — installing under $PACKAGE_PREFIX so that path can be activated without clobbering it."
    fi
  fi
  package_prefix_layout_is_safe "$PACKAGE_PREFIX" || \
    fail "npm package prefix $PACKAGE_PREFIX contains a symlink or non-directory package path; refusing to install."
  package_prefix_directories_are_writable "$PACKAGE_PREFIX" || \
    fail "npm package prefix $PACKAGE_PREFIX has a package directory that is not writable without root."
  SOURCE_WRAPPER_OWNED=0
  SOURCE_WRAPPER_UNSAFE=0
  if [ "$PACKAGE_ENTRY_MANAGED" = 0 ] && [ "$PACKAGE_WRAPPER_MANAGED" = 0 ] && { [ -e "$SOURCE_WRAPPER" ] || [ -L "$SOURCE_WRAPPER" ]; }; then
    if source_wrapper_is_installer_owned; then
      SOURCE_WRAPPER_OWNED=1
      warn "A verified source-install launcher is still at $SOURCE_WRAPPER and may shadow this package install."
    else
      SOURCE_WRAPPER_UNSAFE=1
    fi
  fi
  SPEC="$CLI_PKG@$(dist_tag)"
  if [ -z "${PACKAGE_EXPECTED_VERSION:-}" ]; then
    registry_has_package || fail "Could not resolve the version of $SPEC from the package registry. Check the registry, credentials, and network connection."
  fi
  check_recorded_source_version "$PACKAGE_EXPECTED_VERSION"
  if package_entry_owned_by_prefix "$PACKAGE_BIN_DIR/omnesis" "$PACKAGE_PREFIX"; then
    PRIOR_PACKAGE_VERSION="$(node -e '
      const fs = require("node:fs");
      const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (pkg.name !== "omnesis" || typeof pkg.version !== "string") process.exit(1);
      process.stdout.write(pkg.version);
    ' "$PACKAGE_PREFIX/lib/node_modules/$CLI_PKG/package.json")" || fail "Cannot verify the installed npm package version."
    require_forward_install "$PRIOR_PACKAGE_VERSION" "$PACKAGE_EXPECTED_VERSION"
    SPEC="$CLI_PKG@$PACKAGE_EXPECTED_VERSION"
  elif [ "$SOURCE_WRAPPER_OWNED" = 1 ]; then
    SPEC="$CLI_PKG@$PACKAGE_EXPECTED_VERSION"
  fi
  info "Installing $SPEC globally (native modules fetch their own prebuilds here)..."
  # shellcheck disable=SC2046
  npm_install_global "$SPEC" $(npm_flags)
  OMNESIS_BIN="$PACKAGE_BIN_DIR/omnesis"
  [ -x "$OMNESIS_BIN" ] || fail "npm install succeeded but its direct omnesis binary is missing at $OMNESIS_BIN."
  package_entry_owned_by_prefix "$OMNESIS_BIN" "$PACKAGE_PREFIX" || \
    fail "npm install did not produce a package executable owned by $PACKAGE_PREFIX. The source launcher was left unchanged."
  PACKAGE_INSTALLED_VERSION="$("$OMNESIS_BIN" --version 2>/dev/null || true)"
  [ "$PACKAGE_INSTALLED_VERSION" = "$PACKAGE_EXPECTED_VERSION" ] || \
    fail "The package registry resolved $PACKAGE_EXPECTED_VERSION, but $OMNESIS_BIN reports ${PACKAGE_INSTALLED_VERSION:-(no version)}. The source launcher was left unchanged."
  warn_if_ffmpeg_missing "$PACKAGE_PREFIX/lib/node_modules/$CLI_PKG"
  if [ "$SOURCE_WRAPPER_UNSAFE" = 1 ] && installed_package_wrapper_is_owned; then
    SOURCE_WRAPPER_UNSAFE=0
    PACKAGE_WRAPPER_MANAGED=1
  elif [ "$SOURCE_WRAPPER_UNSAFE" = 1 ]; then
    warn "$SOURCE_WRAPPER exists but is not the exact installer-owned launcher recorded by $CONFIG_DIR/update-state.json or this package prefix. It will not be replaced."
  fi
  if [ "$SOURCE_WRAPPER_PRESENT" = 0 ]; then
    write_new_package_wrapper || \
      fail "Could not create the package launcher at $SOURCE_WRAPPER without overwriting another path."
    PACKAGE_WRAPPER_MANAGED=1
  fi
  if [ "$PACKAGE_ENTRY_MANAGED" = 1 ] || [ "$PACKAGE_WRAPPER_MANAGED" = 1 ]; then
    case ":$PATH:" in
      *":$HOME/.local/bin:"*) ;;
      *)
        PATH_HINT_DIR="$HOME/.local/bin"
        PATH="$HOME/.local/bin:$PATH"
        export PATH
        ;;
    esac
  else
    case ":$PATH:" in
      *":$PACKAGE_BIN_DIR:"*) ;;
      *) warn "$PACKAGE_BIN_DIR is not on your PATH — add it to your shell profile." ;;
    esac
  fi
}

# Atomically record the source checkout's apply transaction. The updater reads
# the same compact JSON file; keeping this in the config dir lets the stable
# launcher inspect it even when npm ci has removed the checkout's node_modules.
write_source_update_state() {
  SOURCE_STATE_PHASE="$1"
  SOURCE_STATE_ROOT="$2"
  SOURCE_STATE_COMMIT="$3"
  SOURCE_STATE_LAST="${4:-}"
  node -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const [configDir, phase, rootDir, commit, lastCompletedCommit] = process.argv.slice(1);
const exactCommit = /^[0-9a-f]{40}$/;
if (!["complete", "applying", "rolling-back"].includes(phase) || !exactCommit.test(commit) || (phase !== "complete" && !exactCommit.test(lastCompletedCommit))) process.exit(1);
const state = phase === "complete"
  ? { version: 1, method: "source", rootDir, phase, commit }
  : { version: 1, method: "source", rootDir, phase, targetCommit: commit, lastCompletedCommit };
const target = path.join(configDir, "update-state.json");
const scratch = path.join(configDir, `.update-state.${process.pid}.${crypto.randomBytes(8).toString("hex")}`);
fs.mkdirSync(configDir, { recursive: true });
let fd;
try {
  fd = fs.openSync(scratch, "wx", 0o600);
  fs.fchmodSync(fd, 0o600);
  fs.writeFileSync(fd, `${JSON.stringify(state)}\n`);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fd = undefined;
  fs.renameSync(scratch, target);
  try {
    const dirFd = fs.openSync(configDir, "r");
    try { try { fs.fsyncSync(dirFd); } catch {} } finally { fs.closeSync(dirFd); }
  } catch {}
} catch (error) {
  if (fd !== undefined) fs.closeSync(fd);
  try { fs.unlinkSync(scratch); } catch {}
  throw error;
}
' "$CONFIG_DIR" "$SOURCE_STATE_PHASE" "$SOURCE_STATE_ROOT" "$SOURCE_STATE_COMMIT" "$SOURCE_STATE_LAST" || fail "Could not durably record the source update state."
}

# Prefer the durable last-known-good build over HEAD after an interrupted
# apply. Invalid, foreign, or absent state proves nothing and falls back to the
# checkout's current commit, which is the best baseline legacy installs have.
source_last_completed_commit() {
  node -e '
const fs = require("node:fs");
const [path, rootDir, fallback] = process.argv.slice(1);
let commit = fallback;
try {
  const state = JSON.parse(fs.readFileSync(path, "utf8"));
  // The same checkout can be spelled two ways (macOS resolves /var to
  // /private/var), so the record matches by the folder it names.
  const real = (value) => {
    try {
      return fs.realpathSync(value);
    } catch {
      return value;
    }
  };
  if (
    state?.version === 1 &&
    state?.method === "source" &&
    typeof state?.rootDir === "string" &&
    real(state.rootDir) === real(rootDir)
  ) {
    const candidate = state.phase === "complete"
      ? state.commit
      : state.phase === "runtime-starting"
        ? state.targetCommit
        : ["applying", "rolling-back"].includes(state.phase)
        ? state.lastCompletedCommit
        : null;
    if (/^[0-9a-f]{40}$/.test(candidate)) commit = candidate;
  }
} catch {}
process.stdout.write(commit);
' "$CONFIG_DIR/update-state.json" "$1" "$2"
}

# The product version the source checkout records at one commit, or nothing
# when that commit's CLI manifest cannot be read.
source_version_at() {
  git -C "${2:-$SOURCE_DIR}" show "$1:packages/cli/package.json" 2>/dev/null | node -e '
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const version = JSON.parse(input).version;
    if (typeof version === "string") process.stdout.write(version);
  } catch {}
});
' || true
}

# Succeeds when product version $1 is newer than $2, by the rule `omnesis
# update` applies: an optional leading "v" and pre-release suffix are accepted,
# the suffix does not change the order, and an unreadable version is never newer.
version_is_newer() {
  node -e '
const parse = (value) => {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\w.-]+)?$/.exec(
    value.trim().replace(/^v/, ""),
  );
  return match ? match.slice(1, 4).map(Number) : null;
};
const [left, right] = process.argv.slice(1).map(parse);
if (!left || !right) process.exit(1);
for (let i = 0; i < 3; i++) {
  if (left[i] !== right[i]) process.exit(left[i] > right[i] ? 0 : 1);
}
process.exit(1);
' -- "$1" "$2"
}

shell_single_quote() {
  printf "'"
  printf '%s' "$1" | sed "s/'/'\"'\"'/g"
  printf "'"
}

write_source_update_lock_helper() {
  # A later npm install needs ~/.local to be writable only by its owner,
  # even with umask 002. Leave existing directory permissions unchanged.
  LOCK_LIB_DIR="$HOME/.local/lib/omnesis"
  ( umask 077; mkdir -p "$LOCK_LIB_DIR" )
  UPDATE_LOCK_HELPER="$LOCK_LIB_DIR/update-lock.cjs"
  UPDATE_LOCK_HELPER_TMP="$(mktemp "$LOCK_LIB_DIR/.update-lock.XXXXXX")" || fail "Could not create the update lock helper."
  chmod 600 "$UPDATE_LOCK_HELPER_TMP"
  cat > "$UPDATE_LOCK_HELPER_TMP" <<'EOF'
#!/usr/bin/env node
"use strict";
const crypto = require("node:crypto");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const [command, configDir, value, pidArg, waitArg] = process.argv.slice(2);
const lockDir = path.join(configDir || "", "update.lock");
const ownerPath = path.join(lockDir, "owner.json");
const claimPrefix = ".claim-";
const staleMs = 30000;
function processStart(pid) {
  if (process.platform === "darwin") {
    try { return childProcess.execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim(); }
    catch { return null; }
  }
  if (process.platform !== "linux") return null;
  try {
    const bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    const close = stat.lastIndexOf(")");
    const start = stat.slice(close + 2).split(" ")[19];
    return bootId && start ? bootId + ":" + start : null;
  } catch { return null; }
}
function readOwner() {
  try {
    if (!fs.lstatSync(ownerPath).isFile()) return null;
    const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8"));
    if (owner.version !== 1 || typeof owner.id !== "string" || typeof owner.owner !== "string" ||
        !Number.isInteger(owner.pid) || (typeof owner.processStart !== "string" && owner.processStart !== null) ||
        typeof owner.startedAt !== "string" || typeof owner.updatedAt !== "string" ||
        typeof owner.currentStep !== "string" ||
        (owner.processGroupPid !== undefined &&
          (!Number.isInteger(owner.processGroupPid) || owner.processGroupPid <= 0 ||
            (typeof owner.processGroupStart !== "string" && owner.processGroupStart !== null))) ||
        (owner.processGroupPid === undefined && owner.processGroupStart !== undefined) ||
        (owner.returnTo !== undefined && !validReturnOwner(owner.returnTo))) return null;
    return owner;
  } catch { return null; }
}
function validReturnOwner(owner) {
  return owner && typeof owner === "object" && typeof owner.id === "string" &&
    typeof owner.owner === "string" && Number.isInteger(owner.pid) &&
    (typeof owner.processStart === "string" || owner.processStart === null) &&
    typeof owner.startedAt === "string";
}
function alive(owner) {
  try { process.kill(owner.pid, 0); } catch (error) { if (error?.code !== "EPERM") return false; }
  return owner.processStart === null || processStart(owner.pid) === owner.processStart;
}
function groupAlive(owner) {
  if (!Number.isInteger(owner.processGroupPid) || process.platform === "win32") return false;
  try { process.kill(-owner.processGroupPid, 0); return true; }
  catch (error) { return error?.code !== "ESRCH"; }
}
function replaceJson(target, value) {
  const scratch = target + "." + crypto.randomUUID() + ".tmp";
  try {
    fs.writeFileSync(scratch, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(scratch, target);
  } catch (error) {
    try { fs.unlinkSync(scratch); } catch {}
    throw error;
  }
}
function readClaim(target) {
  try {
    const claim = JSON.parse(fs.readFileSync(target, "utf8"));
    if (claim.version !== 1 || !["choosing", "waiting"].includes(claim.state) ||
        !Number.isSafeInteger(claim.ticket) || claim.ticket < 0 || !Number.isInteger(claim.pid) ||
        (typeof claim.processStart !== "string" && claim.processStart !== null)) return null;
    return claim;
  } catch { return null; }
}
function claimGuard() {
  const name = claimPrefix + crypto.randomUUID();
  const claim = path.join(lockDir, name);
  const identity = { version: 1, state: "choosing", ticket: 0,
    pid: process.pid, processStart: processStart(process.pid) };
  try { fs.writeFileSync(claim, JSON.stringify(identity) + "\n", { flag: "wx", mode: 0o600 }); }
  catch { return null; }
  let ticket = 1;
  try {
    const contenders = fs.readdirSync(lockDir).filter((entry) => entry.startsWith(claimPrefix));
    for (const entry of contenders) {
      if (entry === name) continue;
      discardStaleClaim(path.join(lockDir, entry));
      const other = readClaim(path.join(lockDir, entry));
      if (other?.state === "waiting") ticket = Math.max(ticket, other.ticket + 1);
    }
    identity.state = "waiting";
    identity.ticket = ticket;
    replaceJson(claim, identity);
  } catch { releaseGuard(claim); return null; }
  for (let attempt = 0; attempt < 250; attempt += 1) {
    let contenders;
    try {
      contenders = fs.readdirSync(lockDir).filter((entry) => entry.startsWith(claimPrefix));
      for (const entry of contenders) {
        if (entry === name) continue;
        discardStaleClaim(path.join(lockDir, entry));
      }
      contenders = fs.readdirSync(lockDir).filter((entry) => entry.startsWith(claimPrefix));
    }
    catch { releaseGuard(claim); return null; }
    if (!contenders.includes(name)) { releaseGuard(claim); return null; }
    let blocked = false;
    for (const entry of contenders) {
      if (entry === name) continue;
      const other = readClaim(path.join(lockDir, entry));
      if (!other || other.state === "choosing" || other.ticket < ticket ||
          (other.ticket === ticket && entry < name)) { blocked = true; break; }
    }
    if (!blocked) return claim;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  releaseGuard(claim);
  return null;
}
function discardStaleClaim(candidate) {
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile()) return;
    const age = Date.now() - stat.mtimeMs;
    if (age < staleMs) return;
    try {
      const holder = JSON.parse(fs.readFileSync(candidate, "utf8"));
      if (alive(holder)) return;
    } catch {}
    fs.unlinkSync(candidate);
  } catch {}
}
function releaseGuard(claim) { try { fs.unlinkSync(claim); } catch {} }
function lockGeneration() {
  try {
    const stat = fs.lstatSync(lockDir);
    return stat.isDirectory()
      ? { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs, mtimeMs: stat.mtimeMs }
      : null;
  } catch { return null; }
}
function sameGeneration(a, b) {
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
}
// Retire the lock directory under the claim guard. A caller that judged the
// lock stale passes what it observed: the directory, its owner and its age.
// The guard then retires only that same directory with that same owner, still
// stale, so a successor that replaced it in between, even one that has not
// written its owner file yet, is never retired on an older observation.
function retire(expectedId, stale = null, generation = stale?.generation) {
  const claim = claimGuard();
  if (!claim) return expectedId && readOwner()?.id !== expectedId ? "not-owner" : "busy";
  const owner = readOwner();
  if (expectedId && owner?.id !== expectedId) { releaseGuard(claim); return "not-owner"; }
  if (generation && !sameGeneration(lockGeneration(), generation)) { releaseGuard(claim); return "busy"; }
  if (stale) {
    const updated = owner ? Date.parse(owner.updatedAt) : stale.updated;
    const age = Date.now() - updated;
    if ((owner?.id ?? null) !== stale.ownerId || (Number.isFinite(updated) && age < staleMs) ||
        (owner && (alive(owner) || groupAlive(owner)))) {
      releaseGuard(claim);
      return "busy";
    }
  }
  const retired = lockDir + ".retired-" + process.pid + "-" + crypto.randomUUID();
  try {
    if (!fs.lstatSync(lockDir).isDirectory()) {
      releaseGuard(claim);
      return expectedId && readOwner()?.id !== expectedId ? "not-owner" : "busy";
    }
    fs.renameSync(lockDir, retired);
  } catch {
    releaseGuard(claim);
    return expectedId && readOwner()?.id !== expectedId ? "not-owner" : "busy";
  }
  // The lock is free once renamed; a leftover retired directory is only litter.
  try { fs.rmSync(retired, { recursive: true, force: true }); } catch {}
  return "retired";
}
if (command === "adopt") {
  if (!configDir || typeof value !== "string" || !value || !/^\d+$/.test(pidArg || "")) process.exit(64);
  const claim = claimGuard();
  if (!claim) process.exit(73);
  try {
    const owner = readOwner();
    if (!owner || owner.id !== value) {
      process.stderr.write("The update lock hand-off is no longer valid; start the update again.\n");
      process.exitCode = 73;
    } else {
      const pid = Number(pidArg);
      owner.returnTo = owner.returnTo || { id: owner.id, owner: owner.owner, pid: owner.pid,
        processStart: owner.processStart, startedAt: owner.startedAt };
      owner.id = crypto.randomUUID();
      owner.owner = "source update recovery";
      owner.pid = pid;
      owner.processStart = processStart(pid);
      owner.updatedAt = new Date().toISOString();
      owner.currentStep = "restoring source dependencies";
      replaceJson(ownerPath, owner);
      process.stdout.write(owner.id);
    }
  } finally { releaseGuard(claim); }
  process.exit(process.exitCode || 0);
}
if (command === "heartbeat" || command === "heartbeat-loop") {
  function heartbeat() {
    const claim = claimGuard();
    if (!claim) return 73;
    try {
      const owner = readOwner();
      if (!owner || owner.id !== value || (command === "heartbeat-loop" && !alive(owner))) return 73;
      owner.updatedAt = new Date().toISOString();
      replaceJson(ownerPath, owner);
      return 0;
    } finally { releaseGuard(claim); }
  }
  if (command === "heartbeat") process.exit(heartbeat());
  // One owned process holds the timer, so stopping it cannot strand a sleeping
  // grandchild with the installer's output pipes open. Handle shutdown between
  // ticks, after the synchronous claim's finally block has released its guard.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => process.exit(0));
  setInterval(() => {
    const status = heartbeat();
    if (status !== 0) process.exit(status);
  }, 5000);
  return;
}
if (command === "release") {
  if (typeof value !== "string" || !value) process.exit(64);
  process.exit(retire(value) === "busy" ? 73 : 0);
}
if (command !== "acquire" || !configDir || !value || !/^\d+$/.test(pidArg || "") ||
    (waitArg !== undefined && !/^\d+$/.test(waitArg))) process.exit(64);
fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
function tryAcquire() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let made = false;
    let created = null;
    try {
      fs.mkdirSync(lockDir, { mode: 0o700 });
      made = true;
      created = lockGeneration();
      const now = new Date().toISOString();
      const pid = Number(pidArg);
      const owner = { version: 1, id: crypto.randomUUID(), owner: value, pid,
        processStart: processStart(pid), startedAt: now, updatedAt: now, currentStep: value };
      replaceJson(ownerPath, owner);
      process.stdout.write(owner.id);
      process.exit(0);
    } catch (error) {
      if (made) {
        // A directory that vanished before it held its owner was retired by
        // another process: contend again instead of failing.
        if (error?.code === "ENOENT") continue;
        if (created) retire(undefined, null, created);
        throw error;
      }
      if (error?.code !== "EEXIST") throw error;
      const generation = lockGeneration();
      const owner = readOwner();
      // Another process retired the lock between the two steps above: contend
      // again rather than judge a directory that is no longer there.
      if (!generation) continue;
      const updated = owner ? Date.parse(owner.updatedAt) : generation.mtimeMs;
      const age = Date.now() - updated;
      if ((Number.isFinite(updated) && age < staleMs) || (owner && (alive(owner) || groupAlive(owner)))) {
        return { owner, exhausted: false };
      }
      if (retire(owner?.id, { ownerId: owner?.id ?? null, updated, generation }) !== "retired") continue;
    }
  }
  return { owner: null, exhausted: true };
}
// A wait polls until the holder releases the lock or is proven dead by the
// stale-lock rules above, and gives up once the requested minutes have passed.
const waitMinutes = Number(waitArg || 0);
const waitUntil = Date.now() + waitMinutes * 60000;
let waiting = false;
for (;;) {
  const busy = tryAcquire();
  const holder = busy.owner ? busy.owner.owner + " (PID " + busy.owner.pid + ")" : "another update";
  const detail = busy.owner
    ? holder + ", started " + busy.owner.startedAt + ", currently " + busy.owner.currentStep
    : "another update";
  if (Date.now() >= waitUntil) {
    if (waiting) {
      process.stderr.write("Another Omnesis update was still running on this host after waiting " +
        waitMinutes + " minute" + (waitMinutes === 1 ? "" : "s") + ": " + detail + ".\n");
    } else if (busy.exhausted) {
      process.stderr.write("Another Omnesis update holds this host lock.\n");
    } else {
      process.stderr.write("Another Omnesis update is running on this host: " + detail + ".\n");
    }
    process.exit(73);
  }
  if (!waiting) {
    waiting = true;
    process.stderr.write("Waiting for " + holder + " to finish...\n");
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, Math.min(2000, waitUntil - Date.now())));
}
EOF
  chmod 755 "$UPDATE_LOCK_HELPER_TMP"
  node -e '
const fs = require("node:fs");
const [scratch, target, dir] = process.argv.slice(1);
const fd = fs.openSync(scratch, "r");
try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
fs.renameSync(scratch, target);
try {
  const dirFd = fs.openSync(dir, "r");
  try { try { fs.fsyncSync(dirFd); } catch {} } finally { fs.closeSync(dirFd); }
} catch {}
' "$UPDATE_LOCK_HELPER_TMP" "$UPDATE_LOCK_HELPER" "$LOCK_LIB_DIR" || fail "Could not atomically install the update lock helper."
  UPDATE_LOCK_HELPER_TMP=""
}

# Render the stable source front door. Keeping the renderer separate lets a
# package migration compare an existing launcher byte-for-byte before it
# replaces anything at the same path.
# The with_npm_trust the current source launcher carries.
render_source_npm_trust() {
  cat <<EOF
# The installer's npm trust preload; see with_npm_trust in the installer.
with_npm_trust() {
${SOURCE_NATIVE_FLAGS}  NPM_TRUST_DIR="\$(mktemp -d)" || return 1
  cat >"\$NPM_TRUST_DIR/distrust-roots.mjs" <<'NPM_TRUST_EOF'
$(npm_trust_preload)
NPM_TRUST_EOF
  NPM_TRUST_URL="file://\$(printf '%s' "\$NPM_TRUST_DIR/distrust-roots.mjs" | sed 's/%/%25/g; s/ /%20/g; s/#/%23/g; s/?/%3F/g')"
  NODE_OPTIONS="\${NODE_OPTIONS:+\$NODE_OPTIONS }--import=\$NPM_TRUST_URL" "\$@"
  NPM_TRUST_STATUS=\$?
  rm -rf "\$NPM_TRUST_DIR"
  return "\$NPM_TRUST_STATUS"
}
EOF
}

# The current source launcher's way for a daemon to finish a rollback; kept
# byte-identical to packages/cli/src/update/source-launcher.ts.
render_source_daemon_recovery() {
  cat <<'EOF'
# A daemon its service manager starts cannot run 'omnesis update', and exiting
# on every start leaves the machine down until someone does. When an update
# left its record unfinished and nothing holds the update lock, such a daemon
# finishes the rollback itself: the last completed commit, its dependencies and
# its build, then the record, and it starts on the release it ran before. A
# recovery that fails is tried again no sooner than 15 minutes later, so a
# service that restarts every few seconds does not reinstall every few seconds.
UPDATE_DAEMON_RECOVERY=0
UPDATE_RECOVERY_MARKER="$RUNTIME_CONFIG_DIR/update-recovery-attempt"
daemon_recovery() {
  case "${1:-} ${2:-}" in
    "gateway serve"|"collector run") ;;
    *) return 1 ;;
  esac
  if [ "$UPDATE_PHASE" != "applying" ] && [ "$UPDATE_PHASE" != "rolling-back" ]; then return 1; fi
  if [ -n "$(find "$UPDATE_RECOVERY_MARKER" -mmin -15 2>/dev/null)" ]; then
    printf '%s\n' "Restoring the last completed release was attempted less than 15 minutes ago and did not finish. It is tried again when this service starts after that." >&2
    return 1
  fi
  : > "$UPDATE_RECOVERY_MARKER" || return 1
  UPDATE_DAEMON_RECOVERY=1
  printf '%s\n' "A source update did not finish. Restoring the last completed release before starting..." >&2
}
EOF
}

render_source_current_node_selection() {
  cat <<'EOF'
# Prefer a supported Node, including Homebrew's keg-only Node 24.
omnesis_node_supported() {
  "$1" -e 'const v=process.versions.node; const [a,b,c]=v.split(".").map(Number); process.exit(/^\d+\.\d+\.\d+$/.test(v) && ((a===24 && (b>22 || (b===22 && c>=1))) || (a===26 && (b>12 || (b===12 && c>=1))) || a>26) ? 0 : 1)' >/dev/null 2>&1
}
if ! omnesis_node_supported node; then
  for HOMEBREW_NODE_PREFIX in "${HOMEBREW_PREFIX:-}" /opt/homebrew /usr/local /home/linuxbrew/.linuxbrew; do
    if [ -n "$HOMEBREW_NODE_PREFIX" ] && omnesis_node_supported "$HOMEBREW_NODE_PREFIX/opt/node@24/bin/node"; then
      PATH="$HOMEBREW_NODE_PREFIX/opt/node@24/bin:$PATH"
      export PATH
      break
    fi
  done
fi
if ! omnesis_node_supported node; then
  printf '%s\n' "Omnesis requires Node >=24.22.1 <25 or >=26.12.1. Upgrade Node, select it on PATH, and retry. No update has been started." >&2
  exit 1
fi
EOF
}

render_source_legacy_node_selection() {
  cat <<'EOF'
# Homebrew installs node@24 keg-only. When the caller's PATH has no Node 24 or
# newer, run that keg instead.
case "$(node --version 2>/dev/null)" in
  v2[4-9].*|v[3-9][0-9].*|v[1-9][0-9][0-9].*) ;;
  *)
    for HOMEBREW_NODE_PREFIX in "${HOMEBREW_PREFIX:-}" /opt/homebrew /usr/local /home/linuxbrew/.linuxbrew; do
      if [ -n "$HOMEBREW_NODE_PREFIX" ] && [ -x "$HOMEBREW_NODE_PREFIX/opt/node@24/bin/node" ]; then
        PATH="$HOMEBREW_NODE_PREFIX/opt/node@24/bin:$PATH"
        export PATH
        break
      fi
    done
    ;;
esac
EOF
}

render_source_wrapper() {
  SOURCE_ROOT="$1"
  SOURCE_DEPENDENCY_KIND=f
  SOURCE_DEPENDENCY_PATH=node_modules/tsx/dist/loader.mjs
  SOURCE_CLI_COMMAND='node --import "$SOURCE_LOADER_URL"'
  # The legacy launcher stays byte-identical to the one v0.6.0 wrote, so only
  # the current one runs its npm ci with the trust preload; see with_npm_trust.
  NPM_TRUST_RUN='with_npm_trust '
  # Only the current launcher lets a daemon finish a rollback; see daemon_recovery.
  UPDATE_REFUSAL_GUARD='[ "${1:-}" != "update" ] && ! daemon_recovery "$@"'
  DAEMON_RECOVERY_FUNCTION="$(render_source_daemon_recovery)
"
  SOURCE_RUNTIME_AUTHORITY='# Only an installed source launcher grants production runtime authority.
OMNESIS_RUNTIME_MODE="${OMNESIS_RUNTIME_MODE-production}"
export OMNESIS_RUNTIME_MODE
'
  # The legacy bootstrap must remain byte-identical to its released owner.
  # Installation selects a supported Node before either renderer is used.
  SOURCE_NODE_SELECTION="$(render_source_current_node_selection)"
  SOURCE_FORWARD_PHASE_PARSER='  else if (state.phase === "runtime-starting" && exactCommit.test(state.targetCommit) && exactCommit.test(state.lastCompletedCommit)) {
    process.stdout.write(state.phase + String.fromCharCode(10) + state.targetCommit);
  }
'
  SOURCE_FORWARD_PHASE_GUARD="$(cat <<'SOURCE_FORWARD_GUARD_EOF'
  elif [ "$UPDATE_PHASE" = "runtime-starting" ]; then
    CURRENT_COMMIT="$(git -C "$SOURCE_ROOT" rev-parse HEAD 2>/dev/null || true)"
    if [ "$CURRENT_COMMIT" != "$UPDATE_LAST_COMPLETED" ]; then
      printf '%s\n' "The target may have written forward-only state. Restore the target checkout and repair forward; automatic rollback is refused." >&2
      exit 1
    fi
SOURCE_FORWARD_GUARD_EOF
)
"
  SOURCE_NATIVE_FLAGS=""
  case "${2:-current}" in
    current)
      SOURCE_NATIVE_FLAGS='  if [ "$1" = npm ] && [ "$(uname -s)" = Linux ]; then export CFLAGS="${CFLAGS:+$CFLAGS }-D_GNU_SOURCE"; fi
'
      ;;
    previous) ;;
    legacy)
      SOURCE_NODE_SELECTION="$(render_source_legacy_node_selection)"
      SOURCE_DEPENDENCY_KIND=x
      SOURCE_DEPENDENCY_PATH=node_modules/.bin/tsx
      SOURCE_CLI_COMMAND='"$SOURCE_ROOT/node_modules/.bin/tsx"'
      NPM_TRUST_RUN=""
      NPM_TRUST_FUNCTION=""
      UPDATE_REFUSAL_GUARD='[ "${1:-}" != "update" ]'
      DAEMON_RECOVERY_FUNCTION=""
      SOURCE_RUNTIME_AUTHORITY=""
      SOURCE_FORWARD_PHASE_PARSER=""
      SOURCE_FORWARD_PHASE_GUARD=""
      ;;
    *) return 1 ;;
  esac
  if [ -n "$NPM_TRUST_RUN" ]; then
    NPM_TRUST_FUNCTION="$(render_source_npm_trust)
"
  fi
  SOURCE_ROOT_LITERAL="$(shell_single_quote "$SOURCE_ROOT")"
  CONFIG_DIR_LITERAL="$(shell_single_quote "$CONFIG_DIR")"
  UPDATE_LOCK_HELPER_LITERAL="$(shell_single_quote "$UPDATE_LOCK_HELPER")"
  cat <<EOF
#!/bin/sh
SOURCE_ROOT=$SOURCE_ROOT_LITERAL
DEFAULT_CONFIG_DIR=$CONFIG_DIR_LITERAL
UPDATE_LOCK_HELPER=$UPDATE_LOCK_HELPER_LITERAL
${SOURCE_NODE_SELECTION}
${SOURCE_RUNTIME_AUTHORITY}RUNTIME_CONFIG_DIR="\${OMNESIS_CONFIG_DIR:-\$DEFAULT_CONFIG_DIR}"
UPDATE_LOCK_ACQUIRED=0
UPDATE_LOCK_HANDOFF=0
UPDATE_LOCK_HEARTBEAT_PID=""
UPDATE_COMMAND="\${1:-}"
UPDATE_LOCK_WAIT_MINUTES=""
if [ "\$UPDATE_COMMAND" = "update" ]; then
  UPDATE_PREVIOUS_ARG=""
  for UPDATE_ARG in "\$@"; do
    if [ "\$UPDATE_PREVIOUS_ARG" = "--wait-for-lock" ]; then UPDATE_LOCK_WAIT_MINUTES="\$UPDATE_ARG"; fi
    case "\$UPDATE_ARG" in
      --wait-for-lock=*) UPDATE_LOCK_WAIT_MINUTES="\${UPDATE_ARG#--wait-for-lock=}" ;;
    esac
    UPDATE_PREVIOUS_ARG="\$UPDATE_ARG"
  done
  case "\$UPDATE_LOCK_WAIT_MINUTES" in
    ''|*[!0-9]*) UPDATE_LOCK_WAIT_MINUTES="" ;;
  esac
fi
stop_update_lock_heartbeat() {
  if [ -n "\$UPDATE_LOCK_HEARTBEAT_PID" ]; then
    kill "\$UPDATE_LOCK_HEARTBEAT_PID" >/dev/null 2>&1 || true
    wait "\$UPDATE_LOCK_HEARTBEAT_PID" 2>/dev/null || true
    UPDATE_LOCK_HEARTBEAT_PID=""
  fi
}
release_update_lock() {
  stop_update_lock_heartbeat
  if [ "\$UPDATE_LOCK_ACQUIRED" = "1" ]; then
    if node "\$UPDATE_LOCK_HELPER" release "\$RUNTIME_CONFIG_DIR" "\$OMNESIS_UPDATE_LOCK_ID" >/dev/null 2>&1; then
      UPDATE_LOCK_ACQUIRED=0
    else
      return 73
    fi
  fi
}
finish_update_lock() {
  UPDATE_STATUS="\$1"
  trap - EXIT HUP INT TERM
  if ! release_update_lock; then
    printf '%s\n' "Could not release the source update lock; retry after the active lock operation finishes." >&2
    exit 73
  fi
  exit "\$UPDATE_STATUS"
}
acquire_update_lock() {
  if [ -n "\${OMNESIS_UPDATE_LOCK_ID:-}" ]; then
    OMNESIS_UPDATE_LOCK_ID="\$(node "\$UPDATE_LOCK_HELPER" adopt "\$RUNTIME_CONFIG_DIR" "\$OMNESIS_UPDATE_LOCK_ID" "\$\$")" || exit \$?
  else
    OMNESIS_UPDATE_LOCK_ID="\$(node "\$UPDATE_LOCK_HELPER" acquire "\$RUNTIME_CONFIG_DIR" "source update" "\$\$" \${UPDATE_LOCK_WAIT_MINUTES:+"\$UPDATE_LOCK_WAIT_MINUTES"})" || exit \$?
  fi
  UPDATE_LOCK_ACQUIRED=1
  if [ "\$UPDATE_COMMAND" = "update" ]; then UPDATE_LOCK_HANDOFF=1; fi
  export OMNESIS_UPDATE_LOCK_ID
  node "\$UPDATE_LOCK_HELPER" heartbeat-loop "\$RUNTIME_CONFIG_DIR" "\$OMNESIS_UPDATE_LOCK_ID" &
  UPDATE_LOCK_HEARTBEAT_PID=\$!
  trap 'finish_update_lock \$?' EXIT
  trap 'finish_update_lock 129' HUP
  trap 'finish_update_lock 130' INT
  trap 'finish_update_lock 143' TERM
}
read_update_phase() {
  UPDATE_PHASE=""
  if [ -f "\$RUNTIME_CONFIG_DIR/update-state.json" ]; then
    UPDATE_PHASE="\$(node -e '
const fs = require("node:fs");
const [path, rootDir] = process.argv.slice(1);
try {
  const state = JSON.parse(fs.readFileSync(path, "utf8"));
  const exactCommit = /^[0-9a-f]{40}$/;
  if (state?.version !== 1 || state?.method !== "source" || state?.rootDir !== rootDir) throw new Error();
  if (state.phase === "complete" && exactCommit.test(state.commit)) process.stdout.write("complete" + String.fromCharCode(10) + state.commit);
${SOURCE_FORWARD_PHASE_PARSER}  else if (["applying", "rolling-back"].includes(state.phase) && exactCommit.test(state.targetCommit) && exactCommit.test(state.lastCompletedCommit)) {
    process.stdout.write(state.phase + String.fromCharCode(10) + state.lastCompletedCommit);
  } else throw new Error();
} catch { process.stdout.write("invalid"); }
' "\$RUNTIME_CONFIG_DIR/update-state.json" "\$SOURCE_ROOT" 2>/dev/null || true)"
  fi
  UPDATE_LAST_COMPLETED="\$(printf '%s\n' "\$UPDATE_PHASE" | sed -n '2p')"
  UPDATE_PHASE="\$(printf '%s\n' "\$UPDATE_PHASE" | sed -n '1p')"
  if [ "\$UPDATE_PHASE" = "invalid" ]; then
    printf '%s\n' "The source update state is invalid. Re-run the source installer to repair it." >&2
    exit 1
  fi
  if [ "\$UPDATE_PHASE" = "complete" ]; then
    CURRENT_COMMIT="\$(git -C "\$SOURCE_ROOT" rev-parse HEAD 2>/dev/null || true)"
    if [ "\$CURRENT_COMMIT" != "\$UPDATE_LAST_COMPLETED" ]; then UPDATE_PHASE="mismatch"; fi
${SOURCE_FORWARD_PHASE_GUARD}  fi
}
update_unfinished() {
  [ "\$UPDATE_PHASE" = "applying" ] || [ "\$UPDATE_PHASE" = "rolling-back" ] || [ "\$UPDATE_PHASE" = "mismatch" ]
}
${NPM_TRUST_FUNCTION}# The node-gyp header check the installer runs before each npm ci; see
# prepare_node_gyp_headers in the installer.
prepare_node_gyp_headers() {
  ( cd "\$1" && ${NPM_TRUST_RUN}node -e 'const fs = require("fs"), os = require("os"), path = require("path");
const option = (name) => ["npm_package_config_node_gyp_", "npm_config_"].map((prefix) =>
  Object.entries(process.env).find(([key]) => key.toLowerCase() === prefix + name)?.[1]).find(Boolean) || "";
if (option("nodedir")) process.exit(0);
const cache = option("devdir").replace(/^~/, os.homedir()) || (process.platform === "darwin"
  ? path.join(os.homedir(), "Library", "Caches", "node-gyp")
  : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "node-gyp"));
const dir = path.join(cache, process.versions.node);
const whole = () => ["installVersion", "include/node/node.h", "include/node/node_api.h",
  "include/node/common.gypi", "include/node/config.gypi"].every((file) => {
  try {
    const text = fs.readFileSync(path.join(dir, file), "utf8").trim();
    return text !== "" && (!file.endsWith(".gypi") || text.endsWith("}"));
  } catch {
    return false;
  }
});
if (whole()) process.exit(0);
if (fs.existsSync(dir)) console.error("The node-gyp headers for Node " + process.versions.node + " in " + dir + " are incomplete; fetching them again.");
fs.rmSync(dir, { recursive: true, force: true });
const gyp = process.argv[1];
if (gyp && fs.existsSync(gyp)) {
  require("child_process").spawnSync(process.execPath, [gyp, "install", "--ensure"], { stdio: "ignore", timeout: 180000 });
}
if (!whole()) fs.rmSync(dir, { recursive: true, force: true });' "\$(npm config get node-gyp 2>/dev/null)" ) || true
}
# npm installs over the node_modules a workspace checkout already has, and
# an install over another build's tree can fail the same way on every run.
# A failed install is retried once from an empty node_modules.
install_source_dependencies() {
  prepare_node_gyp_headers "\$SOURCE_ROOT"
  ( cd "\$SOURCE_ROOT" && ${NPM_TRUST_RUN}npm ci ) && return 0
  printf '%s\n' "Installing dependencies failed; installing them again from an empty node_modules..." >&2
  rm -rf "\$SOURCE_ROOT/node_modules" || return 1
  prepare_node_gyp_headers "\$SOURCE_ROOT"
  ( cd "\$SOURCE_ROOT" && ${NPM_TRUST_RUN}npm ci )
}
${DAEMON_RECOVERY_FUNCTION}read_update_phase
if update_unfinished; then
  if $UPDATE_REFUSAL_GUARD; then
    printf '%s\n' "A source update did not finish. Run 'omnesis update' before starting another command." >&2
    printf '%s\n' "If its build was killed for lack of memory, first stop the collector and gateway (systemctl --user stop omnesis-collector omnesis-gateway on Linux, launchctl bootout on macOS)." >&2
    exit 1
  fi
  acquire_update_lock
  # An update this one waited for may have finished in the meantime.
  read_update_phase
fi
if update_unfinished; then
  if [ -n "\$(git -C "\$SOURCE_ROOT" status --porcelain)" ]; then
    printf '%s\n' "The source checkout has local changes after the interrupted update. Preserve or discard them explicitly before retrying." >&2
    exit 1
  fi
  printf '%s\n' "Source update recovery: restoring the last completed CLI before retrying..." >&2
  git -C "\$SOURCE_ROOT" checkout --detach "\$UPDATE_LAST_COMPLETED" >/dev/null || {
    printf '%s\n' "Could not restore the last completed source commit. Re-run the source installer." >&2
    exit 1
  }
  install_source_dependencies || {
    printf '%s\n' "Could not restore source dependencies. Re-run this command or the source installer." >&2
    exit 1
  }
elif [ ! -$SOURCE_DEPENDENCY_KIND "\$SOURCE_ROOT/$SOURCE_DEPENDENCY_PATH" ]; then
  if [ "\$UPDATE_LOCK_ACQUIRED" != "1" ]; then acquire_update_lock; fi
  if [ ! -$SOURCE_DEPENDENCY_KIND "\$SOURCE_ROOT/$SOURCE_DEPENDENCY_PATH" ]; then
    printf '%s\n' "Source recovery: restoring missing CLI dependencies before continuing..." >&2
    install_source_dependencies || {
      printf '%s\n' "Could not restore source dependencies. Re-run this command or the source installer." >&2
      exit 1
    }
  fi
fi
EOF
  if [ "${2:-current}" = current ]; then
    cat <<'SOURCE_LOADER_EOF'
# Import the loader in the daemon itself: the tsx CLI parent force-kills a
# slow signal handler before the daemon's graceful shutdown can complete.
SOURCE_LOADER_URL="$(node -e 'process.stdout.write(require("node:url").pathToFileURL(process.argv[1]).href)' "$SOURCE_ROOT/node_modules/tsx/dist/loader.mjs")" || exit 1
if [ "$UPDATE_DAEMON_RECOVERY" = "1" ]; then
  node --import "$SOURCE_LOADER_URL" "$SOURCE_ROOT/packages/cli/src/index.ts" update finish-rollback >&2 || {
    printf '%s\n' "Could not restore the last completed release. Run 'omnesis update' on this machine; this service tries again in 15 minutes." >&2
    exit 1
  }
  rm -f "$UPDATE_RECOVERY_MARKER"
fi
SOURCE_LOADER_EOF
  fi
  cat <<EOF
if [ "\$UPDATE_LOCK_HANDOFF" = "1" ]; then
  $SOURCE_CLI_COMMAND "\$SOURCE_ROOT/packages/cli/src/index.ts" "\$@"
  UPDATE_STATUS=\$?
  finish_update_lock "\$UPDATE_STATUS"
fi
if [ "\$UPDATE_LOCK_ACQUIRED" = "1" ]; then
  if ! release_update_lock; then
    printf '%s\n' "Could not release the source recovery lock; retry after the active lock operation finishes." >&2
    trap - EXIT HUP INT TERM
    exit 73
  fi
  trap - EXIT HUP INT TERM
fi
exec $SOURCE_CLI_COMMAND "\$SOURCE_ROOT/packages/cli/src/index.ts" "\$@"
EOF
}

# After dependencies and build succeed, the installed release is authoritative:
# old CLIs require their exact canonical launcher for update and migration.
render_installed_source_wrapper() {
  INSTALLED_RENDERER_PATH=packages/cli/src/update/source-launcher.ts
  INSTALLED_RENDERER_ENTRY="$(git -C "$1" ls-tree --name-only HEAD -- "$INSTALLED_RENDERER_PATH")" || return 1
  if [ -z "$INSTALLED_RENDERER_ENTRY" ]; then
    # Releases predating this export keep their legacy front door. Check the
    # actual target tree, so a deleted modern helper cannot trigger fallback.
    render_source_wrapper "$1" legacy
    return
  fi
  [ "$INSTALLED_RENDERER_ENTRY" = "$INSTALLED_RENDERER_PATH" ] || return 1
  INSTALLED_LOADER_URL="$(node -e 'process.stdout.write(require("node:url").pathToFileURL(process.argv[1]).href)' "$1/node_modules/tsx/dist/loader.mjs")" || return 1
  node --import "$INSTALLED_LOADER_URL" --input-type=module - "$1" "$CONFIG_DIR" "$UPDATE_LOCK_HELPER" <<'SOURCE_RENDERER_EOF'
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, config, helper] = process.argv.slice(2);
const { sourceRecoveryLauncher } = await import(pathToFileURL(join(root, 'packages/cli/src/update/source-launcher.ts')).href);
if (typeof sourceRecoveryLauncher !== 'function') throw new Error('Installed source launcher renderer is unavailable');
const content = sourceRecoveryLauncher(root, config, helper);
if (typeof content !== 'string' || !content.startsWith('#!/bin/sh\n') ||
    content.includes(String.fromCharCode(0)) || Buffer.byteLength(content) > 1024 * 1024)
  throw new Error('Installed source launcher renderer returned invalid content');
process.stdout.write(content);
SOURCE_RENDERER_EOF
}

# Install the stable front door before mutating an existing checkout. Paths
# are data, not shell source: single-quote them so every valid local path stays
# literal when the generated launcher is invoked later.
write_source_wrapper() {
  SOURCE_ROOT="$1"
  write_source_update_lock_helper
  BIN_DIR="$(dirname "${NATIVE_LAUNCHER:-$HOME/.local/bin/omnesis}")"
  ( umask 077; mkdir -p "$BIN_DIR" )
  OMNESIS_BIN="${NATIVE_LAUNCHER:-$HOME/.local/bin/omnesis}"
  SOURCE_WRAPPER_TMP="$(mktemp "$BIN_DIR/.omnesis.XXXXXX")" || fail "Could not create a private temporary source launcher."
  chmod 600 "$SOURCE_WRAPPER_TMP"
  if [ "${2:-legacy}" = installed ]; then
    render_installed_source_wrapper "$SOURCE_ROOT" > "$SOURCE_WRAPPER_TMP" || fail "Could not render the installed source recovery launcher. Re-run this installer to recover."
  else
    render_source_wrapper "$SOURCE_ROOT" legacy > "$SOURCE_WRAPPER_TMP" || fail "Could not render the source recovery launcher."
  fi
  chmod 755 "$SOURCE_WRAPPER_TMP"
  node -e '
const fs = require("node:fs");
const [scratch, target, dir] = process.argv.slice(1);
const fd = fs.openSync(scratch, "r");
try {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("Invalid source recovery launcher output");
  const bytes = fs.readFileSync(fd);
  if (!bytes.subarray(0, 10).equals(Buffer.from("#!/bin/sh\n")) || bytes.includes(0))
    throw new Error("Invalid source recovery launcher output");
  fs.fsyncSync(fd);
} finally { fs.closeSync(fd); }
fs.renameSync(scratch, target);
try {
  const dirFd = fs.openSync(dir, "r");
  try { try { fs.fsyncSync(dirFd); } catch {} } finally { fs.closeSync(dirFd); }
} catch {}
' "$SOURCE_WRAPPER_TMP" "$OMNESIS_BIN" "$BIN_DIR" || fail "Could not atomically install the source recovery launcher."
  SOURCE_WRAPPER_TMP=""
  # The launcher is written once before the build and again after it; the
  # second is the one to report.
  WRAPPER_FINAL=0
  [ "${2:-legacy}" != installed ] || WRAPPER_FINAL=1
  [ "$WRAPPER_FINAL" = 0 ] || info "Wrote $OMNESIS_BIN"
  [ "${PREPARE_SOURCE:-0}" = 0 ] || return 0
  if [ "${BESIDE_DOCKER:-0}" = 1 ]; then
    write_beside_docker_shim
    BIN_DIR="$(dirname "$BESIDE_SHIM")"
  fi
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      PATH_HINT_DIR="$BIN_DIR"
      print_path_hint "$BIN_DIR"
      PATH="$BIN_DIR:$PATH"
      export PATH
      ;;
  esac
}

# ── A native collector beside a Docker install ──────────────────────────────
#
# A Docker install owns ~/.local/bin/omnesis (its launcher runs the CLI in the
# containers, and on a gateway host it holds the admin token) and its config
# directory. The macOS sources need a native collector on the same Mac, so one
# installs beside it without touching either: its own config directory
# (~/.config/omnesis-collector), checkout (~/omnesis-collector), service and
# device token, and its own command, omnesis-collector. The source launcher
# lives off PATH, under ~/.local/lib/omnesis-collector, and omnesis-collector
# is a small front door that points the CLI at that config directory and
# handles `uninstall` itself, so removing one install never reaches into the
# other.

# The config directory of a working Docker install on this host, or failure:
# the one ~/.local/bin/omnesis is the launcher of, or this run's config
# directory when it records a Docker install with its compose file still there.
# A marker alone is what an earlier, since removed Docker install leaves.
docker_install_dir() {
  if [ -f "$HOME/.local/bin/omnesis" ] && [ "$(sed -n 2p "$HOME/.local/bin/omnesis" 2>/dev/null)" = "$DOCKER_LAUNCHER_MARKER" ]; then
    DOCKER_INSTALL_COMPOSE="$(sed -n "s/^COMPOSE_FILE='\(.*\)'\$/\1/p" "$HOME/.local/bin/omnesis" | head -n 1)"
    if [ -n "$DOCKER_INSTALL_COMPOSE" ] && [ -f "$DOCKER_INSTALL_COMPOSE" ]; then
      dirname "$DOCKER_INSTALL_COMPOSE"
      return 0
    fi
  fi
  if [ "$(cat "$CONFIG_DIR/install-method" 2>/dev/null)" = docker ] && [ -f "$CONFIG_DIR/docker-compose.yml" ]; then
    printf '%s' "$CONFIG_DIR"
    return 0
  fi
  return 1
}

# Whether ~/.local/bin/omnesis-collector is the front door this installer
# writes for a native collector beside a Docker install.
beside_docker_shim_present() {
  [ -f "$BESIDE_SHIM" ] && [ "$(sed -n 2p "$BESIDE_SHIM" 2>/dev/null)" = "$BESIDE_SHIM_MARKER" ]
}

# Settle, before anything is planned, where a native install goes on a host
# that already runs Omnesis in Docker. Only a collector installs beside it:
# any other native role would replace the command the Docker install is run
# with and share its config directory.
plan_beside_docker() {
  [ "$DOCKER" = 0 ] || return 0
  BESIDE_DOCKER_DIR="$(docker_install_dir)" || { BESIDE_DOCKER_DIR=""; return 0; }
  if [ "$COLLECTOR" != 1 ]; then
    if [ -n "$HARNESS" ]; then BESIDE_ROLE="$(harness_label "$HARNESS") integration"
    elif [ "$CLIENT_ONLY_FLAG" = 1 ]; then BESIDE_ROLE="CLI"
    else BESIDE_ROLE="gateway"; fi
    fail "This machine runs Omnesis in Docker ($BESIDE_DOCKER_DIR), and $HOME/.local/bin/omnesis is that install's launcher. A native $BESIDE_ROLE here would replace that command and share its config directory, so nothing was changed. Use the Docker install's omnesis on this machine (omnesis update moves it to a new release), or remove it first with: omnesis uninstall. A native collector, for the macOS sources, installs beside it with --collector."
  fi
  [ "$METHOD" != package ] || \
    fail "A native collector beside the Docker install in $BESIDE_DOCKER_DIR is installed from source; --method package is not available for it yet. Re-run without --method."
  METHOD=source
  if [ "$CONFIG_DIR_EXPLICIT" = 1 ]; then
    [ "$(cd "$CONFIG_DIR" 2>/dev/null && pwd -P)" != "$(cd "$BESIDE_DOCKER_DIR" && pwd -P)" ] || \
      fail "OMNESIS_CONFIG_DIR names the Docker install's config directory ($BESIDE_DOCKER_DIR). A native collector beside it keeps a directory of its own: unset OMNESIS_CONFIG_DIR to use $HOME/.config/omnesis-collector, or name another one."
  else
    CONFIG_DIR="$HOME/.config/omnesis-collector"
  fi
  [ "$SOURCE_DIR_EXPLICIT" = 1 ] || SOURCE_DIR="$HOME/omnesis-collector"
  OMNESIS_CONFIG_DIR="$CONFIG_DIR"
  export OMNESIS_CONFIG_DIR
  NATIVE_LAUNCHER="$HOME/.local/lib/omnesis-collector/omnesis"
  NATIVE_CMD="omnesis-collector"
  BESIDE_DOCKER=1
  if grep -qx '  gateway:' "$BESIDE_DOCKER_DIR/docker-compose.yml" 2>/dev/null; then BESIDE_DOCKER_GATEWAY=1; fi
}

# The front door of a native collector beside a Docker install. It points the
# CLI at this collector's config directory and names the source launcher for
# `update`, which rewrites that launcher. `uninstall` is handled here, from
# what this installer wrote, so it can only ever remove this collector.
write_beside_docker_shim() {
  ( umask 077; mkdir -p "$(dirname "$BESIDE_SHIM")" )
  # The directory of the node this install built with: a shell that is not a
  # login shell (ssh running one command, cron) may have no node on PATH.
  BESIDE_NODE="$(command -v node 2>/dev/null || true)"
  case "$BESIDE_NODE" in /*) BESIDE_NODE_DIR="$(dirname "$BESIDE_NODE")" ;; *) BESIDE_NODE_DIR="" ;; esac
  BESIDE_TMP="$(mktemp "$(dirname "$BESIDE_SHIM")/.omnesis-collector.XXXXXX")" || fail "Could not create a private temporary launcher."
  {
    printf '#!/bin/sh\n%s\n' "$BESIDE_SHIM_MARKER"
    printf 'CONFIG_DIR=%s\n' "$(shell_single_quote "$CONFIG_DIR")"
    printf 'LAUNCHER=%s\n' "$(shell_single_quote "$NATIVE_LAUNCHER")"
    printf 'DOCKER_DIR=%s\n' "$(shell_single_quote "$BESIDE_DOCKER_DIR")"
    printf 'NODE_DIR=%s\n' "$(shell_single_quote "$BESIDE_NODE_DIR")"
    cat <<'SHIM_EOF'
set -eu
# PATH first; the node this collector was built with when PATH has none.
if ! command -v node >/dev/null 2>&1 && [ -n "$NODE_DIR" ] && [ -x "$NODE_DIR/node" ]; then
  PATH="$PATH:$NODE_DIR"
  export PATH
fi
# One string field of this collector's pairing record, which its daemon writes
# as indented JSON (a field to a line).
pairing_field() {
  sed -n "s/^ *\"$1\" *: *\"\([^\"]*\)\".*/\1/p" "$CONFIG_DIR/collector-pairing-state.json" 2>/dev/null | head -n 1
}
if [ "${1:-}" = uninstall ]; then
  shift
  YES=0; PURGE=0; DRY=0
  for ARG in "$@"; do
    case "$ARG" in
      -y|--yes) YES=1 ;;
      --purge) PURGE=1 ;;
      --dry-run) DRY=1 ;;
      -h|--help)
        printf '%s\n' "Usage: omnesis-collector uninstall [--purge] [--yes] [--dry-run]" \
          "Removes the native collector installed beside the Docker install: its service, checkout and command." \
          "--purge also deletes its config directory (its token, keys and caches), its keys in the OS keyring and its service logs."
        exit 0 ;;
      *) printf 'omnesis-collector uninstall: %s is not an option it takes.\n' "$ARG" >&2; exit 2 ;;
    esac
  done
  ROOT="$(sed -n "s/^SOURCE_ROOT='\(.*\)'\$/\1/p" "$LAUNCHER" 2>/dev/null | head -n 1)"
  MANAGED=0
  if [ -n "$ROOT" ] && [ "$(git -C "$ROOT" config --local --get omnesis.install 2>/dev/null || true)" = managed ]; then MANAGED=1; fi
  DEVICE="$(pairing_field deviceName)"
  DEVICE_ID="$(pairing_field deviceId)"
  UNIT=""
  for CANDIDATE in "$HOME/Library/LaunchAgents/dev.omnesis.collector.plist" "$HOME/.config/systemd/user/omnesis-collector.service"; do
    [ ! -f "$CANDIDATE" ] || UNIT="$CANDIDATE"
  done
  # The gateway is this machine's Docker install when that install runs one
  # and its launcher is still here: the device can be revoked from here.
  DOCKER_LAUNCHER="$HOME/.local/bin/omnesis"
  LOCAL_GATEWAY=0
  if [ -n "$DEVICE" ] && [ -x "$DOCKER_LAUNCHER" ] && grep -qx '  gateway:' "$DOCKER_DIR/docker-compose.yml" 2>/dev/null; then
    LOCAL_GATEWAY=1
  fi
  REVOKE_TARGET="${DEVICE_ID:-$DEVICE}"
  printf '%s\n' "Omnesis uninstall — the native collector beside the Docker install in $DOCKER_DIR:"
  [ -z "$UNIT" ] || printf '  - %s\n' "Stop and remove its collector service"
  [ "$MANAGED" = 0 ] || printf '  - %s\n' "Remove its checkout $ROOT"
  printf '  - %s\n' "Remove $LAUNCHER and the omnesis-collector command"
  if [ "$PURGE" = 1 ]; then printf '  - %s\n' "Delete its config directory $CONFIG_DIR (token, keys, caches), its keys in the OS keyring and its service logs"
  else printf '  - %s\n' "Keep its config directory $CONFIG_DIR and its keys in the OS keyring (--purge deletes them too)"; fi
  printf '  %s\n' "The Docker install, its omnesis command and its data are not touched."
  # Whether the device is revoked on this machine's gateway as part of this
  # run: asked on a terminal, yes by default, and taken as yes with --yes.
  REVOKE=0
  if [ "$LOCAL_GATEWAY" = 1 ]; then
    printf '\n%s\n' "Its device, $DEVICE, is registered with this machine's Docker gateway. Revoking it ends its"
    printf '%s\n' "access; the sources it hosts stay on the gateway with their data, but stop syncing until"
    printf '%s\n' "you move them to another collector (omnesis sources move) or detach them (omnesis sources detach)."
  fi
  follow_up() {
    [ -n "$DEVICE" ] || {
      printf '\n%s\n' "Afterwards"
      printf '  %s\n' "On the gateway host, move or detach its sources, then remove its device (omnesis devices list names it): omnesis devices revoke <device> --forget"
      return 0
    }
    printf '\n%s\n' "Afterwards"
    if [ "$REVOKE" = 1 ]; then
      printf '  %s\n' "Once its sources are moved or detached, remove the revoked device: omnesis devices revoke '$DEVICE' --forget"
    else
      printf '  %s\n' "On the gateway host, move or detach its sources, then remove its device: omnesis devices revoke '$DEVICE' --forget"
    fi
  }
  if [ "$DRY" = 1 ]; then
    [ "$LOCAL_GATEWAY" = 0 ] || printf '%s\n' "This would ask whether to revoke it (yes by default)."
    follow_up; printf '\n%s\n' "Dry run: nothing was changed."; exit 0
  fi
  if [ "$YES" != 1 ]; then
    if [ -t 0 ] && [ -r /dev/tty ]; then
      printf '\n%s' "Remove these? [y/N] "
      IFS= read -r REPLY </dev/tty || REPLY=""
      case "$REPLY" in y|Y|yes|YES) ;; *) printf '%s\n' "Cancelled."; exit 130 ;; esac
    else
      printf '%s\n' "Refusing to uninstall without confirmation. Re-run with --yes, or --dry-run to see the plan." >&2
      exit 2
    fi
  fi
  if [ "$LOCAL_GATEWAY" = 1 ]; then
    if [ "$YES" = 1 ]; then
      REVOKE=1
    elif [ -t 0 ] && [ -r /dev/tty ]; then
      printf '%s' "Revoke $DEVICE on this machine's gateway? [Y/n] "
      IFS= read -r REPLY </dev/tty || REPLY=""
      case "$REPLY" in ''|y|Y|yes|YES|Yes) REVOKE=1 ;; esac
    fi
  fi
  if [ -n "$UNIT" ] && [ -x "$LAUNCHER" ]; then
    OMNESIS_CONFIG_DIR="$CONFIG_DIR" OMNESIS_CLI_COMMAND=omnesis-collector "$LAUNCHER" service uninstall collector || {
      printf '%s\n' "omnesis-collector uninstall: removing the collector service failed; nothing else was removed. Fix the error above and re-run." >&2
      exit 1
    }
  fi
  # The keys go before the program that removes them, and before the
  # directory they open.
  if [ "$PURGE" = 1 ] && [ -x "$LAUNCHER" ]; then
    OMNESIS_CONFIG_DIR="$CONFIG_DIR" OMNESIS_CLI_COMMAND=omnesis-collector "$LAUNCHER" keyring purge --yes ||
      printf '%s\n' "Its keys may still be in the OS keyring (service dev.omnesis); the message above says why." >&2
  fi
  if [ "$MANAGED" = 1 ] && [ -z "$(git -C "$ROOT" status --porcelain 2>/dev/null || echo changed)" ]; then
    rm -rf "$ROOT"
  elif [ "$MANAGED" = 1 ]; then
    printf '%s\n' "Kept $ROOT: it has local changes."
  fi
  rm -rf "$(dirname "$LAUNCHER")"
  # The update lock helper its source install keeps in the shared lib
  # directory. Beside a Docker install there is no native gateway, so nothing
  # else uses it once this collector is gone.
  rm -f "$HOME/.local/lib/omnesis/update-lock.cjs"
  rmdir "$HOME/.local/lib/omnesis" 2>/dev/null || true
  if [ "$PURGE" = 1 ]; then
    case "$CONFIG_DIR" in
      /|"$HOME"|"$HOME"/|"$DOCKER_DIR") printf 'omnesis-collector uninstall: refusing to delete %s.\n' "$CONFIG_DIR" >&2; exit 1 ;;
    esac
    rm -rf "$CONFIG_DIR"
    # Its launchd service's logs (systemd's are in the journal). The directory
    # is shared with the Docker install's certificate renewal, so it goes only
    # once it is empty.
    LOGS_DIR="$HOME/Library/Logs/Omnesis"
    rm -f "$LOGS_DIR/dev.omnesis.collector.log" "$LOGS_DIR/dev.omnesis.collector.err.log"
    rmdir "$LOGS_DIR" 2>/dev/null || true
  fi
  rm -f "$0"
  if [ "$REVOKE" = 1 ]; then
    if env -u OMNESIS_CONFIG_DIR -u OMNESIS_CLI_COMMAND "$DOCKER_LAUNCHER" devices revoke "$REVOKE_TARGET" --yes; then
      :
    else
      REVOKE=0
      printf '%s\n' "Could not revoke $DEVICE on this machine's gateway; the message above says why." >&2
    fi
  fi
  follow_up
  printf '%s\n' "Removed the native collector."
  exit 0
fi
OMNESIS_CONFIG_DIR="$CONFIG_DIR"
OMNESIS_LAUNCHER="$LAUNCHER"
# Hints this CLI prints about this collector name its own command: omnesis is
# the Docker install's.
OMNESIS_CLI_COMMAND=omnesis-collector
export OMNESIS_CONFIG_DIR OMNESIS_LAUNCHER OMNESIS_CLI_COMMAND
# The gateway's own commands run through omnesis when the Docker install here
# runs the gateway; this collector holds only its device token.
if grep -qx '  gateway:' "$DOCKER_DIR/docker-compose.yml" 2>/dev/null; then
  OMNESIS_GATEWAY_COMMAND=omnesis
  export OMNESIS_GATEWAY_COMMAND
fi
exec "$LAUNCHER" "$@"
SHIM_EOF
  } > "$BESIDE_TMP" || fail "Could not write $BESIDE_SHIM."
  chmod 755 "$BESIDE_TMP"
  mv -f "$BESIDE_TMP" "$BESIDE_SHIM" || fail "Could not write $BESIDE_SHIM."
  [ "${WRAPPER_FINAL:-1}" = 0 ] || info "Wrote $BESIDE_SHIM (this collector's command; omnesis stays the Docker install's)"
  OMNESIS_BIN="$BESIDE_SHIM"
}

# A pathname under ~/.local/bin is not evidence that this installer owns it.
# Recognition requires all three records to agree: the managed git checkout,
# the durable completed source-update state, and the exact launcher bytes this
# installer renders for that checkout and config directory. lstat rejects a
# symlink before any content comparison, so a user-managed target is never
# followed and replaced by accident.
source_wrapper_is_installer_owned() {
  [ -n "${SOURCE_WRAPPER:-}" ] && { [ -e "$SOURCE_WRAPPER" ] || [ -L "$SOURCE_WRAPPER" ]; } || return 1
  SOURCE_WRAPPER_ROOT="$(node -e '
const fs = require("node:fs");
try {
  const stat = fs.lstatSync(process.argv[1]);
  const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (!stat.isFile() || stat.isSymbolicLink() || state?.version !== 1 ||
      state?.method !== "source" || state?.phase !== "complete" ||
      typeof state.rootDir !== "string" || !state.rootDir.startsWith("/")) process.exit(1);
  process.stdout.write(state.rootDir);
} catch { process.exit(1); }
' "$CONFIG_DIR/update-state.json")" || return 1
  [ -d "$SOURCE_WRAPPER_ROOT" ] || return 1
  SOURCE_WRAPPER_ROOT="$(cd "$SOURCE_WRAPPER_ROOT" 2>/dev/null && pwd -P)" || return 1
  [ "$(git -C "$SOURCE_WRAPPER_ROOT" config --local --no-includes --get omnesis.install 2>/dev/null || true)" = managed ] || return 1
  SOURCE_WRAPPER_COMMIT="$(git -C "$SOURCE_WRAPPER_ROOT" rev-parse HEAD 2>/dev/null || true)"
  node -e '
const fs = require("node:fs");
const [statePath, rootDir, commit] = process.argv.slice(1);
try {
  const stateStat = fs.lstatSync(statePath);
  if (!stateStat.isFile() || stateStat.isSymbolicLink()) process.exit(1);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  if (state?.version !== 1 || state?.method !== "source" || state?.phase !== "complete" ||
      state?.rootDir !== rootDir || state?.commit !== commit || !/^[0-9a-f]{40}$/.test(commit)) process.exit(1);
} catch { process.exit(1); }
' "$CONFIG_DIR/update-state.json" "$SOURCE_WRAPPER_ROOT" "$SOURCE_WRAPPER_COMMIT" || return 1

  if [ -n "${SOURCE_WRAPPER_EXPECTED_TMP:-}" ] && [ -f "$SOURCE_WRAPPER_EXPECTED_TMP" ]; then
    rm -f "$SOURCE_WRAPPER_EXPECTED_TMP"
  fi
  UPDATE_LOCK_HELPER="$HOME/.local/lib/omnesis/update-lock.cjs"
  SOURCE_WRAPPER_EXPECTED_TMP="$(mktemp "$HOME/.local/bin/.omnesis-source-expected.XXXXXX")" || return 1
  chmod 600 "$SOURCE_WRAPPER_EXPECTED_TMP"
  for SOURCE_WRAPPER_FORMAT in current previous legacy; do
    render_source_wrapper "$SOURCE_WRAPPER_ROOT" "$SOURCE_WRAPPER_FORMAT" > "$SOURCE_WRAPPER_EXPECTED_TMP" || return 1
    if node -e '
const fs = require("node:fs");
const [candidate, expected] = process.argv.slice(1);
try {
  const stat = fs.lstatSync(candidate);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) process.exit(1);
  if (!fs.readFileSync(candidate).equals(fs.readFileSync(expected))) process.exit(1);
} catch { process.exit(1); }
' "$SOURCE_WRAPPER" "$SOURCE_WRAPPER_EXPECTED_TMP"; then
      return 0
    fi
  done
  return 1
}

package_wrapper_parent_is_safe() {
  node -e '
const fs = require("node:fs");
const path = require("node:path");
for (const candidate of [path.join(process.argv[1], ".local"), path.join(process.argv[1], ".local", "bin")]) {
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isDirectory() || stat.isSymbolicLink()) process.exit(1);
  } catch (error) {
    if (error?.code !== "ENOENT") process.exit(1);
  }
}
' "$HOME"
}

prepare_package_wrapper() {
  package_wrapper_parent_is_safe || {
    warn "$HOME/.local/bin contains a symlink or non-directory path; $SOURCE_WRAPPER was left unchanged."
    return 1
  }
  ( umask 077; mkdir -p "$HOME/.local/bin" ) || {
    warn "Could not create $HOME/.local/bin; $SOURCE_WRAPPER was left unchanged."
    return 1
  }
  package_wrapper_parent_is_safe || {
    warn "$HOME/.local/bin changed while preparing the launcher; $SOURCE_WRAPPER was left unchanged."
    return 1
  }
  PACKAGE_PREFIX_LITERAL="$(shell_single_quote "$PACKAGE_PREFIX")"
  PACKAGE_BIN_LITERAL="$(shell_single_quote "$OMNESIS_BIN")"
  PACKAGE_WRAPPER_TMP="$(mktemp "$HOME/.local/bin/.omnesis-package.XXXXXX")" || {
    warn "Could not create a private temporary package launcher; $SOURCE_WRAPPER was left unchanged."
    return 1
  }
  chmod 600 "$PACKAGE_WRAPPER_TMP"
  cat > "$PACKAGE_WRAPPER_TMP" <<EOF
#!/bin/sh
NPM_CONFIG_PREFIX=$PACKAGE_PREFIX_LITERAL
export NPM_CONFIG_PREFIX
exec $PACKAGE_BIN_LITERAL "\$@"
EOF
  chmod 755 "$PACKAGE_WRAPPER_TMP"
  PACKAGE_WRAPPER_VERSION="$("$PACKAGE_WRAPPER_TMP" --version 2>/dev/null || true)"
  if [ "$PACKAGE_WRAPPER_VERSION" != "$PACKAGE_INSTALLED_VERSION" ]; then
    warn "The prospective package launcher did not report $PACKAGE_INSTALLED_VERSION; $SOURCE_WRAPPER was left unchanged."
    return 1
  fi
}

write_new_package_wrapper() {
  prepare_package_wrapper || return 1
  node -e '
const fs = require("node:fs");
const [candidate, replacement, dir] = process.argv.slice(1);
try {
  const fd = fs.openSync(replacement, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.linkSync(replacement, candidate);
  try {
    const dirFd = fs.openSync(dir, "r");
    try { try { fs.fsyncSync(dirFd); } catch {} } finally { fs.closeSync(dirFd); }
  } catch {}
  fs.unlinkSync(replacement);
} catch { process.exit(1); }
' "$SOURCE_WRAPPER" "$PACKAGE_WRAPPER_TMP" "$HOME/.local/bin" || return 1
  PACKAGE_WRAPPER_TMP=""
  info "Wrote package launcher $SOURCE_WRAPPER"
}

installed_package_wrapper_is_owned() {
  prepare_package_wrapper || return 1
  if node -e '
const fs = require("node:fs");
const [candidate, expected] = process.argv.slice(1);
try {
  const stat = fs.lstatSync(candidate);
  process.exit(stat.isFile() && !stat.isSymbolicLink() && fs.readFileSync(candidate).equals(fs.readFileSync(expected)) ? 0 : 1);
} catch { process.exit(1); }
' "$SOURCE_WRAPPER" "$PACKAGE_WRAPPER_TMP"; then
    rm -f "$PACKAGE_WRAPPER_TMP"
    PACKAGE_WRAPPER_TMP=""
    return 0
  fi
  rm -f "$PACKAGE_WRAPPER_TMP"
  PACKAGE_WRAPPER_TMP=""
  return 1
}

write_package_wrapper() {
  # Recheck immediately before replacement. A changed file is foreign, even if
  # it occupied an installer-owned path when package installation began.
  if ! source_wrapper_is_installer_owned; then
    warn "$SOURCE_WRAPPER changed or no longer matches its source-install record. It was left unchanged."
    return 1
  fi
  prepare_package_wrapper || return 1

  node -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const [candidate, expected, replacement, dir] = process.argv.slice(1);
const previous = candidate + ".omnesis-migration-" + crypto.randomUUID() + ".previous";
let moved = false;
let linked = false;
try {
  const before = fs.lstatSync(candidate);
  if (!before.isFile() || before.isSymbolicLink() ||
      !fs.readFileSync(candidate).equals(fs.readFileSync(expected))) throw new Error();
  const fd = fs.openSync(replacement, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(candidate, previous);
  moved = true;
  const after = fs.lstatSync(previous);
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error();
  if (!fs.readFileSync(previous).equals(fs.readFileSync(expected))) throw new Error();
  fs.linkSync(replacement, candidate);
  linked = true;
  try {
    const dirFd = fs.openSync(dir, "r");
    try { try { fs.fsyncSync(dirFd); } catch {} } finally { fs.closeSync(dirFd); }
  } catch {}
  try { fs.unlinkSync(replacement); } catch {}
  try { fs.unlinkSync(previous); moved = false; } catch {}
} catch {
  if (!linked && moved) {
    try { fs.linkSync(previous, candidate); fs.unlinkSync(previous); moved = false; } catch {}
  }
  if (moved) process.stderr.write("The original source launcher is preserved at " + previous + ".\n");
  process.exitCode = 1;
}
' "$SOURCE_WRAPPER" "$SOURCE_WRAPPER_EXPECTED_TMP" "$PACKAGE_WRAPPER_TMP" "$HOME/.local/bin" || {
    warn "The package launcher was not activated at $SOURCE_WRAPPER; no concurrent path was overwritten."
    return 1
  }
  PACKAGE_WRAPPER_TMP=""
  rm -f "$SOURCE_WRAPPER_EXPECTED_TMP"
  SOURCE_WRAPPER_EXPECTED_TMP=""
  info "Replaced the source launcher at $SOURCE_WRAPPER with a package launcher."
}

finalize_package_source_wrapper() {
  [ "$METHOD" = package ] || return 0
  if [ "${SOURCE_WRAPPER_UNSAFE:-0}" = 1 ]; then
    warn "Use 'omnesis update migrate-to-package' to inspect the existing launcher before changing delivery methods."
    [ "$REPLACE_SOURCE_WRAPPER" = 0 ] || \
      fail "--replace-source-wrapper cannot replace an unverified file. The existing launcher was retained."
    return 0
  fi
  [ "${SOURCE_WRAPPER_OWNED:-0}" = 1 ] || return 0
  if [ "${1:-}" != healthy ]; then
    warn "Keeping the source launcher at $SOURCE_WRAPPER because this package flow did not verify a replacement service."
    warn "Use 'omnesis update migrate-to-package' for the checked source-to-package migration."
    [ "$REPLACE_SOURCE_WRAPPER" = 0 ] || \
      fail "--replace-source-wrapper was requested, but the package-backed service was not verified. The source launcher was retained."
    return 0
  fi

  REPLACE_NOW=0
  if [ "$REPLACE_SOURCE_WRAPPER" = 1 ]; then
    REPLACE_NOW=1
  elif is_promptable; then
    ANSWER="$(ask_tty "Replace $SOURCE_WRAPPER with a launcher for the verified package build? [y/N] ")"
    case "$ANSWER" in y|Y|yes|YES|Yes) REPLACE_NOW=1 ;; esac
  else
    warn "Keeping the source launcher because this non-interactive run did not authorize replacing it."
    warn "Re-run with --replace-source-wrapper, or use 'omnesis update migrate-to-package'."
  fi
  if [ "$REPLACE_NOW" != 1 ]; then
    warn "The package is installed at $OMNESIS_BIN, but $SOURCE_WRAPPER remains the active PATH front door."
    return 0
  fi
  write_package_wrapper || fail "The verified source launcher could not be replaced. Inspect the warning above before retrying."
}

install_source() {
  EXISTING_CHECKOUT=0
  SOURCE_CHECKOUT_REF=""
  if [ -e "$SOURCE_DIR/.git" ]; then EXISTING_CHECKOUT=1; fi
  write_source_update_lock_helper
  INSTALL_UPDATE_LOCK_ID="$(node "$UPDATE_LOCK_HELPER" acquire "$CONFIG_DIR" "source installer" "$$")" || \
    fail "Could not acquire the source update lock."
  node "$UPDATE_LOCK_HELPER" heartbeat-loop "$CONFIG_DIR" "$INSTALL_UPDATE_LOCK_ID" &
  INSTALL_UPDATE_HEARTBEAT_PID=$!
  if [ "$PREPARE_SOURCE" = 1 ]; then
    [ ! -e "$SOURCE_DIR" ] && [ ! -L "$SOURCE_DIR" ] || fail "Preparing source needs a new --source-dir."
  fi
  if [ "$EXISTING_CHECKOUT" = 1 ]; then
    [ -z "$(git -C "$SOURCE_DIR" status --porcelain)" ] || \
      fail "The source checkout at $SOURCE_DIR has local changes. Commit or stash them before updating."
  fi

  if [ -n "$PIN_COMMIT" ]; then
    SOURCE_REF="$PIN_COMMIT"
    SOURCE_LABEL="commit $(printf '%.12s' "$PIN_COMMIT")"
  elif [ "$EDGE" = 1 ]; then
    SOURCE_REF="main"
    SOURCE_LABEL="the current main branch"
  else
    if [ -n "$PIN_VERSION" ]; then
      printf '%s\n' "$PIN_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || \
        fail "Invalid --version '$PIN_VERSION' (expected X.Y.Z)."
      SOURCE_REF="v$PIN_VERSION"
      if [ "$EXISTING_CHECKOUT" = 1 ]; then
        EXACT_TAG="$(git -C "$SOURCE_DIR" ls-remote --tags --refs origin "refs/tags/$SOURCE_REF")" || \
          fail "Could not read release tags from the checkout's origin. Check repository access and your network connection."
      else
        EXACT_TAG="$(git ls-remote --tags --refs "$REPO_URL" "refs/tags/$SOURCE_REF")" || \
          fail "Could not read release tags from $REPO_URL. Check repository access and your network connection."
      fi
      [ -n "$EXACT_TAG" ] || fail "Stable source release $SOURCE_REF does not exist."
    else
      info "Resolving the newest stable source release..."
      if [ "$EXISTING_CHECKOUT" = 1 ]; then
        REMOTE_TAGS="$(git -C "$SOURCE_DIR" ls-remote --tags --refs origin 'refs/tags/v*')" || \
          fail "Could not read release tags from the checkout's origin. Check repository access and your network connection."
      else
        REMOTE_TAGS="$(git ls-remote --tags --refs "$REPO_URL" 'refs/tags/v*')" || \
          fail "Could not read release tags from $REPO_URL. Check repository access and your network connection."
      fi
      SOURCE_REF="$(printf '%s\n' "$REMOTE_TAGS" | node -e '
        let input = "";
        process.stdin.on("data", (chunk) => (input += chunk));
        process.stdin.on("end", () => {
          const tags = input.split(/\r?\n/)
            .map((line) => line.match(/refs\/tags\/(v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/))
            .filter(Boolean)
            .sort((a, b) => {
              for (let i = 2; i <= 4; i++) {
                if (a[i].length !== b[i].length) return b[i].length - a[i].length;
                if (a[i] !== b[i]) return b[i].localeCompare(a[i]);
              }
              return 0;
            });
          if (tags[0]) process.stdout.write(tags[0][1]);
        });
      ')"
      [ -n "$SOURCE_REF" ] || fail "No stable source release exists yet (expected a vX.Y.Z tag)."
    fi
    SOURCE_LABEL="stable release $SOURCE_REF"
  fi

  if [ "$EXISTING_CHECKOUT" = 1 ]; then
    info "Updating existing checkout at $SOURCE_DIR to $SOURCE_LABEL..."
    if [ -n "$PIN_COMMIT" ]; then
      git -C "$SOURCE_DIR" fetch origin "$PIN_COMMIT"
      TARGET_REF="$(git -C "$SOURCE_DIR" rev-parse --verify 'FETCH_HEAD^{commit}')" || \
        fail "Could not resolve commit $PIN_COMMIT from the checkout's origin."
      [ "$TARGET_REF" = "$PIN_COMMIT" ] || \
        fail "Origin resolved $PIN_COMMIT to $TARGET_REF. Refusing to install a different commit."
    elif [ "$EDGE" = 1 ]; then
      # Forced: origin/main must follow main even when it no longer descends
      # from what was fetched before; the checks below decide whether to move.
      git -C "$SOURCE_DIR" fetch origin +main:refs/remotes/origin/main
      TARGET_REF="origin/main"
    else
      # Name the release tag explicitly: a checkout cloned from one tag is
      # configured to fetch that tag, which origin may no longer have.
      git -C "$SOURCE_DIR" fetch --no-tags origin "refs/tags/$SOURCE_REF:refs/tags/$SOURCE_REF"
      git -C "$SOURCE_DIR" rev-parse --verify --quiet "refs/tags/$SOURCE_REF" >/dev/null || \
        fail "Stable source release $SOURCE_REF was not found after fetching origin."
      TARGET_REF="$SOURCE_REF"
      CHECKED_VERSION="$(git -C "$SOURCE_DIR" show "$TARGET_REF:packages/cli/package.json" | node -e '
        let input = ""; process.stdin.on("data", (chunk) => (input += chunk));
        process.stdin.on("end", () => process.stdout.write(JSON.parse(input).version));
      ')" || fail "Could not read the CLI version from release $SOURCE_REF."
      [ "v$CHECKED_VERSION" = "$SOURCE_REF" ] || \
        fail "Release tag $SOURCE_REF contains CLI version $CHECKED_VERSION. Refusing an inconsistent release."
    fi
    SOURCE_ROOT="$(cd "$SOURCE_DIR" && pwd -P)"
    SOURCE_HEAD="$(git -C "$SOURCE_DIR" rev-parse HEAD)"
    # The commit, not an annotated tag's own object: it is compared with the
    # commit the last completed build recorded.
    SOURCE_TARGET="$(git -C "$SOURCE_DIR" rev-parse "$TARGET_REF^{commit}")"
    SOURCE_LAST_COMPLETED="$(source_last_completed_commit "$SOURCE_ROOT" "$SOURCE_HEAD")"
    [ "$SOURCE_LAST_COMPLETED" = "$SOURCE_TARGET" ] || SOURCE_MOVED=1
    if git -C "$SOURCE_DIR" merge-base --is-ancestor "$SOURCE_LAST_COMPLETED" "$TARGET_REF"; then
      ANCESTRY_STATUS=0
    else
      ANCESTRY_STATUS=$?
    fi
    if [ "$ANCESTRY_STATUS" -gt 1 ]; then
      fail "Could not compare the installed commit with $SOURCE_LABEL. The checkout may be incomplete or corrupt."
    fi
    INSTALLED_VERSION="$(source_version_at "$SOURCE_LAST_COMPLETED")"
    TARGET_VERSION="$(source_version_at "$SOURCE_TARGET")"
    if [ -z "$INSTALLED_VERSION" ] || [ -z "$TARGET_VERSION" ] ||
       { [ "$INSTALLED_VERSION" != "$TARGET_VERSION" ] && ! version_is_newer "$TARGET_VERSION" "$INSTALLED_VERSION"; }; then
      fail "$SOURCE_LABEL is not a forward update from the installed commit. Cannot verify a same or newer version."
    fi
    if [ "$ANCESTRY_STATUS" = 1 ]; then
      # Not a descendant: a newer release cut without the installed commit, or
      # a repository whose history was replaced by a new root. A higher product
      # version is still a forward update, as `omnesis update` judges it.
      if version_is_newer "$TARGET_VERSION" "$INSTALLED_VERSION"; then
        # No merge base in a full clone means the history was replaced; a
        # shallow exact-commit checkout lacks one for an ordinary reason.
        if git -C "$SOURCE_DIR" merge-base "$SOURCE_TARGET" "$SOURCE_LAST_COMPLETED" >/dev/null 2>&1; then
          MERGE_BASE_STATUS=0
        else
          MERGE_BASE_STATUS=$?
        fi
        if [ "$MERGE_BASE_STATUS" = 1 ] && \
          [ "$(git -C "$SOURCE_DIR" rev-parse --is-shallow-repository 2>/dev/null || true)" = false ]; then
          warn "$SOURCE_LABEL shares no history with the installed build ($INSTALLED_VERSION): the repository's history was replaced. Moving forward to $TARGET_VERSION."
        else
          warn "$SOURCE_LABEL ($TARGET_VERSION) is newer than the installed build ($INSTALLED_VERSION) but does not contain all of it."
        fi
      else
        fail "$SOURCE_LABEL is not a forward update from the installed commit."
      fi
    fi
    SOURCE_CHECKOUT_REF="$TARGET_REF"
  else
    [ ! -e "$SOURCE_DIR" ] || fail "$SOURCE_DIR already exists but is not a git checkout. Choose another --source-dir."
    info "Cloning $SOURCE_LABEL from $REPO_URL to $SOURCE_DIR..."
    if [ -n "$PIN_COMMIT" ]; then
      mkdir -p "$(dirname "$SOURCE_DIR")"
      SOURCE_CHECKOUT_TMP="$(mktemp -d "${SOURCE_DIR}.tmp.XXXXXX")" || \
        fail "Could not create a temporary source checkout beside $SOURCE_DIR."
      git init "$SOURCE_CHECKOUT_TMP"
      git -C "$SOURCE_CHECKOUT_TMP" remote add origin "$REPO_URL"
      git -C "$SOURCE_CHECKOUT_TMP" fetch --depth 1 --no-tags origin "$PIN_COMMIT"
      TARGET_REF="$(git -C "$SOURCE_CHECKOUT_TMP" rev-parse --verify 'FETCH_HEAD^{commit}')" || \
        fail "Could not resolve commit $PIN_COMMIT from $REPO_URL."
      [ "$TARGET_REF" = "$PIN_COMMIT" ] || \
        fail "The repository resolved $PIN_COMMIT to $TARGET_REF. Refusing to install a different commit."
      git -C "$SOURCE_CHECKOUT_TMP" checkout --detach "$TARGET_REF"
      mv "$SOURCE_CHECKOUT_TMP" "$SOURCE_DIR"
      SOURCE_CHECKOUT_TMP=""
    else
      git clone --branch "$SOURCE_REF" --single-branch "$REPO_URL" "$SOURCE_DIR"
    fi
    SOURCE_ROOT="$(cd "$SOURCE_DIR" && pwd -P)"
    SOURCE_TARGET="$(git -C "$SOURCE_DIR" rev-parse HEAD)"
    SOURCE_LAST_COMPLETED="$SOURCE_TARGET"
  fi
  if [ "$EDGE" != 1 ] && [ -z "$PIN_COMMIT" ] && [ "$EXISTING_CHECKOUT" != 1 ]; then
    CHECKED_VERSION="$(node -e 'process.stdout.write(require(process.argv[1]).version)' "$SOURCE_DIR/packages/cli/package.json")"
    [ "v$CHECKED_VERSION" = "$SOURCE_REF" ] || \
      fail "Release tag $SOURCE_REF contains CLI version $CHECKED_VERSION. Refusing an inconsistent release."
  fi
  if [ "$PREPARE_SOURCE" = 0 ]; then
    check_recorded_source_version "$(source_version_at "$SOURCE_TARGET")"
  fi
  git -C "$SOURCE_DIR" config --local omnesis.install managed
  if [ "$PREPARE_SOURCE" = 1 ]; then
    # Do not publish a recovery wrapper or claim the active profile during
    # preparation. The updater validates this candidate before activation.
    NATIVE_LAUNCHER="$SOURCE_ROOT/.git/omnesis-bin/omnesis"
  else
    write_source_wrapper "$SOURCE_ROOT"
    write_source_update_state "applying" "$SOURCE_ROOT" "$SOURCE_TARGET" "$SOURCE_LAST_COMPLETED"
  fi
  if [ -n "$SOURCE_CHECKOUT_REF" ]; then
    git -C "$SOURCE_DIR" checkout --detach "$SOURCE_CHECKOUT_REF"
  fi
  info "Installing dependencies (compiles native modules — a few minutes on first run)..."
  # npm's audit, funding and deprecation notices are about the dependency
  # tree, not this install; its errors still print.
  NPM_CI_QUIET="--no-audit --no-fund --loglevel=error"
  BUILD_NODE_OPTIONS="$(build_node_options)"
  # npm's downloads and install scripts fail now and then on their own (a
  # dropped connection, an install-script binary still open for writing), so
  # one failure earns a second attempt. The checkout and the update state are
  # already recorded, so a re-run after a second failure resumes from here.
  #
  # The retry starts from an empty node_modules. A first attempt that died
  # part-way -- an install script killed by the kernel, or one that crashed
  # mid-write -- leaves a tree that a second `npm ci` does not fully replace:
  # it reports success while packages are left without the declaration files
  # their tarballs ship, so the build below fails TS7016 and fails the same
  # way on every later run. Removing the tree is what the build-failure
  # message already tells the operator to do by hand; the retry should not
  # need to be told.
  DEPS_INSTALLED_CLEAN=0
  prepare_node_gyp_headers "$SOURCE_DIR"
  if ! ( cd "$SOURCE_DIR" && npm ci $NPM_CI_QUIET ); then
    warn "Installing dependencies failed (npm's error is above); trying once more..."
    rm -rf "$SOURCE_DIR/node_modules"
    prepare_node_gyp_headers "$SOURCE_DIR"
    ( cd "$SOURCE_DIR" && npm ci $NPM_CI_QUIET ) || \
      source_step_failed "$?" "Installing dependencies" "Installing dependencies failed twice — npm's error is above; a network problem or a busy file is the usual cause. Nothing is lost: re-run this installer and it continues from the checkout it already made."
    DEPS_INSTALLED_CLEAN=1
  fi
  BUILD_STATUS=0
  ( cd "$SOURCE_DIR" && NODE_OPTIONS="$BUILD_NODE_OPTIONS" npm run build ) || BUILD_STATUS=$?
  # A build that fails on a tree this run did not install from scratch is the
  # signature of an *earlier* run that was interrupted: the tree it left behind
  # is complete enough that `npm ci` leaves it alone, and incomplete enough
  # that packages are missing the declaration files their tarballs ship, so
  # the build fails TS7016 here and on every later run. That is exactly the
  # repair this message used to ask the operator to perform by hand, which
  # made "re-run this installer" advice rather than a recovery. Do it once.
  if [ "$BUILD_STATUS" != 0 ] && [ "$DEPS_INSTALLED_CLEAN" = 0 ]; then
    warn "The build failed. An interrupted earlier run can leave dependencies without the files their tarballs ship, which fails the build this way every time; reinstalling them from scratch and building once more..."
    rm -rf "$SOURCE_DIR/node_modules"
    prepare_node_gyp_headers "$SOURCE_DIR"
    ( cd "$SOURCE_DIR" && npm ci $NPM_CI_QUIET ) || \
      source_step_failed "$?" "Installing dependencies" "Reinstalling dependencies after a failed build did not succeed — npm's error is above. Nothing is lost: re-run this installer and it continues from the checkout it already made."
    DEPS_INSTALLED_CLEAN=1
    BUILD_STATUS=0
    ( cd "$SOURCE_DIR" && NODE_OPTIONS="$BUILD_NODE_OPTIONS" npm run build ) || BUILD_STATUS=$?
  fi
  [ "$BUILD_STATUS" = 0 ] || \
    source_step_failed "$BUILD_STATUS" "The build" "The build failed — its error is above. Its dependencies were reinstalled from scratch first, so this is the code or this machine, not a half-finished earlier run. Fix the error above and re-run; it continues from the checkout it already made."
  warn_if_ffmpeg_missing "$SOURCE_DIR/node_modules"
  SOURCE_ROOT="$(cd "$SOURCE_DIR" && pwd -P)"
  SOURCE_COMMIT="$(git -C "$SOURCE_DIR" rev-parse HEAD)"
  write_source_wrapper "$SOURCE_ROOT" installed
  [ "$PREPARE_SOURCE" = 1 ] || write_source_update_state "complete" "$SOURCE_ROOT" "$SOURCE_COMMIT"
  kill "$INSTALL_UPDATE_HEARTBEAT_PID" >/dev/null 2>&1 || true
  wait "$INSTALL_UPDATE_HEARTBEAT_PID" 2>/dev/null || true
  INSTALL_UPDATE_HEARTBEAT_PID=""
  node "$UPDATE_LOCK_HELPER" release "$CONFIG_DIR" "$INSTALL_UPDATE_LOCK_ID" || \
    fail "Could not release the source update lock."
  INSTALL_UPDATE_LOCK_ID=""
}

# ── The embedding model question ─────────────────────────────────────────────

# An `omnesis` this machine can already run, if there is one. On a re-run or an
# upgrade that is the wrapper from the previous install, which is what lets the
# model question be asked before the clone and build rather than after them.
resolve_existing_cli() {
  EXISTING_CLI=""
  if [ -n "${OMNESIS_BIN:-}" ] && [ -x "${OMNESIS_BIN:-}" ]; then
    EXISTING_CLI="$OMNESIS_BIN"
  elif command -v omnesis >/dev/null 2>&1; then
    EXISTING_CLI="$(command -v omnesis)"
  elif [ -x "$HOME/.local/bin/omnesis" ]; then
    EXISTING_CLI="$HOME/.local/bin/omnesis"
  fi
}

# The catalog entries that can serve the embed role, as `id|label` lines with
# the id to preselect on the first line. `model catalog` answers from the
# catalog compiled into the CLI, so this works with no gateway running.
read_embedder_catalog() {
  EMBEDDER_MENU=""
  [ -n "$EXISTING_CLI" ] || return 1
  # Closed stdin on purpose: a CLI predating this command runs its gateway
  # trust preflight first, which would otherwise sit waiting for an answer on
  # a prompt this pipeline has already discarded.
  CATALOG_JSON="$("$EXISTING_CLI" model catalog --role embed --json 2>/dev/null </dev/null || true)"
  [ -n "$CATALOG_JSON" ] || return 1
  EMBEDDER_MENU="$(printf '%s' "$CATALOG_JSON" | json_node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d));
    process.stdin.on("end", () => {
      try {
        const j = JSON.parse(s);
        const entries = Array.isArray(j.entries) ? j.entries : [];
        if (entries.length === 0) return;
        const lines = [String(j.default || entries[0].id), String(j.assignedId || "")];
        for (const e of entries) {
          const size = e.sizeBytes
            ? ` — ${e.sizeBytes >= 1e9 ? `${(e.sizeBytes / 1e9).toFixed(1)} GB` : `${Math.round(e.sizeBytes / 1e6)} MB`}`
            : "";
          const dim = e.embedDim ? `, ${e.embedDim}-dim` : "";
          lines.push(`${e.id}|${e.name}${size}${dim}`);
        }
        process.stdout.write(lines.join("\n"));
      } catch { /* an older CLI without the command */ }
    });' 2>/dev/null || true)"
  [ -n "$EMBEDDER_MENU" ] || return 1
  return 0
}

# Node for a JSON read. This host's own when it has one; a Docker host
# deliberately has none, so there it is the Node in this install's CLI image at
# DOCKER_NODE_TAG — the images this run pulled, or before the pull, the ones an
# earlier run recorded. Never pulled here: a check made before the pull answers
# "cannot read" rather than downloading an image to find out.
DOCKER_NODE_TAG=""
host_node_works() {
  command -v node >/dev/null 2>&1 && node -e 'process.exit(0)' </dev/null >/dev/null 2>&1
}

json_node() {
  if host_node_works; then
    node "$@"
    return
  fi
  [ "$DOCKER" = 1 ] && [ -n "$DOCKER_NODE_TAG" ] || return 1
  docker run --rm -i --pull never --network none --entrypoint node \
    "$IMAGE_REPO/$(docker_cli_image):$DOCKER_NODE_TAG" "$@"
}

# Refuse a run that has a model to choose and no way to ask. Named flags only:
# a silent default here is a corpus indexed by a model the operator never chose.
# Ask which embedding model to install. Called twice: once up front, and again
# once the CLI exists, because a first install has no catalog to offer until
# then. The second call passes "final" — there will be no third chance, so a
# catalog that still cannot be read is announced rather than defaulted past.
# Either way the question comes before the download, and before anything is
# registered or started.
# Whether the model store in this install's config directory holds this
# catalog model already, by the manifest the gateway writes after a download.
embedder_downloaded() {
  [ -n "${1:-}" ] && [ -f "$CONFIG_DIR/models/manifest.json" ] || return 1
  sed -n 's/^ *"id": *"\([^"]*\)".*/\1/p' "$CONFIG_DIR/models/manifest.json" 2>/dev/null | grep -qxF -- "$1"
}

choose_embedder() {
  if [ "$EMBEDDER_CHOSEN" = 1 ]; then return 0; fi
  # --no-model and --client-only both clear WANT_MODEL: no model, no question.
  if [ "$WANT_MODEL" != 1 ]; then EMBEDDER_CHOSEN=1; return 0; fi
  if [ "$EMBEDDER_EXPLICIT" = 1 ]; then
    EMBEDDER_CHOSEN=1
    info "Embedding model: $EMBEDDER_ID"
    return 0
  fi
  resolve_existing_cli
  if ! read_embedder_catalog; then
    # No CLI yet, or one too old to know the command: ask again once the CLI
    # exists.
    [ "${1:-}" = final ] || return 0
    EMBEDDER_CHOSEN=1
    warn "Could not read the model catalog from $EXISTING_CLI — installing the default embedding model $EMBEDDER_ID."
    warn "Choose another with: omnesis model catalog --role embed, then omnesis model install <id>"
    return 0
  fi

  EMBEDDER_DEFAULT="$(printf '%s\n' "$EMBEDDER_MENU" | sed -n '1p')"
  EMBEDDER_ASSIGNED="$(printf '%s\n' "$EMBEDDER_MENU" | sed -n '2p')"
  EMBEDDER_OPTIONS="$(printf '%s\n' "$EMBEDDER_MENU" | sed -n '3,$p')"

  # An assignment the catalog does not contain is a model served from
  # somewhere else — an HTTP backend, or a file dropped in by hand. It already
  # works, and no download would change it, so there is nothing to ask, with or
  # without a terminal.
  if [ -n "$EMBEDDER_ASSIGNED" ] &&
     ! printf '%s\n' "$EMBEDDER_OPTIONS" | cut -d'|' -f1 | grep -qxF -- "$EMBEDDER_ASSIGNED"; then
    info "Embedding model: $EMBEDDER_ASSIGNED is already assigned on this machine — leaving it alone."
    EMBEDDER_CHOSEN=1
    EMBEDDER_KEPT=1
    WANT_MODEL=0
    return 0
  fi

  # A catalog model this machine already downloaded is the one it runs: a
  # re-run keeps it rather than asking again or fetching it twice. --embedder
  # names another; --reconfigure asks.
  if [ "${RECONFIGURE_FLAG:-0}" != 1 ]; then
    EMBEDDER_PRESENT=""
    for OPT_ID in $EMBEDDER_ASSIGNED $(printf '%s\n' "$EMBEDDER_OPTIONS" | cut -d'|' -f1); do
      if embedder_downloaded "$OPT_ID"; then EMBEDDER_PRESENT="$OPT_ID"; break; fi
    done
    if [ -n "$EMBEDDER_PRESENT" ]; then
      EMBEDDER_ID="$EMBEDDER_PRESENT"
      EMBEDDER_CHOSEN=1
      EMBEDDER_KEPT=1
      info "Embedding model: $EMBEDDER_ID, already installed here (--embedder <id> switches to another)."
      return 0
    fi
  fi

  # Without a terminal the answer is the one Enter gives: the default.
  if ! is_promptable; then
    EMBEDDER_ID="$EMBEDDER_DEFAULT"
    EMBEDDER_CHOSEN=1
    info "Embedding model: $EMBEDDER_ID, the default (no terminal to ask; --embedder <id> names another, --no-model installs none)."
    return 0
  fi

  echo "" >/dev/tty
  printf 'Which embedding model should power semantic search?\n' >/dev/tty
  EMBEDDER_COUNT=0
  EMBEDDER_DEFAULT_NUM=1
  while IFS='|' read -r OPT_ID OPT_LABEL; do
    [ -n "$OPT_ID" ] || continue
    EMBEDDER_COUNT=$((EMBEDDER_COUNT + 1))
    if [ "$OPT_ID" = "$EMBEDDER_DEFAULT" ]; then
      EMBEDDER_DEFAULT_NUM="$EMBEDDER_COUNT"
      OPT_MARK="*"
    else
      OPT_MARK=" "
    fi
    printf '  %s %2s) %s\n' "$OPT_MARK" "$EMBEDDER_COUNT" "$OPT_LABEL" >/dev/tty
  done <<EOF
$EMBEDDER_OPTIONS
EOF
  printf '  (* is the default; it downloads after the install)\n' >/dev/tty

  EMBEDDER_TRIES=0
  while [ "$EMBEDDER_TRIES" -lt 5 ]; do
    EMBEDDER_TRIES=$((EMBEDDER_TRIES + 1))
    ANSWER="$(ask_tty "Model [$EMBEDDER_DEFAULT_NUM]: ")"
    if [ -z "$ANSWER" ]; then
      EMBEDDER_ID="$EMBEDDER_DEFAULT"
      EMBEDDER_CHOSEN=1
      break
    fi
    case "$ANSWER" in
      *[!0-9]*|??????*) warn "Enter a number between 1 and $EMBEDDER_COUNT."; continue ;;
    esac
    if [ "$ANSWER" -ge 1 ] && [ "$ANSWER" -le "$EMBEDDER_COUNT" ]; then
      EMBEDDER_ID="$(printf '%s\n' "$EMBEDDER_OPTIONS" | sed -n "${ANSWER}p" | cut -d'|' -f1)"
      EMBEDDER_CHOSEN=1
      break
    fi
    warn "Enter a number between 1 and $EMBEDDER_COUNT."
  done
  [ "$EMBEDDER_CHOSEN" = 1 ] || fail "No valid model choice after $EMBEDDER_TRIES attempts. Re-run with --embedder <id>."

  info "Embedding model: $EMBEDDER_ID"
}

# ── Step 4: TLS ───────────────────────────────────────────────────────

env_key_set() {
  # Whether KEY already has a line in the config dir's .env.
  [ -f "$CONFIG_DIR/.env" ] || return 1
  grep -Eq "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$CONFIG_DIR/.env" 2>/dev/null
}

dotenv_value() {
  # Read one value with the daemon's deliberately small dotenv grammar. The
  # first duplicate wins, just as it does when the runtime fills process.env.
  [ -f "$CONFIG_DIR/.env" ] || return 1
  # A Docker host has no working Node; the lines this script writes itself
  # are plain KEY=value, and that is what the fallback reads.
  if ! DOTENV_VIA_NODE="$(dotenv_value_node "$1" 2>/dev/null)"; then
    DOTENV_PLAIN="$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$1[[:space:]]*=//p" "$CONFIG_DIR/.env" | head -n 1)"
    [ -n "$DOTENV_PLAIN" ] || return 1
    DOTENV_PLAIN="$(printf '%s' "$DOTENV_PLAIN" | sed "s/^[[:space:]]*//; s/[[:space:]]*\$//; s/^\"\(.*\)\"\$/\1/; s/^'\(.*\)'\$/\1/")"
    [ -n "$DOTENV_PLAIN" ] || return 1
    printf '%s' "$DOTENV_PLAIN"
    return 0
  fi
  printf '%s' "$DOTENV_VIA_NODE"
}

# The full grammar, through Node: exits non-zero when Node is missing or
# broken, or the key is absent.
dotenv_value_node() {
  command -v node >/dev/null 2>&1 || return 1
  node -e '
const { readFileSync } = require("node:fs");
const parsed = Object.create(null);
for (const line of readFileSync(process.argv[1], "utf8").split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const assignment = trimmed.startsWith("export ")
    ? trimmed.slice("export ".length).trimStart()
    : trimmed;
  const equals = assignment.indexOf("=");
  if (equals <= 0) continue;
  const key = assignment.slice(0, equals).trim();
  if (!key || Object.hasOwn(parsed, key)) continue;
  let value = assignment.slice(equals + 1).trim();
  if (value.length >= 2 && (value[0] === "\"" || value[0] === "\x27") && value.at(-1) === value[0]) {
    value = value.slice(1, -1);
  }
  parsed[key] = value;
}
const value = parsed[process.argv[2]];
if (typeof value !== "string") process.exit(1);
process.stdout.write(value);
' "$CONFIG_DIR/.env" "$1" 2>/dev/null
}

valid_gateway_port() {
  case "$1" in ""|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] 2>/dev/null && [ "$1" -le 65535 ] 2>/dev/null
}

local_gateway_health_origin() {
  node -e '
const { isIP } = require("node:net");
const [bind, port] = process.argv.slice(1);
try {
  const host = bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind;
  const authority = isIP(host) === 6 ? `[${host}]` : host;
  const url = new URL(`https://${authority}`);
  if (url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) process.exit(1);
  url.port = port;
  process.stdout.write(url.origin);
} catch { process.exit(1); }
' "$1" "$2"
}

align_configured_gateway_url_port() {
  # `--port` is an explicit move of this local gateway. Keep an already chosen
  # remote host, but move its client URL with the listener before any CLI call
  # can be redirected to the stale port.
  [ "$GATEWAY_PORT_EXPLICIT" = 1 ] || return 0
  ENV_URL="$(dotenv_value OMNESIS_GATEWAY_URL)" || return 0
  ALIGNED_URL="$(node -e '
try {
  const url = new URL(process.argv[1]);
  if (url.protocol !== "https:") process.exit(1);
  url.port = process.argv[2];
  process.stdout.write(url.origin);
} catch {
  process.exit(1);
}
' "$ENV_URL" "$GATEWAY_PORT" 2>/dev/null)" || return 0
  if [ "$ALIGNED_URL" != "$ENV_URL" ]; then
    TRUST_ORIGIN="$(dotenv_value OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN || true)"
    set_env OMNESIS_GATEWAY_URL "$ALIGNED_URL"
    if [ "$TRUST_ORIGIN" = "$ENV_URL" ]; then
      set_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN "$ALIGNED_URL"
    fi
  fi
}

# A gateway that moves to another port strands every device paired with it:
# each one stored the old address, and a remote collector's service unit
# carries its URL and dials it for good. Nothing on this machine can re-point
# them, so the move names them before anything changes, and the banner says
# what brings each back. Read while the gateway still answers where its
# clients know it, with the CLI this run just installed.
PORT_MOVE_FROM=""
PORT_MOVE_DEVICES=""
PORT_MOVE_DEVICES_READ=0
note_port_move() {
  [ "$GATEWAY_PORT_EXPLICIT" = 1 ] || return 0
  [ "$WANT_HARDENED" = 0 ] || return 0
  registered_before_run gateway || return 0
  PORT_MOVE_FROM="$(dotenv_value OMNESIS_GATEWAY_PORT || printf '7600')"
  if [ "$PORT_MOVE_FROM" = "$GATEWAY_PORT" ]; then
    PORT_MOVE_FROM=""
    return 0
  fi
  # This machine's own collector follows the move with the rest of this run.
  LOCAL_COLLECTOR_NAME="$(node -e '
try {
  const j = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (typeof j.deviceName === "string") process.stdout.write(j.deviceName);
} catch { /* no collector has run here */ }
' "$CONFIG_DIR/collector-pairing-state.json" 2>/dev/null || true)"
  if DEVICES_JSON="$("$OMNESIS_BIN" devices list --json </dev/null 2>/dev/null)" &&
     PORT_MOVE_DEVICES="$(printf '%s' "$DEVICES_JSON" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  const { items } = JSON.parse(s);
  if (!Array.isArray(items)) process.exit(1);
  // A name is the operator'"'"'s text and lands on their terminal.
  const field = (v) => String(v).replace(/[\x00-\x1f\x7f]/g, " ");
  for (const d of items) {
    // A CLI token and a portal session reach the gateway by whatever URL
    // they are handed next; a revoked device is not coming back by itself.
    if (!d || d.revokedAt != null || d.kind === "cli" || d.kind === "portal") continue;
    if (d.kind === "collector" && d.name === process.argv[1]) continue;
    process.stdout.write(`${field(d.id)}\t${field(d.kind)}\t${field(d.name)}\n`);
  }
});' "$LOCAL_COLLECTOR_NAME" 2>/dev/null)"; then
    PORT_MOVE_DEVICES_READ=1
  fi
  if [ "$PORT_MOVE_DEVICES_READ" = 0 ]; then
    warn "Moving the gateway from port $PORT_MOVE_FROM to $GATEWAY_PORT. Its paired devices could not be listed; any collector, agent, phone or browser paired on another machine keeps dialling port $PORT_MOVE_FROM until it is pointed at $GATEWAY_PORT."
  elif [ -n "$PORT_MOVE_DEVICES" ]; then
    warn "Moving the gateway from port $PORT_MOVE_FROM to $GATEWAY_PORT. These paired devices keep dialling port $PORT_MOVE_FROM until each is pointed at $GATEWAY_PORT:"
    printf '%s\n' "$PORT_MOVE_DEVICES" | while IFS="$(printf '\t')" read -r DEVICE_ID DEVICE_KIND DEVICE_NAME; do
      warn "  $DEVICE_NAME ($DEVICE_KIND, $DEVICE_ID)"
    done
    warn "What to run for each is printed when the install finishes."
  fi
}

# The banner's half of note_port_move: for each stranded device, the command
# that points it at the new port. A collector's unit is re-registered by the
# installer on that machine, so it gets the installer line; a repair code keeps
# its device id, sources and cursors. Every other kind is re-pointed by the
# steps `omnesis devices repair` prints for it.
print_port_move_lines() {
  [ -n "$PORT_MOVE_FROM" ] || return 0
  [ "$PORT_MOVE_DEVICES_READ" = 0 ] || [ -n "$PORT_MOVE_DEVICES" ] || return 0
  MOVE_URL="$(banner_gateway_url)"
  MOVE_FP="$(cert_fingerprint "$(banner_cert_path)" || true)"
  echo ""
  printf ''"$C_BOLD_YELLOW"'Point paired devices at port %s'"$C_RESET"' — they still dial port %s:\n' "$GATEWAY_PORT" "$PORT_MOVE_FROM"
  if [ "$PORT_MOVE_DEVICES_READ" = 0 ]; then
    echo ""
    echo "  The device list could not be read. See it with: omnesis devices list"
    echo "  Then, for each device on another machine: omnesis devices repair <device> --gateway-url $MOVE_URL"
    echo "  and follow what it prints; a collector's machine re-runs this installer with"
    echo "  --collector --gateway-url $MOVE_URL --code <repair code>."
    echo ""
    return 0
  fi
  printf '%s\n' "$PORT_MOVE_DEVICES" | while IFS="$(printf '\t')" read -r DEVICE_ID DEVICE_KIND DEVICE_NAME; do
    echo ""
    if [ "$DEVICE_KIND" = collector ]; then
      echo "  Collector $DEVICE_NAME — mint a repair code here, then re-run the installer on its machine:"
      echo ""
      echo "    omnesis devices repair $DEVICE_ID"
      echo ""
      if [ -n "$MOVE_FP" ]; then
        echo "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\"
        echo "      --gateway-url $MOVE_URL \\"
        echo "      --trust-fingerprint sha256:$MOVE_FP \\"
      else
        echo "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\"
        echo "      --gateway-url $MOVE_URL \\"
      fi
      echo "      --code <repair code>"
    else
      echo "  $DEVICE_NAME ($DEVICE_KIND) — mint a repair code here and follow what it prints:"
      echo ""
      echo "    omnesis devices repair $DEVICE_ID --gateway-url $MOVE_URL"
    fi
  done
  echo ""
  echo "  (Use the name each machine already reaches this gateway by, on port $GATEWAY_PORT.)"
  echo ""
}

custom_tls_configured() {
  # Automatic Tailscale detection may renew or replace certificates this
  # installer owns, but it must not seize an operator-managed cert/key pair.
  CONFIGURED_TLS_CERT="$(dotenv_value OMNESIS_TLS_CERT)" || CONFIGURED_TLS_CERT=""
  CONFIGURED_TLS_KEY="$(dotenv_value OMNESIS_TLS_KEY)" || CONFIGURED_TLS_KEY=""
  [ -n "$CONFIGURED_TLS_CERT" ] || [ -n "$CONFIGURED_TLS_KEY" ] || return 1
  case "$CONFIGURED_TLS_CERT|$CONFIGURED_TLS_KEY" in
    "$CONFIG_DIR/tls/mkcert.crt|$CONFIG_DIR/tls/mkcert.key"|\
    "$CONFIG_DIR/tls/tailscale.crt|$CONFIG_DIR/tls/tailscale.key") return 1 ;;
    *) return 0 ;;
  esac
}

installer_tailscale_tls_configured() {
  CONFIGURED_TLS_CERT="$(dotenv_value OMNESIS_TLS_CERT || true)"
  CONFIGURED_TLS_KEY="$(dotenv_value OMNESIS_TLS_KEY || true)"
  [ "$CONFIGURED_TLS_CERT" = "$CONFIG_DIR/tls/tailscale.crt" ] && \
    [ "$CONFIGURED_TLS_KEY" = "$CONFIG_DIR/tls/tailscale.key" ]
}

# Make what was just written survive a power cut. These files are small and
# written once, and a crash seconds after an install left the service units,
# .env and keyring.pass empty on ext4 (commit=30): systemd reported the units
# masked, nothing started at boot, and an empty keyring.pass leaves the index
# openable only with the recovery code. `sync FILE` is coreutils; where it is
# not understood, syncing everything is the honest fallback.
sync_path() {
  [ -e "$1" ] || return 0
  sync "$1" 2>/dev/null || sync 2>/dev/null || true
}

set_env() {
  # Write KEY=value in the config dir's .env, replacing any existing line.
  # For values the installer owns outright — a gateway URL has to name the
  # certificate this run just minted, and a stale one from an earlier run is
  # a handshake failure, not a preference to preserve.
  KEY="$1"; VALUE="$2"
  mkdir -p "$CONFIG_DIR"
  ( umask 077; touch "$CONFIG_DIR/.env" )
  chmod 600 "$CONFIG_DIR/.env" 2>/dev/null || true
  if env_key_set "$KEY"; then
    ENV_TMP="$CONFIG_DIR/.env.$$"
    ( umask 077; grep -Ev "^[[:space:]]*(export[[:space:]]+)?$KEY[[:space:]]*=" "$CONFIG_DIR/.env" > "$ENV_TMP" || true )
    printf '%s=%s\n' "$KEY" "$VALUE" >> "$ENV_TMP"
    mv "$ENV_TMP" "$CONFIG_DIR/.env"
  else
    printf '%s=%s\n' "$KEY" "$VALUE" >> "$CONFIG_DIR/.env"
  fi
  docker_own_path "$CONFIG_DIR/.env"
  sync_path "$CONFIG_DIR/.env"
  sync_path "$CONFIG_DIR"
}

unset_env() {
  KEY="$1"
  [ -f "$CONFIG_DIR/.env" ] || return 0
  env_key_set "$KEY" || return 0
  ENV_TMP="$CONFIG_DIR/.env.$$"
  ( umask 077; grep -Ev "^[[:space:]]*(export[[:space:]]+)?$KEY[[:space:]]*=" "$CONFIG_DIR/.env" > "$ENV_TMP" || true )
  mv "$ENV_TMP" "$CONFIG_DIR/.env"
  docker_own_path "$CONFIG_DIR/.env"
  sync_path "$CONFIG_DIR/.env"
  sync_path "$CONFIG_DIR"
}

append_env() {
  # Append KEY=value to the config dir's .env unless the key is already set.
  KEY="$1"; VALUE="$2"
  mkdir -p "$CONFIG_DIR"
  touch "$CONFIG_DIR/.env"
  # It carries the path to the passphrase that unseals the index, among other
  # things a neighbouring account has no business reading.
  chmod 600 "$CONFIG_DIR/.env" 2>/dev/null || true
  if env_key_set "$KEY"; then
    # A re-run records what an earlier run already did; only a different
    # value is worth a word.
    [ "$(dotenv_value "$KEY" 2>/dev/null || true)" = "$VALUE" ] || \
      warn "$KEY already set in $CONFIG_DIR/.env — leaving it alone."
  else
    printf '%s=%s\n' "$KEY" "$VALUE" >> "$CONFIG_DIR/.env"
    docker_own_path "$CONFIG_DIR/.env"
    sync_path "$CONFIG_DIR/.env"
    sync_path "$CONFIG_DIR"
  fi
}

tailscale_cli() {
  if [ "${TAILSCALE_CLI_BUNDLED:-0}" = 1 ]; then
    TAILSCALE_BE_CLI=1 "$TAILSCALE_CLI" "$@"
  else
    "$TAILSCALE_CLI" "$@"
  fi
}

# Run a command for at most $1 seconds: macOS has no timeout(1). The command
# runs in the background (so "$@" must be a program, not a shell function, for
# the kill to reach it) and a watchdog kills it when the time is up; the
# watchdog's own output goes nowhere, so a caller reading the command's output
# through a pipe is not held open by it.
run_bounded() {
  RB_LIMIT="$1"
  shift
  "$@" &
  RB_PID=$!
  (
    trap 'kill "${RB_SLEEP:-}" 2>/dev/null; exit 0' TERM
    sleep "$RB_LIMIT" &
    RB_SLEEP=$!
    wait "$RB_SLEEP" && kill "$RB_PID" 2>/dev/null
  ) </dev/null >/dev/null 2>&1 &
  RB_WATCHDOG=$!
  RB_STATUS=0
  wait "$RB_PID" || RB_STATUS=$?
  kill "$RB_WATCHDOG" 2>/dev/null || true
  wait "$RB_WATCHDOG" 2>/dev/null || true
  if [ "$RB_STATUS" = 143 ]; then echo "no answer within ${RB_LIMIT}s" >&2; fi
  return "$RB_STATUS"
}

# tailscale_cli, bounded to $1 seconds: a CLI that hangs (a wedged daemon, an
# app waiting on its GUI) must not stall the installer.
tailscale_cli_bounded() {
  TS_LIMIT="$1"
  shift
  if [ "${TAILSCALE_CLI_BUNDLED:-0}" = 1 ]; then
    run_bounded "$TS_LIMIT" env TAILSCALE_BE_CLI=1 "$TAILSCALE_CLI" "$@"
  else
    run_bounded "$TS_LIMIT" "$TAILSCALE_CLI" "$@"
  fi
}

# One field of the `tailscale status --json` text in $1, read with awk rather
# than Node because a Docker host need have no Node: `backend` is BackendState,
# `name` this machine's MagicDNS name (Self.DNSName, without its final dot),
# and `certs` whether the tailnet issues HTTPS certificates — `on` when
# CertDomains lists a domain, `off` when it lists none (HTTPS certificates are
# switched off in the admin console), `unknown` for a client too old to say.
# The top-level keys come first in the order tailscaled writes them, so the
# first "Self" is this machine's, and only that object is searched for its
# name: a peer's DNSName is never taken for it.
tailscale_status_field() {
  printf '%s' "$1" | tr '\n\r\t' '   ' | awk -v field="$2" '
    { s = s $0 " " }
    function value(text, key,   v) {
      if (!match(text, "\"" key "\"[ ]*:[ ]*\"[^\"]*\"")) return ""
      v = substr(text, RSTART, RLENGTH)
      sub("^\"" key "\"[ ]*:[ ]*\"", "", v)
      sub(/"$/, "", v)
      return v
    }
    END {
      if (field == "backend") { printf "%s", value(s, "BackendState"); exit }
      if (field == "certs") {
        if (match(s, /"CertDomains"[ ]*:[ ]*\[[ ]*"/)) printf "on"
        else if (match(s, /"CertDomains"[ ]*:/)) printf "off"
        else printf "unknown"
        exit
      }
      i = index(s, "\"Self\"")
      if (i == 0) exit
      t = substr(s, i)
      j = index(t, "{")
      if (j == 0) exit
      depth = 0; quoted = 0
      for (k = j; k <= length(t); k++) {
        c = substr(t, k, 1)
        if (quoted) { if (c == "\\") k++; else if (c == "\"") quoted = 0; continue }
        if (c == "\"") quoted = 1
        else if (c == "{") depth++
        else if (c == "}") { depth--; if (depth == 0) break }
      }
      name = value(substr(t, j, k - j + 1), "DNSName")
      sub(/\.$/, "", name)
      printf "%s", name
    }'
}

tailscale_cli_ready() {
  TAILSCALE_CLI="$1"
  TAILSCALE_CLI_BUNDLED="$2"
  TS_STATUS_JSON="$(tailscale_cli_bounded 10 status --json 2>/dev/null || true)"
  [ "$(tailscale_status_field "$TS_STATUS_JSON" backend)" = Running ]
}

find_tailscale_cli() {
  TS_PATH_CLI="$(command -v tailscale 2>/dev/null || true)"
  if [ -n "$TS_PATH_CLI" ] && tailscale_cli_ready "$TS_PATH_CLI" 0; then return 0; fi
  if [ "$PLATFORM" = darwin ]; then
    # The installer's tests point this at a scratch directory, so a developer's
    # own Tailscale is never asked for its tailnet, let alone a certificate.
    TS_ROOT="${OMNESIS_TEST_HOST_ROOT:-}"
    # Homebrew's CLI where PATH does not reach it (a non-login shell); the
    # gateway's launchd PATH gets the same fallback (tailscale-cli.ts).
    for TS_BREW_CLI in "$TS_ROOT/opt/homebrew/bin/tailscale" "$TS_ROOT/usr/local/bin/tailscale"; do
      case ":$PATH:" in *":${TS_BREW_CLI%/*}:"*) continue ;; esac
      if [ -x "$TS_BREW_CLI" ] && tailscale_cli_ready "$TS_BREW_CLI" 0; then return 0; fi
    done
    if [ -x "$TS_ROOT/Applications/Tailscale.app/Contents/MacOS/Tailscale" ] && \
       tailscale_cli_ready "$TS_ROOT/Applications/Tailscale.app/Contents/MacOS/Tailscale" 1; then return 0; fi
    if [ -x "$HOME/Applications/Tailscale.app/Contents/MacOS/Tailscale" ] && \
       tailscale_cli_ready "$HOME/Applications/Tailscale.app/Contents/MacOS/Tailscale" 1; then return 0; fi
  fi
  return 1
}

# mkcert on PATH, else Homebrew's where PATH does not reach it; the gateway
# renews through the same candidates (host-cli.ts).
find_mkcert_cli() {
  MKCERT_CLI="$(command -v mkcert 2>/dev/null || true)"
  [ -z "$MKCERT_CLI" ] || return 0
  [ "$PLATFORM" = darwin ] || return 1
  for MKCERT_CLI in "${OMNESIS_TEST_HOST_ROOT:-}/opt/homebrew/bin/mkcert" \
                    "${OMNESIS_TEST_HOST_ROOT:-}/usr/local/bin/mkcert"; do
    case ":$PATH:" in *":${MKCERT_CLI%/*}:"*) continue ;; esac
    [ -x "$MKCERT_CLI" ] && return 0
  done
  MKCERT_CLI=""
  return 1
}

provision_tls() {
  PORTAL_HOST="localhost"
  if [ "$WANT_TLS" = 0 ]; then
    TLS_TRUST_REASON=skipped
    keep_tailscale_portal_host_if_configured
    return 0
  fi

  if [ "$USE_MKCERT" = 1 ]; then
    if find_mkcert_cli; then
      info "Provisioning a mkcert certificate (you may be prompted to trust the local CA)..."
      mkdir -p "$CONFIG_DIR/tls"
      HOST_VALUE="$(hostname -s 2>/dev/null || hostname)"
      HOSTLOCAL="$(node -e '
const value = process.argv[1].trim().replace(/\.$/, "").toLowerCase();
const withoutLocal = value.replace(/\.local$/i, "");
const short = withoutLocal.split(".")[0] || "";
const valid =
  short !== "localhost" &&
  short.length <= 63 &&
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(short);
process.stdout.write(valid ? `${short}.local` : "omnesis.local");
' "$HOST_VALUE")"
      PREVIOUS_TLS_CERT="$(dotenv_value OMNESIS_TLS_CERT || true)"
      PREVIOUS_TLS_KEY="$(dotenv_value OMNESIS_TLS_KEY || true)"
      if [ "$PREVIOUS_TLS_CERT" = "$CONFIG_DIR/tls/mkcert.crt" ] && \
         [ "$PREVIOUS_TLS_KEY" = "$CONFIG_DIR/tls/mkcert.key" ]; then
        MKCERT_ADDRESS_PREVIOUS="$(configured_remote_gateway_url || true)"
      fi
      "$MKCERT_CLI" -install
      # Node is already a hard installer dependency. Use an argv array so an
      # interface value can never become shell syntax, and degrade to the four
      # fixed names if this host cannot enumerate its interfaces.
      node -e '
const { execFileSync } = require("node:child_process");
const { BlockList, isIP } = require("node:net");
const { networkInterfaces } = require("node:os");

let interfaces = {};
try {
  interfaces = networkInterfaces();
} catch {
  // The fixed names still make a useful local certificate.
}

const addresses = new Set();
const blocked = new BlockList();
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addAddress("0.0.0.0", "ipv4");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
blocked.addAddress("::ffff:0.0.0.0", "ipv6");
for (const list of Object.values(interfaces || {})) {
  if (!list) continue;
  for (const entry of list) {
    if (entry.internal) continue;
    if (entry.address.includes("%")) continue;
    const family = isIP(entry.address);
    if (family === 0) continue;
    if (blocked.check(entry.address, family === 4 ? "ipv4" : "ipv6")) continue;
    addresses.add(entry.address);
  }
}

try {
  execFileSync(
    process.argv[1],
    [
      "-cert-file",
      process.argv[2],
      "-key-file",
      process.argv[3],
      "localhost",
      "127.0.0.1",
      "::1",
      process.argv[4],
      ...[...addresses].sort(),
    ],
    { stdio: "inherit" },
  );
} catch (error) {
  process.exit(typeof error.status === "number" && error.status > 0 ? error.status : 1);
}
' "$MKCERT_CLI" "$CONFIG_DIR/tls/mkcert.crt" "$CONFIG_DIR/tls/mkcert.key" "$HOSTLOCAL"
      tls_owner_only "$CONFIG_DIR/tls/mkcert.crt" "$CONFIG_DIR/tls/mkcert.key"
      set_env OMNESIS_TLS_CERT "$CONFIG_DIR/tls/mkcert.crt"
      set_env OMNESIS_TLS_KEY "$CONFIG_DIR/tls/mkcert.key"
      unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
      # The local hostname is the default for another machine, but an
      # interactive install may choose any remote address in the cert below.
      MKCERT_ADDRESS_CERT="$CONFIG_DIR/tls/mkcert.crt"
      MKCERT_ADDRESS_DEFAULT="https://$HOSTLOCAL:$GATEWAY_PORT"
      # Restore a still-covered non-default choice before starting services,
      # so a startup failure cannot erase it. Defaults carry no provenance:
      # a later interactive rerun should still get the address picker.
      MKCERT_ADDRESS_PREVIOUS="$(canonical_gateway_url "$MKCERT_ADDRESS_PREVIOUS" || true)"
      MKCERT_ADDRESS_OPTIONS="$(certificate_gateway_urls "$MKCERT_ADDRESS_CERT" || true)"
      MKCERT_ADDRESS_DEFAULT="$(resolvable_gateway_url_default "$MKCERT_ADDRESS_DEFAULT" "$MKCERT_ADDRESS_OPTIONS")"
      if [ -n "$MKCERT_ADDRESS_PREVIOUS" ] && \
         [ "$MKCERT_ADDRESS_PREVIOUS" != "$MKCERT_ADDRESS_DEFAULT" ] && \
         printf '%s\n' "$MKCERT_ADDRESS_OPTIONS" | grep -Fqx "$MKCERT_ADDRESS_PREVIOUS"; then
        set_env OMNESIS_GATEWAY_URL "$MKCERT_ADDRESS_PREVIOUS"
      else
        MKCERT_ADDRESS_PREVIOUS=""
        set_env OMNESIS_GATEWAY_URL "$MKCERT_ADDRESS_DEFAULT"
      fi
      BANNER_HOST="$HOSTLOCAL"
      info "mkcert certificate installed — the portal will load without warnings."
    else
      TLS_TRUST_REASON=mkcert
      warn "--mkcert requested but mkcert is not installed (https://mkcert.dev). Continuing with the self-signed cert."
    fi
    return 0
  fi

  if custom_tls_configured; then
    unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
    info "Existing operator-managed TLS configuration left unchanged."
    return 0
  fi

  if find_tailscale_cli; then
    TS_NAME="$(tailscale_status_field "$TS_STATUS_JSON" name)"
    TS_CERTS="$(tailscale_status_field "$TS_STATUS_JSON" certs)"
    if [ -z "$TS_NAME" ]; then
      if installer_tailscale_tls_configured; then
        info "Tailscale reported no MagicDNS name — keeping the existing Tailscale certificate."
        keep_tailscale_portal_host
      else
        unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
        TLS_TRUST_REASON=nomagicdns
        warn "Tailscale reported no MagicDNS name — continuing with the self-signed certificate."
      fi
      print_tailscale_magicdns_fix
      return 0
    fi
    if [ "$TS_CERTS" = off ] && ! installer_tailscale_tls_configured; then
      unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
      TLS_TRUST_REASON=disabled
      print_tailscale_certs_disabled "$TS_NAME"
      return 0
    fi
    # A certificate an earlier run set up is renewed without asking again.
    if ! installer_tailscale_tls_configured && ! ask_tailscale_certificate "$TS_NAME"; then
      unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
      TLS_TRUST_REASON=declined
      info "Skipped — the gateway will use its self-signed certificate."
      return 0
    fi
    info "Tailscale detected — minting a real certificate for $TS_NAME..."
    mkdir -p "$CONFIG_DIR/tls"
    if mint_tailscale_cert "$CONFIG_DIR/tls/tailscale.crt" \
                           "$CONFIG_DIR/tls/tailscale.key" "$TS_NAME"; then
      tls_owner_only "$CONFIG_DIR/tls/tailscale.crt" "$CONFIG_DIR/tls/tailscale.key"
      TAILSCALE_GATEWAY_URL="$(node -e 'process.stdout.write(new URL(process.argv[1]).origin)' \
        "https://$TS_NAME:$GATEWAY_PORT")"
      set_env OMNESIS_TLS_CERT "$CONFIG_DIR/tls/tailscale.crt"
      set_env OMNESIS_TLS_KEY "$CONFIG_DIR/tls/tailscale.key"
      # The cert only covers the MagicDNS name, so every local client
      # addresses the gateway by that name from now on — including a re-run
      # whose .env still carries the localhost URL of an untrusted-cert
      # install, which this certificate would reject.
      set_env OMNESIS_GATEWAY_URL "$TAILSCALE_GATEWAY_URL"
      set_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN "$TAILSCALE_GATEWAY_URL"
      PORTAL_HOST="$TS_NAME"
      info "Certificate installed — the portal will load without warnings at $TAILSCALE_GATEWAY_URL/portal/"
    else
      if installer_tailscale_tls_configured; then
        warn "tailscale cert renewal failed: $(tailscale_cert_reason). Keeping the existing Tailscale certificate."
        keep_tailscale_portal_host
      else
        unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
        TLS_TRUST_REASON=failed
        warn "tailscale cert failed: $(tailscale_cert_reason). Continuing with the self-signed cert."
      fi
      print_tailscale_cert_fix
    fi
    return 0
  fi

  # Preserve the proof from an earlier installer-owned Tailscale certificate
  # when tailscaled is temporarily unavailable. Any other TLS setup must opt
  # into system trust explicitly through gateway configuration.
  if installer_tailscale_tls_configured; then
    info "Tailscale is unavailable — keeping the existing Tailscale certificate."
    keep_tailscale_portal_host
    return 0
  fi
  unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
  TLS_TRUST_REASON=absent
  info "No Tailscale detected — the gateway will use its self-signed certificate."
  info "The installer never joins a network or changes tailnet settings for you."
}

keep_tailscale_portal_host_if_configured() {
  ! installer_tailscale_tls_configured || keep_tailscale_portal_host
}

# A kept Tailscale certificate covers only the MagicDNS name the recorded
# gateway URL carries, so the banner addresses the portal by it too.
keep_tailscale_portal_host() {
  KEPT_HOST="$(dotenv_value OMNESIS_GATEWAY_URL 2>/dev/null | sed -n 's#^https://\([^:/]*\).*$#\1#p')" || KEPT_HOST=""
  [ -z "$KEPT_HOST" ] || PORTAL_HOST="$KEPT_HOST"
}

# The visible Tailscale step: say what the certificate is for, then ask, with
# Yes the default. Without a terminal (or with --no-prompt) the answer is that
# default, so an unattended install keeps getting a trusted certificate;
# --no-tls is how a script opts out.
ask_tailscale_certificate() {
  is_promptable || return 0
  echo "" >/dev/tty
  printf 'Browsers, the Chrome extension and AI agents connect only to a gateway with a trusted\n' >/dev/tty
  printf 'certificate; without one it serves a self-signed certificate they refuse. Tailscale issues\n' >/dev/tty
  printf 'one from Let'"'"'s Encrypt for this machine'"'"'s tailnet name, which is then published in the\n' >/dev/tty
  printf 'public Certificate Transparency logs.\n' >/dev/tty
  TS_ASK_ATTEMPTS=0
  while [ "$TS_ASK_ATTEMPTS" -lt 5 ]; do
    TS_ANSWER="$(ask_tty "Tailscale detected — set up a trusted HTTPS certificate for $1? [Y/n] ")"
    TS_ANSWER="$(printf '%s' "$TS_ANSWER" | tr '[:upper:]' '[:lower:]')"
    case "$TS_ANSWER" in
      ''|y|yes) return 0 ;;
      n|no) return 1 ;;
      *)
        printf 'Please answer y or n.\n' >/dev/tty
        TS_ASK_ATTEMPTS=$((TS_ASK_ATTEMPTS + 1))
        ;;
    esac
  done
  warn "No valid answer was entered — setting up the Tailscale certificate, the default."
  return 0
}

# tailscaled answers an account that is neither root nor this machine's
# Tailscale operator with "Access denied: cert access denied". That permission
# is local to the machine — it decides which account may ask tailscaled for a
# certificate, and changes nothing on the tailnet — so an account that already
# holds sudo gains no authority it lacked by being granted it. Taking it matters
# beyond this install: the gateway runs as this same account and re-mints the
# certificate itself before it expires, so minting once through `sudo` would
# leave a certificate that nothing can renew. Any other failure is the
# operator's to resolve, and is reported rather than worked around.
# `tailscale cert` orders from Let's Encrypt, which takes seconds, so its bound
# is generous: it only keeps a hung daemon from stalling the install for good.
TS_CERT_ERROR=""
# Ordering a certificate goes through Tailscale's control plane and Let's
# Encrypt, and either can answer a server error or turn one order down
# ("status: invalid") on a bad moment. Such a failure is tried again, after
# each wait here, before the installer settles for the self-signed
# certificate; a refusal that names a cause the operator has to fix is not.
TS_CERT_RETRY_SECONDS="${OMNESIS_TAILSCALE_CERT_RETRY_SECONDS:-10 30}"
tailscale_cert_attempts() {
  for TS_CERT_WAIT in "" $TS_CERT_RETRY_SECONDS; do
    if [ -n "$TS_CERT_WAIT" ]; then
      case "$TS_CERT_ERROR" in
        *"Internal Server Error"*|*"Bad Gateway"*|*"Service Unavailable"*|*"Gateway Timeout"*|*"status: invalid"*|*"timed out"*|*"timeout"*) ;;
        *) return 1 ;;
      esac
      info "tailscale cert failed: $(tailscale_cert_reason) — trying again in ${TS_CERT_WAIT}s..."
      sleep "$TS_CERT_WAIT"
    fi
    TS_CERT_ERROR="$(tailscale_cli_bounded 300 cert --cert-file "$1" --key-file "$2" "$3" 2>&1 >/dev/null)" && return 0
  done
  return 1
}

# The pair a mint leaves is owner-only, like the rest of the config directory:
# `tailscale cert` and mkcert write the certificate world-readable, and the
# doctor reports any entry that is not. The gateway reads it as this account.
tls_owner_only() {
  chmod 700 "$CONFIG_DIR/tls" 2>/dev/null || true
  chmod 600 "$@" 2>/dev/null || true
}

mint_tailscale_cert() {
  tailscale_cert_attempts "$1" "$2" "$3" && return 0
  case "$TS_CERT_ERROR" in
    *"cert access denied"*) ;;
    *) return 1 ;;
  esac
  # The dedicated-account gateway runs as an account this one does not choose
  # here, so the permission it needs is not this account's to take.
  [ "${WANT_HARDENED:-0}" = 0 ] || return 1
  [ "$PLATFORM" = linux ] || return 1
  resolve_sudo || return 1
  TS_OPERATOR="$(id -un)"
  info "tailscaled will not issue a certificate to $TS_OPERATOR — asking for the Tailscale operator permission on this machine, which the gateway needs too (it renews the certificate as $TS_OPERATOR)..."
  # Only stdout is quiet: sudo writes its password prompt and its refusals to
  # stderr, and an installer that hides those looks hung on any machine whose
  # sudo asks for a password.
  run_privileged tailscale set --operator="$TS_OPERATOR" >/dev/null || {
    warn "Could not take the Tailscale operator permission on this machine."
    return 1
  }
  tailscale_cert_attempts "$1" "$2" "$3" || return 1
  info "Granted on this machine only — nothing on your tailnet changed."
  return 0
}

# The first line of what tailscaled actually said, for a message that names the
# reason instead of guessing at one.
tailscale_cert_reason() {
  printf '%s\n' "$TS_CERT_ERROR" | sed -n '1p' | sed 's/[[:space:]]*$//' | grep . || printf 'no reason given'
}

# What a failed `tailscale cert` needs from the operator. The installer only
# asks tailscaled for a certificate; the tailnet settings and the permission
# to ask are the operator's, so it names them instead of changing anything.
print_tailscale_magicdns_fix() {
  info "A Tailscale certificate needs MagicDNS: enable it for the tailnet in the Tailscale admin console, then run: $(tls_fix_command)"
}

print_tailscale_cert_fix() {
  info "Nothing on your tailnet was changed. Enable HTTPS certificates and MagicDNS for the tailnet in the Tailscale admin console: https://tailscale.com/kb/1153/enabling-https"
  if [ "$PLATFORM" = linux ]; then
    info "On Linux, tailscale cert also needs your user to be the Tailscale operator: sudo tailscale set --operator=\$USER"
  fi
  info "Then run: $(tls_fix_command)"
}

# Tailscale is up, but the tailnet's HTTPS certificates are switched off, so
# `tailscale cert` could only fail: say so instead of asking for one.
print_tailscale_certs_disabled() {
  warn "Tailscale is connected, but HTTPS certificates are switched off for this tailnet, so it cannot issue one for $1. Continuing with the self-signed certificate."
  info "Nothing on your tailnet was changed. Turn on HTTPS Certificates in the DNS page of the Tailscale admin console (https://login.tailscale.com/admin/dns), then run: $(tls_fix_command)"
}

# The one command that gives this gateway a trusted certificate once Tailscale
# can issue one: the host CLI on a native install; on a Docker install, whose
# containers cannot reach the host's tailscaled, this installer again.
tls_fix_command() {
  if [ "$DOCKER" = 1 ]; then
    printf 'curl -fsSL https://omnesis.dev/install.sh | sh -s -- %s' "$(docker_rerun_flags)"
  else
    printf 'omnesis tls provision'
  fi
}

# The flags that re-run this Docker install as it is: its role, network and port.
docker_rerun_flags() {
  DOCKER_RERUN="--docker"
  [ "$DOCKER_COMBINED" = 0 ] || DOCKER_RERUN="$DOCKER_RERUN --combined"
  [ "$DOCKER_GATEWAY_ONLY" = 0 ] || DOCKER_RERUN="$DOCKER_RERUN --gateway-only"
  [ "$DOCKER_NETWORK" = bridge ] || DOCKER_RERUN="$DOCKER_RERUN --docker-network $DOCKER_NETWORK"
  [ "$GATEWAY_PORT" = 7600 ] || DOCKER_RERUN="$DOCKER_RERUN --port $GATEWAY_PORT"
  printf '%s' "$DOCKER_RERUN"
}

# ── Step 5: opportunistic keyring setup ──────────────────────────────────────

keyring_available() {
  STATUS_JSON="$("$OMNESIS_BIN" keyring status --json 2>/dev/null || true)"
  [ -n "$STATUS_JSON" ] || return 1
  printf '%s' "$STATUS_JSON" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(s);
    process.exit(j.store?.available === true && j.store?.secure === true ? 0 : 1);
  } catch {
    process.exit(1);
  }
});' >/dev/null 2>&1
}

# Whether this run leaves behind a secret the keyring would seal. A gateway has
# its index and admin token; a collector has its device token. A plain CLI host
# has neither, so it is not offered the passphrase flag, nor told to re-run with
# one. A harness host never reaches the keyring at all: the harness keeps its
# credentials in its own home.
seals_secrets() { [ "$CLIENT_ONLY_FLAG" = 0 ]; }

setup_keyring_init() {
  [ "$WANT_KEYRING" = 1 ] || { warn "Skipping keyring setup (--no-keyring) — no encryption at rest. Arm it later with: $NATIVE_CMD secure"; return 0; }
  # A container has no OS keyring to open, so there is nothing to probe:
  # encryption at rest there is the passphrase backend or nothing, which the
  # question below says in its own words.
  if [ "$DOCKER" != 1 ]; then
    info "Checking OS keyring availability..."
    if keyring_available; then
      if cli_for_person "$OMNESIS_BIN" keyring init; then
        KEYRING_READY=1
        info "Keyring root key ready."
        return 0
      fi
      # The keyring looked usable but refused the root key — a macOS keychain
      # reached from outside the login session, over SSH for instance. Going on
      # would install without encryption at rest behind a warning, so the run
      # faces the same choice as a machine with no usable keyring.
      warn "The OS keyring refused to store the install root key."
    fi
  fi

  # No usable OS keyring — a headless Linux box, or a login keychain nobody
  # unlocked. A passphrase file supplied up front answers the question; without
  # one, ask, because both answers are defensible and neither is safe to guess.
  if [ -n "$KEYRING_PASSPHRASE_FILE" ]; then
    arm_passphrase_keyring "$KEYRING_PASSPHRASE_FILE"
    return 0
  fi

  # A container's answer is offered by default, so a run without a terminal
  # takes it, as Enter would.
  if [ "$DOCKER" = 1 ] && ! is_promptable; then
    info "Encrypting at rest with a generated passphrase file (no terminal to ask; --no-keyring installs without, and arms it later with: omnesis secure)."
    arm_generated_passphrase_keyring
    return 0
  fi

  if ! is_promptable; then
    # --keyring-passphrase-file is refused by every role that seals nothing, so
    # such a run is only ever offered the flag it can actually accept.
    if seals_secrets; then
      KEYRING_REMEDY="--keyring-passphrase-file <abs-path> to arm encryption at rest from that passphrase, or --no-keyring to install without it"
    else
      KEYRING_REMEDY="--no-keyring to install without encryption at rest"
    fi
    fail "This machine has no usable OS keyring, and no terminal to ask what to do about it. Re-run with $KEYRING_REMEDY (you can arm it later with: omnesis secure)."
  fi

  if [ "$DOCKER" = 1 ]; then
    docker_keyring_question
    return 0
  fi

  echo "" >/dev/tty
  printf 'This machine has no usable OS keyring, so Omnesis cannot encrypt your\n' >/dev/tty
  printf 'index at rest yet. How would you like to proceed?\n' >/dev/tty
  printf '\n' >/dev/tty
  printf '   1) Continue without encryption at rest (arm it later: omnesis secure)\n' >/dev/tty
  printf '   2) Arm a passphrase keyring now (a generated passphrase file, readable\n' >/dev/tty
  printf '      only by you, that the service reads at start)\n' >/dev/tty
  printf '   3) Stop, so you can unlock a keyring first\n' >/dev/tty
  printf '\n' >/dev/tty

  KEYRING_TRIES=0
  while [ "$KEYRING_TRIES" -lt 5 ]; do
    KEYRING_TRIES=$((KEYRING_TRIES + 1))
    ANSWER="$(ask_tty "Choice [1]: ")"
    case "${ANSWER:-1}" in
      1)
        warn "Continuing without encryption at rest. Secret files stay owner-only."
        warn "Arm it later with: omnesis secure"
        return 0
        ;;
      2)
        arm_generated_passphrase_keyring
        return 0
        ;;
      3)
        if [ "$PLATFORM" = darwin ]; then
          warn "Unlock your login keychain and re-run: open Keychain Access, unlock the"
          warn "\"login\" keychain, and install from a graphical session — a keychain is not"
          warn "unlocked for an SSH login."
        else
          warn "Install and unlock a login keyring (gnome-keyring or KWallet) in a desktop"
          warn "session and re-run, or on a headless box re-run with:"
          warn "  --keyring-passphrase-file <abs-path>"
        fi
        fail "Stopped before registering services. Nothing was started; re-run when the keyring is ready."
        ;;
      *) warn "Enter 1, 2, or 3." ;;
    esac
  done
  fail "No valid answer after $KEYRING_TRIES attempts. Re-run with --keyring-passphrase-file <abs-path> or --no-keyring."
}

# A container never has an OS keyring, and no keyring this host could unlock
# would reach one, so the only question is whether to encrypt at all — and
# encrypting is the answer offered by default. Option 1 keeps the meaning it
# has everywhere else, so an answer typed for the native question still means
# the same thing here.
docker_keyring_question() {
  echo "" >/dev/tty
  printf 'A container has no OS keyring, so encryption at rest uses a passphrase\n' >/dev/tty
  printf 'file. How would you like to proceed?\n' >/dev/tty
  printf '\n' >/dev/tty
  printf '   1) Continue without encryption at rest (arm it later: omnesis secure)\n' >/dev/tty
  printf '   2) Encrypt at rest with a generated passphrase file (recommended):\n' >/dev/tty
  printf '      %s, readable only by you, which the\n' "$CONFIG_DIR/keyring.pass" >/dev/tty
  printf '      containers read at start\n' >/dev/tty
  printf '\n' >/dev/tty

  KEYRING_TRIES=0
  while [ "$KEYRING_TRIES" -lt 5 ]; do
    KEYRING_TRIES=$((KEYRING_TRIES + 1))
    ANSWER="$(ask_tty "Choice [2]: ")"
    case "${ANSWER:-2}" in
      1)
        warn "Continuing without encryption at rest. Secret files stay owner-only."
        warn "Arm it later with: omnesis secure"
        return 0
        ;;
      2)
        arm_generated_passphrase_keyring
        return 0
        ;;
      *) warn "Enter 1 or 2." ;;
    esac
  done
  fail "No valid answer after $KEYRING_TRIES attempts. Re-run with --keyring-passphrase-file <abs-path> or --no-keyring."
}

arm_generated_passphrase_keyring() {
  generate_keyring_passphrase_file
  arm_passphrase_keyring "$KEYRING_PASSPHRASE_FILE"
  if [ "$KEYRING_READY" = 1 ]; then print_recovery_code; fi
}

# A Docker re-run of an install whose keyring was armed reads the passphrase
# file this config directory already records, the one the containers read at
# start: that answers the keyring question, and generating a second file would
# seal nothing the first one opens.
docker_recorded_passphrase_file() {
  [ "$DOCKER" = 1 ] && [ "$WANT_KEYRING" = 1 ] && [ -z "$KEYRING_PASSPHRASE_FILE" ] || return 0
  [ "$(dotenv_value OMNESIS_SECRET_STORE 2>/dev/null || true)" = passphrase ] || return 0
  RECORDED_PASS_FILE="$(dotenv_value OMNESIS_KEYRING_PASSPHRASE_FILE 2>/dev/null || true)"
  case "$RECORDED_PASS_FILE" in
    "$CONFIG_DIR"/*) ;;
    *) return 0 ;;
  esac
  [ -s "$RECORDED_PASS_FILE" ] || return 0
  KEYRING_PASSPHRASE_FILE="$RECORDED_PASS_FILE"
  info "Using the keyring passphrase file this install records: $KEYRING_PASSPHRASE_FILE"
}

# Mint the passphrase the keyring backend will be sealed with. Written before
# anything reads it, with a umask that keeps it owner-only from creation —
# never a world-readable window, however brief.
generate_keyring_passphrase_file() {
  KEYRING_PASSPHRASE_FILE="$CONFIG_DIR/keyring.pass"
  [ ! -e "$KEYRING_PASSPHRASE_FILE" ] || \
    fail "$KEYRING_PASSPHRASE_FILE already exists. Re-run with --keyring-passphrase-file $KEYRING_PASSPHRASE_FILE to use it, or move it aside."
  write_passphrase_file "$KEYRING_PASSPHRASE_FILE"
  info "Wrote $KEYRING_PASSPHRASE_FILE (owner-only)."
}

# A fresh random passphrase at $1, owner-only from the moment it exists.
write_passphrase_file() {
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR" 2>/dev/null || true
  # Node is the first choice and `/dev/urandom` the fallback, because the
  # Docker role deliberately leaves this host without a Node of its own.
  if host_node_works; then
    ( umask 077; node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' \
        > "$1" ) || fail "Could not generate a keyring passphrase file."
  else
    # 32 bytes read once, then hex: nothing in the pipeline outlives its
    # reader. `tr < /dev/urandom | head` left tr writing into a closed pipe,
    # which printed "tr: write error: Broken pipe" on every run.
    ( umask 077; od -An -N32 -tx1 /dev/urandom | tr -d ' \n' \
        > "$1" ) || fail "Could not generate a keyring passphrase file."
  fi
  [ -s "$1" ] || fail "Generated an empty keyring passphrase file."
  chmod 600 "$1"
  sync_path "$1"
  sync_path "$(dirname "$1")"
}

# Create the root key in the passphrase backend from $1 and remember how the
# service unit will have to reach the same passphrase.
arm_passphrase_keyring() {
  PASS_FILE="$1"
  # Encryption at rest was asked for, with this passphrase. When it cannot be
  # armed, stop: carrying on would leave the index unencrypted on a machine
  # whose operator chose otherwise.
  if [ ! -r "$PASS_FILE" ]; then
    fail "Keyring passphrase file not readable: $PASS_FILE. Make it readable by this account and re-run, or re-run with --no-keyring to install without encryption at rest."
  fi
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR" 2>/dev/null || true
  chmod 600 "$PASS_FILE" 2>/dev/null || true
  PASS_MODE="$(stat -c '%a' "$PASS_FILE" 2>/dev/null || stat -f '%Lp' "$PASS_FILE" 2>/dev/null || echo '')"
  if [ -n "$PASS_MODE" ] && [ "$PASS_MODE" != 600 ]; then
    warn "$PASS_FILE is mode $PASS_MODE — every local account can read the passphrase that unseals your index. Restrict it (chmod 600) and re-run."
  fi
  docker_own_path "$PASS_FILE"
  if cli_for_person env OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE="$PASS_FILE" \
       "$OMNESIS_BIN" keyring init --backend passphrase; then
    KEYRING_READY=1
    KEYRING_BACKEND=passphrase
    KEYRING_CRED_FILE="$PASS_FILE"
    # The operator's own `omnesis` commands read the same sealed secrets the
    # daemon does, so record how to reach the passphrase. A real environment
    # variable always wins over .env, so the service unit's own credential
    # path still takes precedence inside the daemon.
    append_env OMNESIS_SECRET_STORE passphrase
    append_env OMNESIS_KEYRING_PASSPHRASE_FILE "$PASS_FILE"
    info "Passphrase keyring armed — encryption at rest is on."
  else
    fail "The passphrase keyring could not be armed with $PASS_FILE (see the error above). Fix it and re-run, or re-run with --no-keyring to install without encryption at rest."
  fi
}

# The recovery code is printed exactly once, by the command that mints it, and
# to the terminal alone: a log this run's output is captured into is no place
# for it. Writing to the terminal is also what gives the CLI one — natively
# and in a container alike — so it shows the code as a person reads it rather
# than as JSON.
print_recovery_code() {
  if is_promptable; then
    OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE="$KEYRING_CRED_FILE" \
      "$OMNESIS_BIN" keyring export-recovery --backend passphrase </dev/tty >/dev/tty && { RECOVERY_CODE_SHOWN=1; return 0; }
  # Without a terminal the CLI answers in JSON, meant for a program: read the
  # code from it and say what it is, as the CLI does on a terminal.
  elif RECOVERY_JSON="$(OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE="$KEYRING_CRED_FILE" \
         "$OMNESIS_BIN" keyring export-recovery --backend passphrase --json)"; then
    RECOVERY_CODE="$(printf '%s\n' "$RECOVERY_JSON" | sed -n 's/.*"recoveryCode": *"\([^"]*\)".*/\1/p' | head -n 1)"
    RECOVERY_ENVELOPE="$(printf '%s\n' "$RECOVERY_JSON" | sed -n 's/.*"envelopePath": *"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ -n "$RECOVERY_CODE" ]; then
      echo ""
      echo "Omnesis recovery code"
      echo ""
      echo "    $RECOVERY_CODE"
      echo ""
      echo "Write this down and keep it offline — it is shown only once."
      echo "It is the only way to recover your encrypted data if the passphrase file that seals it"
      echo "($KEYRING_CRED_FILE) is lost: a reinstall, a dead disk, or a config directory restored without it."
      [ -z "$RECOVERY_ENVELOPE" ] || echo "Recovery envelope written to $RECOVERY_ENVELOPE — safe to keep with your backups."
      RECOVERY_CODE_SHOWN=1
      return 0
    fi
  fi
  warn "Could not write a recovery envelope. Create one later with: omnesis keyring export-recovery"
}

# Run a CLI step whose output is for the person running this installer: the
# command and its arguments are "$@". The CLI answers in JSON, meant for a
# program, whenever its output is not a terminal, and that JSON stays out of
# this run's output: the line this installer prints next says what the step
# did. Errors still show. Natively the CLI writes to this run's own output
# when that is a terminal. Under --docker it runs in a container, which gets a
# terminal only when the launcher's input is one, so a Docker run hands it the
# terminal when there is one, for its output too (this run's own may be a
# pipe, `| tee log`).
cli_for_person() {
  if [ "$DOCKER" = 1 ]; then
    if is_promptable; then
      "$@" </dev/tty >/dev/tty
    else
      "$@" >/dev/null
    fi
    return
  fi
  if [ -t 1 ]; then
    "$@"
  else
    "$@" >/dev/null
  fi
}

setup_keyring_migrate() {
  [ "$WANT_KEYRING" = 1 ] || return 0
  [ "$KEYRING_READY" = 1 ] || return 0
  if [ "$KEYRING_BACKEND" = passphrase ]; then
    if cli_for_person env OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE="$KEYRING_CRED_FILE" \
         "$OMNESIS_BIN" keyring migrate --backend passphrase; then
      info "Secret files are keyring-wrapped from here on."
    else
      warn "Keyring migration failed. Retry later with: OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE=$KEYRING_CRED_FILE $NATIVE_CMD keyring migrate"
    fi
    return 0
  fi
  if cli_for_person "$OMNESIS_BIN" keyring migrate; then
    info "Secret files are keyring-wrapped from here on."
  else
    warn "Keyring migration failed. Existing files remain owner-only; retry later with: $NATIVE_CMD keyring migrate"
  fi
}

# ── Steps 6-8: services + model ──────────────────────────────────────────────

# Register service units. Any arguments are the role-specific part of the
# command line (a component to install, extra unit environment); the wrapper
# path and this run's keyring wiring are the same for every role and are
# appended here.
#
# --exec pins the unit to the wrapper this install wrote. Service managers
# start daemons with a minimal environment, and ~/.local/bin is not on PATH by
# default on macOS, so resolving `omnesis` at registration time is the
# difference between a registered service and a manual "start it yourself".
service_install() {
  set -- service install "$@" --exec "$OMNESIS_BIN"
  if [ "$KEYRING_BACKEND" = passphrase ]; then
    set -- "$@" --secret-store passphrase
    if [ "$PLATFORM" = linux ]; then
      # systemd reads the file once at start and exposes it to this unit alone,
      # rather than leaving the path in the unit's environment.
      set -- "$@" --keyring-passphrase-credential "$KEYRING_CRED_FILE"
    else
      set -- "$@" --keyring-passphrase-file "$KEYRING_CRED_FILE"
    fi
  fi
  "$OMNESIS_BIN" "$@"
}

start_services() {
  if [ "$WANT_SERVICE" != 1 ]; then
    if [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
      warn "Skipping service registration (--no-service). Start manually: omnesis gateway serve"
    else
      warn "Skipping service registration (--no-service). Start manually: omnesis gateway serve / omnesis collector run"
    fi
    return 0
  fi
  if [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
    info "Registering gateway service..."
    service_install gateway || fail "Could not register the gateway service."
    return 0
  fi
  info "Registering gateway + collector services..."
  if ! service_install; then
    [ "$SETUP_INSTALLED" = 0 ] || fail "Could not register gateway and collector services."
    # No supervisor available (e.g. a container without systemd) — degrade
    # honestly instead of aborting the install.
    warn "Service registration failed — start the daemons manually:"
    warn "  omnesis gateway serve    # terminal 1"
    warn "  omnesis collector run    # terminal 2"
    warn "Check 'omnesis service status' first: a config directory belongs to one gateway at a time."
    WANT_SERVICE=0
  fi
}

# systemd's `enable --now` leaves an already-active unit running. An explicit
# restart proves that the package executable in the current unit actually
# started, both for delivery migrations and ordinary package upgrades.
package_service_is_running() {
  PACKAGE_SERVICE_STATUS="$("$OMNESIS_BIN" service status "$1" --json 2>/dev/null || true)"
  printf '%s' "$PACKAGE_SERVICE_STATUS" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const body = JSON.parse(raw);
    process.exit(body?.items?.some((item) => item?.component === process.argv[1] && item?.state === "running") ? 0 : 1);
  } catch { process.exit(1); }
});
' "$1"
}

restart_package_service_for_wrapper() {
  [ "$METHOD" = package ] || return 0
  info "Restarting the $1 from the verified package executable..."
  if ! "$OMNESIS_BIN" service restart "$1"; then
    warn "The $1 service did not restart from the package executable. The source launcher will be retained."
    return 1
  fi
  PACKAGE_SERVICE_STABLE=0
  PACKAGE_SERVICE_POLLS=0
  while [ "$PACKAGE_SERVICE_POLLS" -lt 10 ]; do
    if package_service_is_running "$1"; then
      PACKAGE_SERVICE_STABLE=$((PACKAGE_SERVICE_STABLE + 1))
      [ "$PACKAGE_SERVICE_STABLE" -ge 2 ] && return 0
    else
      PACKAGE_SERVICE_STABLE=0
    fi
    PACKAGE_SERVICE_POLLS=$((PACKAGE_SERVICE_POLLS + 1))
    sleep 1
  done
  warn "The $1 service did not remain running from the package executable. The source launcher will be retained."
  return 1
}

# Registering a service does not restart one that is already running: systemd's
# `enable --now` leaves an active unit on the build and definition it started
# with. A re-run restarts each source-install service that moved onto a new
# build, or that existed before this run and so may have a rewritten definition.
restart_moved_source_service() {
  [ "$METHOD" = source ] || return 0
  if [ "$SOURCE_MOVED" = 1 ]; then
    info "Restarting the $1 on the build this run installed..."
  elif registered_before_run "$1"; then
    info "Restarting the $1 on its refreshed service definition..."
  else
    return 0
  fi
  "$OMNESIS_BIN" service restart "$1" && return 0
  warn "The $1 service did not restart. Restart it with: omnesis service restart $1"
  return 1
}

# A registered gateway that never became healthy is a failed install, not a
# success: nothing is serving, even though a re-run resumes from what is in
# place. Show the gateway's own last log lines, so the cause is on screen,
# then stop with a non-zero exit instead of the welcome banner.
fail_unhealthy_gateway() {
  echo "" >&2
  warn "The gateway is not running, so Omnesis is not ready. Its last log lines:"
  if [ "$DOCKER" = 1 ]; then
    docker compose -f "$COMPOSE_FILE" logs --no-color --tail 20 gateway 2>&1 | sed 's/^/    /' >&2
    GATEWAY_LOGS_HINT="docker compose -f $COMPOSE_FILE logs gateway"
  else
    "$OMNESIS_BIN" service logs gateway --lines 20 2>&1 | sed 's/^/    /' >&2
    GATEWAY_LOGS_HINT="omnesis service logs gateway"
    print_path_hints >&2
  fi
  if [ "$WANT_MODEL" = 1 ]; then
    warn "Once the gateway runs, install the embedding model with: omnesis model install $EMBEDDER_ID"
  fi
  fail "Fix what the gateway reports above, then re-run this installer; it keeps what is already installed. Full log: $GATEWAY_LOGS_HINT"
}

# One window of /health polling: 0 as soon as the gateway answers as the
# version this run installed, 1 when the window passes without it. A window that
# heard an answer of another version sets GATEWAY_ANSWERED, which tells the wait
# below that the gateway is up rather than silent.
gateway_health_window() {
  i=0
  while [ "$i" -lt "$1" ]; do
    if GATEWAY_HEALTH_BODY="$(curl -skf "$GATEWAY_WAIT_ORIGIN/health" 2>/dev/null)"; then
      if { [ "$METHOD" = package ] || [ -n "$GATEWAY_EXPECTED_VERSION" ]; } &&
         ! printf '%s' "$GATEWAY_HEALTH_BODY" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try { process.exit(JSON.parse(raw)?.version === process.argv[1] ? 0 : 1); }
  catch { process.exit(1); }
});
' "$GATEWAY_EXPECTED_VERSION"; then
        # It answers, just not as the version this run installed: a gateway that
        # is up and serving an older build, not one that is still starting.
        # Recorded so the wait below does not treat it as silent.
        GATEWAY_ANSWERED=1
        i=$((i + 1))
        sleep 1
        continue
      fi
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

# Is the gateway running under its supervisor? One that is up but silent is
# still starting, not broken, and failing the install there tells an operator to
# fix something that is not wrong.
gateway_is_supervised_and_running() {
  if [ "$DOCKER" = 1 ]; then
    docker compose -f "$COMPOSE_FILE" ps --status running --services 2>/dev/null | grep -qx gateway
  else
    [ "$WANT_SERVICE" = 1 ] && package_service_is_running gateway
  fi
}

wait_for_gateway() {
  info "Waiting for the gateway to come up..."
  GATEWAY_WAIT_ORIGIN="${GATEWAY_HEALTH_ORIGIN:-https://localhost:$GATEWAY_PORT}"
  # A gateway still on the previous build answers /health too; after a package
  # install or a re-run that moved the checkout, only the new version counts.
  GATEWAY_EXPECTED_VERSION=""
  if [ "$METHOD" = package ]; then
    GATEWAY_EXPECTED_VERSION="$PACKAGE_INSTALLED_VERSION"
  elif [ "$SETUP_INSTALLED" = 1 ]; then
    GATEWAY_EXPECTED_VERSION="$("$OMNESIS_BIN" --version)" || fail "Cannot verify the installed gateway version."
    [ -n "$GATEWAY_EXPECTED_VERSION" ] || fail "Missing installed gateway version."
  elif [ "$SOURCE_MOVED" = 1 ]; then
    GATEWAY_EXPECTED_VERSION="$("$OMNESIS_BIN" --version 2>/dev/null || true)"
  fi
  GATEWAY_TOTAL_WAIT="$GATEWAY_WAIT_SECONDS"
  GATEWAY_ANSWERED=0
  if gateway_health_window "$GATEWAY_WAIT_SECONDS"; then
    info "Gateway is healthy."
    return 0
  fi
  # Long enough for a machine that answers quickly. Before calling this a failed
  # install, ask the supervisor: while the gateway is running, keep waiting.
  while [ "$GATEWAY_ANSWERED" = 0 ] &&
        [ "$GATEWAY_TOTAL_WAIT" -lt $((GATEWAY_WAIT_SECONDS + GATEWAY_STARTUP_MAX_SECONDS)) ] &&
        gateway_is_supervised_and_running; do
    if [ "$GATEWAY_TOTAL_WAIT" = "$GATEWAY_WAIT_SECONDS" ]; then
      info "The gateway is running but has not answered /health yet — it is still starting (a first boot applies every database migration). Waiting up to ${GATEWAY_STARTUP_MAX_SECONDS}s more."
    fi
    GATEWAY_TOTAL_WAIT=$((GATEWAY_TOTAL_WAIT + GATEWAY_STARTUP_POLL_SECONDS))
    if gateway_health_window "$GATEWAY_STARTUP_POLL_SECONDS"; then
      info "Gateway is healthy."
      return 0
    fi
  done
  if [ "$GATEWAY_ANSWERED" = 1 ]; then
    GATEWAY_ANSWERED_VERSION="$(printf '%s' "$GATEWAY_HEALTH_BODY" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try { process.stdout.write(String(JSON.parse(raw)?.version ?? "")); } catch { /* no version */ }
});' 2>/dev/null || true)"
    warn "The gateway answered as ${GATEWAY_ANSWERED_VERSION:-another version}, not ${GATEWAY_EXPECTED_VERSION:-the version this run installed} — it is serving an older build, not starting up."
  fi
  # A gateway that stopped running ended the wait early: say so, rather than
  # report a timeout that did not happen.
  if [ "$GATEWAY_ANSWERED" = 0 ] && { [ "$DOCKER" = 1 ] || [ "$WANT_SERVICE" = 1 ]; } &&
     [ "$GATEWAY_TOTAL_WAIT" -lt $((GATEWAY_WAIT_SECONDS + GATEWAY_STARTUP_MAX_SECONDS)) ] &&
     ! gateway_is_supervised_and_running; then
    GATEWAY_WAIT_VERDICT="stopped running after ${GATEWAY_TOTAL_WAIT}s without answering /health"
  else
    GATEWAY_WAIT_VERDICT="did not answer /health within ${GATEWAY_TOTAL_WAIT}s"
  fi
  if [ "$DOCKER" = 1 ]; then
    warn "Gateway $GATEWAY_WAIT_VERDICT — check: docker compose -f $COMPOSE_FILE ps && docker compose -f $COMPOSE_FILE logs gateway"
  else
    warn "Gateway $GATEWAY_WAIT_VERDICT — check: omnesis service status && omnesis service logs gateway"
  fi
  return 1
}

install_model() {
  [ "$EMBEDDER_KEPT" = 0 ] || return 0
  [ "$WANT_MODEL" = 1 ] || { warn "Skipping embedding model (--no-model) — search runs keyword-only until you install one."; return 0; }
  if embedder_downloaded "$EMBEDDER_ID"; then
    info "Embedding model $EMBEDDER_ID is already installed."
    return 0
  fi
  info "Downloading the embedding model ($EMBEDDER_ID)..."
  if "$OMNESIS_BIN" model install "$EMBEDDER_ID"; then
    info "Embedding model installed — semantic search is live."
  else
    warn "Model download failed. Retry later with: omnesis model install $EMBEDDER_ID"
  fi
}

# ── Optional Codex-backed agent setup ────────────────────────────────────────

# Read the assignment from the healthy gateway's authoritative config. This
# preserves custom backends and avoids trusting an external file edit the
# running ConfigStore rejected.
read_agent_assignment() {
  AGENT_CONFIG_JSON="$("$OMNESIS_BIN" config get --json 2>/dev/null </dev/null)" || return 1
  AGENT_ASSIGNMENT="$(printf '%s' "$AGENT_CONFIG_JSON" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const value = JSON.parse(raw)?.inference?.assignments?.agent;
    if (value !== null && value !== undefined && typeof value !== "string") process.exit(2);
    process.stdout.write(value || "");
  } catch { process.exit(2); }
});
' 2>/dev/null)" || return 1
}

# Refresh the isolated, gateway-owned Codex login and reduce its JSON status to
# four newline-delimited fields the POSIX shell can consume safely. The system
# Codex executable is never invoked; its presence only decides whether to make
# the offer.
read_codex_backend_status() {
  CODEX_STATUS_JSON="$("$OMNESIS_BIN" codex refresh --json 2>/dev/null)" || return 1
  CODEX_STATUS_SUMMARY="$(printf '%s' "$CODEX_STATUS_JSON" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const value = JSON.parse(raw);
    const models = Array.isArray(value?.models) ? value.models : [];
    const reason = typeof value?.reason === "string" ? value.reason.replace(/\s+/g, " ") : "";
    process.stdout.write([
      value?.loggedIn === true ? "1" : "0",
      value?.status === "ok" && models.length > 0 ? "1" : "0",
      models.includes(process.argv[1]) ? "1" : "0",
      reason,
    ].join("\n"));
  } catch { process.exit(2); }
});
' "$CODEX_AGENT_MODEL" 2>/dev/null)" || return 1
  CODEX_LOGGED_IN="$(printf '%s\n' "$CODEX_STATUS_SUMMARY" | sed -n '1p')"
  CODEX_READY="$(printf '%s\n' "$CODEX_STATUS_SUMMARY" | sed -n '2p')"
  CODEX_HAS_AGENT_MODEL="$(printf '%s\n' "$CODEX_STATUS_SUMMARY" | sed -n '3p')"
  CODEX_STATUS_REASON="$(printf '%s\n' "$CODEX_STATUS_SUMMARY" | sed -n '4p')"
}

ask_codex_agent_setup() {
  echo "" >/dev/tty
  printf 'Codex is installed on this machine. Set up Omnesis Agent with your ChatGPT Codex login?\n' >/dev/tty
  printf '  This sends conversation context and relevant Omnesis data and tool results to OpenAI.\n' >/dev/tty
  printf '  It also enables this gateway to use explicitly configured remote inference backends.\n' >/dev/tty
  CODEX_ASK_ATTEMPTS=0
  while [ "$CODEX_ASK_ATTEMPTS" -lt 5 ]; do
    CODEX_ANSWER="$(ask_tty 'Set up the agent with Codex Luna? [y/N] ')"
    CODEX_ANSWER="$(printf '%s' "$CODEX_ANSWER" | tr '[:upper:]' '[:lower:]')"
    case "$CODEX_ANSWER" in
      y|yes) return 0 ;;
      ''|n|no) return 1 ;;
      *)
        printf 'Please answer y or n.\n' >/dev/tty
        CODEX_ASK_ATTEMPTS=$((CODEX_ASK_ATTEMPTS + 1))
        ;;
    esac
  done
  warn "No valid Codex setup choice was entered — leaving the agent unconfigured."
  return 1
}

codex_agent_setup_supported() {
  CODEX_LOGIN_HELP="$("$OMNESIS_BIN" codex login --help 2>/dev/null </dev/null)" || return 1
  printf '%s\n' "$CODEX_LOGIN_HELP" | grep -q -- '--wait' || return 1
  CODEX_SETUP_HELP="$("$OMNESIS_BIN" codex setup-agent --help 2>/dev/null </dev/null)" || return 1
  printf '%s\n' "$CODEX_SETUP_HELP" | grep -q -- 'setup-agent' || return 1
}

setup_codex_agent() {
  # This is an optional finish for a healthy ordinary gateway. Every other
  # role returns before here, while no-service and hardened installs never set
  # GATEWAY_HEALTHY. A headless install must not fail for declining an offer it
  # cannot answer.
  [ "$GATEWAY_HEALTHY" = 1 ] || return 0
  is_promptable || return 0
  command -v codex >/dev/null 2>&1 || return 0

  if ! read_agent_assignment; then
    warn "Could not inspect the current agent assignment — preserving it and skipping Codex setup."
    return 0
  fi
  [ -z "$AGENT_ASSIGNMENT" ] || return 0
  if ! codex_agent_setup_supported; then
    info "Codex detected; assisted Agent setup needs a newer Omnesis release. Run 'omnesis update', then rerun the installer."
    return 0
  fi
  ask_codex_agent_setup || return 0

  CODEX_STATUS_READ=0
  if read_codex_backend_status; then CODEX_STATUS_READ=1; fi
  if [ "$CODEX_STATUS_READ" != 1 ] || [ "$CODEX_LOGGED_IN" != 1 ]; then
    info "Starting the isolated Codex login used by Omnesis..."
    if ! "$OMNESIS_BIN" codex login --wait </dev/tty >/dev/tty; then
      warn "Codex login did not complete — the agent remains unconfigured. Retry this installer or use the manual Agent setup commands in the docs."
      return 0
    fi
    if ! read_codex_backend_status; then
      warn "Codex login completed, but its model catalog could not be refreshed. The agent remains unconfigured."
      warn "Retry this installer or use the manual Agent setup commands in the docs."
      return 0
    fi
  fi

  if [ "$CODEX_LOGGED_IN" != 1 ] || [ "$CODEX_READY" != 1 ]; then
    warn "Codex is not ready${CODEX_STATUS_REASON:+: $CODEX_STATUS_REASON}"
    warn "The agent remains unconfigured. Retry this installer or use the manual Agent setup commands in the docs."
    return 0
  fi
  if [ "$CODEX_HAS_AGENT_MODEL" != 1 ]; then
    warn "Codex login succeeded, but $CODEX_AGENT_MODEL is not available to this account."
    warn "The agent remains unconfigured. Retry with an available model using: omnesis codex setup-agent MODEL_ID"
    return 0
  fi

  # Login can take several minutes. Preserve an assignment made by another
  # terminal while the browser flow was open rather than replacing it.
  if ! read_agent_assignment; then
    warn "Could not re-check the agent assignment — preserving it and skipping Codex setup."
    return 0
  fi
  if [ -n "$AGENT_ASSIGNMENT" ]; then
    warn "The agent was assigned to $AGENT_ASSIGNMENT while Codex login was in progress — leaving it unchanged."
    return 0
  fi

  # The gateway performs the final still-unassigned check and config mutation
  # under one mutex, so a concurrent administrator's assignment always wins.
  if "$OMNESIS_BIN" codex setup-agent "$CODEX_AGENT_MODEL"; then
    info "Omnesis Agent is ready with Codex $CODEX_AGENT_MODEL."
  else
    warn "Codex is logged in, but the agent assignment was not saved."
    warn "Retry this installer or use the manual Agent setup commands in the docs."
  fi
}
# ── Optional Claude Code-backed agent setup ──────────────────────────────────

# Refresh the gateway's view of the operator's own Claude Code CLI and reduce
# its JSON status to five newline-delimited fields the POSIX shell can consume
# safely. Omnesis never signs Claude Code in or reads its credentials; the
# gateway only runs the installed `claude` under its owner's existing login.
read_claude_code_backend_status() {
  CLAUDE_CODE_STATUS_JSON="$("$OMNESIS_BIN" claude-code refresh --json 2>/dev/null)" || return 1
  CLAUDE_CODE_STATUS_SUMMARY="$(printf '%s' "$CLAUDE_CODE_STATUS_JSON" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  try {
    const value = JSON.parse(raw);
    const models = Array.isArray(value?.models) ? value.models : [];
    const reason = typeof value?.reason === "string" ? value.reason.replace(/\s+/g, " ") : "";
    process.stdout.write([
      value?.installed === true && value?.runtime?.supported !== false ? "1" : "0",
      value?.loggedIn === true ? "1" : "0",
      value?.status === "ok" && models.length > 0 ? "1" : "0",
      models.includes(process.argv[1]) ? "1" : "0",
      reason,
    ].join("\n"));
  } catch { process.exit(2); }
});
' "$CLAUDE_CODE_AGENT_MODEL" 2>/dev/null)" || return 1
  CLAUDE_CODE_INSTALLED="$(printf '%s\n' "$CLAUDE_CODE_STATUS_SUMMARY" | sed -n '1p')"
  CLAUDE_CODE_LOGGED_IN="$(printf '%s\n' "$CLAUDE_CODE_STATUS_SUMMARY" | sed -n '2p')"
  CLAUDE_CODE_READY="$(printf '%s\n' "$CLAUDE_CODE_STATUS_SUMMARY" | sed -n '3p')"
  CLAUDE_CODE_HAS_AGENT_MODEL="$(printf '%s\n' "$CLAUDE_CODE_STATUS_SUMMARY" | sed -n '4p')"
  CLAUDE_CODE_STATUS_REASON="$(printf '%s\n' "$CLAUDE_CODE_STATUS_SUMMARY" | sed -n '5p')"
}

ask_claude_code_agent_setup() {
  echo "" >/dev/tty
  printf 'Claude Code is installed on this machine. Set up Omnesis Agent with your Claude subscription?\n' >/dev/tty
  printf '  This sends conversation context and relevant Omnesis data and tool results to Anthropic.\n' >/dev/tty
  printf '  It also enables this gateway to use explicitly configured remote inference backends.\n' >/dev/tty
  CLAUDE_CODE_ASK_ATTEMPTS=0
  while [ "$CLAUDE_CODE_ASK_ATTEMPTS" -lt 5 ]; do
    CLAUDE_CODE_ANSWER="$(ask_tty 'Set up the agent with Claude Code (Haiku)? [y/N] ')"
    CLAUDE_CODE_ANSWER="$(printf '%s' "$CLAUDE_CODE_ANSWER" | tr '[:upper:]' '[:lower:]')"
    case "$CLAUDE_CODE_ANSWER" in
      y|yes) return 0 ;;
      ''|n|no) return 1 ;;
      *)
        printf 'Please answer y or n.\n' >/dev/tty
        CLAUDE_CODE_ASK_ATTEMPTS=$((CLAUDE_CODE_ASK_ATTEMPTS + 1))
        ;;
    esac
  done
  warn "No valid Claude Code setup choice was entered — leaving the agent unconfigured."
  return 1
}

claude_code_agent_setup_supported() {
  CLAUDE_CODE_SETUP_HELP="$("$OMNESIS_BIN" claude-code setup-agent --help 2>/dev/null </dev/null)" || return 1
  printf '%s\n' "$CLAUDE_CODE_SETUP_HELP" | grep -q -- 'setup-agent' || return 1
}

claude_code_manual_hint() {
  warn "The agent remains unconfigured. On this machine, run: claude auth login"
  warn "Then run: omnesis claude-code setup-agent $CLAUDE_CODE_AGENT_MODEL"
}

setup_claude_code_agent() {
  # The same optional finish as the Codex offer, made only while the agent is
  # still unassigned — so a run whose Codex setup assigned it never reaches
  # this prompt.
  [ "$GATEWAY_HEALTHY" = 1 ] || return 0
  is_promptable || return 0
  command -v claude >/dev/null 2>&1 || return 0

  if ! read_agent_assignment; then
    warn "Could not inspect the current agent assignment — preserving it and skipping Claude Code setup."
    return 0
  fi
  [ -z "$AGENT_ASSIGNMENT" ] || return 0
  if ! claude_code_agent_setup_supported; then
    info "Claude Code detected; assisted Agent setup needs a newer Omnesis release. Run 'omnesis update', then rerun the installer."
    return 0
  fi
  ask_claude_code_agent_setup || return 0

  # The sign-in below is the operator's own Claude Code login, so it runs only
  # when the gateway positively reported a usable CLI that is signed out —
  # never on a status it could not read.
  if ! read_claude_code_backend_status; then
    warn "Could not read the gateway's Claude Code status."
    warn "The agent remains unconfigured. Check 'omnesis claude-code status', then run: omnesis claude-code setup-agent $CLAUDE_CODE_AGENT_MODEL"
    return 0
  fi
  if [ "$CLAUDE_CODE_INSTALLED" != 1 ]; then
    warn "The gateway could not use the Claude Code on this machine${CLAUDE_CODE_STATUS_REASON:+: $CLAUDE_CODE_STATUS_REASON}"
    warn "The agent remains unconfigured. Install or update Claude Code (https://claude.com/claude-code, or run: claude update), then run: omnesis claude-code setup-agent $CLAUDE_CODE_AGENT_MODEL"
    return 0
  fi
  if [ "$CLAUDE_CODE_LOGGED_IN" != 1 ]; then
    info "Omnesis never handles your Claude credentials: Claude Code signs itself in, and Omnesis runs it under that login."
    info "Starting Claude Code's own sign-in (claude auth login)..."
    claude auth login </dev/tty >/dev/tty || true
    CLAUDE_CODE_STATUS_READ=0
    if read_claude_code_backend_status; then CLAUDE_CODE_STATUS_READ=1; fi
    if [ "$CLAUDE_CODE_STATUS_READ" != 1 ] || [ "$CLAUDE_CODE_LOGGED_IN" != 1 ]; then
      warn "Claude Code is not signed in${CLAUDE_CODE_STATUS_REASON:+: $CLAUDE_CODE_STATUS_REASON}"
      claude_code_manual_hint
      return 0
    fi
  fi

  if [ "$CLAUDE_CODE_READY" != 1 ]; then
    warn "Claude Code is not ready${CLAUDE_CODE_STATUS_REASON:+: $CLAUDE_CODE_STATUS_REASON}"
    warn "The agent remains unconfigured. Check 'omnesis claude-code status', then run: omnesis claude-code setup-agent $CLAUDE_CODE_AGENT_MODEL"
    return 0
  fi
  if [ "$CLAUDE_CODE_HAS_AGENT_MODEL" != 1 ]; then
    warn "Claude Code is signed in, but $CLAUDE_CODE_AGENT_MODEL is not available to this account."
    warn "The agent remains unconfigured. Retry with an available model using: omnesis claude-code setup-agent MODEL"
    return 0
  fi

  # Sign-in can take several minutes. Preserve an assignment made by another
  # terminal meanwhile rather than replacing it.
  if ! read_agent_assignment; then
    warn "Could not re-check the agent assignment — preserving it and skipping Claude Code setup."
    return 0
  fi
  if [ -n "$AGENT_ASSIGNMENT" ]; then
    warn "The agent was assigned to $AGENT_ASSIGNMENT while Claude Code sign-in was in progress — leaving it unchanged."
    return 0
  fi

  # The gateway performs the final still-unassigned check and config mutation
  # under one mutex, so a concurrent administrator's assignment always wins.
  if "$OMNESIS_BIN" claude-code setup-agent "$CLAUDE_CODE_AGENT_MODEL"; then
    info "Omnesis Agent is ready with Claude Code ($CLAUDE_CODE_AGENT_MODEL)."
  else
    warn "Claude Code is signed in, but the agent assignment was not saved."
    warn "Retry with: omnesis claude-code setup-agent $CLAUDE_CODE_AGENT_MODEL"
  fi
}

# ── The collector role ───────────────────────────────────────────────────────
#
# One line turns a bare machine into a collector for a gateway running
# somewhere else: the CLI is installed exactly as `--client-only` installs it,
# then this section pairs with the gateway, registers the collector service,
# and waits for the gateway to accept it.
#
# Nothing here guesses which gateway to pair with: it is either named on the
# command line or discovered and then confirmed, and the pairing code is asked
# for on the terminal rather than defaulted from anywhere. A fingerprint —
# given or advertised — is verified against the certificate that answers. With
# no fingerprint at all the redeem falls back to the CLI's ordinary trust flow,
# which is first-sight trust, so the role passes one whenever it has one.

# The SHA-256 of the first certificate in a PEM file, as bare hex. Node rather
# than `openssl`+`sha256sum`, because the digest tool is named differently on
# macOS and Node is a hard dependency of the install anyway.
cert_fingerprint() {
  [ -f "$1" ] || return 1
  node -e '
const { createHash } = require("node:crypto");
const pem = require("node:fs").readFileSync(process.argv[1], "utf8");
const block = pem.match(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/);
if (!block) process.exit(1);
const der = Buffer.from(block[1].replace(/\s+/g, ""), "base64");
if (der.length === 0) process.exit(1);
process.stdout.write(createHash("sha256").update(der).digest("hex"));
' "$1" 2>/dev/null
}

# Canonicalize an HTTPS URL's host while retaining an explicit port.
# Certificate-derived candidates use the same representation below.
canonical_gateway_url() {
  [ -n "$1" ] || return 1
  node -e '
try {
  const url = new URL(process.argv[1]);
  if (url.protocol !== "https:" || url.username || url.password) process.exit(1);
  let host = url.hostname.toLowerCase();
  if (!host.startsWith("[") && host.endsWith(".")) host = host.slice(0, -1);
  process.stdout.write(`https://${host}:${url.port || "443"}`);
} catch {
  process.exit(1);
}
' "$1" 2>/dev/null
}

# Read the addresses another machine can safely use from the certificate the
# gateway is actually serving. The certificate is the authority: rescanning
# interfaces here could offer a fresh address that the already-minted cert does
# not cover. Node is already required by the installer, and avoids depending
# on OpenSSL/LibreSSL's different human-readable SAN output.
# Whether this machine resolves the host in gateway URL $1. The URL an install
# records in OMNESIS_GATEWAY_URL is also where `omnesis` on this machine reaches
# the gateway, so a name only other machines resolve would cut the CLI off from
# its own gateway. A stock Linux server resolves no `.local` name (that takes
# nss-mdns), which getent reports the way the CLI's own lookups would see it;
# macOS resolves `.local` names itself. IP literals need no lookup.
gateway_url_resolves_here() {
  { [ "$PLATFORM" = linux ] && command -v getent >/dev/null 2>&1; } || return 0
  GATEWAY_URL_HOST="$(node -e '
let host = new URL(process.argv[1]).hostname;
if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
process.stdout.write(require("node:net").isIP(host) ? "" : host);
' "$1" 2>/dev/null)" || return 0
  [ -n "$GATEWAY_URL_HOST" ] || return 0
  host_resolves_here "$GATEWAY_URL_HOST"
}

# Whether this machine resolves host name $1, without Node (a Docker host has
# none). Only a Linux host with getent is asked; macOS resolves `.local` itself.
host_resolves_here() {
  { [ "$PLATFORM" = linux ] && command -v getent >/dev/null 2>&1; } || return 0
  getent hosts "$1" >/dev/null 2>&1
}

# The address an empty answer records: $1 when this machine resolves it,
# otherwise the first direct IPv4, then IPv6, among the certificate-covered
# options in $2, which list names before addresses.
resolvable_gateway_url_default() {
  if gateway_url_resolves_here "$1"; then
    printf '%s' "$1"
    return 0
  fi
  RESOLVABLE_DEFAULT="$(printf '%s\n' "$2" | grep -E '^https://[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:' | head -n 1)"
  [ -n "$RESOLVABLE_DEFAULT" ] || RESOLVABLE_DEFAULT="$(printf '%s\n' "$2" | grep -E '^https://\[' | head -n 1)"
  printf '%s' "${RESOLVABLE_DEFAULT:-$1}"
}

certificate_gateway_urls() {
  [ -f "$1" ] || return 1
  node -e '
const { readFileSync } = require("node:fs");
const { X509Certificate } = require("node:crypto");
const { BlockList, isIP } = require("node:net");

const cert = new X509Certificate(readFileSync(process.argv[1], "utf8"));
const port = process.argv[2];
if (!/^\d+$/.test(port)) process.exit(1);

const blocked = new BlockList();
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addAddress("0.0.0.0", "ipv4");
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
blocked.addAddress("::ffff:0.0.0.0", "ipv6");

const hosts = [];
for (const entry of (cert.subjectAltName || "").split(/,\s*/)) {
  if (entry.startsWith("DNS:")) {
    const host = entry.slice(4).toLowerCase();
    const labels = host.split(".");
    const valid =
      host.length <= 253 &&
      labels.every(
        (label) =>
          label.length >= 1 &&
          label.length <= 63 &&
          /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
      );
    const localOnly = host === "localhost" || host.endsWith(".localhost");
    if (valid && !localOnly && host !== "gateway") hosts.push(host);
    continue;
  }
  if (!entry.startsWith("IP Address:")) continue;
  const host = entry.slice("IP Address:".length);
  const family = isIP(host);
  if (family === 0) continue;
  const type = family === 4 ? "ipv4" : "ipv6";
  if (!blocked.check(host, type)) hosts.push(host);
}

const unique = [...new Set(hosts)];
const rank = (host) => {
  if (host === "omnesis.local") return 0;
  const family = isIP(host);
  if (family === 0) return 1;
  return family === 4 ? 2 : 3;
};
unique.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));

for (const host of unique) {
  const authority = isIP(host) === 6 ? `[${host}]` : host;
  const canonicalAuthority = new URL(`https://${authority}`).hostname.toLowerCase();
  process.stdout.write(`https://${canonicalAuthority}:${port}\n`);
}
' "$1" "$GATEWAY_PORT" 2>/dev/null
}

# Once the gateway has booted, let an interactive operator choose which covered
# address the printed join commands should carry. A headless install keeps the
# certificate's default, and a rerun preserves a still-covered earlier choice.
choose_certificate_gateway_url() {
  [ "$GATEWAY_HEALTHY" = 1 ] || return 0
  if [ -n "$MKCERT_ADDRESS_CERT" ]; then
    ADDRESS_CERT="$MKCERT_ADDRESS_CERT"
    ADDRESS_DEFAULT="$MKCERT_ADDRESS_DEFAULT"
    ADDRESS_PREVIOUS="$MKCERT_ADDRESS_PREVIOUS"
  else
    [ -z "${OMNESIS_TLS_CERT:-}" ] || return 0
    env_key_set OMNESIS_TLS_CERT && return 0
    configured_remote_gateway_url >/dev/null && return 0
    ADDRESS_CERT="$CONFIG_DIR/tls/cert.pem"
    ADDRESS_DEFAULT="https://omnesis.local:$GATEWAY_PORT"
    ADDRESS_PREVIOUS=""
  fi

  ADDRESS_OPTIONS="$(certificate_gateway_urls "$ADDRESS_CERT" || true)"
  [ -n "$ADDRESS_OPTIONS" ] || return 0
  printf '%s\n' "$ADDRESS_OPTIONS" | grep -Fqx "$ADDRESS_DEFAULT" || return 0
  ADDRESS_DEFAULT="$(resolvable_gateway_url_default "$ADDRESS_DEFAULT" "$ADDRESS_OPTIONS")"

  if [ -n "$ADDRESS_PREVIOUS" ] && \
     printf '%s\n' "$ADDRESS_OPTIONS" | grep -Fqx "$ADDRESS_PREVIOUS"; then
    set_env OMNESIS_GATEWAY_URL "$ADDRESS_PREVIOUS"
    return 0
  fi

  is_promptable || return 0
  ADDRESS_COUNT="$(printf '%s\n' "$ADDRESS_OPTIONS" | wc -l | tr -d ' ')"

  printf '\nWhich address should another machine use to reach this gateway?\n' >/dev/tty
  printf '  Every option is covered by the gateway certificate; choose one that resolves or routes from that machine.\n' >/dev/tty
  ADDRESS_NUM=0
  while IFS= read -r ADDRESS_URL; do
    [ -n "$ADDRESS_URL" ] || continue
    ADDRESS_NUM=$((ADDRESS_NUM + 1))
    if [ "$ADDRESS_URL" = "$ADDRESS_DEFAULT" ]; then ADDRESS_MARK="*"; else ADDRESS_MARK=" "; fi
    printf '  %s %2s) %s\n' "$ADDRESS_MARK" "$ADDRESS_NUM" "$ADDRESS_URL" >/dev/tty
  done <<EOF
$ADDRESS_OPTIONS
EOF
  # Offer IPs as the way around mDNS only when the certificate names one:
  # pairing by an address it does not cover fails the certificate check.
  if printf '%s\n' "$ADDRESS_OPTIONS" | grep -Eq '^https://([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+|\[[0-9A-Fa-f:]+\])(:|/|$)'; then
    printf '  (* is the default; direct IPs also work where mDNS does not)\n' >/dev/tty
  else
    printf '  (* is the default)\n' >/dev/tty
  fi

  ADDRESS_SELECTED=""
  ADDRESS_TRIES=0
  while [ "$ADDRESS_TRIES" -lt 5 ]; do
    ADDRESS_TRIES=$((ADDRESS_TRIES + 1))
    ANSWER="$(ask_tty 'Address [1]: ')"
    if [ -z "$ANSWER" ]; then
      ADDRESS_SELECTED="$ADDRESS_DEFAULT"
      break
    fi
    case "$ANSWER" in
      *[!0-9]*|??????*) warn "Enter a number between 1 and $ADDRESS_COUNT."; continue ;;
    esac
    if [ "$ANSWER" -ge 1 ] && [ "$ANSWER" -le "$ADDRESS_COUNT" ]; then
      ADDRESS_SELECTED="$(printf '%s\n' "$ADDRESS_OPTIONS" | sed -n "${ANSWER}p")"
      break
    fi
    warn "Enter a number between 1 and $ADDRESS_COUNT."
  done
  if [ -z "$ADDRESS_SELECTED" ]; then
    warn "No valid address choice after $ADDRESS_TRIES attempts — using $ADDRESS_DEFAULT."
    ADDRESS_SELECTED="$ADDRESS_DEFAULT"
  fi
  set_env OMNESIS_GATEWAY_URL "$ADDRESS_SELECTED"
  info "Second-machine address: $ADDRESS_SELECTED"
  if ! gateway_url_resolves_here "$ADDRESS_SELECTED"; then
    warn "This machine cannot resolve $GATEWAY_URL_HOST, so omnesis commands on it will not reach the gateway at $ADDRESS_SELECTED."
    warn "Re-run the installer and choose a direct address, or make $GATEWAY_URL_HOST resolve here (for a .local name, install avahi-daemon and libnss-mdns)."
  fi
}

# Decide which gateway this machine pairs with, into PAIR_GATEWAY_URL, for
# whichever role is pairing. A named URL is taken as given. Without one, the LAN
# is browsed — the gateway advertises itself with its certificate fingerprint —
# and the hit has to be confirmed on the terminal before anything is paired.
# The URL a native collector beside a Docker gateway dials when none is named:
# the gateway's published port on this machine, by `localhost`, when the
# certificate it serves covers that name. Its own self-signed certificate is
# pinned by fingerprint; one the operator supplied is verified as usual. The
# LAN is not browsed: the gateway is right here, and Docker Desktop's VM does
# not carry multicast.
beside_docker_gateway_url() {
  BESIDE_COMPOSE="$BESIDE_DOCKER_DIR/docker-compose.yml"
  BESIDE_PORT="$(sed -n 's/^      - "\([0-9][0-9]*\):7600"$/\1/p' "$BESIDE_COMPOSE" 2>/dev/null | head -n 1)"
  [ -n "$BESIDE_PORT" ] || BESIDE_PORT="$(sed -n 's/^      - OMNESIS_GATEWAY_PORT=\([0-9][0-9]*\)$/\1/p' "$BESIDE_COMPOSE" 2>/dev/null | head -n 1)"
  [ -n "$BESIDE_PORT" ] || BESIDE_PORT=7600
  BESIDE_CERT="$(sed -n 's/^OMNESIS_TLS_CERT=//p' "$BESIDE_DOCKER_DIR/.env" 2>/dev/null | tail -n 1)"
  BESIDE_OWN_CERT=0
  if [ -z "$BESIDE_CERT" ]; then BESIDE_CERT="$BESIDE_DOCKER_DIR/tls/cert.pem"; BESIDE_OWN_CERT=1; fi
  [ -f "$BESIDE_CERT" ] || return 1
  GATEWAY_PORT="$BESIDE_PORT" docker_cert_covers "$BESIDE_CERT" localhost || return 1
  PAIR_GATEWAY_URL="https://localhost:$BESIDE_PORT"
  if [ "$BESIDE_OWN_CERT" = 1 ] && [ -z "$PAIR_FINGERPRINT" ]; then
    BESIDE_FP="$(docker_cert_fingerprint "$BESIDE_CERT" || true)"
    [ -z "$BESIDE_FP" ] || PAIR_FINGERPRINT="sha256:$BESIDE_FP"
  fi
  info "Gateway: this machine's Docker gateway, at $PAIR_GATEWAY_URL"
}

resolve_gateway() {
  if [ -z "$PAIR_GATEWAY_URL" ] && [ "$BESIDE_DOCKER" = 1 ] && [ "$BESIDE_DOCKER_GATEWAY" = 1 ]; then
    beside_docker_gateway_url && return 0
    fail "Could not tell which address this machine's Docker gateway answers to by a name its certificate covers. Re-run with the --gateway-url (and --trust-fingerprint) its install printed, or check it is running: docker compose -f $BESIDE_DOCKER_DIR/docker-compose.yml ps"
  fi
  if [ -n "$PAIR_GATEWAY_URL" ]; then
    # Trailing slashes would end up in every URL the CLI builds from this.
    PAIR_GATEWAY_URL="$(printf '%s' "$PAIR_GATEWAY_URL" | sed 's#/*$##')"
    info "Gateway: $PAIR_GATEWAY_URL"
    return 0
  fi

  info "No --gateway-url given — browsing the LAN for a gateway..."
  DISCOVERED="$("$OMNESIS_BIN" devices discover --json --timeout "$DISCOVER_MS" 2>/dev/null </dev/null || true)"
  DISCOVERED_URL="$(printf '%s' "$DISCOVERED" | discover_field url)"
  if [ -z "$DISCOVERED_URL" ]; then
    fail "No gateway answered on this LAN. Multicast does not cross subnets or a VPN, so name the gateway instead: re-run with --gateway-url https://<gateway-host>:$GATEWAY_PORT (the gateway's own install printed the exact line)."
  fi
  DISCOVERED_NAME="$(printf '%s' "$DISCOVERED" | discover_field name)"
  DISCOVERED_FP="$(printf '%s' "$DISCOVERED" | discover_field fingerprint)"

  if ! is_promptable; then
    fail "Found ${DISCOVERED_NAME:-a gateway} at $DISCOVERED_URL, but there is no terminal to confirm it. Re-run with --gateway-url $DISCOVERED_URL to accept it."
  fi
  echo "" >/dev/tty
  ANSWER="$(ask_tty "Found ${DISCOVERED_NAME:-a gateway} at $DISCOVERED_URL, fingerprint ${DISCOVERED_FP:-(none advertised)} — use it? [y/N] ")"
  case "$ANSWER" in
    y|Y|yes|YES|Yes) ;;
    *) fail "Stopped without pairing. Name the gateway you meant with --gateway-url <url>." ;;
  esac

  PAIR_GATEWAY_URL="$DISCOVERED_URL"
  # An advertised fingerprint verifies the certificate that answers, which is
  # strictly better than trusting it on sight — but only when the operator did
  # not bring a fingerprint of their own, which outranks anything on the wire.
  if [ -z "$PAIR_FINGERPRINT" ] && [ -n "$DISCOVERED_FP" ]; then
    PAIR_FINGERPRINT="$DISCOVERED_FP"
  fi
}

# One string field out of the discovery JSON on stdin; empty when absent.
discover_field() {
  node -e '
let s = "";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  try {
    const j = JSON.parse(s);
    const v = j && j.found === true ? j[process.argv[1]] : undefined;
    if (typeof v === "string") process.stdout.write(v);
  } catch { /* no gateway, or a CLI too old to know the command */ }
});' "$1" 2>/dev/null || true
}

# The pairing code from --code-file (or OMNESIS_PAIRING_CODE_FILE), into
# PAIR_CODE. Only the collector role redeems it with `omnesis pair`, which reads
# it back from a private file; the variable alone is ignored by other roles.
# The file must be its owner's alone: a code other users can read is a
# credential they can redeem first.
read_pairing_code_file() {
  [ -n "$PAIR_CODE_FILE" ] || return 0
  if [ "$COLLECTOR" != 1 ]; then
    [ "$PAIR_CODE_FILE_FLAG" = 0 ] || fail "--code-file is only meaningful with --collector."
    PAIR_CODE_FILE=""
    return 0
  fi
  [ "$PAIR_CODE_FLAG" = 0 ] || fail "--code and --code-file both name the pairing code; give one."
  [ -f "$PAIR_CODE_FILE" ] && [ -r "$PAIR_CODE_FILE" ] || \
    fail "The pairing code file $PAIR_CODE_FILE is not a readable file."
  PAIR_CODE_FILE_MODE="$(ls -ln "$PAIR_CODE_FILE" 2>/dev/null | cut -c5-10)"
  case "$PAIR_CODE_FILE_MODE" in
    ------) ;;
    *) fail "The pairing code file $PAIR_CODE_FILE is open to other users; make it owner-only (chmod 600 $PAIR_CODE_FILE) and re-run." ;;
  esac
  PAIR_CODE="$(tr -d ' \t\r\n' < "$PAIR_CODE_FILE")"
  [ -n "$PAIR_CODE" ] || fail "The pairing code file $PAIR_CODE_FILE is empty."
  PAIR_CODE_FLAG=1
}

# Write PAIR_CODE to an owner-only file in $1 for `omnesis pair --code-file`,
# into PAIR_CODE_TMP. Inside the config directory, which a Docker collector
# also sees at the same path; removed once the redeem returns, and on exit.
write_pairing_code_tmp() {
  # mktemp creates the file exclusively, with a random name and mode 0600, so
  # nothing planted at a guessable name in a directory another user can write
  # (the Docker collector directory belongs to the container's user) is
  # followed or overwritten.
  PAIR_CODE_TMP="$( umask 077; mkdir -p "$1" && mktemp "$1/.pairing-code.XXXXXX" )" || \
    fail "Could not create a private file for the pairing code in $1."
  printf '%s\n' "$PAIR_CODE" > "$PAIR_CODE_TMP" || \
    fail "Could not write the pairing code to a private file in $1."
}

# The single-use pairing code, into PAIR_CODE, for a device of the kind named
# in $1. Read from the terminal by default: under `curl | sh` stdin is the
# script, and a code passed on the command line lands in shell history, which
# is the wrong default for a credential.
read_pairing_code() {
  PAIR_KIND="$1"
  if [ -n "$PAIR_CODE" ]; then return 0; fi
  # Beside a Docker gateway the gateway host is this machine, and its omnesis
  # holds the admin token: on a terminal the code is minted with it, and
  # without one that is the exact command to run.
  if [ "$BESIDE_DOCKER" = 1 ] && [ "$BESIDE_DOCKER_GATEWAY" = 1 ]; then
    if ! is_promptable; then
      fail "No terminal to mint the pairing code with. This machine's Docker gateway mints one: run \`omnesis devices pair --kind $PAIR_KIND\` here, then re-run this line with --code <code>."
    fi
    if mint_local_pairing_code "$PAIR_KIND"; then return 0; fi
    warn "Could not mint a pairing code with this machine's Docker gateway (the message above says why)."
  fi
  if ! is_promptable; then
    fail "No terminal to ask for the pairing code. Mint one on the gateway host with \`omnesis devices pair --kind $PAIR_KIND\` and re-run with --code <code>."
  fi
  echo "" >/dev/tty
  printf 'Mint a pairing code on the gateway host:\n' >/dev/tty
  printf '\n    omnesis devices pair --kind %s\n\n' "$PAIR_KIND" >/dev/tty
  printf '(or in the portal: Settings → Devices)\n\n' >/dev/tty
  PAIR_CODE="$(ask_tty 'Pairing code: ')"
  [ -n "$PAIR_CODE" ] || fail "No pairing code entered. Re-run once you have one."
}

# Mint a pairing code with the Docker install's launcher on this machine, into
# PAIR_CODE. Its config directory and admin token are its own; this run only
# reads the code it prints.
mint_local_pairing_code() {
  info "Minting a $1 pairing code with this machine's Docker gateway (omnesis devices pair --kind $1)..."
  MINTED="$(env -u OMNESIS_CONFIG_DIR "$HOME/.local/bin/omnesis" devices pair --kind "$1" --json </dev/null)" || return 1
  PAIR_CODE="$(printf '%s' "$MINTED" | tr -d '\r' | sed -n 's/.*"pairingCode"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9-]*\)".*/\1/p' | head -n 1)"
  [ -n "$PAIR_CODE" ] || return 1
  info "Minted a single-use pairing code."
}

# The name this collector asks to pair as, used when the code was minted
# without one: the machine's name as the Docker installer derives it for the
# collector container it runs (host_name_stem — a Mac's Bonjour `.local` goes),
# then what the collector is. Beside a Docker install on the same machine,
# whose own collector is `<host>-collector`, the native one says it is the
# Mac's (or, on Linux, the native) collector, so the two never share a name.
# Empty when the hostname gives nothing; the CLI then suggests its own.
collector_pair_name() {
  PAIR_STEM="$(host_name_stem)"
  [ -n "$PAIR_STEM" ] || return 0
  if [ "$BESIDE_DOCKER" = 1 ] && [ "$PLATFORM" = darwin ]; then printf '%s-mac-collector' "$PAIR_STEM"
  elif [ "$BESIDE_DOCKER" = 1 ]; then printf '%s-native-collector' "$PAIR_STEM"
  else printf '%s-collector' "$PAIR_STEM"; fi
}

# A gateway behind Cloudflare Access answers only requests carrying a service
# token. Both halves are needed, the secret only from a file (an argument would
# land in shell history), and the gateway must be named: Access sits in front
# of a public hostname, never one found by browsing the LAN.
validate_access_flags() {
  [ -n "$ACCESS_CLIENT_ID" ] || [ -n "$ACCESS_CLIENT_SECRET_FILE" ] || return 0
  [ "$COLLECTOR" = 1 ] || \
    fail "--access-client-id and --access-client-secret-file are only meaningful with --collector."
  [ "$DOCKER" = 0 ] || \
    fail "--access-client-id and --access-client-secret-file configure a native collector; under --docker, set OMNESIS_ACCESS_CLIENT_ID, OMNESIS_ACCESS_CLIENT_SECRET_FILE and OMNESIS_ACCESS_GATEWAY_URL for the collector container instead."
  [ -n "$ACCESS_CLIENT_ID" ] || fail "--access-client-secret-file needs --access-client-id, the token's client id."
  [ -n "$ACCESS_CLIENT_SECRET_FILE" ] || \
    fail "--access-client-id needs --access-client-secret-file, a file holding the token's client secret."
  [ -r "$ACCESS_CLIENT_SECRET_FILE" ] || \
    fail "--access-client-secret-file $ACCESS_CLIENT_SECRET_FILE is not a readable file."
  [ "$PAIR_GATEWAY_URL_FLAG" = 1 ] || \
    fail "A Cloudflare Access service token needs --gateway-url: name the gateway's Access hostname, for example --gateway-url https://omnesis.example.com."
}

# Save the Access service token before anything dials the gateway, so the
# redeem and the collector daemon both send it, bound to the gateway named
# here: no other URL this machine is later pointed at receives it. After the
# keyring step, so the saved secret is sealed by this host's root key when
# there is one.
collector_save_access_token() {
  [ -n "$ACCESS_CLIENT_ID" ] || return 0
  # The CLI installed is the latest release, which may predate the command;
  # without it there is no way to send the token, so stop before pairing.
  "$OMNESIS_BIN" gateway --help 2>/dev/null | grep -q -- 'access-token' || \
    fail "The Omnesis release installed here cannot save a Cloudflare Access service token; nothing was paired. Install a release that has \`omnesis gateway access-token\`, or run the collector without --access-client-id."
  info "Saving the Cloudflare Access service token $ACCESS_CLIENT_ID..."
  "$OMNESIS_BIN" gateway access-token set --gateway-url "$PAIR_GATEWAY_URL" \
    --id "$ACCESS_CLIENT_ID" --secret-file "$ACCESS_CLIENT_SECRET_FILE" </dev/null || \
    fail "Could not save the Cloudflare Access service token; nothing was paired. Its message above says why."
}

# Redeem the code and save the device token. The token file is what the
# collector daemon authenticates with from here on.
collector_pair() {
  # A pairing record from an earlier install of this machine would satisfy the
  # wait for the daemon below on its first poll; the redeem writes a fresh one
  # (naming the device and its gateway) and the daemon completes it.
  rm -f "$CONFIG_DIR/collector-pairing-state.json"
  set -- pair "$PAIR_CODE" --gateway-url "$PAIR_GATEWAY_URL"
  # This installer is the newest, the CLI it installed may be an older release:
  # one without `pair --code-file` takes the code as its argument.
  if "$OMNESIS_BIN" pair --help 2>/dev/null | grep -q -- '--code-file'; then
    write_pairing_code_tmp "$CONFIG_DIR"
    set -- pair --code-file "$PAIR_CODE_TMP" --gateway-url "$PAIR_GATEWAY_URL"
  fi
  if [ -n "$PAIR_FINGERPRINT" ]; then
    set -- "$@" --trust-fingerprint "$PAIR_FINGERPRINT"
  fi
  set -- "$@" --save "$CONFIG_DIR/collector-token"
  COLLECTOR_PAIR_NAME="$(collector_pair_name)"
  # This installer is the newest, the CLI it installed may be an older release:
  # one without `pair --name` pairs under the name it suggests itself.
  if [ -n "$COLLECTOR_PAIR_NAME" ] && "$OMNESIS_BIN" pair --help 2>/dev/null | grep -q -- '--name'; then
    set -- "$@" --name "$COLLECTOR_PAIR_NAME"
  fi
  info "Pairing with $PAIR_GATEWAY_URL..."
  # The redeem may have a question of its own: with no fingerprint to verify
  # against, it shows the certificate it was offered and asks. Under
  # `curl | sh` this process's stdin is the script, so hand the CLI the
  # terminal directly or it would refuse a prompt it cannot ask.
  PAIR_STATUS=0
  if is_promptable; then
    "$OMNESIS_BIN" "$@" </dev/tty || PAIR_STATUS=$?
  else
    "$OMNESIS_BIN" "$@" </dev/null || PAIR_STATUS=$?
  fi
  [ -z "$PAIR_CODE_TMP" ] || rm -f "$PAIR_CODE_TMP"
  PAIR_OK=0; [ "$PAIR_STATUS" = 0 ] && PAIR_OK=1
  if [ "$PAIR_OK" = 0 ]; then
    RETRY_FLAGS="--gateway-url $PAIR_GATEWAY_URL"
    # Without this the retry drops the pin and silently falls back to
    # first-sight trust, which is a weaker install than the one that failed.
    if [ -n "$PAIR_FINGERPRINT" ]; then
      RETRY_FLAGS="$RETRY_FLAGS --trust-fingerprint $PAIR_FINGERPRINT"
    fi
    # 64 is EXIT_GATEWAY_DOWN: the redeem never reached the gateway, so the code
    # was not consumed and is still good. Telling the operator to mint a fresh
    # one sends them round in a circle, re-minting codes while the port stays
    # shut. The CLI has already named the address and the likely cause.
    if [ "$PAIR_STATUS" = 64 ]; then
      fail "Pairing failed — the gateway could not be reached, so nothing was registered and your code was not used. Fix reachability (see the address above), then re-run with $RETRY_FLAGS --code <code>."
    fi
    fail "Pairing failed — nothing was registered. A code is single-use and short-lived: mint a fresh one on the gateway host (omnesis devices pair --kind collector) and re-run with $RETRY_FLAGS --code <code>."
  fi
}

collector_register_service() {
  # The record collector_pair left (before any daemon ran) claims no
  # authentication, so the wait below only ends on the one the daemon this run
  # starts writes once the gateway accepts it.
  if [ "$WANT_SERVICE" != 1 ]; then
    warn "Skipping service registration (--no-service). Start the collector manually:"
    warn "  OMNESIS_GATEWAY_URL=$PAIR_GATEWAY_URL $NATIVE_CMD collector run"
    return 0
  fi
  info "Registering the collector service..."
  # The unit carries the gateway URL because a daemon starts with a minimal
  # environment: without it the collector would browse the LAN on every start
  # and could settle on a different gateway than the one it is paired with.
  if ! service_install collector --env "OMNESIS_GATEWAY_URL=$PAIR_GATEWAY_URL"; then
    [ "$SETUP_INSTALLED" = 0 ] || fail "Could not register the collector service."
    warn "Service registration failed — start the collector manually:"
    warn "  OMNESIS_GATEWAY_URL=$PAIR_GATEWAY_URL $NATIVE_CMD collector run"
    WANT_SERVICE=0
    COLLECTOR_SERVICE_REFUSED=1
  fi
}

# The device name from the collector's own pairing record, but only once that
# record says this gateway accepted this install. The daemon writes the file
# after the gateway answers its first authenticated request, so its presence is
# the collector's own evidence that the pairing reaches all the way to the
# gateway — not merely that a unit was registered.
collector_paired_name() {
  [ -f "$CONFIG_DIR/collector-pairing-state.json" ] || return 0
  node -e '
try {
  const j = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (j.state === "paired" && j.lastAuthenticatedAt !== null && j.gatewayUrl === process.argv[2]) {
    process.stdout.write(String(j.deviceName || ""));
  }
} catch { /* not written yet, or half-written */ }
' "$CONFIG_DIR/collector-pairing-state.json" "$PAIR_GATEWAY_URL" 2>/dev/null || true
}

# Wait for the daemon this run registered to be accepted by the gateway. A run
# that registered no daemon has nothing to wait for and says nothing.
# A collector keeps provider archives and caches on this host, sealed by this
# host's root key; pairing hands it a gateway credential, never the gateway's
# storage keys. So once the root key exists, the keys those stores open with
# are minted here, before the daemon's first sync, and their state is what
# the banner reports. The daemon mints them itself at every boot as well, so a
# failure here delays encryption readiness rather than deciding it.
setup_collector_storage_keys() {
  [ "$KEYRING_READY" = 1 ] || return 0
  info "Preparing this collector's live-storage keys..."
  if [ "$KEYRING_BACKEND" = passphrase ]; then
    if cli_for_person env OMNESIS_SECRET_STORE=passphrase OMNESIS_KEYRING_PASSPHRASE_FILE="$KEYRING_CRED_FILE" \
         "$OMNESIS_BIN" keyring storage-init --host collector --backend passphrase; then
      STORAGE_KEYS_READY=1
    fi
  elif cli_for_person "$OMNESIS_BIN" keyring storage-init --host collector; then
    STORAGE_KEYS_READY=1
  fi
  if [ "$STORAGE_KEYS_READY" = 1 ]; then
    info "Collector storage keys ready — provider stores are encrypted at rest."
  else
    warn "Could not prepare the collector's storage keys; the daemon creates them at start once the root key is readable. Check: $NATIVE_CMD keyring status"
  fi
}

collector_wait_online() {
  [ "$WANT_SERVICE" = 1 ] || return 0
  info "Waiting for the gateway to accept this collector (its first start loads every source, which can take a couple of minutes)..."
  i=0
  while [ "$i" -lt "$COLLECTOR_WAIT_SECONDS" ]; do
    COLLECTOR_DEVICE_NAME="$(collector_paired_name)"
    if [ -n "$COLLECTOR_DEVICE_NAME" ]; then
      COLLECTOR_ONLINE=1
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  warn "The gateway has not accepted this collector yet — the pairing is saved, so this is usually the daemon still starting."
  return 0
}

# What this collector's provider stores are protected by, stated where the
# operator reads the outcome of the install rather than left to scrollback.
print_collector_encryption_line() {
  if [ "$STORAGE_KEYS_READY" = 1 ]; then
    echo "  Storage:  encrypted at rest (this collector's own keys)"
  elif [ "$KEYRING_READY" = 1 ]; then
    echo "  Storage:  keys not prepared yet — the daemon mints them at start; check: $NATIVE_CMD keyring storage-status --host collector"
  else
    echo "  Storage:  plaintext (no keyring) — arm it later with: $NATIVE_CMD secure"
  fi
}

print_collector_banner() {
  echo ""
  if [ "$COLLECTOR_ONLINE" = 1 ]; then
    printf ''"$C_BOLD"''"$C_GREEN"'Collector %s is online.'"$C_RESET"'\n' "$COLLECTOR_DEVICE_NAME"
    echo ""
    if [ "$BESIDE_DOCKER_GATEWAY" = 1 ]; then
      printf ''"$C_BOLD"'Add a source'"$C_RESET"' — in this terminal (omnesis is this machine'"'"'s Docker gateway), or in the portal:\n'
    else
      printf ''"$C_BOLD"'Add a source'"$C_RESET"' — on the gateway host, or in the portal:\n'
    fi
    echo ""
    # Quoted: a device name is a hostname plus a suffix, and a hostname with a
    # space in it would otherwise print a command that cannot be pasted.
    echo "    omnesis sources add --device '$COLLECTOR_DEVICE_NAME'"
  elif [ "$WANT_SERVICE" = 1 ]; then
    printf ''"$C_BOLD"''"$C_YELLOW"'Collector is paired'"$C_RESET"' (the service is registered but has not reached the gateway yet):\n'
    echo ""
    echo "    $NATIVE_CMD service status collector"
    echo "    $NATIVE_CMD service logs collector"
  elif [ "$COLLECTOR_SERVICE_REFUSED" = 1 ]; then
    printf ''"$C_BOLD"''"$C_YELLOW"'Collector is paired'"$C_RESET"' (this machine refused the service — start the daemon yourself):\n'
    echo ""
    echo "    OMNESIS_GATEWAY_URL=$PAIR_GATEWAY_URL $NATIVE_CMD collector run"
  else
    printf ''"$C_BOLD"''"$C_GREEN"'Collector is paired'"$C_RESET"' (no service registered — start the daemon yourself):\n'
    echo ""
    echo "    OMNESIS_GATEWAY_URL=$PAIR_GATEWAY_URL $NATIVE_CMD collector run"
  fi
  echo ""
  echo "  Gateway:  $PAIR_GATEWAY_URL"
  echo "  Token:    $CONFIG_DIR/collector-token"
  print_collector_encryption_line
  echo ""
  print_full_disk_access_hint
  echo "  Manage services:  $NATIVE_CMD service status|logs|restart"
  if [ "$SETUP_INSTALLED" = 1 ]; then
    echo "  Update later using the same installation method."
  else
    echo "  Update later:     $NATIVE_CMD update"
  fi
  if [ "$BESIDE_DOCKER" = 1 ]; then
    echo "  Remove:           $NATIVE_CMD uninstall"
    echo ""
    echo "  This collector is installed beside the Docker install in $BESIDE_DOCKER_DIR,"
    echo "  with its own config directory ($CONFIG_DIR), service and device token."
    echo "  omnesis stays that install's command; $NATIVE_CMD is this collector's."
  fi
  print_path_hints
  echo ""
}

# ── The harness roles ────────────────────────────────────────────────────────
#
# One line connects an agent harness — OpenClaw or Hermes — that is already
# installed on this machine to a gateway running somewhere else: the CLI is
# installed exactly as `--client-only` installs it, then `omnesis connect`
# pairs an agent device, installs the harness plugin and skill, and authorizes
# the separate OAuth principal that reads the corpus.
#
# The harness itself is never installed here. A machine that does not have one
# is refused before anything else happens — before Node, before the CLI, and
# above all before a single-use pairing code is asked for and spent, which is
# what a run on the wrong machine would otherwise burn.

# Display name for one harness, for the banner and the refusals.
harness_label() {
  case "$1" in
    openclaw) printf 'OpenClaw' ;;
    hermes)   printf 'Hermes' ;;
    *)        printf '%s' "$1" ;;
  esac
}

# The Hermes state directory, honoring the same env override the CLI reads.
hermes_home() { printf '%s' "${HERMES_HOME:-$HOME/.hermes}"; }

# Where an ordinary OpenClaw keeps its state, honoring the env overrides and the
# legacy directory the CLI reads. `connect --print-home` is the authority — this
# only has to be right often enough to refuse the wrong machine before the CLI
# is installed, and to name a directory the operator recognizes when it does.
openclaw_home() {
  if [ -n "${OPENCLAW_STATE_DIR:-}" ]; then printf '%s' "$OPENCLAW_STATE_DIR"; return 0; fi
  if [ -n "${OPENCLAW_PROFILE:-}" ] && [ "$OPENCLAW_PROFILE" != default ]; then
    printf '%s' "$HOME/.openclaw-$OPENCLAW_PROFILE"; return 0
  fi
  if [ -d "$HOME/.openclaw" ]; then printf '%s' "$HOME/.openclaw"; return 0; fi
  if [ -d "$HOME/.clawdbot" ]; then printf '%s' "$HOME/.clawdbot"; return 0; fi
  printf '%s' "$HOME/.openclaw"
}

# Refuse a machine that does not have the harness this run means to connect.
#
# Deliberately cheap and deliberately first: it looks only where an ordinary
# installation puts things, and `omnesis connect` does the authoritative
# resolution later. What it buys is the ordering — an operator who typed the
# role on the wrong machine learns it here, rather than after the install and
# after spending a code.
harness_preflight() {
  [ -n "$HARNESS" ] || return 0
  case "$HARNESS" in
    openclaw)
      OPENCLAW_DIR="$(openclaw_home)"
      if command -v openclaw >/dev/null 2>&1 || [ -d "$OPENCLAW_DIR" ]; then return 0; fi
      fail "No OpenClaw on this machine: no \`openclaw\` on PATH, and no $OPENCLAW_DIR. Install OpenClaw first — this installer never installs it — then re-run this line on the machine OpenClaw runs on."
      ;;
    hermes)
      HERMES_DIR="$(hermes_home)"
      if [ -d "$HERMES_DIR" ]; then
        # The same three candidates, in the same order, that the plugin loader
        # tries: a venv install, a checkout beside it, then PATH.
        if [ -e "$HERMES_DIR/hermes-agent/venv/bin/hermes" ] \
          || [ -e "$HERMES_DIR/hermes-agent/hermes" ] \
          || command -v hermes >/dev/null 2>&1; then
          return 0
        fi
        fail "Hermes is at $HERMES_DIR, but its executable is not: looked for $HERMES_DIR/hermes-agent/venv/bin/hermes, $HERMES_DIR/hermes-agent/hermes, and \`hermes\` on PATH. Finish the Hermes install (its venv) before connecting it."
      fi
      fail "No Hermes on this machine: no $HERMES_DIR. Install Hermes first — this installer never installs it — then re-run this line on the machine Hermes runs on."
      ;;
  esac
}

# Ask the CLI where this harness lives and what it already holds there.
#
# `connect --print-home` is the authority on the location: it applies the
# harness's own profile and legacy-directory rules, which is why this asks
# rather than guessing. What it finds there decides how `connect` is invoked:
# a connect that did not finish is resumed, an installation that already holds
# an integration is refreshed, and anything else is a fresh pairing.
harness_resolve_home() {
  HARNESS_HOME="$("$OMNESIS_BIN" connect "$HARNESS" --print-home </dev/null || true)"
  [ -n "$HARNESS_HOME" ] || fail "The installed CLI could not say where $(harness_label "$HARNESS") lives on this machine. Connect it by hand with: omnesis connect $HARNESS"
  # `connect` refuses a home that is not there, and it refuses it after the
  # code has been asked for. Refusing here instead is the whole point of
  # resolving the home before the prompt.
  [ -d "$HARNESS_HOME" ] || fail "$(harness_label "$HARNESS") is not installed at $HARNESS_HOME. Install it there first — this installer never installs it — or connect it by hand with: omnesis connect $HARNESS --dir <its home>"

  # A connect that got as far as minting a code left a journal, and one that
  # got as far as redeeming it left a recovery marker. Either is resumed with
  # the code it already holds, so asking for a fresh one would spend a second
  # code to finish work the first one already paid for.
  if [ -f "$HARNESS_HOME/omnesis/connect-redemption.json" ] \
    || [ -f "$HARNESS_HOME/omnesis/connect-recovery.json" ]; then
    HARNESS_RESUME=1
    info "$(harness_label "$HARNESS") has an unfinished connect — resuming it; no new pairing code is needed."
    # The journal carries both, and connect resumes from it. Saying so beats
    # letting the operator believe the values they typed were the ones used.
    [ "$PAIR_CODE_FLAG" = 0 ] || warn "The --code you gave is not used: the pending connect carries its own."
    [ "$PAIR_GATEWAY_URL_FLAG" = 0 ] || warn "The --gateway-url you gave is not used: the pending connect names its own."
    return 0
  fi
  if [ -f "$HARNESS_HOME/omnesis/integration.json" ] \
    && [ "$PAIR_CODE_FLAG" = 0 ] && [ "$PAIR_GATEWAY_URL_FLAG" = 0 ]; then
    HARNESS_REFRESH=1
    info "$(harness_label "$HARNESS") is already connected — refreshing its plugin and skill, keeping its pairing."
  fi
}

# Run `omnesis connect` to the end.
#
# It blocks for up to ten minutes waiting for the OAuth grant to be approved in
# a browser or the portal, so the installer stays in the foreground for it: a
# run that printed the URL and exited would leave the harness with a pairing it
# cannot read the corpus with.
harness_connect() {
  set -- connect "$HARNESS"
  if [ "$HARNESS_RESUME" = 1 ]; then
    # A bare connect picks the markers up. `--refresh` would discard them.
    :
  elif [ "$HARNESS_REFRESH" = 1 ]; then
    # --refresh reuses the recorded gateway and pairing, and connect refuses to
    # be told a different one alongside it.
    set -- "$@" --refresh
  else
    set -- "$@" --gateway-url "$PAIR_GATEWAY_URL" --code "$PAIR_CODE"
  fi
  if [ -n "$PAIR_FINGERPRINT" ]; then
    set -- "$@" --trust-fingerprint "$PAIR_FINGERPRINT"
  fi
  echo ""
  info "Connecting $(harness_label "$HARNESS")..."
  info "It will print a link to approve in your browser or the portal, and waits"
  info "up to ten minutes for that approval. Leave this running until it finishes."
  echo ""
  # Under `curl | sh` this process's stdin is the script, so hand the CLI the
  # terminal directly or it would refuse a question it cannot ask. On that
  # terminal connect asks before restarting the harness; with nobody to ask,
  # it restarts it, because the plugin it just installed loads no other way.
  if is_promptable; then
    CONNECT_OK=0; "$OMNESIS_BIN" "$@" </dev/tty && CONNECT_OK=1
  else
    CONNECT_OK=0; "$OMNESIS_BIN" "$@" --yes </dev/null && CONNECT_OK=1
  fi
  [ "$CONNECT_OK" = 1 ] || fail "Connecting $(harness_label "$HARNESS") failed — see what it reported above. A run that got as far as redeeming the code records that, so re-running \`omnesis connect $HARNESS\` resumes it without a fresh code."
}

# Resolve the harness home, find the gateway and the code when this is a fresh
# pairing, and connect.
harness_pair_and_connect() {
  harness_resolve_home
  # A refresh and a resume both already know their gateway and hold their
  # own credential; only a fresh pairing needs a gateway and a code.
  if [ "$HARNESS_REFRESH" = 0 ] && [ "$HARNESS_RESUME" = 0 ]; then
    resolve_gateway
    read_pairing_code agent
  fi
  harness_connect
}

# A harness role on a machine that already runs Omnesis connects with the CLI
# that install put there. Installing over it would move the checkout its
# gateway or collector runs from, rewrite the launcher their services start
# through, and rebuild both under the running daemons — with none of the
# restart, health check or rollback `omnesis update` wraps around that work.
# The install is present when this installer recorded a checkout, or when a
# gateway or collector service of this account is registered.
plan_existing_harness() {
  [ -n "$HARNESS" ] || return 0
  HARNESS_EXISTING_CLI=""
  if HARNESS_EXISTING_ROOT="$(recorded_source_root)"; then
    HARNESS_EXISTING_WHAT="the checkout at $HARNESS_EXISTING_ROOT"
    # The source launcher is the one entry point such an install has.
    [ ! -x "$HOME/.local/bin/omnesis" ] || HARNESS_EXISTING_CLI="$HOME/.local/bin/omnesis"
  else
    HARNESS_EXISTING_ROOT=""
  fi
  case "$REGISTERED_BEFORE_RUN" in
    " gateway collector") SERVICES_FOUND="its gateway and collector services" ;;
    " gateway") SERVICES_FOUND="its gateway service" ;;
    " collector") SERVICES_FOUND="its collector service" ;;
    *) SERVICES_FOUND="" ;;
  esac
  if [ -n "$SERVICES_FOUND" ]; then
    if [ -n "$HARNESS_EXISTING_WHAT" ]; then
      HARNESS_EXISTING_WHAT="$HARNESS_EXISTING_WHAT and $SERVICES_FOUND"
    else
      HARNESS_EXISTING_WHAT="$SERVICES_FOUND"
    fi
  fi
  [ -n "$HARNESS_EXISTING_WHAT" ] || return 0
  if [ -z "$HARNESS_EXISTING_CLI" ]; then
    resolve_existing_cli
    HARNESS_EXISTING_CLI="$EXISTING_CLI"
  fi
  [ -n "$HARNESS_EXISTING_CLI" ] || \
    fail "This machine already runs Omnesis ($HARNESS_EXISTING_WHAT), but no omnesis command was found to connect $(harness_label "$HARNESS") with. Installing another one here would replace what those services run, so nothing was changed. Repair that install first — re-run this installer without --$HARNESS — then run this line again."
  OMNESIS_BIN="$HARNESS_EXISTING_CLI"
  HARNESS_EXISTING=1
}

# Whether the CLI at $OMNESIS_BIN runs the connect this installer asks for: one
# that restarts the harness and reports on its skill. Read from its own help,
# which names every flag it accepts, so a build between releases answers for
# what it is rather than for a version number.
existing_cli_connects() {
  "$OMNESIS_BIN" connect --help </dev/null 2>/dev/null | grep -q -- '--no-restart'
}

# Make sure the CLI already here can run this role's connect. One that
# predates it is brought up to date by the machine's own updater — the one path
# that moves an install under running services with a restart, a health check
# and a rollback — after asking; with nobody to ask, the run stops and names it.
harness_require_connect_support() {
  existing_cli_connects && return 0
  EXISTING_VERSION="$("$OMNESIS_BIN" --version </dev/null 2>/dev/null || true)"
  warn "This machine's Omnesis (${EXISTING_VERSION:-version unknown}) predates the connect this role runs, which restarts $(harness_label "$HARNESS") and reports whether its skill is ready."
  is_promptable || \
    fail "Update it first with its own updater — omnesis update — then run this line again. Nothing was changed."
  ANSWER="$(ask_tty "Update this machine's Omnesis now with omnesis update? It restarts its services and rolls back on failure. [Y/n] ")"
  case "$ANSWER" in
    n|N|no|No|NO) fail "Nothing was changed. Update with: omnesis update — then run this line again." ;;
  esac
  ensure_node
  [ -z "$HARNESS_EXISTING_ROOT" ] || ensure_node source
  [ -z "$HARNESS_EXISTING_ROOT" ] || ensure_git
  # This update only brings the CLI up to the connect it needs. --version and
  # --edge were already reported as choosing nothing on this run, so the
  # updater moves to its own default rather than to them.
  PIN_VERSION=""
  EDGE=0
  run_machine_update "$HARNESS_EXISTING_ROOT"
  existing_cli_connects || \
    fail "The update finished, but this machine's omnesis still cannot run this connect. Run: omnesis connect $HARNESS — it prints what to do next."
}

# The harness role on a machine that already runs Omnesis: no Node, no
# checkout, no build and no keyring — only the connect, with the CLI there.
harness_on_existing_install() {
  show_install_plan
  configure_network_budget
  stage "Connecting with this machine's Omnesis"
  info "This machine already runs Omnesis ($HARNESS_EXISTING_WHAT). It is left as it is:"
  info "nothing is checked out, rebuilt or re-sealed."
  if [ -n "$PIN_VERSION$PIN_COMMIT" ] || [ "$EDGE" = 1 ] || [ "$METHOD_FLAG" = 1 ]; then
    warn "--version, --commit, --edge and --method choose what to install, and this run installs nothing. To move this machine's Omnesis, run: omnesis update"
  fi
  harness_require_connect_support
  info "Using: $OMNESIS_BIN ($("$OMNESIS_BIN" --version </dev/null 2>/dev/null || echo 'version unavailable'))"
  harness_pair_and_connect
  print_harness_banner
}

print_harness_banner() {
  echo ""
  if [ "$HARNESS_REFRESH" = 1 ]; then
    printf ''"$C_BOLD"''"$C_GREEN"'%s is refreshed.'"$C_RESET"'\n' "$(harness_label "$HARNESS")"
  else
    printf ''"$C_BOLD"''"$C_GREEN"'%s is connected to Omnesis.'"$C_RESET"'\n' "$(harness_label "$HARNESS")"
  fi
  echo ""
  echo "  Connect said above whether $(harness_label "$HARNESS") restarted with its plugin"
  echo "  and whether it reports the Omnesis skill ready, with the next step if not."
  echo ""
  echo "  Harness home:  $HARNESS_HOME"
  # A refresh and a resume both take the gateway from what is already recorded,
  # so this run has no URL of its own to name.
  if [ -n "$PAIR_GATEWAY_URL" ]; then
    echo "  Gateway:       $PAIR_GATEWAY_URL"
  fi
  echo ""
  echo "  Update later:  omnesis update"
  print_path_hints
  echo ""
}

# ── The Docker role ──────────────────────────────────────────────────────────
#
# `--docker` runs the daemons as containers instead of as user services. This
# host needs Docker and nothing else: the CLI, the gateway and the collector
# all live in published, version-tagged images, and the `omnesis` this mode
# writes is a wrapper that runs the CLI inside one of them.
#
# Everything the mode writes goes in the config directory, which is
# bind-mounted into the containers AT THE SAME ABSOLUTE PATH. That is what
# makes one set of paths true on both sides of the container boundary: the
# compose file, the keyring passphrase file and the token mean the same thing
# whether an operator or a container reads them.
#
# Four things are different in a container, and this mode says so rather than
# letting an operator discover them:
#
#   - Multicast does not cross the Docker bridge, so `--docker --collector`
#     cannot browse the LAN for a gateway and requires --gateway-url.
#   - A container has no OS keyring, so encryption at rest uses the passphrase
#     backend, armed from a mode-0600 file in the config directory.
#   - The Apple sources read macOS databases that do not exist inside a Linux
#     container, so the headline topology is a Docker gateway plus a native
#     collector on the Mac.
#   - The OAuth callback ports stay published, or no provider can redirect a
#     browser back to the collector that started the flow.

# The oldest Compose the generated project and the repository's Compose files
# work with: the standalone host-networking override resets the published
# ports with `!reset`, which Compose reads from v2.24.0.
DOCKER_COMPOSE_MIN="2.24.0"

# How many times a failed image pull is tried, and the base of the growing pause
# between tries (5s, then 10s by default).
DOCKER_PULL_ATTEMPTS="${OMNESIS_DOCKER_PULL_ATTEMPTS:-3}"
DOCKER_PULL_RETRY_SECONDS="${OMNESIS_DOCKER_PULL_RETRY_SECONDS:-5}"

# The same for one read of the registry while choosing the release (5s, 10s,
# then 15s by default).
DOCKER_REGISTRY_ATTEMPTS="${OMNESIS_DOCKER_REGISTRY_ATTEMPTS:-4}"
DOCKER_REGISTRY_RETRY_SECONDS="${OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS:-5}"

# Docker Desktop installed for one user, and OrbStack, leave the CLI off the
# default PATH and add its directory from ~/.zprofile, which a terminal opened
# before the install has not read; and a shell that is not a login shell (ssh
# running one command, cron, launchd) starts without /usr/local/bin or
# Homebrew's bin, where Docker Desktop and Colima link it. Prints the CLI found
# in one of those places. The launcher docker_render_wrapper writes looks in
# the same places, so a command run from any of those shells finds it too.
docker_cli_off_path() {
  for DOCKER_CANDIDATE in "$HOME/.docker/bin/docker" \
                          "${OMNESIS_TEST_HOST_ROOT:-}/usr/local/bin/docker" \
                          "${OMNESIS_TEST_HOST_ROOT:-}/opt/homebrew/bin/docker" \
                          "${OMNESIS_TEST_HOST_ROOT:-}/Applications/Docker.app/Contents/Resources/bin/docker" \
                          "$HOME/.orbstack/bin/docker" \
                          "$HOME/.rd/bin/docker"; do
    if [ -x "$DOCKER_CANDIDATE" ]; then
      printf '%s\n' "$DOCKER_CANDIDATE"
      return 0
    fi
  done
  return 1
}

ensure_compose() {
  if ! command -v docker >/dev/null 2>&1; then
    DOCKER_CLI_FOUND="$(docker_cli_off_path)" || \
      fail "--docker needs Docker, which is not installed. Install it from https://docs.docker.com/get-docker/ and re-run."
    DOCKER_CLI_DIR="${DOCKER_CLI_FOUND%/docker}"
    PATH="$PATH:$DOCKER_CLI_DIR"
    export PATH
    # The omnesis command finds it there too; only docker typed by hand needs PATH.
    info "Using the Docker CLI at $DOCKER_CLI_FOUND, which this shell's PATH does not include. The omnesis command finds it there; to run docker yourself, open a new terminal or add $DOCKER_CLI_DIR to PATH."
  fi
  # Docker Desktop's CLI ends a failed command with a "What's next" hint, an
  # advertisement for its assistant, which would land in the middle of this
  # installer's own account of what failed.
  DOCKER_CLI_HINTS=false
  DOCKER_CLI_HOOKS=false
  export DOCKER_CLI_HINTS DOCKER_CLI_HOOKS
  docker compose version >/dev/null 2>&1 || \
    fail "--docker needs Docker Compose v$DOCKER_COMPOSE_MIN or later (the 'docker compose' subcommand). Update Docker or install the compose plugin."
  docker_require_compose_version
}

ensure_docker() {
  ensure_compose
  DOCKER_INFO_ERROR="$(docker info 2>&1 >/dev/null)" || docker_daemon_failure "$DOCKER_INFO_ERROR"
}

# Why `docker info` failed, said as what to do. An account outside the docker
# group reaches a running daemon and is refused on its socket; telling it to
# start Docker sends it after a daemon that is already up.
docker_daemon_failure() {
  case "$1" in
    *"permission denied"*|*"Permission denied"*)
      fail "This account ($(id -un 2>/dev/null || echo you)) may not use the Docker daemon: its socket refused the connection (permission denied). Add the account to the docker group — sudo usermod -aG docker $(id -un 2>/dev/null || echo "\$USER") — then log out and back in, or run newgrp docker, and re-run. Nothing was changed." ;;
  esac
  fail "The Docker daemon is not reachable. Start Docker and re-run. Nothing was changed."
}

# Refuse a Compose older than DOCKER_COMPOSE_MIN before anything is written.
# An older one fails later, and less clearly: on the project name, the update
# profile or the health condition the collector waits on. A version string
# this cannot read (a vendor build) is let through rather than refused.
docker_require_compose_version() {
  COMPOSE_VERSION="$(docker compose version --short 2>/dev/null | sed -n '1{s/^[vV]//;p;}')"
  COMPOSE_CORE="$(printf '%s' "$COMPOSE_VERSION" | sed -n 's/^\([0-9][0-9]*\)\.\([0-9][0-9]*\)\.\([0-9][0-9]*\).*$/\1 \2 \3/p')"
  [ -n "$COMPOSE_CORE" ] || return 0
  # shellcheck disable=SC2086
  set -- $COMPOSE_CORE
  COMPOSE_OLDER=0
  if [ "$1" -lt 2 ]; then COMPOSE_OLDER=1
  elif [ "$1" -eq 2 ] && [ "$2" -lt 24 ]; then COMPOSE_OLDER=1
  fi
  [ "$COMPOSE_OLDER" = 0 ] || \
    fail "--docker needs Docker Compose v$DOCKER_COMPOSE_MIN or later, and this host has v$COMPOSE_VERSION. Update Docker, or the compose plugin, and re-run; nothing was changed."
}

# The Unix socket this host's Docker client talks to, and the group that owns
# it. The one-shot update container needs that group to reach the daemon while
# still running as this account rather than as root. What this host's `stat`
# says is only a first guess: docker_probe_socket_group asks a container once
# the images are here, because that is where the group has to match.
docker_socket_facts() {
  DOCKER_SOCKET="/var/run/docker.sock"
  DOCKER_ENDPOINT="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
  case "$DOCKER_ENDPOINT" in
    ''|unix://*) ;;
    # A remote daemon has no socket to hand the update container, and bind
    # mounting the default path would make Docker create an empty directory
    # there. Say so rather than produce that.
    *) fail "This Docker context talks to $DOCKER_ENDPOINT. --docker needs a daemon on a local unix socket, because the update runs as a container that is handed that socket. Switch contexts (docker context use default) and re-run." ;;
  esac
  case "$DOCKER_ENDPOINT" in
    unix://*) DOCKER_SOCKET="${DOCKER_ENDPOINT#unix://}" ;;
  esac
  DOCKER_SOCKET_GID="$(stat -c '%g' "$DOCKER_SOCKET" 2>/dev/null || stat -f '%g' "$DOCKER_SOCKET" 2>/dev/null || true)"
  case "$DOCKER_SOCKET_GID" in ''|*[!0-9]*) DOCKER_SOCKET_GID="" ;; esac
  # What the update container mounts is resolved by the daemon, on its own
  # machine. On a Mac that is a Linux VM (Docker Desktop, colima, OrbStack,
  # Rancher Desktop), whose socket is /var/run/docker.sock there: the Mac-side
  # path the client dials is a forwarded socket the VM cannot bind-mount.
  # Elsewhere the daemon shares this filesystem, so its path is the client's,
  # a rootless daemon's under /run/user included.
  if [ "$PLATFORM" = darwin ]; then DOCKER_SOCKET_MOUNT="/var/run/docker.sock"; else DOCKER_SOCKET_MOUNT="$DOCKER_SOCKET"; fi
}

# Every value this role writes into the compose file or into the wrapper,
# checked before either is written. A newline in any of them injects arbitrary
# YAML; a quote in the config directory produces a wrapper that parses and does
# nothing. The class is deliberately narrower than what a path may contain,
# because an operator meets it here, where the message can still say what to do
# about it.
docker_validate_values() {
  case "$DOCKER_PULL_ATTEMPTS" in
    ''|*[!0-9]*|0*) fail "OMNESIS_DOCKER_PULL_ATTEMPTS must be a whole number of at least 1; this run has '$DOCKER_PULL_ATTEMPTS'." ;;
  esac
  case "$DOCKER_PULL_RETRY_SECONDS" in
    ''|*[!0-9]*) fail "OMNESIS_DOCKER_PULL_RETRY_SECONDS must be a whole number of seconds; this run has '$DOCKER_PULL_RETRY_SECONDS'." ;;
  esac
  case "$DOCKER_REGISTRY_ATTEMPTS" in
    ''|*[!0-9]*|0*) fail "OMNESIS_DOCKER_REGISTRY_ATTEMPTS must be a whole number of at least 1; this run has '$DOCKER_REGISTRY_ATTEMPTS'." ;;
  esac
  case "$DOCKER_REGISTRY_RETRY_SECONDS" in
    ''|*[!0-9]*) fail "OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS must be a whole number of seconds; this run has '$DOCKER_REGISTRY_RETRY_SECONDS'." ;;
  esac
  case "$CONFIG_DIR" in
    /*) ;;
    *) fail "--docker needs an absolute config directory; this run has '$CONFIG_DIR'. Set OMNESIS_CONFIG_DIR to an absolute path and re-run." ;;
  esac
  # The path is written into a compose file and into the wrapper, so it has to
  # survive both. A home directory outside this class needs an explicit one.
  case "$CONFIG_DIR" in
    *[!A-Za-z0-9/:._@+-]*)
      fail "The config directory $CONFIG_DIR contains a character --docker cannot put in a compose file. Point it somewhere plain: OMNESIS_CONFIG_DIR=/an/ascii/path sh install.sh --docker" ;;
  esac
  case "$IMAGE_REPO" in
    *'@'*) fail "Invalid image repository '$IMAGE_REPO': registry references cannot contain userinfo (@)." ;;
  esac
  docker_plain_value "$IMAGE_REPO" "the image repository (OMNESIS_IMAGE_REPO)"
  [ -z "$PAIR_GATEWAY_URL" ] || docker_plain_value "$PAIR_GATEWAY_URL" "--gateway-url"
  [ -z "$PAIR_FINGERPRINT" ] || docker_plain_value "$PAIR_FINGERPRINT" "--trust-fingerprint"
  [ -z "$TLS_CERT_PATH" ] || docker_plain_value "$TLS_CERT_PATH" "--tls-cert"
  [ -z "$TLS_KEY_PATH" ] || docker_plain_value "$TLS_KEY_PATH" "--tls-key"
  [ -z "$TLS_CA_PATH" ] || docker_plain_value "$TLS_CA_PATH" "--tls-ca"
}

# The certificate flags, before anything is written: a gateway host names a
# pair (and a private CA when there is one); a host that only collects can
# only name the CA it verifies the gateway with. Every file has to sit inside
# the config directory, the one path the containers are given.
docker_validate_tls_flags() {
  [ "$TLS_FILES_FLAG" = 1 ] || return 0
  if [ "$COLLECTOR" = 1 ]; then
    [ -z "$TLS_CERT_PATH$TLS_KEY_PATH" ] || \
      fail "--tls-cert and --tls-key name the certificate a gateway container serves; this host only collects. To trust a gateway behind a private CA from here, pass --tls-ca alone (or pin its fingerprint with --trust-fingerprint)."
  else
    if [ -n "$TLS_CA_PATH" ] && [ -z "$TLS_CERT_PATH$TLS_KEY_PATH" ]; then
      fail "--tls-ca names the CA that issued --tls-cert; on its own there is nothing for it to vouch for. Re-run naming all three: --tls-cert, --tls-key and --tls-ca."
    fi
    if [ -z "$TLS_CERT_PATH" ] || [ -z "$TLS_KEY_PATH" ]; then
      fail "--tls-cert and --tls-key go together: the gateway container needs the certificate and the key that belongs to it."
    fi
  fi
  docker_validate_tls_files
}

# Every file the containers are handed: inside the config directory (the one
# path they see), a regular file rather than a link to somewhere they cannot
# follow, readable, and not the gateway's own self-signed pair, which it
# renews over.
docker_validate_tls_files() {
  for TLS_FILE in "$TLS_CERT_PATH" "$TLS_KEY_PATH" "$TLS_CA_PATH"; do
    [ -n "$TLS_FILE" ] || continue
    case "$TLS_FILE" in
      */../*|*/..) fail "$TLS_FILE steps out of its directory with '..'; name the file by its plain path inside $CONFIG_DIR." ;;
      "$CONFIG_DIR"/*) ;;
      /*) fail "$TLS_FILE is outside $CONFIG_DIR. The containers see that directory and nothing else on this host, so a certificate they serve or verify has to live inside it — $CONFIG_DIR/tls/ is the usual place." ;;
      *) fail "$TLS_FILE is not an absolute path; name the file by its full path inside $CONFIG_DIR." ;;
    esac
    [ ! -L "$TLS_FILE" ] || \
      fail "$TLS_FILE is a symbolic link; the containers cannot follow it to wherever it points. Copy the file into $CONFIG_DIR/tls/ instead."
    [ -r "$TLS_FILE" ] || fail "$TLS_FILE does not exist or cannot be read. (A key written by tailscale cert under sudo belongs to root: chown it to your user.)"
  done
  case "$TLS_CERT_PATH|$TLS_KEY_PATH" in
    "$CONFIG_DIR/tls/cert.pem"|*"|$CONFIG_DIR/tls/key.pem"|"$CONFIG_DIR/tls/cert.pem|"*)
      fail "$CONFIG_DIR/tls/cert.pem and key.pem are the gateway's own self-signed pair, which it renews over. Put your certificate at another name — $CONFIG_DIR/tls/tailscale.crt, mkcert.crt, or gateway.crt — and re-run." ;;
  esac
}

docker_plain_value() {
  case "$1" in
    # Brackets are here for an IPv6 gateway URL, which is a plain scalar
    # everywhere this emits one.
    *[!A-Za-z0-9/:._@+[]-]*)
      fail "$2 contains a character --docker cannot put in a compose file: $1 — use only letters, digits and / : . _ @ + - [ ]" ;;
  esac
}

# Resolve the exact OCI repository used by this role. Image references keep
# the operator's prefix; only Docker Hub's API hostname differs from it.
docker_registry_facts() {
  case "$IMAGE_REPO" in
    */) fail "Invalid image repository '$IMAGE_REPO': remove the trailing slash." ;;
  esac
  REGISTRY_FIRST="${IMAGE_REPO%%/*}"
  case "$REGISTRY_FIRST" in
    *'['*|*']'*)
      printf '%s\n' "$REGISTRY_FIRST" | grep -Eq '^\[[0-9A-Fa-f:]*:[0-9A-Fa-f:]*\](:[0-9]+)?$' || fail "Invalid image repository '$IMAGE_REPO': use a complete bracketed IPv6 registry host, optionally followed by a numeric port."
      ;;
    *:*)
      printf '%s\n' "$REGISTRY_FIRST" | grep -Eq '^[A-Za-z0-9.-]+:[0-9]+$' || fail "Invalid image repository '$IMAGE_REPO': bracket IPv6 hosts and use a numeric registry port."
      ;;
  esac
  case "$REGISTRY_FIRST" in
    *.*|*:*|localhost)
      REGISTRY_HOST="$REGISTRY_FIRST"
      if [ "$IMAGE_REPO" = "$REGISTRY_FIRST" ]; then
        REGISTRY_NAMESPACE=""
      else
        REGISTRY_NAMESPACE="${IMAGE_REPO#*/}"
      fi
      ;;
    *)
      REGISTRY_HOST="docker.io"
      REGISTRY_NAMESPACE="$IMAGE_REPO"
      ;;
  esac
  REGISTRY_API_HOST="$REGISTRY_HOST"
  case "$REGISTRY_HOST" in
    docker.io|index.docker.io)
      REGISTRY_API_HOST="registry-1.docker.io"
      [ -n "$REGISTRY_NAMESPACE" ] || REGISTRY_NAMESPACE="library"
      REGISTRY_LOGIN_COMMAND="docker login"
      ;;
    *'['*) REGISTRY_LOGIN_COMMAND="docker login '$REGISTRY_HOST'" ;;
    *) REGISTRY_LOGIN_COMMAND="docker login $REGISTRY_HOST" ;;
  esac
  REGISTRY_SCHEME="https"
  case "$REGISTRY_API_HOST" in
    localhost|localhost:*|127.0.0.1|127.0.0.1:*|'[::1]'|'[::1]':*) REGISTRY_SCHEME="http" ;;
  esac
}

docker_registry_prepare() {
  docker_registry_facts
  TMP_PARENT="${TMPDIR:-/tmp}"
  REGISTRY_TMP_DIR="$(mktemp -d "$TMP_PARENT/omnesis-registry.XXXXXX")" || fail "Could not create a private temporary directory for registry checks."
  chmod 700 "$REGISTRY_TMP_DIR"
  if [ "$COLLECTOR" = 1 ]; then
    REGISTRY_REQUIRED_IMAGES="omnesis-collector omnesis-updater"
  else
    if [ "$DOCKER_COMBINED" = 1 ]; then
      REGISTRY_REQUIRED_IMAGES="omnesis-combined omnesis-updater"
    elif [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
      REGISTRY_REQUIRED_IMAGES="omnesis-gateway omnesis-updater"
    else
      REGISTRY_REQUIRED_IMAGES="omnesis-gateway omnesis-collector omnesis-updater"
    fi
  fi
}

docker_registry_auth_failure() {
  REGISTRY_AUTH_STAGE="${1:-discovery}"
  REGISTRY_AUTH_TARGET="${2:-$IMAGE_REPO/$REGISTRY_IMAGE}"
  if [ "$REGISTRY_AUTH_STAGE" = discovery ]; then
    REGISTRY_AUTH_RETRY="Then re-run this installer with an exact published tag: --version X.Y.Z."
  else
    REGISTRY_AUTH_RETRY="Then re-run the same installer command."
  fi
  fail "The registry denied access while reading $REGISTRY_AUTH_TARGET. Log in first:
  $REGISTRY_LOGIN_COMMAND
Follow Docker's prompt using credentials or a token with permission to read the package. Never pass the token to this installer.
$REGISTRY_AUTH_RETRY"
}

docker_registry_failure() {
  REGISTRY_FAILURE_REASON=""
  [ -z "${REGISTRY_FAILURE_DETAIL:-}" ] || REGISTRY_FAILURE_REASON=" (last error: $REGISTRY_FAILURE_DETAIL)"
  fail "Could not resolve the newest release from $IMAGE_REPO/$REGISTRY_IMAGE$REGISTRY_FAILURE_REASON. Check the registry or network connection and confirm it lists a stable X.Y.Z tag, or skip discovery with --version X.Y.Z."
}

# One read of the registry, with curl's arguments in "$@". No answer, or an
# answer that only says the registry is busy or failing, is tried again: a single
# network hiccup should not end an install. Any other answer is the caller's to
# judge, and a size limit or a refused certificate would fail the same way next
# time, so neither waits. The status lands in REGISTRY_CURL_STATUS.
docker_registry_curl() {
  REGISTRY_ATTEMPT=1
  while :; do
    REGISTRY_CURL_EXIT=0
    REGISTRY_CURL_STATUS="$(curl -sS --max-time 10 "$@" -w '%{http_code}' 2>"$REGISTRY_TMP_DIR/curl-error")" || REGISTRY_CURL_EXIT=$?
    if [ "$REGISTRY_CURL_EXIT" = 0 ]; then
      case "$REGISTRY_CURL_STATUS" in
        200) REGISTRY_FAILURE_DETAIL=""; return 0 ;;
        408|425|429|5[0-9][0-9]) REGISTRY_FAILURE_DETAIL="HTTP $REGISTRY_CURL_STATUS" ;;
        *) REGISTRY_FAILURE_DETAIL="HTTP $REGISTRY_CURL_STATUS"; return 0 ;;
      esac
    else
      REGISTRY_FAILURE_DETAIL="$(tr -d '\r' < "$REGISTRY_TMP_DIR/curl-error" | tail -n 1)"
      [ -n "$REGISTRY_FAILURE_DETAIL" ] || REGISTRY_FAILURE_DETAIL="curl exit code $REGISTRY_CURL_EXIT"
      case "$REGISTRY_CURL_EXIT" in 60|63) docker_registry_failure ;; esac
    fi
    [ "$REGISTRY_ATTEMPT" -lt "$DOCKER_REGISTRY_ATTEMPTS" ] || docker_registry_failure
    REGISTRY_RETRY_WAIT=$((REGISTRY_ATTEMPT * DOCKER_REGISTRY_RETRY_SECONDS))
    warn "Reading the registry failed ($REGISTRY_FAILURE_DETAIL; attempt $REGISTRY_ATTEMPT of $DOCKER_REGISTRY_ATTEMPTS); retrying in ${REGISTRY_RETRY_WAIT}s."
    sleep "$REGISTRY_RETRY_WAIT"
    REGISTRY_ATTEMPT=$((REGISTRY_ATTEMPT + 1))
  done
}

docker_registry_request() {
  REGISTRY_URL="$1"
  REGISTRY_TOKEN="${2:-}"
  : > "$REGISTRY_TMP_DIR/headers"
  : > "$REGISTRY_TMP_DIR/body"
  if [ -n "$REGISTRY_TOKEN" ]; then
    docker_registry_curl --max-filesize 1048576 --config "$REGISTRY_TMP_DIR/curl-auth" -D "$REGISTRY_TMP_DIR/headers" -o "$REGISTRY_TMP_DIR/body" "$REGISTRY_URL"
  else
    docker_registry_curl --max-filesize 1048576 -D "$REGISTRY_TMP_DIR/headers" -o "$REGISTRY_TMP_DIR/body" "$REGISTRY_URL"
  fi
  REGISTRY_STATUS="$REGISTRY_CURL_STATUS"
}

# Extract one quoted parameter from the leading Bearer challenge. Commas in a
# quoted value stay inside that value; a later auth scheme ends the challenge,
# so its realm can never replace the registry's token realm.
docker_registry_auth_param() {
  printf '%s\n' "$AUTH_CHALLENGE" | awk -v wanted="$1" '
    function trim(value) {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      return value
    }
    function consider(part, equals, key, value) {
      part = trim(part)
      equals = index(part, "=")
      if (equals == 0) return 1
      key = tolower(trim(substr(part, 1, equals - 1)))
      if (key !~ /^[a-z][a-z0-9._~-]*$/) return 1
      if (key != wanted) return 0
      value = trim(substr(part, equals + 1))
      if (value ~ /^"[^"]*"$/) print substr(value, 2, length(value) - 2)
      return 1
    }
    {
      line = $0
      sub(/^[^:]*:[[:space:]]*[Bb][Ee][Aa][Rr][Ee][Rr][[:space:]]+/, "", line)
      part = ""
      quoted = 0
      escaped = 0
      for (i = 1; i <= length(line); i++) {
        character = substr(line, i, 1)
        if (escaped) {
          part = part character
          escaped = 0
        } else if (quoted && character == "\\") {
          part = part character
          escaped = 1
        } else if (character == "\"") {
          part = part character
          quoted = !quoted
        } else if (character == "," && !quoted) {
          if (consider(part)) exit
          part = ""
        } else {
          part = part character
        }
      }
      consider(part)
    }
  '
}

docker_registry_token() {
  AUTH_CHALLENGE="$(tr -d '\r' < "$REGISTRY_TMP_DIR/headers" | grep -i '^www-authenticate:[[:space:]]*bearer[[:space:]]' | head -1 || true)"
  TOKEN_REALM="$(docker_registry_auth_param realm)"
  TOKEN_SERVICE="$(docker_registry_auth_param service)"
  case "$TOKEN_REALM" in
    https://*|http://localhost/*|http://localhost:*/*|http://127.0.0.1/*|http://127.0.0.1:*/*|http://\[::1\]/*|http://\[::1\]:*/*) ;;
    *) docker_registry_failure ;;
  esac
  : > "$REGISTRY_TMP_DIR/token"
  if [ -n "$TOKEN_SERVICE" ]; then
    docker_registry_curl --max-filesize 65536 --get --data-urlencode "service=$TOKEN_SERVICE" --data-urlencode "scope=repository:$REGISTRY_REPOSITORY:pull" -o "$REGISTRY_TMP_DIR/token" "$TOKEN_REALM"
  else
    docker_registry_curl --max-filesize 65536 --get --data-urlencode "scope=repository:$REGISTRY_REPOSITORY:pull" -o "$REGISTRY_TMP_DIR/token" "$TOKEN_REALM"
  fi
  case "$REGISTRY_CURL_STATUS" in 401|403) docker_registry_auth_failure ;; 200) ;; *) docker_registry_failure ;; esac
  REGISTRY_TOKEN="$(tr -d '\r\n' < "$REGISTRY_TMP_DIR/token" | sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
  [ -n "$REGISTRY_TOKEN" ] || REGISTRY_TOKEN="$(tr -d '\r\n' < "$REGISTRY_TMP_DIR/token" | sed -n 's/.*"access_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
  case "$REGISTRY_TOKEN" in ''|*[!A-Za-z0-9._~+/=-]*) docker_registry_failure ;; esac
  (umask 077; printf 'header = "Authorization: Bearer %s"\n' "$REGISTRY_TOKEN" > "$REGISTRY_TMP_DIR/curl-auth") || docker_registry_failure
}

docker_registry_next_url() {
  REGISTRY_LINK_HEADER="$(tr -d '\r' < "$REGISTRY_TMP_DIR/headers" | grep -i '^link:' | head -1 || true)"
  [ -n "$REGISTRY_LINK_HEADER" ] || return 1
  printf '%s\n' "$REGISTRY_LINK_HEADER" | grep -Eiq ';[[:space:]]*rel=("next"|next)([[:space:]]*;|[[:space:]]*$)' || docker_registry_failure
  REGISTRY_NEXT_LINK="$(printf '%s\n' "$REGISTRY_LINK_HEADER" | sed -n 's/^[^<]*<\([^>]*\)>.*/\1/p')"
  [ -n "$REGISTRY_NEXT_LINK" ] || docker_registry_failure
  REGISTRY_TAGS_PATH="/v2/$REGISTRY_REPOSITORY/tags/list"
  case "$REGISTRY_NEXT_LINK" in
    "$REGISTRY_TAGS_PATH"\?*)
      REGISTRY_NEXT_QUERY="${REGISTRY_NEXT_LINK#"$REGISTRY_TAGS_PATH"}"
      REGISTRY_NEXT_URL="$REGISTRY_SCHEME://$REGISTRY_API_HOST$REGISTRY_NEXT_LINK"
      ;;
    "$REGISTRY_TAGS_BASE"\?*)
      REGISTRY_NEXT_QUERY="${REGISTRY_NEXT_LINK#"$REGISTRY_TAGS_BASE"}"
      REGISTRY_NEXT_URL="$REGISTRY_NEXT_LINK"
      ;;
    *) docker_registry_failure ;;
  esac
  printf '%s\n' "$REGISTRY_NEXT_QUERY" | grep -Eq '^\?[A-Za-z0-9._~%=&+/:,-]+$' || docker_registry_failure
}

docker_registry_stable_tags() {
  tr '\r\n\t' '   ' < "$REGISTRY_TMP_DIR/body" |
    sed -n 's/^[[:space:]]*{.*"tags"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*}[[:space:]]*$/\1/p' |
    tr ',' '\n' |
    sed -n 's/^[[:space:]]*"\([^"]*\)"[[:space:]]*$/\1/p' |
    grep -E '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || true
}

# List every stable concrete tag for one repository. The OCI Distribution API
# may paginate even when no limit was requested, so each page is bounded and a
# same-origin next link is followed with repeat and page-count guards.
docker_registry_list_tags() {
  REGISTRY_IMAGE="$1"
  REGISTRY_TAG_OUTPUT="$2"
  if [ -n "$REGISTRY_NAMESPACE" ]; then
    REGISTRY_REPOSITORY="$REGISTRY_NAMESPACE/$REGISTRY_IMAGE"
  else
    REGISTRY_REPOSITORY="$REGISTRY_IMAGE"
  fi
  REGISTRY_TAGS_BASE="$REGISTRY_SCHEME://$REGISTRY_API_HOST/v2/$REGISTRY_REPOSITORY/tags/list"
  REGISTRY_URL="$REGISTRY_TAGS_BASE?n=1000"
  REGISTRY_TOKEN=""
  REGISTRY_PAGE=1
  : > "$REGISTRY_TAG_OUTPUT"
  : > "$REGISTRY_TMP_DIR/seen-urls"
  printf '%s\n' "$REGISTRY_URL" >> "$REGISTRY_TMP_DIR/seen-urls"

  while :; do
    docker_registry_request "$REGISTRY_URL" "$REGISTRY_TOKEN"
    if [ "$REGISTRY_STATUS" = 401 ] && [ -z "$REGISTRY_TOKEN" ]; then
      grep -Eiq '^www-authenticate:[[:space:]]*bearer[[:space:]]' "$REGISTRY_TMP_DIR/headers" || docker_registry_auth_failure
      docker_registry_token
      docker_registry_request "$REGISTRY_URL" "$REGISTRY_TOKEN"
    fi
    case "$REGISTRY_STATUS" in 401|403) docker_registry_auth_failure ;; esac
    [ "$REGISTRY_STATUS" = 200 ] || docker_registry_failure
    docker_registry_stable_tags >> "$REGISTRY_TAG_OUTPUT"
    docker_registry_next_url || break
    REGISTRY_PAGE=$((REGISTRY_PAGE + 1))
    [ "$REGISTRY_PAGE" -le 10 ] || docker_registry_failure
    grep -Fqx "$REGISTRY_NEXT_URL" "$REGISTRY_TMP_DIR/seen-urls" && docker_registry_failure
    printf '%s\n' "$REGISTRY_NEXT_URL" >> "$REGISTRY_TMP_DIR/seen-urls"
    REGISTRY_URL="$REGISTRY_NEXT_URL"
  done

  REGISTRY_TAG_BYTES="$(wc -c < "$REGISTRY_TAG_OUTPUT" | tr -d '[:space:]')"
  REGISTRY_TAG_COUNT="$(wc -l < "$REGISTRY_TAG_OUTPUT" | tr -d '[:space:]')"
  [ "$REGISTRY_TAG_BYTES" -le 1048576 ] && [ "$REGISTRY_TAG_COUNT" -le 10000 ] || docker_registry_failure
  LC_ALL=C sort -u -o "$REGISTRY_TAG_OUTPUT" "$REGISTRY_TAG_OUTPUT"
  [ -s "$REGISTRY_TAG_OUTPUT" ] || docker_registry_failure
}

# The version of the checkout --build builds: the product version its CLI
# package carries (every package versions in lockstep). Empty when unreadable.
docker_build_version() {
  sed -n 's/^  "version": *"\([^"]*\)".*$/\1/p' "$DOCKER_BUILD_CONTEXT/packages/cli/package.json" 2>/dev/null | head -n 1
}

# The tag images built from a checkout carry: the checkout's own version, with
# `-local`. Never the registry's newest release, which has nothing to do with
# what was built — and never a published tag, even when the checkout is at a
# released version: a semver pre-release of that version, it reads as older
# than the published images, so a later `omnesis update` moves this install
# onto them instead of calling a local build that release.
docker_build_tag() {
  BUILD_VERSION="$(docker_build_version)"
  [ -n "$BUILD_VERSION" ] || \
    fail "Could not read the version of the checkout to build ($DOCKER_BUILD_CONTEXT/packages/cli/package.json), which the images it builds are tagged with."
  if [ -n "$PIN_VERSION" ] && [ "$PIN_VERSION" != "$BUILD_VERSION" ]; then
    fail "--version $PIN_VERSION names a published release, and --build builds the checkout in $DOCKER_BUILD_CONTEXT, which is version $BUILD_VERSION. Drop --version to build the checkout, or drop --build to pull release $PIN_VERSION."
  fi
  IMAGE_TAG="$BUILD_VERSION-local"
}

# The image tag this install runs. A build is tagged from its checkout; a
# named --version is exact; otherwise the registry being pulled from chooses
# the newest concrete stable release.
docker_resolve_tag() {
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    docker_build_tag
    info "Image tag: $IMAGE_TAG (built from the checkout, version $BUILD_VERSION)"
    return 0
  fi
  if [ -n "$PIN_VERSION" ]; then
    IMAGE_TAG="$PIN_VERSION"
    info "Image tag: $IMAGE_TAG"
    return 0
  fi
  info "Resolving the newest published release..."
  REGISTRY_IMAGE_NUMBER=0
  for REGISTRY_IMAGE in $REGISTRY_REQUIRED_IMAGES; do
    REGISTRY_IMAGE_NUMBER=$((REGISTRY_IMAGE_NUMBER + 1))
    REGISTRY_TAG_OUTPUT="$REGISTRY_TMP_DIR/tags-$REGISTRY_IMAGE_NUMBER"
    docker_registry_list_tags "$REGISTRY_IMAGE" "$REGISTRY_TAG_OUTPUT"
    if [ "$REGISTRY_IMAGE_NUMBER" = 1 ]; then
      cp "$REGISTRY_TAG_OUTPUT" "$REGISTRY_TMP_DIR/common-tags"
    else
      awk 'NR == FNR { available[$0] = 1; next } available[$0]' "$REGISTRY_TAG_OUTPUT" "$REGISTRY_TMP_DIR/common-tags" > "$REGISTRY_TMP_DIR/common-tags-next"
      mv "$REGISTRY_TMP_DIR/common-tags-next" "$REGISTRY_TMP_DIR/common-tags"
    fi
  done

  if sort -V </dev/null >/dev/null 2>&1; then
    IMAGE_TAG="$(LC_ALL=C sort -V "$REGISTRY_TMP_DIR/common-tags" | tail -1)"
  else
    IMAGE_TAG="$(LC_ALL=C sort -t. -k1,1n -k2,2n -k3,3n "$REGISTRY_TMP_DIR/common-tags" | tail -1)"
  fi
  [ -n "$IMAGE_TAG" ] || fail "Could not find a stable X.Y.Z tag shared by every required image under $IMAGE_REPO. Check that the release finished publishing, or skip discovery with --version X.Y.Z."
  info "Image tag: $IMAGE_TAG"
}

docker_diagnostic_is_auth() {
  grep -Eiq 'unauthorized|authentication required|no basic auth credentials|pull access denied|requested access.*denied|insufficient scope|(^|[^[:alpha:]])forbidden([^[:alpha:]]|$)|denied:[[:space:]]*denied' "$1"
}

docker_diagnostic_is_missing() {
  grep -Eiq 'manifest unknown|no such manifest|manifest[^:]*: not found' "$1"
}

# A pull that ran out of room says so in Docker's own words; retrying cannot
# help, and the network is not what to check.
docker_diagnostic_is_disk() {
  grep -Eiq 'no space left on device|disk quota exceeded' "$1"
}

docker_disk_free_gb() {
  DISK_FREE_ROOT="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  [ -n "$DISK_FREE_ROOT" ] && [ -d "$DISK_FREE_ROOT" ] || return 1
  DISK_FREE_KB="$(df -Pk "$DISK_FREE_ROOT" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$DISK_FREE_KB" in ''|*[!0-9]*) return 1 ;; esac
  DISK_FREE_GB=$((DISK_FREE_KB / 1048576))
}

docker_disk_failure() {
  DISK_WHERE="where Docker stores them"
  if docker_disk_free_gb; then DISK_WHERE="$DISK_WHERE ($DISK_FREE_ROOT, ${DISK_FREE_GB} GB free now)"; fi
  fail "Pulling the $IMAGE_TAG images ran out of disk space $DISK_WHERE. They need about $DOCKER_PULL_DISK_GB GB. Free space (docker system prune removes unused images and build cache) or grow that disk, then re-run. Nothing was started."
}

docker_image_missing_failure() {
  REGISTRY_MISSING_TARGET="${1:-$IMAGE_REPO/$REGISTRY_IMAGE:$IMAGE_TAG}"
  fail "Could not find $REGISTRY_MISSING_TARGET. Check that the tag exists for every required image."
}

# Ask Docker itself before writing compose state. Unlike anonymous tag
# discovery, this reads the credentials saved by `docker login`. Older Docker
# releases may not support manifest inspection; an unclassified failure falls
# through to the authoritative compose pull below.
docker_preflight_images() {
  [ "$DOCKER_BUILD_FLAG" = 0 ] || return 0
  REGISTRY_IMAGE_NUMBER=0
  for REGISTRY_IMAGE in $REGISTRY_REQUIRED_IMAGES; do
    REGISTRY_IMAGE_NUMBER=$((REGISTRY_IMAGE_NUMBER + 1))
    REGISTRY_DIAGNOSTIC="$REGISTRY_TMP_DIR/manifest-$REGISTRY_IMAGE_NUMBER.err"
    set -- docker manifest inspect
    [ "$REGISTRY_SCHEME" = https ] || set -- "$@" --insecure
    set -- "$@" "$IMAGE_REPO/$REGISTRY_IMAGE:$IMAGE_TAG"
    if "$@" >/dev/null 2>"$REGISTRY_DIAGNOSTIC"; then
      continue
    fi
    if docker_diagnostic_is_auth "$REGISTRY_DIAGNOSTIC"; then
      cat "$REGISTRY_DIAGNOSTIC" >&2
      docker_registry_auth_failure resolved "$IMAGE_REPO/$REGISTRY_IMAGE:$IMAGE_TAG"
    fi
  done
}

# The checkout to build images from, when there is one. `--build` demands it;
# without the flag it is only what the pull's failure message names, because a
# build section left in the compose file would let a later `docker compose up`
# silently compile the daemons from whatever is in that checkout by then.
docker_resolve_build_context() {
  if [ -n "$DOCKER_BUILD_CONTEXT" ]; then
    [ -f "$DOCKER_BUILD_CONTEXT/Dockerfile" ] || \
      fail "No Dockerfile in $DOCKER_BUILD_CONTEXT — OMNESIS_DOCKER_BUILD_CONTEXT must name an Omnesis checkout."
    return 0
  fi
  case "${0:-}" in
    */*)
      BUILD_CANDIDATE="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd || true)"
      if [ -n "$BUILD_CANDIDATE" ] && [ -f "$BUILD_CANDIDATE/Dockerfile" ]; then
        DOCKER_BUILD_CONTEXT="$BUILD_CANDIDATE"
      fi
      ;;
  esac
  if [ "$DOCKER_BUILD_FLAG" = 1 ] && [ -z "$DOCKER_BUILD_CONTEXT" ]; then
    fail "--build needs the checkout this script came from, and a piped install is only the script. Clone the repository and run scripts/install.sh --docker --build from it, or drop --build to pull the published images."
  fi
}

# Create the directories the containers mount, before they are mounted. Docker
# would otherwise create a missing one itself, owned by root, and every write
# from the container's unprivileged account into it would fail.
# Only files explicitly managed by this installer change ownership. Existing
# databases and provider state are never recursively reassigned.
docker_own_path() {
  [ "$DOCKER" = 1 ] && [ -n "$DOCKER_DAEMON_UID" ] && [ "$(id -u)" = 0 ] || return 0
  [ -e "$1" ] || return 0
  [ ! -L "$1" ] || fail "Refusing to change ownership through symlink $1. Use a real file or directory for Docker state."
  chown -h "$DOCKER_DAEMON_UID:$DOCKER_DAEMON_GID" "$1" || fail "Could not grant container ownership of $1."
}

docker_runtime_identity() {
  HOST_UID="$(id -u)"
  HOST_GID="$(id -g)"
  DOCKER_DAEMON_UID="$HOST_UID"
  DOCKER_DAEMON_GID="$HOST_GID"
  if [ "$HOST_UID" = 0 ]; then
    # Earlier root installs ran the daemons as root, so their databases,
    # token and keys belong to root. Only the paths this installer manages
    # change owner, so such a project keeps running its daemons as root
    # rather than lose access to its own state.
    if [ -f "$CONFIG_DIR/docker-compose.yml" ] &&
      grep -Eq '^[[:space:]]+user: "0:0"' "$CONFIG_DIR/docker-compose.yml" &&
      ! grep -Eq '^[[:space:]]+user: "10001:10001"' "$CONFIG_DIR/docker-compose.yml"; then
      return 0
    fi
    DOCKER_DAEMON_UID=10001
    DOCKER_DAEMON_GID=10001
  fi
}

# Where this run writes, checked before anything is written: the config
# directory and the directory the omnesis command goes in. An account whose home
# it cannot write, or a config directory an earlier `sudo` run left to root,
# would otherwise stop the install halfway on a bare shell error. Root writes
# everywhere, so this only ever stops a login account.
docker_require_writable_dirs() {
  for WRITE_TARGET in "$CONFIG_DIR" "$CONFIG_DIR/tls" "$CONFIG_DIR/collector" "$HOME/.local/bin"; do
    WRITE_PROBE="$WRITE_TARGET"
    while [ ! -e "$WRITE_PROBE" ] && [ "$WRITE_PROBE" != / ]; do WRITE_PROBE="$(dirname "$WRITE_PROBE")"; done
    [ -d "$WRITE_PROBE" ] && [ -w "$WRITE_PROBE" ] && [ -x "$WRITE_PROBE" ] && continue
    WRITE_ACCOUNT="$(id -un 2>/dev/null || echo "this account")"
    if [ "$WRITE_PROBE" = "$WRITE_TARGET" ]; then WRITE_WHAT="$WRITE_TARGET is"
    else WRITE_WHAT="$WRITE_TARGET does not exist, and $WRITE_PROBE, where it would be created, is"; fi
    fail "This install writes to $WRITE_TARGET, but $WRITE_WHAT not writable by $WRITE_ACCOUNT. Give it back to this account (sudo chown -R $WRITE_ACCOUNT '$WRITE_PROBE'), or run the installer as an account whose home it can write, then re-run. Nothing was changed."
  done
}

docker_prepare_dirs() {
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR" 2>/dev/null || true
  if [ "$COLLECTOR" = 0 ]; then
    record_telemetry_notice
    docker_own_path "$CONFIG_DIR/telemetry-notice-v1"
  fi
  if [ "$COLLECTOR" = 1 ]; then
    mkdir -p "$CONFIG_DIR/collector"
    chmod 700 "$CONFIG_DIR/collector" 2>/dev/null || true
  fi
  # The gateway mints its certificate here on first boot; the directory has to
  # exist before it is mounted or Docker creates it as root. A host that only
  # collects has no gateway and mints nothing.
  [ "$COLLECTOR" = 1 ] || mkdir -p "$CONFIG_DIR/tls"
  docker_own_path "$CONFIG_DIR"
  docker_own_path "$CONFIG_DIR/tls"
  docker_own_path "$CONFIG_DIR/collector"
  docker_own_path "$CONFIG_DIR/.env"
}

# The directory the collector container calls its own. On a gateway host that
# is the gateway's, exactly as it is for the collector service of a native
# gateway install: the bootstrap token it self-pairs with, the certificate it
# verifies and the keyring wiring are all already there. A host that only
# collects has no gateway beside it, so it keeps a directory of its own.
docker_collector_config_dir() {
  if [ "$COLLECTOR" = 1 ]; then
    printf '%s/collector' "$CONFIG_DIR"
  else
    printf '%s' "$CONFIG_DIR"
  fi
}

# What the collector container dials. In a full stack that is the gateway
# beside it on the compose network, whose self-signed certificate carries
# `DNS:gateway`; on a collector-only host it is the gateway named on the
# command line.
docker_collector_gateway_url() {
  if [ "$COLLECTOR" = 1 ]; then
    printf '%s' "$PAIR_GATEWAY_URL"
  elif [ -n "$TLS_PRIMARY_NAME" ] && [ "$DOCKER_NETWORK" = host ]; then
    printf 'https://%s:%s' "$TLS_PRIMARY_NAME" "$GATEWAY_PORT"
  elif [ "$DOCKER_NETWORK" = host ]; then
    printf 'https://localhost:%s' "$GATEWAY_PORT"
  elif [ "${1:-}" = local ] && [ "$DOCKER_COMBINED" = 1 ] && [ -z "$TLS_PRIMARY_NAME" ]; then
    printf 'https://localhost:7600'
  elif [ -n "$TLS_PRIMARY_NAME" ]; then
    # A certificate the operator supplied covers its own names, not the
    # service name; the gateway answers to them on the compose network.
    printf 'https://%s:7600' "$TLS_PRIMARY_NAME"
  else
    printf 'https://gateway:7600'
  fi
}

# The CA line a container gets when the gateway's certificate chains to a
# private one, so verification stays on and the name is checked as usual.
docker_compose_ca_env() {
  [ -z "$TLS_CA_PATH" ] || printf '      - NODE_EXTRA_CA_CERTS=%s\n' "$TLS_CA_PATH"
}

# The compose project this install's containers belong to. Every compose
# command names a project rather than a file, so a `down` in one install would
# tear down another that shared the name. The default config directory keeps
# the plain name an operator expects to see in `docker ps` — there is one of
# those per account, and two accounts running gateways on one host would
# already be fighting over the same ports. Anywhere else — a second instance, a
# test rig — derives a name from the path, so the two never meet.
# The image the host's `omnesis` runs in: the gateway's, the combined one, or
# the collector's on a host that only collects.
docker_cli_image() {
  if [ "$COLLECTOR" = 1 ]; then printf 'omnesis-collector'
  elif [ "$DOCKER_COMBINED" = 1 ]; then printf 'omnesis-combined'
  else printf 'omnesis-gateway'
  fi
}

docker_project_name() {
  # An install keeps the name its compose file already records.
  if [ -f "$CONFIG_DIR/docker-compose.yml" ]; then
    PROJECT_RECORDED="$(sed -n 's/^name: \(omnesis[a-z0-9-]*\)$/\1/p' "$CONFIG_DIR/docker-compose.yml" | head -n 1)"
    if [ -n "$PROJECT_RECORDED" ]; then printf '%s' "$PROJECT_RECORDED"; return 0; fi
  fi
  if [ "$CONFIG_DIR" = "$HOME/.config/omnesis" ]; then
    printf 'omnesis'
    return 0
  fi
  printf 'omnesis-%s' "$(printf '%s' "$CONFIG_DIR" | cksum | cut -d' ' -f1)"
}

# One Docker daemon runs one Omnesis install under a project name. Another
# account's install (or this account's, met by a sudo run) answers to the same
# name, and going on would recreate its containers from this install's compose
# file: that install would stop, and this one would run in its place. Stop
# before anything is written, naming it.
docker_refuse_foreign_project() {
  PROJECT_CLAIMED="$(docker_project_name)"
  docker_project_owned_elsewhere "$PROJECT_CLAIMED" || return 0
  fail "Another Omnesis install already runs on this Docker daemon as the compose project $PROJECT_CLAIMED, from $PROJECT_OWNERS — another account's, or one a sudo run made. This host runs one Omnesis Docker install. Use that one (run omnesis as the account that installed it), or remove its containers first with: docker compose -p $PROJECT_CLAIMED down (its config directory and data stay)."
}

# Whether containers of compose project $1 on this daemon come from another
# config directory's compose file.
docker_project_owned_elsewhere() {
  PROJECT_OWNERS="$(docker ps -a --filter "label=com.docker.compose.project=$1" \
    --format '{{.Label "com.docker.compose.project.config_files"}}' 2>/dev/null | sort -u)"
  [ -n "$PROJECT_OWNERS" ] && [ "$PROJECT_OWNERS" != "$CONFIG_DIR/docker-compose.yml" ]
}

docker_compose_gateway_service() {
  printf '  gateway:\n'
  DOCKER_GATEWAY_IMAGE=omnesis-gateway
  DOCKER_GATEWAY_TARGET=gateway-runtime
  if [ "$DOCKER_COMBINED" = 1 ]; then DOCKER_GATEWAY_IMAGE=omnesis-combined; DOCKER_GATEWAY_TARGET=combined-runtime; fi
  printf '    image: "%s/%s:${OMNESIS_IMAGE_TAG}"\n' "$IMAGE_REPO" "$DOCKER_GATEWAY_IMAGE"
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    printf '    build:\n      context: %s\n      target: %s\n' "$DOCKER_BUILD_CONTEXT" "$DOCKER_GATEWAY_TARGET"
  fi
  # The certificate the gateway mints for itself carries `DNS:gateway`, so the
  # collector verifies the name it dials instead of waving the check through.
  printf '    hostname: gateway\n'
  if [ -n "$TLS_ALIAS_NAMES" ] && [ "$DOCKER_NETWORK" != host ]; then
    # A supplied certificate covers the operator's names instead; the gateway
    # answers to every one of them on the compose network, so the collector
    # dials one and verifies it against the certificate as any client would.
    printf '    networks:\n      default:\n        aliases:\n'
    for TLS_ALIAS in $TLS_ALIAS_NAMES; do
      printf '          - %s\n' "$TLS_ALIAS"
    done
  fi
  # The combined image starts under its own tini, which reaps the daemons'
  # orphaned children; Docker's init in front of it would leave tini as a child
  # that warns, on every start and every one-shot command, that it is not PID 1.
  [ "$DOCKER_COMBINED" = 1 ] || printf '    init: true\n'
  printf '    cap_drop: [ALL]\n    security_opt: ["no-new-privileges:true"]\n'
  printf '    user: "%s:%s"\n' "$DOCKER_DAEMON_UID" "$DOCKER_DAEMON_GID"
  docker_compose_writable_home
  if [ "$DOCKER_NETWORK" = host ]; then
    printf '    network_mode: host\n'
  else
    printf '    ports:\n      - "%s:7600"\n' "$GATEWAY_PORT"
    [ "$DOCKER_COMBINED" = 0 ] || docker_compose_oauth_ports
  fi
  printf '    volumes:\n'
  printf '      # Mounted at the same absolute path it has on this host, so every path\n'
  printf '      # this install records means the same thing on both sides of the\n'
  printf '      # container boundary.\n'
  printf '      - %s:%s\n' "$CONFIG_DIR" "$CONFIG_DIR"
  # The combined container runs the collector, so it reads the shared folders.
  [ "$DOCKER_COMBINED" = 0 ] || docker_compose_shared_folders
  printf '    environment:\n'
  printf '      - OMNESIS_CONFIG_DIR=%s\n' "$CONFIG_DIR"
  printf '      - OMNESIS_RUNTIME_MODE=${OMNESIS_RUNTIME_MODE:-production}\n'
  printf '      - OMNESIS_TELEMETRY=${OMNESIS_TELEMETRY:-on}\n'
  printf '      - OMNESIS_LOG_LEVEL=%s\n' "$LOG_LEVEL"
  docker_compose_host_home
  [ "$DOCKER_NETWORK" != host ] || printf '      - OMNESIS_OAUTH_CALLBACK_HOST=127.0.0.1\n'
  [ "$DOCKER_NETWORK" != host ] || printf '      - OMNESIS_GATEWAY_PORT=%s\n' "$GATEWAY_PORT"
  if [ "$DOCKER_COMBINED" = 1 ]; then
    printf '      - OMNESIS_GATEWAY_URL=%s\n' "$(docker_collector_gateway_url local)"
  fi
  # The container answers to `gateway`, the name its certificate carries. The
  # collector of this machine reports the host's name instead: the combined
  # container's collector is told it here, for its device, and a separate
  # collector container answers to it. Either way the CLI that runs in this
  # container reads the same name, so it recognises that collector as being on
  # this machine and its config directory as this one.
  if [ "$DOCKER_COMBINED" = 1 ] || { [ "$DOCKER_GATEWAY_ONLY" = 0 ] && [ "$DOCKER_NETWORK" != host ]; }; then
    DOCKER_COLLECTOR_HOSTNAME="$(docker_collector_hostname)"
    [ -z "$DOCKER_COLLECTOR_HOSTNAME" ] || printf '      - OMNESIS_COLLECTOR_HOSTNAME=%s\n' "$DOCKER_COLLECTOR_HOSTNAME"
  fi
  if [ -n "$DOCKER_EXTRA_NAMES" ]; then
    # The host's own names, which the container cannot see, for the
    # certificate the gateway mints for itself: another machine dials those.
    printf '      - OMNESIS_TLS_EXTRA_NAMES=%s\n' "$DOCKER_EXTRA_NAMES"
  fi
  # The CLI that runs in this container dials the gateway by its own name.
  docker_compose_ca_env
  # A first boot builds indexes, so the start period is generous: a check that
  # fails inside it does not count against the retries.
  printf '    healthcheck:\n'
  DOCKER_HEALTH_PORT=7600
  [ "$DOCKER_NETWORK" != host ] || DOCKER_HEALTH_PORT="$GATEWAY_PORT"
  printf '      test: ["CMD", "curl", "-sfk", "https://localhost:%s/health"]\n' "$DOCKER_HEALTH_PORT"
  printf '      interval: 5s\n      timeout: 3s\n      retries: 5\n      start_period: 120s\n'
  # The gateway drains and closes its stores on SIGTERM within its own budget;
  # Docker's default 10 s grace would SIGKILL it mid-close. A combined image
  # drains its collector first, so both sequential budgets must fit.
  if [ "$DOCKER_COMBINED" = 1 ]; then
    printf '    stop_grace_period: 120s\n'
  else
    printf '    stop_grace_period: 90s\n'
  fi
  printf '    restart: unless-stopped\n'
}

# The host folders shared with the collector (`omnesis folders share`, a
# launcher command), mounted read-only at the same absolute path. The list
# lives in the config directory, so every rewrite of this file keeps them.
# The launcher rewrites the block between the markers itself.
docker_compose_shared_folders() {
  printf '      # Host folders shared with the collector, read-only at the same path\n'
  printf '      # (omnesis folders share). Re-running the installer keeps them.\n'
  printf '      # shared-folders:begin\n'
  if [ -f "$CONFIG_DIR/shared-folders" ]; then
    while IFS= read -r SHARED_FOLDER; do
      case "$SHARED_FOLDER" in
        /*) ;;
        *) continue ;;
      esac
      case "$SHARED_FOLDER" in *:*|*"'"*) continue ;; esac
      printf "      - '%s:%s:ro'\n" "$SHARED_FOLDER" "$SHARED_FOLDER"
    done < "$CONFIG_DIR/shared-folders"
  fi
  printf '      # shared-folders:end\n'
}

# Dependencies such as smart-whisper create caches under HOME on import. The
# host uid need not own the image's home; keep these disposable caches private
# to each daemon while models and credentials stay in the config mount.
docker_compose_writable_home() {
  printf '    tmpfs:\n'
  printf '      - /home/omnesis:uid=%s,gid=%s,mode=0700,size=16m\n' "$DOCKER_DAEMON_UID" "$DOCKER_DAEMON_GID"
}

# The home of this account on this host, for the CLI and the collector in the
# containers: a path the operator types with `~` means this home, not the
# container's. Left out for a home the compose file cannot carry plainly.
docker_compose_host_home() {
  case "$HOME" in
    /*) ;;
    *) return 0 ;;
  esac
  case "$HOME" in *[!A-Za-z0-9/:._@+-]*) return 0 ;; esac
  printf '      - OMNESIS_HOST_HOME=%s\n' "$HOME"
}

docker_compose_oauth_ports() {
  for OAUTH_PORT in 3000 3001 3002 3003; do
    if [ "$OAUTH_HOST_PORTS" = ephemeral ]; then
      printf '      - "127.0.0.1:0:%s"\n' "$OAUTH_PORT"
    else
      printf '      - "127.0.0.1:%s:%s"\n' "$OAUTH_PORT" "$OAUTH_PORT"
    fi
  done
}

# The name the collector container answers to: this host's short name, cut to
# a DNS label. It names the collector's device on the gateway — the name a
# redeemed code falls back to, or `<name>-collector` when the collector pairs
# itself. Without one, Docker names each container after its random id, so the
# device got a meaningless name and a re-pair from a new container a new one.
docker_collector_hostname() { host_name_stem; }

# This machine's name as a device name is built from: the short hostname,
# lowercased, with anything but letters, digits and hyphens made a hyphen, at
# most 63 characters (hostNameStem in @omnesis/core is the same rule).
host_name_stem() {
  COLLECTOR_HOST="$(hostname -s 2>/dev/null || hostname 2>/dev/null || true)"
  printf '%s' "$COLLECTOR_HOST" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9-' '-' \
    | sed 's/^-*//; s/-*$//' | cut -c1-63 | sed 's/-*$//'
}

docker_compose_collector_service() {
  printf '  collector:\n'
  printf '    image: "%s/omnesis-collector:${OMNESIS_IMAGE_TAG}"\n' "$IMAGE_REPO"
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    printf '    build:\n      context: %s\n      target: collector-runtime\n' "$DOCKER_BUILD_CONTEXT"
  fi
  # Under host networking the container already answers to this host's own
  # name, so there is nothing to set.
  if [ "$DOCKER_NETWORK" != host ]; then
    DOCKER_COLLECTOR_HOSTNAME="$(docker_collector_hostname)"
    [ -z "$DOCKER_COLLECTOR_HOSTNAME" ] || printf '    hostname: %s\n' "$DOCKER_COLLECTOR_HOSTNAME"
  fi
  printf '    init: true\n    cap_drop: [ALL]\n    security_opt: ["no-new-privileges:true"]\n'
  printf '    user: "%s:%s"\n' "$DOCKER_DAEMON_UID" "$DOCKER_DAEMON_GID"
  docker_compose_writable_home
  if [ "$DOCKER_NETWORK" = host ]; then
    printf '    network_mode: host\n'
  else
    printf '    ports:\n'
    docker_compose_oauth_ports
  fi
  printf '    volumes:\n'
  printf '      # The whole config directory, even when this collector keeps its own\n'
  printf '      # subdirectory: the passphrase that unseals its secrets lives beside\n'
  printf '      # it, and a bind mount cannot reach outside itself.\n'
  printf '      - %s:%s\n' "$CONFIG_DIR" "$CONFIG_DIR"
  docker_compose_shared_folders
  printf '    environment:\n'
  printf '      - OMNESIS_CONFIG_DIR=%s\n' "$(docker_collector_config_dir)"
  printf '      - OMNESIS_GATEWAY_URL=%s\n' "$(docker_collector_gateway_url)"
  printf '      - OMNESIS_LOG_LEVEL=%s\n' "$LOG_LEVEL"
  docker_compose_host_home
  [ "$DOCKER_NETWORK" != host ] || printf '      - OMNESIS_OAUTH_CALLBACK_HOST=127.0.0.1\n'
  docker_compose_ca_env
  if [ -n "$PAIR_FINGERPRINT" ]; then
    printf '      - OMNESIS_TRUST_FINGERPRINT=%s\n' "$PAIR_FINGERPRINT"
  fi
  if [ "$COLLECTOR" = 0 ]; then
    printf '    depends_on:\n      gateway:\n        condition: service_healthy\n'
  fi
  printf '    restart: unless-stopped\n'
}

docker_compose_updater_service() {
  printf '  updater:\n'
  printf '    # Never started by `up`: `omnesis update` runs it as a one-shot container,\n'
  printf '    # and it is the only place this host Docker socket is ever mounted. A\n'
  printf '    # container can neither pull the image it is running from nor restart\n'
  printf '    # itself, and the long-running daemons must not hold a client for the\n'
  printf '    # daemon that supervises them.\n'
  printf '    profiles: ["update"]\n'
  printf '    image: "%s/omnesis-updater:${OMNESIS_IMAGE_TAG}"\n' "$IMAGE_REPO"
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    printf '    build:\n      context: %s\n      target: updater\n' "$DOCKER_BUILD_CONTEXT"
  fi
  [ "$DOCKER_NETWORK" != host ] || printf '    network_mode: host\n'
  printf '    user: "%s:%s"\n' "$HOST_UID" "$HOST_GID"
  if [ -n "$DOCKER_SOCKET_GID" ]; then
    printf '    group_add:\n      - "%s"\n' "$DOCKER_SOCKET_GID"
  fi
  printf '    volumes:\n'
  printf '      - %s:/var/run/docker.sock\n' "$DOCKER_SOCKET_MOUNT"
  printf '      - %s:%s\n' "$CONFIG_DIR" "$CONFIG_DIR"
  printf '    environment:\n'
  printf '      - OMNESIS_CONFIG_DIR=%s\n' "$CONFIG_DIR"
  printf '      - OMNESIS_GATEWAY_URL=%s\n' "$(docker_collector_gateway_url)"
  # The launcher on this host, which an update brings up to the release it
  # installs. Only its path: the updater reaches it through a container of
  # its own that mounts that one directory.
  printf '      - OMNESIS_DOCKER_LAUNCHER=%s\n' "$HOME/.local/bin/omnesis"
  docker_compose_ca_env
}

# ── the certificate the gateway mints for itself ────────────────────────────

# This host's names, one per line: its short hostname, `<short>.local`, then
# the addresses another machine can reach it at. Inside the container the
# gateway sees only its own name and bridge address, so these are handed to it.
# No Node here: a Docker host needs none.
docker_host_names() {
  DOCKER_SHORT_HOST="$(hostname -s 2>/dev/null || hostname 2>/dev/null || true)"
  DOCKER_SHORT_HOST="$(printf '%s' "${DOCKER_SHORT_HOST%%.*}" | tr 'A-Z' 'a-z')"
  case "$DOCKER_SHORT_HOST" in
    ''|localhost|-*|*-|*[!a-z0-9-]*) ;;
    *)
      if [ "${#DOCKER_SHORT_HOST}" -le 63 ]; then
        printf '%s\n%s.local\n' "$DOCKER_SHORT_HOST" "$DOCKER_SHORT_HOST"
      fi ;;
  esac
  docker_host_addresses
}

# The IPv4 and global IPv6 addresses on this host's own interfaces: never a
# loopback, link-local, temporary or container-bridge address.
docker_host_addresses() {
  if [ "$PLATFORM" = linux ] && command -v ip >/dev/null 2>&1; then
    ip -o addr show scope global 2>/dev/null | awk '
      $2 ~ /^(docker|br-|veth|virbr)/ { next }
      /temporary|deprecated|tentative/ { next }
      $3 == "inet" || $3 == "inet6" { sub(/\/.*/, "", $4); print $4 }'
  else
    ifconfig 2>/dev/null | awk '
      /^[^ \t]/ { iface = $1; sub(/:$/, "", iface) }
      iface ~ /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|bridge)/ { next }
      /temporary|deprecated|tentative/ { next }
      $1 == "inet" || $1 == "inet6" { a = $2; sub(/^addr:/, "", a); sub(/\/.*/, "", a); print a }'
  fi | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$|^[0-9A-Fa-f:]+$' \
     | grep -Ev '^(127\.|169\.254\.|0\.0\.0\.0$|::1?$|[Ff][Ee]80:)' \
     | awk '!seen[$0]++' || true
}

# For a gateway on its own certificate: the names it is to cover
# (DOCKER_EXTRA_NAMES, comma-separated), and the one the join line prints
# (DOCKER_JOIN_HOST) — `<short>.local` where mDNS names resolve, as the native
# installer decides, else the first IPv4 address. A Linux host that resolves
# `.local` names runs the mDNS stack that advertises its own.
docker_self_signed_names() {
  [ "$COLLECTOR" = 0 ] && [ -z "$TLS_CERT_PATH" ] || return 0
  DOCKER_HOST_NAME_LIST="$(docker_host_names)"
  DOCKER_EXTRA_NAMES="$(printf '%s\n' "$DOCKER_HOST_NAME_LIST" | sed '/^$/d' | tr '\n' ',' | sed 's/,$//')"
  DOCKER_LOCAL_NAME="$(printf '%s\n' "$DOCKER_HOST_NAME_LIST" | grep '\.local$' | head -n 1 || true)"
  DOCKER_FIRST_IPV4="$(printf '%s\n' "$DOCKER_HOST_NAME_LIST" | grep -E '^[0-9.]+$' | head -n 1 || true)"
  if [ -n "$DOCKER_LOCAL_NAME" ] && { [ -z "$DOCKER_FIRST_IPV4" ] || host_resolves_here "$DOCKER_LOCAL_NAME"; }; then
    DOCKER_JOIN_HOST="$DOCKER_LOCAL_NAME"
  else
    DOCKER_JOIN_HOST="$DOCKER_FIRST_IPV4"
  fi
  [ -n "$DOCKER_EXTRA_NAMES" ] && info "The gateway's own certificate will cover this host as: $DOCKER_EXTRA_NAMES"
  return 0
}

# The SHA-256 of a certificate, as bare hex: openssl where there is one,
# otherwise Node.
docker_cert_fingerprint() {
  [ -f "$1" ] || return 1
  if command -v openssl >/dev/null 2>&1 && openssl version >/dev/null 2>&1; then
    openssl x509 -in "$1" -noout -fingerprint -sha256 2>/dev/null | sed 's/^.*=//; s/://g' | tr 'A-F' 'a-f'
    return 0
  fi
  cert_fingerprint "$1"
}

# Whether the certificate at $1 covers the DNS name or IPv4 address $2. When
# neither openssl nor Node can read it, nothing is claimed about it.
docker_cert_covers() {
  if command -v openssl >/dev/null 2>&1 && openssl version >/dev/null 2>&1; then
    openssl x509 -in "$1" -noout -text 2>/dev/null \
      | sed -n '/Subject Alternative Name/{n;p;}' | tr ',' '\n' \
      | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | tr 'A-Z' 'a-z' \
      | grep -Fqx -e "dns:$2" -e "ip address:$2"
    return
  fi
  command -v node >/dev/null 2>&1 || return 0
  certificate_gateway_urls "$1" | grep -Fqx "https://$2:$GATEWAY_PORT"
}

# The line another machine's collector joins by, for a gateway on its own
# certificate: a name that certificate covers, and the fingerprint to pin.
print_docker_self_signed_join() {
  DOCKER_CERT="$CONFIG_DIR/tls/cert.pem"
  DOCKER_JOIN_URL="https://${DOCKER_JOIN_HOST:-<this-host>}:$GATEWAY_PORT"
  DOCKER_FP=""
  if [ "$GATEWAY_HEALTHY" = 1 ]; then
    DOCKER_FP="$(docker_cert_fingerprint "$DOCKER_CERT" || true)"
  fi
  if [ -n "$DOCKER_FP" ]; then
    echo "        --gateway-url $DOCKER_JOIN_URL \\"
    echo "        --trust-fingerprint sha256:$DOCKER_FP"
  else
    echo "        --gateway-url $DOCKER_JOIN_URL"
  fi
  [ -n "$DOCKER_FP" ] && [ -n "$DOCKER_JOIN_HOST" ] || return 0
  docker_cert_covers "$DOCKER_CERT" "$DOCKER_JOIN_HOST" && return 0
  # A certificate minted before the gateway was told this host's names is
  # kept: phones and collectors paired with it pin its fingerprint.
  echo ""
  echo "    The gateway's certificate ($DOCKER_CERT) does not cover $DOCKER_JOIN_HOST,"
  echo "    so that line fails its name check. It was minted without this host's current"
  echo "    names, and is kept because the phones and collectors paired with it pin it."
  echo "    To mint one that covers them: omnesis tls renew --force — then re-pair every"
  echo "    phone and collector already paired with this gateway."
}

# ── a Tailscale certificate issued on this host ─────────────────────────────
#
# The containers cannot reach the host's tailscaled (and on a Mac, Tailscale is
# an app the Linux VM behind Docker never sees), so the host issues the
# certificate: into the config directory's tls/, which the containers mount at
# the same path, exactly as if it had been handed over with --tls-cert and
# --tls-key. A job on this host renews it, and the gateway activates what it
# finds on disk within the hour, or at once on `omnesis tls reload`.

docker_tailscale_tier_cert() { printf '%s' "$CONFIG_DIR/tls/tailscale.crt"; }
docker_tailscale_tier_key() { printf '%s' "$CONFIG_DIR/tls/tailscale.key"; }

# Decide, and when it is wanted issue, a Tailscale certificate for a Docker
# gateway. Leaves TLS_CERT_PATH/TLS_KEY_PATH naming it when issued; leaves an
# earlier run's record for docker_tls_adopt to keep otherwise.
docker_tls_tailscale() {
  [ "$COLLECTOR" = 0 ] || return 0
  TS_TIER_CERT="$(docker_tailscale_tier_cert)"
  TS_TIER_KEY="$(docker_tailscale_tier_key)"
  TS_RECORDED=0
  if [ "$TLS_FILES_FLAG" = 1 ]; then
    [ "$TLS_CERT_PATH|$TLS_KEY_PATH" = "$TS_TIER_CERT|$TS_TIER_KEY" ] || {
      # An operator's own certificate: nothing on this host renews it.
      docker_tls_renewal_remove
      return 0
    }
    TS_RECORDED=1
  else
    TS_RECORDED_CERT="$(dotenv_value OMNESIS_TLS_CERT)" || TS_RECORDED_CERT=""
    TS_RECORDED_KEY="$(dotenv_value OMNESIS_TLS_KEY)" || TS_RECORDED_KEY=""
    if [ -n "$TS_RECORDED_CERT$TS_RECORDED_KEY" ]; then
      [ "$TS_RECORDED_CERT|$TS_RECORDED_KEY" = "$TS_TIER_CERT|$TS_TIER_KEY" ] || {
        docker_tls_renewal_remove
        return 0
      }
      TS_RECORDED=1
    fi
  fi
  if [ "$NO_TLS_FLAG" = 1 ]; then
    [ "$TS_RECORDED" = 1 ] || TLS_TRUST_REASON=skipped
    return 0
  fi
  if ! find_tailscale_cli; then
    if [ "$TS_RECORDED" = 1 ]; then
      info "Tailscale is unavailable on this host — keeping the existing Tailscale certificate."
    else
      TLS_TRUST_REASON=absent
      info "No Tailscale on this host — the gateway container will serve its self-signed certificate."
    fi
    return 0
  fi
  TS_NAME="$(tailscale_status_field "$TS_STATUS_JSON" name)"
  TS_CERTS="$(tailscale_status_field "$TS_STATUS_JSON" certs)"
  if [ -z "$TS_NAME" ]; then
    if [ "$TS_RECORDED" = 1 ]; then
      info "Tailscale reported no MagicDNS name — keeping the existing Tailscale certificate."
    else
      TLS_TRUST_REASON=nomagicdns
      warn "Tailscale reported no MagicDNS name — the gateway container will serve its self-signed certificate."
    fi
    print_tailscale_magicdns_fix
    return 0
  fi
  if [ "$TS_CERTS" = off ] && [ "$TS_RECORDED" = 0 ]; then
    TLS_TRUST_REASON=disabled
    print_tailscale_certs_disabled "$TS_NAME"
    return 0
  fi
  if [ "$TS_RECORDED" = 0 ] && ! ask_tailscale_certificate "$TS_NAME"; then
    TLS_TRUST_REASON=declined
    info "Skipped — the gateway container will serve its self-signed certificate."
    return 0
  fi
  info "Tailscale detected on this host — minting a real certificate for $TS_NAME..."
  if ! docker_tailscale_mint "$TS_NAME"; then
    if [ "$TS_RECORDED" = 1 ]; then
      warn "tailscale cert renewal failed: $(tailscale_cert_reason). Keeping the existing Tailscale certificate."
    else
      TLS_TRUST_REASON=failed
      warn "tailscale cert failed: $(tailscale_cert_reason). The gateway container will serve its self-signed certificate."
    fi
    print_tailscale_cert_fix
    return 0
  fi
  if [ "$TLS_FILES_FLAG" = 0 ]; then
    # docker_tls_adopt then leaves these as they are; a CA an earlier run
    # recorded vouched for another certificate, not this publicly chained one.
    TLS_FILES_FLAG=1
    TLS_CA_PATH=""
  fi
  TLS_CERT_PATH="$TS_TIER_CERT"
  TLS_KEY_PATH="$TS_TIER_KEY"
  TS_RENEW_WANTED=1
  info "Certificate issued into $CONFIG_DIR/tls/ — the gateway container serves it."
}

# A staging directory for a freshly issued pair, outside the directory the
# containers can write: beside the config directory when its parent takes
# one, else the temporary directory.
docker_tailscale_stage() {
  TS_STAGE="$(mktemp -d "${CONFIG_DIR%/*}/.omnesis-tls.XXXXXX" 2>/dev/null)" || \
    TS_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/omnesis-tls.XXXXXX")" || return 1
}

# Issue the pair for $1 and move it into tls/ by rename, so the gateway never
# reads half of one and a link the container planted there is replaced, never
# followed.
docker_tailscale_mint() {
  [ -d "$CONFIG_DIR/tls" ] && [ ! -L "$CONFIG_DIR/tls" ] || {
    TS_CERT_ERROR="$CONFIG_DIR/tls is not a plain directory"
    return 1
  }
  docker_tailscale_stage || { TS_CERT_ERROR="no staging directory could be created"; return 1; }
  if ! mint_tailscale_cert "$TS_STAGE/tailscale.crt" "$TS_STAGE/tailscale.key" "$1"; then
    rm -rf "$TS_STAGE"
    return 1
  fi
  # Owner-only, like the gateway's own renewals; docker_own_path hands the
  # pair to the containers' account when that is not this one.
  chmod 600 "$TS_STAGE/tailscale.key" "$TS_STAGE/tailscale.crt" 2>/dev/null || true
  chmod 700 "$CONFIG_DIR/tls" 2>/dev/null || true
  if ! mv -f "$TS_STAGE/tailscale.key" "$(docker_tailscale_tier_key)" ||
     ! mv -f "$TS_STAGE/tailscale.crt" "$(docker_tailscale_tier_cert)"; then
    rm -rf "$TS_STAGE"
    TS_CERT_ERROR="the issued certificate could not be moved into $CONFIG_DIR/tls"
    return 1
  fi
  rm -rf "$TS_STAGE"
}

# Where the renewal job lives. Nothing of it is inside the config directory:
# the containers can write there, and a host job must not run, or log to,
# anything a container could have replaced.
docker_tls_renewal_paths() {
  COMPOSE_PROJECT="${COMPOSE_PROJECT:-$(docker_project_name)}"
  TS_RENEW_SUFFIX="${COMPOSE_PROJECT#omnesis}"
  TS_RENEW_SCRIPT="$HOME/.local/share/omnesis/$COMPOSE_PROJECT-tls-renew.sh"
  TS_RENEW_LABEL="dev.omnesis.tls-renew${TS_RENEW_SUFFIX:+.${TS_RENEW_SUFFIX#-}}"
  TS_RENEW_UNIT="omnesis-tls-renew$TS_RENEW_SUFFIX"
}

# Remove the renewal job an earlier run installed for this config directory.
docker_tls_renewal_remove() {
  docker_tls_renewal_paths
  [ -f "$TS_RENEW_SCRIPT" ] || return 0
  sh "$TS_RENEW_SCRIPT" --remove >/dev/null 2>&1 || true
  rm -f "$TS_RENEW_SCRIPT"
  info "Removed the Tailscale renewal job of an earlier install."
}

# Which scheduler this host offers the job: launchd on a Mac, a systemd timer
# on Linux — the system manager for root, the user manager otherwise.
docker_tls_renewal_kind() {
  if [ "$PLATFORM" = darwin ]; then
    printf 'launchd'
  elif [ "$HOST_UID" = 0 ]; then
    if command -v systemctl >/dev/null 2>&1 && [ -d "${OMNESIS_TEST_HOST_ROOT:-}/run/systemd/system" ]; then
      printf 'systemd-system'
    else
      printf 'none'
    fi
  elif command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    printf 'systemd-user'
  else
    printf 'none'
  fi
}

# Write the renewal script and register it with this host's scheduler. It runs
# daily; `tailscale cert` hands back the certificate it already holds until
# that nears its end, so most runs change nothing.
docker_tls_renewal_install() {
  [ "$TS_RENEW_WANTED" = 1 ] || return 0
  docker_tls_renewal_paths
  TS_RENEW_KIND="$(docker_tls_renewal_kind)"
  case "$TS_RENEW_SCRIPT$HOME" in
    *[\"%\\]*) TS_RENEW_KIND=none ;;
  esac
  TS_RENEW_OWNER=""
  if [ "$HOST_UID" = 0 ] && [ "$DOCKER_DAEMON_UID" != 0 ]; then
    TS_RENEW_OWNER="$DOCKER_DAEMON_UID:$DOCKER_DAEMON_GID"
  fi
  TS_RENEW_LOG_DIR="$HOME/Library/Logs/Omnesis"
  case "$TS_RENEW_KIND" in
    launchd) TS_RENEW_FILES="$HOME/Library/LaunchAgents/$TS_RENEW_LABEL.plist" ;;
    systemd-user)
      TS_RENEW_UNIT_DIR="$HOME/.config/systemd/user"
      TS_RENEW_FILES="$TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.service $TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.timer" ;;
    systemd-system)
      TS_RENEW_UNIT_DIR="${OMNESIS_TEST_HOST_ROOT:-}/etc/systemd/system"
      TS_RENEW_FILES="$TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.service $TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.timer" ;;
    *) TS_RENEW_FILES="" ;;
  esac
  mkdir -p "${TS_RENEW_SCRIPT%/*}" || { warn "Could not create ${TS_RENEW_SCRIPT%/*} for the Tailscale renewal job."; TS_RENEW_KIND=none; return 0; }
  docker_tls_renewal_script > "$TS_RENEW_SCRIPT.$$" && chmod 700 "$TS_RENEW_SCRIPT.$$" && \
    mv -f "$TS_RENEW_SCRIPT.$$" "$TS_RENEW_SCRIPT" || {
      rm -f "$TS_RENEW_SCRIPT.$$"
      warn "Could not write $TS_RENEW_SCRIPT; renew the certificate yourself before it expires (see https://omnesis.dev/docs/install#docker-tls)."
      TS_RENEW_KIND=none
      return 0
    }
  case "$TS_RENEW_KIND" in
    launchd)
      mkdir -p "$HOME/Library/LaunchAgents" "$TS_RENEW_LOG_DIR"
      docker_tls_renewal_plist > "$HOME/Library/LaunchAgents/$TS_RENEW_LABEL.plist"
      launchctl bootout "gui/$HOST_UID/$TS_RENEW_LABEL" >/dev/null 2>&1 || true
      if launchctl bootstrap "gui/$HOST_UID" "$HOME/Library/LaunchAgents/$TS_RENEW_LABEL.plist" >/dev/null 2>&1; then
        info "Registered the launchd agent $TS_RENEW_LABEL, which renews the certificate daily."
      else
        warn "Could not load the launchd agent $TS_RENEW_LABEL; it loads at your next login. To load it now: launchctl bootstrap gui/$HOST_UID ~/Library/LaunchAgents/$TS_RENEW_LABEL.plist"
      fi ;;
    systemd-user|systemd-system)
      mkdir -p "$TS_RENEW_UNIT_DIR"
      docker_tls_renewal_service > "$TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.service"
      docker_tls_renewal_timer > "$TS_RENEW_UNIT_DIR/$TS_RENEW_UNIT.timer"
      if [ "$TS_RENEW_KIND" = systemd-user ]; then set -- --user; else set --; fi
      if systemctl "$@" daemon-reload >/dev/null 2>&1 &&
         systemctl "$@" enable --now "$TS_RENEW_UNIT.timer" >/dev/null 2>&1; then
        info "Enabled the systemd timer $TS_RENEW_UNIT.timer, which renews the certificate daily."
      else
        warn "Could not enable the systemd timer $TS_RENEW_UNIT.timer. Enable it with: systemctl $* enable --now $TS_RENEW_UNIT.timer"
      fi
      # A user timer runs only while this account has a session unless it
      # lingers; the certificate lasts 90 days, so a missed day is caught up.
      if [ "$TS_RENEW_KIND" = systemd-user ]; then
        loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || true
      fi ;;
    *)
      warn "This host has no scheduler the installer can register a job with (launchd or systemd). Renew the certificate before it expires by running, daily or at least monthly: $TS_RENEW_SCRIPT" ;;
  esac
}

# The renewal script. Everything it acts on is fixed here, at install time.
docker_tls_renewal_script() {
  printf '#!/bin/sh\n'
  printf '# Renews the Tailscale certificate of the Omnesis Docker install in %s.\n' "$CONFIG_DIR"
  printf '# Written by install.sh --docker; `omnesis uninstall` removes it and its job.\n'
  printf '# --remove unregisters the job and deletes this script.\n'
  printf 'set -eu\n'
  printf 'CONFIG_DIR=%s\n' "$(shell_single_quote "$CONFIG_DIR")"
  printf 'TS_NAME=%s\n' "$(shell_single_quote "$TS_NAME")"
  printf 'TAILSCALE_CLI=%s\n' "$(shell_single_quote "$TAILSCALE_CLI")"
  printf 'TAILSCALE_CLI_BUNDLED=%s\n' "$(shell_single_quote "${TAILSCALE_CLI_BUNDLED:-0}")"
  printf 'OWNER=%s\n' "$(shell_single_quote "$TS_RENEW_OWNER")"
  printf 'OMNESIS_BIN=%s\n' "$(shell_single_quote "$HOME/.local/bin/omnesis")"
  printf 'JOB_KIND=%s\n' "$(shell_single_quote "$TS_RENEW_KIND")"
  printf 'JOB_LABEL=%s\n' "$(shell_single_quote "$TS_RENEW_LABEL")"
  printf 'JOB_UNIT=%s\n' "$(shell_single_quote "$TS_RENEW_UNIT")"
  printf 'JOB_FILES=%s\n' "$(shell_single_quote "$TS_RENEW_FILES")"
  printf 'JOB_LOG=%s\n' "$(shell_single_quote "$([ "$TS_RENEW_KIND" = launchd ] && printf '%s' "$TS_RENEW_LOG_DIR/$TS_RENEW_LABEL.log")")"
  cat <<'RENEW_EOF'
# A scheduler's PATH is minimal; docker, for the reload, may live in one of these.
PATH="${PATH:-/usr/bin:/bin}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH

if [ "${1:-}" = --remove ]; then
  case "$JOB_KIND" in
    launchd) launchctl bootout "gui/$(id -u)/$JOB_LABEL" >/dev/null 2>&1 || true ;;
    systemd-user) systemctl --user disable --now "$JOB_UNIT.timer" >/dev/null 2>&1 || true ;;
    systemd-system) systemctl disable --now "$JOB_UNIT.timer" >/dev/null 2>&1 || true ;;
  esac
  for FILE in $JOB_FILES; do rm -f "$FILE"; done
  # Its launchd log; the directory goes once nothing else logs there.
  if [ -n "${JOB_LOG:-}" ]; then rm -f "$JOB_LOG"; rmdir "${JOB_LOG%/*}" 2>/dev/null || true; fi
  case "$JOB_KIND" in
    systemd-user) systemctl --user daemon-reload >/dev/null 2>&1 || true ;;
    systemd-system) systemctl daemon-reload >/dev/null 2>&1 || true ;;
  esac
  rm -f "$0"
  rmdir "${0%/*}" 2>/dev/null || true
  exit 0
fi

TLS_DIR="$CONFIG_DIR/tls"
# The containers can write the config directory. A link planted where the pair
# goes is replaced by the rename below, never followed; a linked tls/ is refused.
if [ ! -d "$TLS_DIR" ] || [ -L "$TLS_DIR" ]; then
  echo "omnesis tls renew: $TLS_DIR is not a plain directory; nothing was renewed." >&2
  exit 1
fi
STAGE="$(mktemp -d "${CONFIG_DIR%/*}/.omnesis-tls.XXXXXX" 2>/dev/null)" || \
  STAGE="$(mktemp -d "${TMPDIR:-/tmp}/omnesis-tls.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
if [ "$TAILSCALE_CLI_BUNDLED" = 1 ]; then
  TAILSCALE_BE_CLI=1 "$TAILSCALE_CLI" cert --cert-file "$STAGE/tailscale.crt" --key-file "$STAGE/tailscale.key" "$TS_NAME"
else
  "$TAILSCALE_CLI" cert --cert-file "$STAGE/tailscale.crt" --key-file "$STAGE/tailscale.key" "$TS_NAME"
fi
if cmp -s "$STAGE/tailscale.crt" "$TLS_DIR/tailscale.crt" && cmp -s "$STAGE/tailscale.key" "$TLS_DIR/tailscale.key"; then
  echo "The Tailscale certificate for $TS_NAME is current; nothing to renew."
  exit 0
fi
chmod 600 "$STAGE/tailscale.key" "$STAGE/tailscale.crt"
chmod 700 "$TLS_DIR" 2>/dev/null || true
[ -z "$OWNER" ] || chown "$OWNER" "$STAGE/tailscale.key" "$STAGE/tailscale.crt"
mv -f "$STAGE/tailscale.key" "$TLS_DIR/tailscale.key"
mv -f "$STAGE/tailscale.crt" "$TLS_DIR/tailscale.crt"
echo "Renewed the Tailscale certificate for $TS_NAME."
# The gateway activates a renewed pair it finds on disk within the hour; a
# reload makes it at once.
"$OMNESIS_BIN" tls reload >/dev/null 2>&1 || echo "The gateway picks it up within the hour."
RENEW_EOF
}

xml_escape() {
  printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'
}

docker_tls_renewal_plist() {
  cat <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>$(xml_escape "$TS_RENEW_LABEL")</string>
    <key>ProgramArguments</key>
    <array>
      <string>/bin/sh</string>
      <string>$(xml_escape "$TS_RENEW_SCRIPT")</string>
    </array>
    <key>StartCalendarInterval</key>
    <dict>
      <key>Hour</key>
      <integer>3</integer>
      <key>Minute</key>
      <integer>17</integer>
    </dict>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>$(xml_escape "$TS_RENEW_LOG_DIR/$TS_RENEW_LABEL.log")</string>
    <key>StandardErrorPath</key>
    <string>$(xml_escape "$TS_RENEW_LOG_DIR/$TS_RENEW_LABEL.log")</string>
  </dict>
</plist>
PLIST_EOF
}

docker_tls_renewal_service() {
  cat <<UNIT_EOF
[Unit]
Description=Renew the Tailscale certificate of the Omnesis Docker gateway in $CONFIG_DIR
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/sh "$TS_RENEW_SCRIPT"
UNIT_EOF
}

docker_tls_renewal_timer() {
  cat <<UNIT_EOF
[Unit]
Description=Renew the Tailscale certificate of the Omnesis Docker gateway daily

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
UNIT_EOF
}

# ── a certificate the operator supplies ─────────────────────────────────────

# A re-run that names no certificate keeps the one an earlier run recorded, the
# way a native re-run keeps operator-managed material: a gateway that served a
# trusted certificate must not fall back to a self-signed one because a flag
# was left off.
docker_tls_adopt() {
  [ "$TLS_FILES_FLAG" = 0 ] || return 0
  RECORDED_CA="$(dotenv_value OMNESIS_TLS_CA)" || RECORDED_CA=""
  if [ "$COLLECTOR" = 1 ]; then
    # A host that only collects recorded the CA it verifies the gateway with.
    [ -n "$RECORDED_CA" ] || return 0
    TLS_CA_PATH="$RECORDED_CA"
    docker_validate_tls_files
    info "Keeping the CA at $TLS_CA_PATH from the earlier install."
    return 0
  fi
  RECORDED_CERT="$(dotenv_value OMNESIS_TLS_CERT)" || RECORDED_CERT=""
  RECORDED_KEY="$(dotenv_value OMNESIS_TLS_KEY)" || RECORDED_KEY=""
  if [ -z "$RECORDED_CERT" ] || [ -z "$RECORDED_KEY" ]; then
    # Nothing recorded: the gateway mints its own, and the lines only a
    # supplied certificate needs must not outlive it.
    unset_env OMNESIS_TLS_CA
    unset_env OMNESIS_GATEWAY_URL
    unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
    return 0
  fi
  if [ ! -r "$RECORDED_CERT" ] || [ ! -r "$RECORDED_KEY" ]; then
    fail "$CONFIG_DIR/.env names a certificate at $RECORDED_CERT that is no longer readable. Put it back, re-run with --tls-cert and --tls-key naming its replacement, or remove OMNESIS_TLS_CERT and OMNESIS_TLS_KEY from that file to go back to a self-signed certificate (the next run then clears the lines that went with them)."
  fi
  TLS_CERT_PATH="$RECORDED_CERT"
  TLS_KEY_PATH="$RECORDED_KEY"
  TLS_CA_PATH="$RECORDED_CA"
  # A record left by a native install on the same directory can name files
  # the containers would not see; it is held to the same rules as the flags.
  docker_validate_tls_files
  info "Keeping the certificate at $TLS_CERT_PATH from the earlier install."
}

# One line per DNS name the certificate covers, then its fingerprint. Refuses
# a pair that does not belong together and a certificate already past its
# end: the gateway would refuse to start, or serve something no client takes.
# Read with openssl on this host when there is one, and otherwise with the
# gateway image's own runtime, which is pulled for that purpose.
docker_tls_read_certificate() {
  if command -v openssl >/dev/null 2>&1 && openssl version >/dev/null 2>&1; then
    CERT_PUBKEY="$(openssl x509 -in "$TLS_CERT_PATH" -noout -pubkey 2>/dev/null)" || \
      fail "$TLS_CERT_PATH could not be read as a PEM certificate."
    # An encrypted key would make openssl ask for its passphrase on the
    # terminal; the gateway cannot use one, so an empty passphrase makes it a
    # plain refusal instead of a hidden prompt.
    KEY_PUBKEY="$(openssl pkey -in "$TLS_KEY_PATH" -passin pass: -pubout 2>/dev/null)" || \
      fail "$TLS_KEY_PATH could not be read as an unencrypted PEM private key."
    [ "$CERT_PUBKEY" = "$KEY_PUBKEY" ] || \
      fail "$TLS_KEY_PATH is not the key of $TLS_CERT_PATH: the pair does not belong together."
    openssl x509 -in "$TLS_CERT_PATH" -noout -checkend 0 >/dev/null 2>&1 || \
      fail "$TLS_CERT_PATH has already expired; renew it before handing it to the gateway container."
    # The chain, with the name check every client makes: a private CA has to
    # be named so the containers can verify it, and a certificate nobody on
    # this host trusts is not passed off as publicly chained.
    if [ -n "$TLS_CA_PATH" ]; then
      openssl verify -CAfile "$TLS_CA_PATH" -untrusted "$TLS_CERT_PATH" "$TLS_CERT_PATH" >/dev/null 2>&1 || \
        fail "$TLS_CA_PATH did not issue $TLS_CERT_PATH: the containers could not verify the gateway with it. Pass the CA that issued the certificate (for a self-signed certificate, the certificate itself)."
    elif docker_tls_is_tailscale_tier; then
      # Issued by this host's tailscaled from Let's Encrypt, whose roots the
      # containers' Node carries whatever this host's own bundle holds.
      :
    else
      openssl verify -untrusted "$TLS_CERT_PATH" "$TLS_CERT_PATH" >/dev/null 2>&1 || \
        fail "$TLS_CERT_PATH chains to no root this host trusts, so the containers could not verify it either. Pass --tls-ca naming the CA that issued it (for a self-signed certificate, the certificate itself); a publicly chained certificate, such as Tailscale's, needs no --tls-ca."
    fi
    openssl x509 -in "$TLS_CERT_PATH" -noout -text 2>/dev/null \
      | sed -n '/Subject Alternative Name/{n;p;}' | tr ',' '\n' \
      | sed -n 's/^[[:space:]]*DNS:\([^[:space:]]*\).*$/\1/p' | tr 'A-Z' 'a-z' | sed 's/^/DNS:/'
    TLS_FP_LINE="$(openssl x509 -in "$TLS_CERT_PATH" -noout -fingerprint -sha256 2>/dev/null \
      | sed 's/^.*=//; s/://g' | tr 'A-F' 'a-f')"
    [ -n "$TLS_FP_LINE" ] || fail "$TLS_CERT_PATH gave no fingerprint; it could not be read as a certificate."
    printf 'FP:%s\n' "$TLS_FP_LINE"
    return 0
  fi
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    fail "Reading $TLS_CERT_PATH needs openssl on this host when the images are built rather than pulled. Install openssl and re-run."
  fi
  # Without openssl there is no way to check a chain against this host's
  # roots; a private CA can still be named and checked directly.
  [ -n "$TLS_CA_PATH" ] || docker_tls_is_tailscale_tier || \
    fail "Reading $TLS_CERT_PATH needs openssl on this host to check what it chains to. Install openssl, or pass --tls-ca naming the CA that issued it (for a self-signed certificate, the certificate itself)."
  docker pull -q "$IMAGE_REPO/omnesis-gateway:$IMAGE_TAG" >/dev/null 2>&1 || \
    fail "Could not pull $IMAGE_REPO/omnesis-gateway:$IMAGE_TAG to read $TLS_CERT_PATH with. Install openssl on this host, or log Docker in to $IMAGE_REPO first."
  # The image's own uid cannot read a key the operator keeps owner-only; the
  # containers run as this user, and so does this read.
  docker run --rm --user "$(id -u):$(id -g)" --entrypoint node -v "$CONFIG_DIR:$CONFIG_DIR:ro" \
    "$IMAGE_REPO/omnesis-gateway:$IMAGE_TAG" -e '
      const { X509Certificate, createPrivateKey } = require("node:crypto");
      const { readFileSync } = require("node:fs");
      const [certPath, keyPath, caPath] = process.argv.slice(1);
      const refuse = (message) => { console.error(message); process.exit(2); };
      let cert;
      try { cert = new X509Certificate(readFileSync(certPath)); }
      catch { refuse(`${certPath} could not be read as a PEM certificate.`); }
      let key;
      try { key = createPrivateKey(readFileSync(keyPath)); }
      catch { refuse(`${keyPath} could not be read as an unencrypted PEM private key.`); }
      if (!cert.checkPrivateKey(key)) refuse(`${keyPath} is not the key of ${certPath}: the pair does not belong together.`);
      if (Date.parse(cert.validTo) <= Date.now()) refuse(`${certPath} has already expired; renew it before handing it to the gateway container.`);
      if (caPath) {
        let ca;
        try { ca = new X509Certificate(readFileSync(caPath)); }
        catch { refuse(`${caPath} could not be read as a PEM certificate.`); }
        if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey)) refuse(`${caPath} did not issue ${certPath}: the containers could not verify the gateway with it.`);
      }
      for (const entry of (cert.subjectAltName ?? "").split(",")) {
        const m = /^\s*DNS:(\S+)/.exec(entry);
        if (m) console.log(`DNS:${m[1].toLowerCase()}`);
      }
      console.log(`FP:${cert.fingerprint256.replace(/:/g, "").toLowerCase()}`);
    ' "$TLS_CERT_PATH" "$TLS_KEY_PATH" "$TLS_CA_PATH" || fail "The certificate at $TLS_CERT_PATH was refused (see above), or the image could not read the config directory."
}

# Whether the pair to serve is the Tailscale tier: the paths this installer
# issues a host Tailscale certificate to, which is how the gateway tells that
# tier apart too.
docker_tls_is_tailscale_tier() {
  [ -z "$TLS_CA_PATH" ] &&
    [ "$TLS_CERT_PATH|$TLS_KEY_PATH" = "$(docker_tailscale_tier_cert)|$(docker_tailscale_tier_key)" ]
}

# Read the certificate, decide the name the collector dials, and record the
# arrangement in the config directory's .env — which the gateway container
# reads at boot and again on every certificate check.
docker_tls_prepare() {
  if [ "$COLLECTOR" = 1 ]; then
    # The CA a collector-only host verifies the gateway with, kept for re-runs.
    if [ -n "$TLS_CA_PATH" ]; then set_env OMNESIS_TLS_CA "$TLS_CA_PATH"; else unset_env OMNESIS_TLS_CA; fi
    return 0
  fi
  [ -n "$TLS_CERT_PATH" ] || return 0
  TLS_READ="$(docker_tls_read_certificate)" || exit 1
  TLS_ALIAS_NAMES=""
  TLS_PRIMARY_NAME=""
  TLS_WILDCARD_SEEN=0
  # No pathname expansion: a wildcard name is a line of text, not a glob.
  set -f
  for TLS_LINE in $TLS_READ; do
    case "$TLS_LINE" in
      DNS:*)
        TLS_NAME="${TLS_LINE#DNS:}"
        case "$TLS_NAME" in
          localhost) continue ;;
          '*'*) TLS_WILDCARD_SEEN=1; continue ;;
        esac
        [ -n "$TLS_PRIMARY_NAME" ] || TLS_PRIMARY_NAME="$TLS_NAME"
        TLS_ALIAS_NAMES="$TLS_ALIAS_NAMES $TLS_NAME" ;;
      FP:*) TLS_FINGERPRINT="${TLS_LINE#FP:}" ;;
    esac
  done
  set +f
  TLS_ALIAS_NAMES="${TLS_ALIAS_NAMES# }"
  if [ -z "$TLS_PRIMARY_NAME" ]; then
    if [ "$TLS_WILDCARD_SEEN" = 1 ]; then
      fail "$TLS_CERT_PATH covers only a wildcard name, which gives the collector container nothing concrete to dial the gateway by. Issue it for a specific hostname as well and re-run."
    fi
    fail "$TLS_CERT_PATH covers no DNS name other than localhost, so the collector container has no name it can dial the gateway by and verify. Issue the certificate for a hostname (a Tailscale MagicDNS name, or a name mkcert is given) and re-run."
  fi
  for TLS_ALIAS in $TLS_ALIAS_NAMES; do
    docker_plain_value "$TLS_ALIAS" "a DNS name in $TLS_CERT_PATH"
  done
  set_env OMNESIS_TLS_CERT "$TLS_CERT_PATH"
  set_env OMNESIS_TLS_KEY "$TLS_KEY_PATH"
  # The CLI inside the gateway container, and the gateway's own view of the
  # names it is addressed by: the container port, on the compose network.
  set_env OMNESIS_GATEWAY_URL "https://$TLS_PRIMARY_NAME:7600"
  if [ -n "$TLS_CA_PATH" ]; then
    # A private CA: phones verify by fingerprint at pairing, as with the
    # self-signed default; only a publicly chained certificate earns the
    # renewal-safe system-trust origin.
    set_env OMNESIS_TLS_CA "$TLS_CA_PATH"
    unset_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN
  else
    unset_env OMNESIS_TLS_CA
    # An exact origin, as the gateway compares them: no default port spelled out.
    if [ "$GATEWAY_PORT" = 443 ]; then
      set_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN "https://$TLS_PRIMARY_NAME"
    else
      set_env OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN "https://$TLS_PRIMARY_NAME:$GATEWAY_PORT"
    fi
  fi
  PORTAL_HOST="$TLS_PRIMARY_NAME"
  info "The gateway container will serve $TLS_CERT_PATH (sha256:$TLS_FINGERPRINT) for $TLS_ALIAS_NAMES; the collector dials https://$TLS_PRIMARY_NAME:7600."
}

# Write the compose file, and the image tag beside it. The tag lives in its own
# key in .env rather than inside the compose file because `omnesis update`
# moves it, pulls, and writes it back when the new gateway does not return.
docker_write_compose() {
  COMPOSE_FILE="$CONFIG_DIR/docker-compose.yml"
  COMPOSE_PROJECT="$(docker_project_name)"
  docker_render_compose > "$COMPOSE_FILE"
  # A truncating write keeps the mode an older install left.
  chmod 600 "$COMPOSE_FILE"
  set_env OMNESIS_IMAGE_TAG "$IMAGE_TAG"
  info "Wrote $COMPOSE_FILE"
}

docker_render_compose() {
  printf '# Generated by the Omnesis installer (install.sh --docker). Re-running the\n'
  printf '# installer rewrites it.\n'
  printf '#\n'
  printf '# The image tag is OMNESIS_IMAGE_TAG in the .env file beside this one.\n'
  printf 'name: %s\n' "$COMPOSE_PROJECT"
  printf 'services:\n'
  [ "$COLLECTOR" = 1 ] || docker_compose_gateway_service
  if [ "$DOCKER_COMBINED" = 0 ] && [ "$DOCKER_GATEWAY_ONLY" = 0 ]; then docker_compose_collector_service; fi
  docker_compose_updater_service
}

# The group the update container has to join is the one the socket has INSIDE
# a container, and that is not always the one it has on this host. Docker
# Desktop, OrbStack and colima run the daemon in a Linux VM and hand a
# container the VM's side of the socket, owned by root there whatever owns the
# file on the Mac; rootless Docker maps its owner to the container's root. So
# the updater image is asked, through the very service, mount and account an
# update runs with. When it cannot answer, the host's group stands, which is
# the right one on a Docker Engine host.
docker_probe_socket_group() {
  PROBED_SOCKET_GID="$(docker compose -f "$COMPOSE_FILE" --progress quiet --profile update \
    run --rm --no-deps -T --entrypoint stat updater -c '%g' /var/run/docker.sock 2>/dev/null </dev/null \
    | tr -d '\r' | sed -n '$p')" || PROBED_SOCKET_GID=""
  case "$PROBED_SOCKET_GID" in ''|*[!0-9]*) return 0 ;; esac
  [ "$PROBED_SOCKET_GID" != "$DOCKER_SOCKET_GID" ] || return 0
  info "Containers see the Docker socket as group $PROBED_SOCKET_GID${DOCKER_SOCKET_GID:+ (group $DOCKER_SOCKET_GID on this host)}; the update container joins that group."
  DOCKER_SOCKET_GID="$PROBED_SOCKET_GID"
  docker_render_compose > "$COMPOSE_FILE"
}

# How this config directory's install runs, for `omnesis update` to read. A
# source or package install is recognisable from the CLI's own path; a Docker
# install is not — the CLI it runs lives inside an image — so it is recorded.
docker_record_method() {
  printf 'docker\n' > "$CONFIG_DIR/install-method"
  chmod 600 "$CONFIG_DIR/install-method"
  docker_own_path "$CONFIG_DIR/install-method"
}

# The `omnesis` this host gets: a wrapper that runs the CLI in a container.
#
# It runs in the long-running container when there is one, so a command sees
# the same config directory and the same corpus the daemon does; a throwaway
# container answers when it is down, so a command that needs no daemon — the
# model catalog, arming the keyring before the first boot — still works.
#
# `update` is the exception. It moves the containers themselves, which no
# container can do to itself, so it runs in the one-shot updater container that
# holds this host's Docker socket for that invocation alone.
docker_write_wrapper() {
  BIN_DIR="$HOME/.local/bin"
  mkdir -p "$BIN_DIR" || \
    fail "Could not create $BIN_DIR, which is where the omnesis command goes. Create it yourself (or free the path if something else is there) and re-run."
  OMNESIS_BIN="$BIN_DIR/omnesis"
  docker_render_wrapper > "$OMNESIS_BIN" || fail "Could not write $OMNESIS_BIN. Check that $BIN_DIR is writable and re-run."
  chmod +x "$OMNESIS_BIN"
  info "Wrote $OMNESIS_BIN"
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      PATH_HINT_DIR="$BIN_DIR"
      print_path_hint "$BIN_DIR"
      PATH="$BIN_DIR:$PATH"
      export PATH
      ;;
  esac
}

# The launcher's text, on stdout. `omnesis update` renders it with this same
# function (install.sh --print-docker-launcher, from the updater image) to
# bring an older install's launcher up to the release it moved to, so
# everything the launcher does lives here and nowhere else.
docker_render_wrapper() {
  cat <<EOF
#!/bin/sh
# Omnesis in Docker — written by install.sh --docker.
COMPOSE_FILE='$COMPOSE_FILE'
SERVICE='$DOCKER_CLI_SERVICE'
EOF
  cat <<'WRAPPER_EOF'
set -eu
# What this command writes into the config directory (the host records, the
# shared-folders list, the compose file a share rewrites) stays owner-only.
umask 077

# Docker Desktop, OrbStack and Colima put the docker CLI where only a login
# shell's profile adds it to PATH, and a shell that is not one — ssh running a
# single command, cron, launchd — starts without it. So when PATH has no
# docker, the places the installer looks for one are tried in turn, and the
# directory found joins PATH, which the credential helpers beside the CLI need
# too.
if ! command -v docker >/dev/null 2>&1; then
  for DOCKER_CANDIDATE in "$HOME/.docker/bin/docker" /usr/local/bin/docker /opt/homebrew/bin/docker \
      /Applications/Docker.app/Contents/Resources/bin/docker "$HOME/.orbstack/bin/docker" "$HOME/.rd/bin/docker"; do
    if [ -x "$DOCKER_CANDIDATE" ]; then
      PATH="$PATH:${DOCKER_CANDIDATE%/docker}"
      export PATH
      break
    fi
  done
fi
# Docker Desktop's CLI ends every failed command with a "What's next" hint, an
# advertisement for its assistant, after this command's own error. Its hooks
# are off for every docker command this launcher runs.
DOCKER_CLI_HINTS=false
DOCKER_CLI_HOOKS=false
export DOCKER_CLI_HINTS DOCKER_CLI_HOOKS

# `uninstall` removes this install from the host — the containers and images,
# the compose project, this launcher and the installer's PATH line — which no
# container can do to the host it runs on, so it runs here, in the launcher.
# The data in the config directory stays unless --purge.
if [ "${1:-}" = uninstall ]; then
  shift
  UNINSTALL_YES=0
  UNINSTALL_PURGE=0
  UNINSTALL_DRY_RUN=0
  for ARG in "$@"; do
    case "$ARG" in
      -y|--yes) UNINSTALL_YES=1 ;;
      --purge) UNINSTALL_PURGE=1 ;;
      --dry-run) UNINSTALL_DRY_RUN=1 ;;
      all) ;;
      -h|--help)
        printf '%s\n' "Usage: omnesis uninstall [--purge] [--yes] [--dry-run]" \
          "Removes this Docker install: its containers and images, the compose project and this launcher." \
          "--purge also deletes the config directory: the data, tokens and keys."
        exit 0 ;;
      *)
        printf 'omnesis uninstall: a Docker install is removed as a whole; %s is not something it can remove on its own.\n' "$ARG" >&2
        exit 2 ;;
    esac
  done
  UNINSTALL_DIR="$(dirname "$COMPOSE_FILE")"
  UNINSTALL_BIN="$HOME/.local/bin"
  UNINSTALL_LAUNCHER="$UNINSTALL_BIN/omnesis"
  # The image repositories this install pulls from, read from its compose file.
  # `down --rmi all` removes the tag the compose file names; an update leaves
  # the release before it behind under another tag, so every local tag of
  # these repositories goes too — and nothing outside them.
  UNINSTALL_REPOS=""
  if [ -f "$COMPOSE_FILE" ]; then
    for UNINSTALL_REPO in $(sed -n 's/^    image: *"\{0,1\}\([^"]*\)"\{0,1\} *$/\1/p' "$COMPOSE_FILE" | sed 's/:[^:/]*$//' | sort -u); do
      case "${UNINSTALL_REPO##*/}" in
        omnesis-gateway|omnesis-collector|omnesis-combined|omnesis-updater) UNINSTALL_REPOS="$UNINSTALL_REPOS $UNINSTALL_REPO" ;;
      esac
    done
  fi
  printf '%s\n' "Omnesis uninstall — this Docker install:"
  printf '  - %s\n' "Stop and remove the containers of $COMPOSE_FILE"
  for UNINSTALL_REPO in $UNINSTALL_REPOS; do
    printf '  - %s\n' "Remove every local image of $UNINSTALL_REPO, older releases included"
  done
  if [ "$UNINSTALL_PURGE" = 1 ]; then
    printf '  - %s\n' "Delete the data, tokens and keys in $UNINSTALL_DIR"
  else
    printf '  - %s\n' "Remove $COMPOSE_FILE and $UNINSTALL_DIR/install-method (the data in $UNINSTALL_DIR stays; --purge deletes it too)"
  fi
  printf '  - %s\n' "Remove the launcher $UNINSTALL_LAUNCHER"
  # The host job that renews a Tailscale certificate goes with the install;
  # it lives outside the config directory, so --purge alone would leave it.
  # The script is named after the compose project; when the compose file is
  # already gone (an uninstall that stopped part way), it is found by the
  # config directory it renews into.
  UNINSTALL_RENEW="$HOME/.local/share/omnesis/$(sed -n 's/^name: *//p' "$COMPOSE_FILE" 2>/dev/null | head -n 1)-tls-renew.sh"
  if [ ! -f "$UNINSTALL_RENEW" ]; then
    UNINSTALL_RENEW=""
    for UNINSTALL_CANDIDATE in "$HOME"/.local/share/omnesis/*-tls-renew.sh; do
      [ -f "$UNINSTALL_CANDIDATE" ] || continue
      [ "$(sed -n "s/^CONFIG_DIR='\(.*\)'\$/\1/p" "$UNINSTALL_CANDIDATE" | head -n 1)" = "$UNINSTALL_DIR" ] || continue
      UNINSTALL_RENEW="$UNINSTALL_CANDIDATE"
      break
    done
  fi
  [ -z "$UNINSTALL_RENEW" ] || printf '  - %s\n' "Remove the job that renews the Tailscale certificate, and $UNINSTALL_RENEW"
  # The PATH line the installer added goes too, as it does for a native
  # install, unless other programs share the directory it puts on PATH.
  UNINSTALL_SHARED=0
  [ -z "$(ls -A "$UNINSTALL_BIN" 2>/dev/null | grep -vx omnesis)" ] || UNINSTALL_SHARED=1
  for UNINSTALL_PROFILE in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile" "$HOME/.config/fish/config.fish"; do
    [ -f "$UNINSTALL_PROFILE" ] && grep -qxF '# Added by the Omnesis installer' "$UNINSTALL_PROFILE" || continue
    if [ "$UNINSTALL_SHARED" = 0 ]; then
      printf '  - %s\n' "Remove the installer's PATH line from $UNINSTALL_PROFILE"
    else
      printf '  %s\n' "The installer's PATH line for $UNINSTALL_BIN stays in $UNINSTALL_PROFILE: other programs live there."
    fi
  done
  # A collector is a device of a gateway elsewhere, which keeps it, and the
  # sources it hosts, until it is removed there; the same note a native
  # collector's uninstall leaves.
  uninstall_follow_ups() {
    # A native collector installed beside this one keeps its own command,
    # config directory and service, and is removed with its own command.
    if [ -x "$HOME/.local/bin/omnesis-collector" ]; then
      printf '\n%s\n' "The native collector beside this install stays: it has its own command, config directory and service."
      printf '  %s\n' "Remove it too with: omnesis-collector uninstall"
    fi
    [ "$SERVICE" = collector ] || return 0
    printf '\n%s\n' "Afterwards"
    if [ -n "$UNINSTALL_DEVICE" ]; then
      printf '  %s\n' "On the gateway host, move or detach this collector's sources, then remove its device: omnesis devices revoke '$UNINSTALL_DEVICE' --forget"
    else
      printf '  %s\n' "On the gateway host, move or detach this collector's sources, then remove its device (omnesis devices list names it): omnesis devices revoke <device> --forget"
    fi
  }
  # The name the gateway gave this collector, from the record its daemon keeps.
  UNINSTALL_DEVICE="$(sed -n 's/^ *"deviceName" *: *"\([^"]*\)".*/\1/p' "$UNINSTALL_DIR/collector/collector-pairing-state.json" 2>/dev/null | head -n 1)"
  if [ "$UNINSTALL_DRY_RUN" = 1 ]; then
    uninstall_follow_ups
    printf '\n%s\n' "Dry run: nothing was changed."
    exit 0
  fi
  if [ "$UNINSTALL_YES" != 1 ]; then
    if [ -t 0 ] && [ -r /dev/tty ]; then
      printf '%s' "Remove these? [y/N] "
      IFS= read -r UNINSTALL_REPLY </dev/tty || UNINSTALL_REPLY=""
      case "$UNINSTALL_REPLY" in
        y|Y|yes|YES) ;;
        *) printf '%s\n' "Cancelled."; exit 130 ;;
      esac
    else
      printf '%s\n' "Refusing to uninstall without confirmation. Re-run with --yes, or --dry-run to see the plan." >&2
      exit 2
    fi
  fi
  if [ -f "$COMPOSE_FILE" ]; then
    docker compose -f "$COMPOSE_FILE" --profile update down --rmi all --remove-orphans || {
      printf '%s\n' "omnesis uninstall: docker compose down failed; nothing else was removed. Fix the error above and re-run." >&2
      exit 1
    }
  fi
  # Untagging only: an image another container still uses is refused, and stays.
  for UNINSTALL_REPO in $UNINSTALL_REPOS; do
    docker image ls --format '{{.Repository}}:{{.Tag}}' "$UNINSTALL_REPO" 2>/dev/null | while IFS= read -r UNINSTALL_IMAGE; do
      case "$UNINSTALL_IMAGE" in *':<none>') continue ;; "$UNINSTALL_REPO":?*) ;; *) continue ;; esac
      docker image rm "$UNINSTALL_IMAGE" >/dev/null 2>&1 || true
    done
  done
  # Before the compose file goes: a re-run after a stop here still finds it.
  [ -z "$UNINSTALL_RENEW" ] || [ ! -f "$UNINSTALL_RENEW" ] || sh "$UNINSTALL_RENEW" --remove || rm -f "$UNINSTALL_RENEW"
  # Its launchd log, which a script from before 0.7.5 leaves; the directory
  # goes once nothing else logs there.
  if [ -n "$UNINSTALL_RENEW" ] && [ "$(uname -s)" = Darwin ]; then
    UNINSTALL_RENEW_SUFFIX="${UNINSTALL_RENEW##*/}"
    UNINSTALL_RENEW_SUFFIX="${UNINSTALL_RENEW_SUFFIX%-tls-renew.sh}"
    UNINSTALL_RENEW_SUFFIX="${UNINSTALL_RENEW_SUFFIX#omnesis}"
    rm -f "$HOME/Library/Logs/Omnesis/dev.omnesis.tls-renew${UNINSTALL_RENEW_SUFFIX:+.${UNINSTALL_RENEW_SUFFIX#-}}.log"
    rmdir "$HOME/Library/Logs/Omnesis" 2>/dev/null || true
  fi
  if [ "$UNINSTALL_PURGE" = 1 ]; then
    case "$UNINSTALL_DIR" in
      /|"$HOME"|"$HOME"/) printf 'omnesis uninstall: refusing to delete %s.\n' "$UNINSTALL_DIR" >&2; exit 1 ;;
    esac
    rm -rf "$UNINSTALL_DIR"
  else
    rm -f "$COMPOSE_FILE" "$UNINSTALL_DIR/install-method"
  fi
  rm -f "$UNINSTALL_LAUNCHER"
  # The installer's PATH line goes too, unless other programs share the directory.
  if [ -z "$(ls -A "$UNINSTALL_BIN" 2>/dev/null)" ]; then
    for UNINSTALL_PROFILE in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile" "$HOME/.config/fish/config.fish"; do
      [ -f "$UNINSTALL_PROFILE" ] && grep -qxF '# Added by the Omnesis installer' "$UNINSTALL_PROFILE" || continue
      awk -v marker='# Added by the Omnesis installer' \
        -v sh_line="export PATH=\"$UNINSTALL_BIN:\$PATH\"" -v fish_line="fish_add_path $UNINSTALL_BIN" '
        { line[NR] = $0 }
        END {
          n = 0
          for (i = 1; i <= NR; i++) {
            if (line[i] == marker && i < NR && (line[i + 1] == sh_line || line[i + 1] == fish_line)) {
              # With no blank line before it, the newline the installer wrote
              # ended a last line that had none; at the end it goes again.
              if (n > 0 && out[n] == "") n--
              else if (i + 1 == NR) bare = 1
              i++
              continue
            }
            out[++n] = line[i]
            bare = 0
          }
          for (i = 1; i <= n; i++) if (i < n || !bare) print out[i]; else printf "%s", out[i]
        }' "$UNINSTALL_PROFILE" > "$UNINSTALL_PROFILE.omnesis-uninstall" &&
        cat "$UNINSTALL_PROFILE.omnesis-uninstall" > "$UNINSTALL_PROFILE"
      rm -f "$UNINSTALL_PROFILE.omnesis-uninstall"
    done
  fi
  uninstall_follow_ups
  if [ "$UNINSTALL_PURGE" = 1 ]; then
    printf '%s\n' "Removed the Docker install and its data."
  else
    printf '%s\n' "Removed the Docker install. Your data stays in $UNINSTALL_DIR; delete it with: rm -rf '$UNINSTALL_DIR'"
  fi
  exit 0
fi

[ -f "$COMPOSE_FILE" ] || {
  printf 'omnesis: %s is gone — this host no longer has a Docker install.\n' "$COMPOSE_FILE" >&2
  exit 1
}

# This host's network, for a gateway behind Docker's bridge. Inside its
# container the gateway sees only the container's own address and name, which
# no phone can reach, while Docker publishes its port on every interface here.
# So before each command this records, in the config directory the gateway
# reads, the port Docker publishes, this host's IPv4 interface addresses (the
# gateway judges them by its own rules) and its .local name when this host
# answers mDNS: macOS always does, Linux when avahi-daemon runs. Rewriting it
# on every command lets a new address from the router reach the next pairing.
# Under host networking the gateway sees this host's network itself, and no
# record is kept.
# A host record goes into place owner-only, like everything else in the config
# directory, and owned by the account the gateway's container runs as, so a
# command run through sudo does not leave it a record the gateway cannot read.
host_record_place() {
  chmod 600 "$1" 2>/dev/null || { rm -f "$1" 2>/dev/null; return 1; }
  if [ "$(id -u)" = 0 ]; then
    HOST_RECORD_OWNER="$(sed -n 's/^    user: "\([0-9][0-9]*:[0-9][0-9]*\)"$/\1/p' "$COMPOSE_FILE" | head -n 1)"
    [ -z "$HOST_RECORD_OWNER" ] || chown "$HOST_RECORD_OWNER" "$1" 2>/dev/null || true
  fi
  mv -f "$1" "$2" 2>/dev/null || { rm -f "$1" 2>/dev/null; return 1; }
}

host_network_record() {
  HOST_NETWORK="$(dirname "$COMPOSE_FILE")/host-network"
  HOST_NETWORK_PORT="$(sed -n 's/^      - "\([0-9][0-9]*\):7600"$/\1/p' "$COMPOSE_FILE" | head -n 1)"
  if [ -z "$HOST_NETWORK_PORT" ]; then
    rm -f "$HOST_NETWORK"
    return 0
  fi
  HOST_NETWORK_OS="$(uname -s 2>/dev/null || true)"
  HOST_NETWORK_NAME=""
  if [ "$HOST_NETWORK_OS" = Darwin ]; then
    HOST_NETWORK_NAME="$(scutil --get LocalHostName 2>/dev/null || hostname -s 2>/dev/null || true)"
  elif command -v avahi-daemon >/dev/null 2>&1 && avahi-daemon --check >/dev/null 2>&1; then
    HOST_NETWORK_NAME="$(hostname -s 2>/dev/null || true)"
  fi
  HOST_NETWORK_NAME="$(printf '%s' "${HOST_NETWORK_NAME%%.*}" | tr 'A-Z' 'a-z')"
  HOST_NETWORK_TMP="$HOST_NETWORK.$$"
  {
    printf '%s\n' "# This host's network, as the Omnesis launcher ($0) last read it." \
      "# The gateway offers phones these addresses; every omnesis command rewrites it."
    printf 'port %s\n' "$HOST_NETWORK_PORT"
    case "$HOST_NETWORK_NAME" in
      ''|localhost|-*|*-|*[!a-z0-9-]*) ;;
      *) printf 'local-name %s.local\n' "$HOST_NETWORK_NAME" ;;
    esac
    if [ "$HOST_NETWORK_OS" = Linux ] && command -v ip >/dev/null 2>&1; then
      ip -o -4 addr show 2>/dev/null | awk '$3 == "inet" { sub(/\/.*/, "", $4); print "interface", $2, $4 }'
    else
      ifconfig 2>/dev/null | awk '
        /^[^ \t]/ { iface = $1; sub(/:$/, "", iface) }
        $1 == "inet" { a = $2; sub(/^addr:/, "", a); print "interface", iface, a }'
    fi
  } > "$HOST_NETWORK_TMP" 2>/dev/null && host_record_place "$HOST_NETWORK_TMP" "$HOST_NETWORK"
}
host_network_record || true

# This host's disk encryption, for the doctor in a container: a container sees
# neither the host's disk nor FileVault, so before each command this records,
# beside host-network, the reading the doctor takes natively on this host —
# `fdesetup status` on macOS, the config directory's mount on Linux — and the
# doctor judges it with the same rules.
host_disk_record() {
  HOST_DISK="$(dirname "$COMPOSE_FILE")/host-disk-encryption"
  case "$(uname -s 2>/dev/null || true)" in
    Darwin) HOST_DISK_PLATFORM=darwin; HOST_DISK_READING="$(fdesetup status 2>/dev/null | head -n 1)" ;;
    Linux) HOST_DISK_PLATFORM=linux; HOST_DISK_READING="$(findmnt --noheadings --output SOURCE,FSTYPE,OPTIONS --target "$(dirname "$COMPOSE_FILE")" 2>/dev/null | head -n 1)" ;;
    *) rm -f "$HOST_DISK"; return 0 ;;
  esac
  HOST_DISK_TMP="$HOST_DISK.$$"
  {
    printf '%s\n' "# This host's disk encryption, as the Omnesis launcher ($0) last read it." \
      "# The doctor in the container reports it; every omnesis command rewrites it."
    printf 'platform %s\n' "$HOST_DISK_PLATFORM"
    [ -z "$HOST_DISK_READING" ] || printf '%s\n' "$HOST_DISK_READING"
  } > "$HOST_DISK_TMP" 2>/dev/null && host_record_place "$HOST_DISK_TMP" "$HOST_DISK"
}
host_disk_record || true

# Host folders the collector's container reads. A container sees this install's
# config directory and nothing else of the machine, so a folder a source reads
# — an Obsidian vault, a mail archive — is shared with it read-only, at the same
# absolute path, which is what the source's settings then name. The list lives
# in the config directory and the installer writes it back into the compose
# file whenever it rewrites that, so a re-run or an update keeps every share.
FOLDERS_DIR="$(dirname "$COMPOSE_FILE")"
FOLDERS_LIST="$FOLDERS_DIR/shared-folders"
SHARE_REQUEST="$FOLDERS_DIR/share-request"
folders_service() {
  if grep -qx '  collector:' "$COMPOSE_FILE"; then printf collector
  elif grep -q 'omnesis-combined' "$COMPOSE_FILE"; then printf gateway
  else return 1
  fi
}
folders_fail() { printf 'omnesis folders: %s\n' "$*" >&2; return 1; }
# A path as the operator means it: ~ is their home, a relative path is read
# from here, and a trailing slash names the same folder.
folders_path() {
  case "$1" in
    "~") FOLDER="$HOME" ;;
    "~/"*) FOLDER="$HOME/${1#"~/"}" ;;
    /*) FOLDER="$1" ;;
    *) FOLDER="$PWD/$1" ;;
  esac
  while :; do
    case "$FOLDER" in /|*[!/]) break ;; */) FOLDER="${FOLDER%/}" ;; esac
  done
}
# Rewrite the compose file's block of shared folders from the list. A compose
# file written before shares existed gets the block after its config-directory
# mount, in the service that runs the collector.
folders_render() {
  FOLDERS_SVC="$1"
  FOLDERS_HAS_BLOCK=0
  grep -qx '      # shared-folders:begin' "$COMPOSE_FILE" && FOLDERS_HAS_BLOCK=1
  [ -f "$FOLDERS_LIST" ] || : > "$FOLDERS_LIST"
  awk -v svc="$FOLDERS_SVC" -v list="$FOLDERS_LIST" -v has="$FOLDERS_HAS_BLOCK" \
      -v mount="      - $FOLDERS_DIR:$FOLDERS_DIR" '
    function entries(   line) {
      while ((getline line < list) > 0) {
        if (line ~ /^\// && line !~ /[:\047]/) print "      - \047" line ":" line ":ro\047"
      }
      close(list)
    }
    /^  [a-z][a-z0-9-]*:$/ { cur = $1; sub(/:$/, "", cur) }
    inblock { if ($0 == "      # shared-folders:end") { entries(); print; inblock = 0; done = 1 } ; next }
    $0 == "      # shared-folders:begin" { print; inblock = 1; next }
    { print }
    has == 0 && !done && cur == svc && $0 == mount {
      print "      # Host folders shared with the collector, read-only at the same path"
      print "      # (omnesis folders share). Re-running the installer keeps them."
      print "      # shared-folders:begin"
      entries()
      print "      # shared-folders:end"
      done = 1
    }
    END { exit done ? 0 : 3 }' "$COMPOSE_FILE" > "$COMPOSE_FILE.omnesis-folders" || {
    rm -f "$COMPOSE_FILE.omnesis-folders"
    folders_fail "could not find where $COMPOSE_FILE mounts $FOLDERS_DIR, so nothing was changed. Re-run the installer with the options you installed with to rewrite it, then share the folder again."
    return 1
  }
  cat "$COMPOSE_FILE.omnesis-folders" > "$COMPOSE_FILE"
  rm -f "$COMPOSE_FILE.omnesis-folders"
}
# Recreate the container that runs the collector, so it mounts the new list,
# and return once it is back: running, and healthy when it has a health check.
# A combined container is the gateway too, and a command run the moment this
# returns would otherwise find no gateway answering.
folders_apply() {
  printf 'Recreating the %s container so it sees the change, and waiting for it to come back...\n' "$1"
  docker compose -f "$COMPOSE_FILE" up -d --no-deps --wait --wait-timeout 300 "$1" || {
    folders_fail "the $1 container did not come back. Check: docker compose -f $COMPOSE_FILE logs $1"
    return 1
  }
}
folders_share() {
  folders_path "$1"
  FOLDERS_SVC="$(folders_service)" || { folders_fail "this install runs no collector, so there is nothing to share a folder with."; return 1; }
  case "$FOLDER" in
    /) folders_fail "refusing to share the whole filesystem with the collector."; return 1 ;;
    *:*|*"'"*|*'
'*) folders_fail "$FOLDER contains a character a compose file cannot mount (a colon, a quote or a newline). Rename it or share a folder above it."; return 1 ;;
  esac
  [ -e "$FOLDER" ] || { folders_fail "$FOLDER does not exist on this machine."; return 1; }
  if [ -f "$FOLDERS_LIST" ]; then
    while IFS= read -r FOLDERS_SHARED; do
      case "$FOLDER" in
        "$FOLDERS_SHARED"|"$FOLDERS_SHARED"/*)
          printf '%s is already shared with the collector (as %s).\n' "$FOLDER" "$FOLDERS_SHARED"
          return 0 ;;
      esac
    done < "$FOLDERS_LIST"
  fi
  FOLDERS_BEFORE="$(cat "$FOLDERS_LIST" 2>/dev/null || true)"
  ( umask 077; printf '%s\n' "$FOLDER" >> "$FOLDERS_LIST" )
  folders_render "$FOLDERS_SVC" || {
    if [ -n "$FOLDERS_BEFORE" ]; then printf '%s\n' "$FOLDERS_BEFORE" > "$FOLDERS_LIST"; else : > "$FOLDERS_LIST"; fi
    return 1
  }
  folders_apply "$FOLDERS_SVC" || return 1
  printf 'Shared %s with the collector, read-only, at the same path.\n' "$FOLDER"
}
if [ "${1:-}" = folders ]; then
  shift
  case "${1:-list}" in
    list)
      if [ -s "$FOLDERS_LIST" ]; then cat "$FOLDERS_LIST"
      else printf '%s\n' "No folders are shared with the collector. Share one with: omnesis folders share <path>"; fi
      exit 0 ;;
    share)
      [ "$#" = 2 ] || { printf '%s\n' "Usage: omnesis folders share <path>" >&2; exit 2; }
      folders_share "$2" || exit 1
      exit 0 ;;
    unshare)
      [ "$#" = 2 ] || { printf '%s\n' "Usage: omnesis folders unshare <path>" >&2; exit 2; }
      folders_path "$2"
      FOLDERS_SVC="$(folders_service)" || { folders_fail "this install runs no collector."; exit 1; }
      grep -qxF -- "$FOLDER" "$FOLDERS_LIST" 2>/dev/null || { folders_fail "$FOLDER is not shared. omnesis folders lists what is."; exit 1; }
      grep -vxF -- "$FOLDER" "$FOLDERS_LIST" > "$FOLDERS_LIST.omnesis-folders" || true
      cat "$FOLDERS_LIST.omnesis-folders" > "$FOLDERS_LIST"
      rm -f "$FOLDERS_LIST.omnesis-folders"
      folders_render "$FOLDERS_SVC" || exit 1
      folders_apply "$FOLDERS_SVC" || exit 1
      printf 'The collector no longer sees %s. A source that reads it stops finding its files.\n' "$FOLDER"
      exit 0 ;;
    -h|--help)
      printf '%s\n' "Usage: omnesis folders [list | share <path> | unshare <path>]" \
        "Host folders the collector's container can read, mounted read-only at the same path."
      exit 0 ;;
    *)
      printf 'omnesis folders: unknown command %s. Usage: omnesis folders [list | share <path> | unshare <path>]\n' "$1" >&2
      exit 2 ;;
  esac
fi

# The daemons of this install are its containers, so `omnesis service` is
# compose, run here: a command inside a container cannot stop, start or read
# the logs of the container it runs in. Every verb maps to its compose
# equivalent; installing and removing services is the installer's.
compose_has() { grep -qx "  $1:" "$COMPOSE_FILE"; }
# The services `omnesis service` and `omnesis restore` act on: the daemons the
# compose file declares, never the one-shot updater.
daemon_services() {
  DAEMONS=""
  if compose_has gateway; then DAEMONS="gateway"; fi
  if compose_has collector; then DAEMONS="${DAEMONS:+$DAEMONS }collector"; fi
  printf '%s' "$DAEMONS"
}
service_fail() { printf 'omnesis service: %s\n' "$*" >&2; exit 2; }
if [ "${1:-}" = service ]; then
  shift
  SVC_VERB="${1:-status}"
  [ "$#" = 0 ] || shift
  SVC_COMPONENT=""
  SVC_JSON=0
  SVC_FOLLOW=0
  SVC_LINES=100
  while [ "$#" -gt 0 ]; do
    case "$1" in
      gateway|collector|all)
        [ -z "$SVC_COMPONENT" ] || service_fail "name one component: gateway, collector or all."
        SVC_COMPONENT="$1" ;;
      --json) SVC_JSON=1 ;;
      -f|--follow) SVC_FOLLOW=1 ;;
      -n|--lines) [ "$#" -ge 2 ] || service_fail "$1 needs a number."; SVC_LINES="$2"; shift ;;
      --lines=*) SVC_LINES="${1#--lines=}" ;;
      -h|--help) SVC_VERB=help ;;
      *) service_fail "$1 does not apply to a Docker install, whose services are the containers of $COMPOSE_FILE." ;;
    esac
    shift
  done
  case "$SVC_LINES" in ''|*[!0-9]*) service_fail "--lines takes a whole number." ;; esac
  case "$SVC_VERB" in
    help|-h|--help)
      printf '%s\n' "Usage: omnesis service <start|stop|restart|status|logs> [gateway|collector|all]" \
        "This Docker install's services are the containers of $COMPOSE_FILE; each command runs its docker compose equivalent." \
        "logs takes --follow and --lines <n>; status takes --json."
      exit 0 ;;
    install|uninstall)
      service_fail "a Docker install's services are its containers, which the installer creates: re-run the installer with the options you installed with to change them, and remove the install with: omnesis uninstall" ;;
    start|stop|restart|status|logs) ;;
    *) service_fail "unknown command $SVC_VERB. Usage: omnesis service <start|stop|restart|status|logs> [gateway|collector|all]" ;;
  esac
  SVC_NAMES=""
  case "${SVC_COMPONENT:-all}" in
    all) SVC_NAMES="$(daemon_services)" ;;
    gateway)
      compose_has gateway || service_fail "this host runs no gateway: its install only collects. The gateway's own host manages it."
      SVC_NAMES=gateway ;;
    collector)
      if compose_has collector; then
        SVC_NAMES=collector
      elif grep -q 'omnesis-combined' "$COMPOSE_FILE"; then
        # One container runs both daemons: it can be read, not stopped alone.
        case "$SVC_VERB" in
          status|logs)
            printf '%s\n' "The collector runs in the gateway's container in this install; showing that container." >&2
            SVC_NAMES=gateway ;;
          *) service_fail "the collector runs in the gateway's container in this install, so it stops and starts with it: omnesis service $SVC_VERB" ;;
        esac
      else
        service_fail "this install runs no collector."
      fi ;;
  esac
  [ -n "$SVC_NAMES" ] || service_fail "$COMPOSE_FILE declares no gateway or collector."
  # shellcheck disable=SC2086
  case "$SVC_VERB" in
    start) docker compose -f "$COMPOSE_FILE" up -d --no-deps $SVC_NAMES ;;
    stop) docker compose -f "$COMPOSE_FILE" stop $SVC_NAMES ;;
    restart) docker compose -f "$COMPOSE_FILE" restart $SVC_NAMES ;;
    status)
      if [ "$SVC_JSON" = 1 ]; then exec docker compose -f "$COMPOSE_FILE" ps --all --format json $SVC_NAMES; fi
      exec docker compose -f "$COMPOSE_FILE" ps --all $SVC_NAMES ;;
    logs)
      if [ "$SVC_FOLLOW" = 1 ]; then exec docker compose -f "$COMPOSE_FILE" logs --follow --tail "$SVC_LINES" $SVC_NAMES; fi
      exec docker compose -f "$COMPOSE_FILE" logs --tail "$SVC_LINES" $SVC_NAMES ;;
  esac || {
    printf 'omnesis service: docker compose -f %s %s %s failed (see above).\n' "$COMPOSE_FILE" "$SVC_VERB" "$SVC_NAMES" >&2
    exit 1
  }
  case "$SVC_VERB" in
    start) printf 'Started %s\n' "$SVC_NAMES" ;;
    stop) printf 'Stopped %s\n' "$SVC_NAMES" ;;
    restart) printf 'Restarted %s\n' "$SVC_NAMES" ;;
  esac
  exit 0
fi

# `restore` replaces the corpus the gateway holds open, so the containers stop
# first — which no container can do to itself. The launcher stops them, runs
# the CLI's restore in a one-off container of the gateway service (its image,
# its mounts and its environment, so the keyring passphrase the install
# records resolves as it does for the gateway), starts them again and waits
# for the gateway to report healthy. A restore that fails leaves the config
# directory as it was, and the services are started again all the same.
# Progress goes to stderr, so the CLI's --json result is stdout's only output.
restore_fail() { printf 'omnesis restore: %s\n' "$*" >&2; exit 2; }
if [ "${1:-}" = restore ]; then
  shift
  RESTORE_BACKUP=""
  RESTORE_FORCE=0
  RESTORE_ENVELOPE=""
  set_restore_backup() {
    [ -z "$RESTORE_BACKUP" ] || restore_fail "name one backup directory."
    folders_path "$1"
    RESTORE_BACKUP="$FOLDER"
  }
  # The CLI's own arguments, rebuilt with the paths made absolute: a relative
  # path means this directory, which the container does not share.
  RESTORE_ARG_COUNT=$#
  while [ "$RESTORE_ARG_COUNT" -gt 0 ]; do
    ARG="$1"; shift; RESTORE_ARG_COUNT=$((RESTORE_ARG_COUNT - 1))
    case "$ARG" in
      -h|--help)
        printf '%s\n' "Usage: omnesis restore <backup-dir> [--force] [--code <recovery code>] [--envelope <file>] [--json]" \
          "Stops this Docker install's containers, restores the backup into $FOLDERS_DIR, starts them again and waits for the gateway." \
          "--force replaces the corpus there without asking; without a terminal it is required. A backup outside $FOLDERS_DIR is mounted read-only for the restore."
        exit 0 ;;
      --force) RESTORE_FORCE=1 ;;
      --json) set -- "$@" --json ;;
      --code|--backend)
        [ "$RESTORE_ARG_COUNT" -gt 0 ] || restore_fail "$ARG needs a value."
        set -- "$@" "$ARG" "$1"; shift; RESTORE_ARG_COUNT=$((RESTORE_ARG_COUNT - 1)) ;;
      --code=*|--backend=*) set -- "$@" "$ARG" ;;
      --envelope)
        [ "$RESTORE_ARG_COUNT" -gt 0 ] || restore_fail "--envelope needs a file."
        folders_path "$1"; RESTORE_ENVELOPE="$FOLDER"; shift; RESTORE_ARG_COUNT=$((RESTORE_ARG_COUNT - 1)) ;;
      --envelope=*) folders_path "${ARG#--envelope=}"; RESTORE_ENVELOPE="$FOLDER" ;;
      --target|--target=*)
        restore_fail "a Docker install restores into its own config directory, $FOLDERS_DIR; --target does not apply." ;;
      -*) restore_fail "unknown option $ARG. Usage: omnesis restore <backup-dir> [--force] [--code <recovery code>] [--envelope <file>] [--json]" ;;
      *) set_restore_backup "$ARG" ;;
    esac
  done
  [ -n "$RESTORE_BACKUP" ] || restore_fail "name the backup directory to restore. omnesis backup --list shows this install's."
  compose_has gateway || restore_fail "this host runs no gateway: its install only collects. A backup is restored on the gateway's host."
  [ -f "$RESTORE_BACKUP/backup-manifest.json" ] || restore_fail "$RESTORE_BACKUP is not an Omnesis backup (it has no backup-manifest.json)."
  # The containers see the config directory and nothing else of this machine,
  # so a backup copied in from elsewhere is mounted for the one-off container,
  # read-only and at the same path.
  RESTORE_MOUNTS=0
  restore_mount() {
    case "$1" in
      "$FOLDERS_DIR"|"$FOLDERS_DIR"/*) return 0 ;;
      *:*|*"'"*|*'
'*) restore_fail "$1 contains a character a container mount cannot name (a colon, a quote or a newline). Copy it into $FOLDERS_DIR/backups/ and restore from there." ;;
    esac
    RESTORE_MOUNTS=$((RESTORE_MOUNTS + 1))
    eval "RESTORE_MOUNT_$RESTORE_MOUNTS=\$1"
  }
  restore_mount "$RESTORE_BACKUP"
  if [ -n "$RESTORE_ENVELOPE" ]; then
    [ -f "$RESTORE_ENVELOPE" ] || restore_fail "$RESTORE_ENVELOPE does not exist on this machine."
    restore_mount "$RESTORE_ENVELOPE"
    set -- "$@" --envelope "$RESTORE_ENVELOPE"
  fi
  if [ "$RESTORE_FORCE" = 0 ] && [ -f "$FOLDERS_DIR/omnesis.db" ]; then
    if [ -t 0 ] && [ -r /dev/tty ]; then
      printf '%s\n' "omnesis restore will:" \
        "  - stop the containers of $COMPOSE_FILE" \
        "  - replace the corpus and settings in $FOLDERS_DIR with the backup $RESTORE_BACKUP" \
        "    (other backups, models, exports, logs and this install's own files stay)" \
        "  - start the containers again and wait for the gateway" >/dev/tty
      printf '%s' "Replace the corpus? [y/N] " >/dev/tty
      IFS= read -r RESTORE_REPLY </dev/tty || RESTORE_REPLY=""
      case "$RESTORE_REPLY" in
        y|Y|yes|YES|Yes) ;;
        *) printf '%s\n' "Cancelled; nothing was changed." >&2; exit 130 ;;
      esac
    else
      restore_fail "$FOLDERS_DIR already holds a corpus, and there is no terminal to confirm replacing it. Re-run with --force."
    fi
  fi
  set -- "$@" --force
  # The one-off container's options go before the service name, the CLI's
  # arguments after `omnesis restore <backup>`: rotate them into place.
  RESTORE_CLI_COUNT=$#
  set -- "$@" --progress quiet run --rm --no-deps
  # A terminal only when there is one, as for every other command.
  [ -t 0 ] || set -- "$@" -T
  set -- "$@" --env OMNESIS_DOCKER_HOST_RESTART=1
  RESTORE_N=1
  while [ "$RESTORE_N" -le "$RESTORE_MOUNTS" ]; do
    eval "RESTORE_MOUNT=\$RESTORE_MOUNT_$RESTORE_N"
    set -- "$@" --volume "$RESTORE_MOUNT:$RESTORE_MOUNT:ro"
    RESTORE_N=$((RESTORE_N + 1))
  done
  set -- "$@" gateway omnesis restore "$RESTORE_BACKUP"
  while [ "$RESTORE_CLI_COUNT" -gt 0 ]; do
    ARG="$1"; shift; set -- "$@" "$ARG"
    RESTORE_CLI_COUNT=$((RESTORE_CLI_COUNT - 1))
  done
  RESTORE_SERVICES="$(daemon_services)"
  printf 'Stopping %s...\n' "$RESTORE_SERVICES" >&2
  # shellcheck disable=SC2086
  if ! docker compose -f "$COMPOSE_FILE" stop $RESTORE_SERVICES; then
    printf '%s\n' "omnesis restore: the containers did not stop, so nothing was restored. Starting them again." >&2
    # shellcheck disable=SC2086
    docker compose -f "$COMPOSE_FILE" up -d $RESTORE_SERVICES >&2 || true
    exit 1
  fi
  printf 'Restoring %s...\n' "$RESTORE_BACKUP" >&2
  RESTORE_STATUS=0
  docker compose -f "$COMPOSE_FILE" "$@" || RESTORE_STATUS=$?
  if [ "$RESTORE_STATUS" = 0 ]; then
    printf 'Starting %s...\n' "$RESTORE_SERVICES" >&2
  else
    printf 'The restore failed (see above); %s is as it was. Starting %s again...\n' "$FOLDERS_DIR" "$RESTORE_SERVICES" >&2
  fi
  # shellcheck disable=SC2086
  if ! docker compose -f "$COMPOSE_FILE" up -d $RESTORE_SERVICES; then
    printf 'omnesis restore: docker compose could not start the containers. Start them with: docker compose -f %s up -d\n' "$COMPOSE_FILE" >&2
    exit 1
  fi
  [ "$RESTORE_STATUS" = 0 ] || exit "$RESTORE_STATUS"
  # A first boot after a restore re-encrypts the stores and rebuilds what the
  # backup left out, so the wait is generous; OMNESIS_RESTORE_HEALTH_TIMEOUT
  # (seconds) changes it.
  RESTORE_TIMEOUT="${OMNESIS_RESTORE_HEALTH_TIMEOUT:-600}"
  case "$RESTORE_TIMEOUT" in ''|*[!0-9]*) RESTORE_TIMEOUT=600 ;; esac
  RESTORE_POLL="${OMNESIS_RESTORE_HEALTH_POLL:-3}"
  case "$RESTORE_POLL" in ''|*[!0-9]*) RESTORE_POLL=3 ;; esac
  printf 'Waiting for the gateway to report healthy...\n' >&2
  RESTORE_WAITED=0
  RESTORE_HEALTH=""
  while :; do
    RESTORE_ID="$(docker compose -f "$COMPOSE_FILE" ps -q gateway 2>/dev/null | head -n 1)"
    RESTORE_HEALTH=""
    [ -z "$RESTORE_ID" ] || RESTORE_HEALTH="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$RESTORE_ID" 2>/dev/null || true)"
    case "$RESTORE_HEALTH" in
      # `running` is a container without a health check: up is all it says.
      healthy|running) break ;;
      unhealthy|exited|dead) break ;;
    esac
    [ "$RESTORE_WAITED" -lt "$RESTORE_TIMEOUT" ] || break
    sleep "$RESTORE_POLL"
    RESTORE_WAITED=$((RESTORE_WAITED + RESTORE_POLL))
  done
  if [ "$RESTORE_HEALTH" = healthy ] || [ "$RESTORE_HEALTH" = running ]; then
    printf 'Restored %s into %s; the gateway is up and healthy.\n' "$RESTORE_BACKUP" "$FOLDERS_DIR" >&2
    exit 0
  fi
  printf 'omnesis restore: the backup was restored into %s, but the gateway %s. Check its log: omnesis service logs gateway\n' \
    "$FOLDERS_DIR" "$(if [ -n "$RESTORE_HEALTH" ] && [ "$RESTORE_HEALTH" != starting ]; then printf 'is %s' "$RESTORE_HEALTH"; else printf 'did not report healthy within %ss' "$RESTORE_TIMEOUT"; fi)" >&2
  exit 1
fi

# `update` moves the containers themselves, which no container can do to
# itself, so it runs in the one-shot updater container that holds this host's
# Docker socket for that invocation alone.
UPDATE=0
if [ "${1:-}" = update ]; then UPDATE=1; fi

# `secure` encrypts this install at rest from inside the container, and its
# last step is a restart of the containers that read the new keyring — which
# no container can do to itself. So the container leaves the services it needs
# restarted in a request file beside the compose file, and this launcher
# restarts them from here, then has the container verify the result. Output
# meant for a program, and the commands that restart nothing, pass straight
# through.
SECURE=0
if [ "${1:-}" = secure ]; then
  SECURE=1
  for ARG in "$@"; do
    case "$ARG" in --json|--rollback|--verify|-h|--help) SECURE=0 ;; esac
  done
fi

# A source names folders on this machine, which the CLI reads as this machine's:
# `~` is this home and a relative path starts here. On a terminal, the CLI may
# leave a request to share a folder the collector's container cannot see; this
# launcher offers that share once the command exits, and runs the add again.
SOURCES=0
SHARE_OFFER=0
if [ "${1:-}" = sources ]; then
  SOURCES=1
  if [ -t 0 ] && [ -t 1 ] && [ -r /dev/tty ]; then SHARE_OFFER=1; fi
fi

# Docker allocates a pseudo-terminal by default, which corrupts output the
# moment a command is piped or captured. Ask for one only when there is one.
TTY_FLAG=""
[ -t 0 ] || TTY_FLAG="-T"
# Every `run` below is quiet (--progress quiet): Compose's account of creating
# the one-shot container — "Container … Creating", "Created" — would otherwise
# wrap the command's own output. Its errors still print.

# The command line is assembled in the positional parameters, because a POSIX
# shell has exactly one argument list and this needs the flags before the
# service name and the caller's own arguments after the command. Everything is
# appended, then the caller's arguments are rotated to the back — which keeps
# every argument one word, whatever whitespace it contains.
ARG_COUNT=$#

# OMNESIS_* variables the caller exported have to cross into the container: the
# installer arms the keyring by setting two of them, and an operator raising
# the log level for one command expects the same. The names come from the
# environment and match a fixed shape, so nothing a value contains can become
# another argument.
for NAME in $(env | sed -n 's/^\(OMNESIS_[A-Za-z0-9_]*\)=.*/\1/p' | sort -u); do
  case "$NAME" in
    # The container's own paths, port and gateway URL come from the compose
    # file. A host value for one of them names something that does not exist
    # inside the container — a path that is not mounted, or a loopback address
    # where nothing listens — so forwarding it would break every command
    # instead of configuring one.
    OMNESIS_CONFIG_DIR|OMNESIS_GATEWAY_URL|OMNESIS_GATEWAY_PORT) continue ;;
    OMNESIS_DB_PATH|OMNESIS_INDEX_DB_PATH|OMNESIS_ANALYTICS_DB_PATH) continue ;;
    OMNESIS_LOG_FILE|OMNESIS_TLS_CERT|OMNESIS_TLS_KEY) continue ;;
    # What this launcher tells the container about itself is this launcher's
    # to say.
    OMNESIS_DOCKER_HOST_RESTART|OMNESIS_DOCKER_LAUNCHER) continue ;;
    OMNESIS_HOST_HOME|OMNESIS_HOST_CWD|OMNESIS_DOCKER_SHARE_REQUEST) continue ;;
    # The Access service token is the collector container's, set in its compose
    # environment. Forwarding a host copy would put the secret on the docker
    # command line, where any local user can read it, and the secret file names
    # a host path the container does not mount.
    OMNESIS_ACCESS_CLIENT_SECRET|OMNESIS_ACCESS_CLIENT_SECRET_FILE) continue ;;
  esac
  # A value containing a newline makes `env` look like it listed another
  # variable; the default keeps that from ending the run under `set -u`.
  eval "VALUE=\${$NAME-}"
  set -- "$@" --env "$NAME=$VALUE"
done
[ "$SECURE" = 0 ] || set -- "$@" --env OMNESIS_DOCKER_HOST_RESTART=1
[ "$SOURCES" = 0 ] || set -- "$@" --env "OMNESIS_HOST_HOME=$HOME" --env "OMNESIS_HOST_CWD=$PWD"
[ "$SHARE_OFFER" = 0 ] || set -- "$@" --env OMNESIS_DOCKER_SHARE_REQUEST=1

if [ "$UPDATE" = 1 ]; then
  set -- "$@" updater
else
  set -- "$@" "$SERVICE" omnesis
fi
while [ "$ARG_COUNT" -gt 0 ]; do
  ARG="$1"; shift; set -- "$@" "$ARG"
  ARG_COUNT=$((ARG_COUNT - 1))
done

if [ "$UPDATE" = 1 ]; then
  exec docker compose -f "$COMPOSE_FILE" --progress quiet --profile update run --rm --no-deps $TTY_FLAG "$@"
fi
service_running() {
  docker compose -f "$COMPOSE_FILE" ps --status running --services 2>/dev/null | grep -qx "$SERVICE"
}
if [ "$SECURE" = 1 ]; then
  RESTART_REQUEST="$(dirname "$COMPOSE_FILE")/secure-restart"
  rm -f "$RESTART_REQUEST"
  SECURE_STATUS=0
  if service_running; then
    docker compose -f "$COMPOSE_FILE" exec $TTY_FLAG "$@" || SECURE_STATUS=$?
  else
    docker compose -f "$COMPOSE_FILE" --progress quiet run --rm --no-deps $TTY_FLAG "$@" || SECURE_STATUS=$?
  fi
  if [ "$SECURE_STATUS" != 0 ] || [ ! -f "$RESTART_REQUEST" ]; then
    rm -f "$RESTART_REQUEST"
    exit "$SECURE_STATUS"
  fi
  # Service names only: the request is read from a directory the containers
  # write to, so nothing else in it may become an argument.
  RESTART_SERVICES="$(grep -Ex 'gateway|collector' "$RESTART_REQUEST" | tr '\n' ' ' | sed 's/ *$//' || true)"
  rm -f "$RESTART_REQUEST"
  [ -n "$RESTART_SERVICES" ] || exit 0
  # Progress, not output: a program reading this command's output (it is JSON
  # whenever that output is not a terminal) gets the two documents alone.
  printf '\nRestarting %s from this machine so the keyring takes effect...\n' "$RESTART_SERVICES" >&2
  # shellcheck disable=SC2086
  if ! docker compose -f "$COMPOSE_FILE" restart $RESTART_SERVICES; then
    printf 'omnesis secure: the restart failed. Restart from this machine with: docker compose -f %s restart %s\nthen check the result with: omnesis secure --verify\n' "$COMPOSE_FILE" "$RESTART_SERVICES" >&2
    exit 1
  fi
  if service_running; then
    exec docker compose -f "$COMPOSE_FILE" exec $TTY_FLAG "$SERVICE" omnesis secure --verify
  fi
  exec docker compose -f "$COMPOSE_FILE" --progress quiet run --rm --no-deps $TTY_FLAG "$SERVICE" omnesis secure --verify
fi
if [ "$SHARE_OFFER" = 1 ]; then
  rm -f "$SHARE_REQUEST"
  SHARE_STATUS=0
  if service_running; then
    docker compose -f "$COMPOSE_FILE" exec $TTY_FLAG "$@" || SHARE_STATUS=$?
  else
    docker compose -f "$COMPOSE_FILE" run --rm --no-deps $TTY_FLAG "$@" || SHARE_STATUS=$?
  fi
  [ -f "$SHARE_REQUEST" ] || exit "$SHARE_STATUS"
  # The request comes from a directory the containers write to: the folder is
  # checked and shown to the operator before anything is mounted, and the
  # command run again is only ever another `sources add` in the container.
  SHARE_PATH=""
  set --
  while IFS= read -r SHARE_LINE; do
    case "$SHARE_LINE" in
      path=*) [ -n "$SHARE_PATH" ] || SHARE_PATH="${SHARE_LINE#path=}" ;;
      arg=*) set -- "$@" "${SHARE_LINE#arg=}" ;;
    esac
  done < "$SHARE_REQUEST"
  rm -f "$SHARE_REQUEST"
  case "$SHARE_PATH" in /*) ;; *) exit "$SHARE_STATUS" ;; esac
  # The CLI left the explanation to this launcher, so a folder that is not
  # here either is said in full.
  [ -e "$SHARE_PATH" ] || { printf '%s does not exist on this machine.\n' "$SHARE_PATH" >&2; exit "$SHARE_STATUS"; }
  printf '\n%s is a folder on this machine. The collector runs in a container\nthat sees only the folders shared with it.\n' "$SHARE_PATH" >/dev/tty
  printf 'Share %s with the collector, read-only? [Y/n] ' "$SHARE_PATH" >/dev/tty
  IFS= read -r SHARE_REPLY </dev/tty || SHARE_REPLY=n
  case "$SHARE_REPLY" in
    ''|y|Y|yes|YES|Yes) ;;
    *) printf 'Not shared. Share it later with: omnesis folders share %s\n' "'$SHARE_PATH'"; exit "$SHARE_STATUS" ;;
  esac
  folders_share "$SHARE_PATH" || exit 1
  if [ "${1:-}" != sources ] || [ "${2:-}" != add ]; then
    printf '%s\n' "Run the command again to finish adding the source."
    exit 0
  fi
  printf '%s\n' "Picking the add up again..."
  OMNESIS_ADD_WAIT_SECONDS=120 exec "$0" "$@"
fi
if service_running; then
  exec docker compose -f "$COMPOSE_FILE" exec $TTY_FLAG "$@"
fi
exec docker compose -f "$COMPOSE_FILE" --progress quiet run --rm --no-deps $TTY_FLAG "$@"
WRAPPER_EOF
}

# Building the images needs about this much free where Docker keeps them: the
# workspace install, its compiled closure and every image's layers land there
# together, and a builder that runs out fails while exporting an image, with a
# containerd mount error that does not say the disk is full. Measured: a 20 GB
# Ubuntu host with about 15 GB free failed exporting the first image; one with
# about 31 GB free built all three. OMNESIS_DOCKER_BUILD_DISK_GB states another
# requirement, 0 to skip the check.
DOCKER_BUILD_DISK_GB="${OMNESIS_DOCKER_BUILD_DISK_GB:-25}"

# Refuse a --build whose Docker storage cannot hold it, before anything is
# written. A daemon whose storage this shell cannot see (Docker Desktop's VM, a
# remote context) is not checked.
docker_require_build_disk() {
  [ "$DOCKER_BUILD_FLAG" = 1 ] || return 0
  case "$DOCKER_BUILD_DISK_GB" in ''|*[!0-9]*|0) return 0 ;; esac
  BUILD_DISK_ROOT="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  [ -n "$BUILD_DISK_ROOT" ] && [ -d "$BUILD_DISK_ROOT" ] || return 0
  BUILD_DISK_KB="$(df -Pk "$BUILD_DISK_ROOT" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$BUILD_DISK_KB" in ''|*[!0-9]*) return 0 ;; esac
  BUILD_DISK_FREE_GB=$((BUILD_DISK_KB / 1048576))
  [ "$BUILD_DISK_FREE_GB" -lt "$DOCKER_BUILD_DISK_GB" ] || return 0
  fail "Building the images needs about ${DOCKER_BUILD_DISK_GB} GB free where Docker stores them ($BUILD_DISK_ROOT), and it has ${BUILD_DISK_FREE_GB} GB. Free space (\`docker builder prune\` removes build cache) or grow the disk, then re-run. Nothing was built. OMNESIS_DOCKER_BUILD_DISK_GB=0 skips this check."
}

# Pulling a release's images needs about this much free where Docker keeps
# them: the images take about 2 GB unpacked, and the downloads and the
# databases the gateway then creates need room beside them. Measured: a host
# with 400 MB free failed extracting the first layer, with a containerd mount
# error. OMNESIS_DOCKER_PULL_DISK_GB states another requirement, 0 to skip it.
DOCKER_PULL_DISK_GB="${OMNESIS_DOCKER_PULL_DISK_GB:-4}"

# Refuse a pull Docker's storage cannot hold, before anything is written. A
# host that already has every image at this tag pulls nothing, and a daemon
# whose storage this shell cannot see (Docker Desktop's VM, a remote context)
# is not checked.
docker_require_pull_disk() {
  [ "$DOCKER_BUILD_FLAG" = 0 ] || return 0
  case "$DOCKER_PULL_DISK_GB" in ''|*[!0-9]*|0) return 0 ;; esac
  PULL_DISK_MISSING=0
  for PULL_DISK_SERVICE in $(docker_pull_services); do
    docker image inspect "$IMAGE_REPO/$(docker_service_image "$PULL_DISK_SERVICE"):$IMAGE_TAG" >/dev/null 2>&1 || PULL_DISK_MISSING=1
  done
  [ "$PULL_DISK_MISSING" = 1 ] || return 0
  docker_disk_free_gb || return 0
  [ "$DISK_FREE_GB" -lt "$DOCKER_PULL_DISK_GB" ] || return 0
  fail "Pulling the $IMAGE_TAG images needs about ${DOCKER_PULL_DISK_GB} GB free where Docker stores them ($DISK_FREE_ROOT), and it has ${DISK_FREE_GB} GB. Free space (docker system prune removes unused images and build cache) or grow that disk, then re-run. Nothing was changed. OMNESIS_DOCKER_PULL_DISK_GB=0 skips this check."
}

# Bring the images onto this host. Pulling is the normal path — they are built
# and published per release, so nothing here compiles anything. A pull the
# registry refuses stops the install and names `--build`, rather than silently
# starting a ten-minute compile the operator did not ask for.
docker_fetch_images() {
  if [ "$DOCKER_BUILD_FLAG" = 1 ]; then
    info "Building the images from $DOCKER_BUILD_CONTEXT (a few minutes on first run)..."
    docker compose -f "$COMPOSE_FILE" --profile update build || \
      fail "Building the images failed. Read the output above; the compose file is $COMPOSE_FILE."
    return 0
  fi
  info "Pulling the $IMAGE_TAG images from $IMAGE_REPO..."
  REGISTRY_DIAGNOSTIC="$REGISTRY_TMP_DIR/pull.err"
  DOCKER_PULLED_SERVICES=""
  # A pull opens a hundred or so connections to the registry and its blob
  # store, and Docker gives up on the whole image when one of them is refused.
  # Layers that already landed stay, so another attempt only fetches the rest.
  # A refusal on credentials or a missing tag is final at once.
  REGISTRY_PULL_ATTEMPT=1
  while :; do
    docker_pull_images_once && return 0
    docker_diagnostic_is_auth "$REGISTRY_DIAGNOSTIC" && docker_registry_auth_failure resolved "the required $IMAGE_REPO images at tag $IMAGE_TAG"
    docker_diagnostic_is_missing "$REGISTRY_DIAGNOSTIC" && docker_image_missing_failure "the required $IMAGE_REPO images at tag $IMAGE_TAG"
    docker_diagnostic_is_disk "$REGISTRY_DIAGNOSTIC" && docker_disk_failure
    [ "$REGISTRY_PULL_ATTEMPT" -lt "$DOCKER_PULL_ATTEMPTS" ] || break
    REGISTRY_PULL_WAIT=$((REGISTRY_PULL_ATTEMPT * DOCKER_PULL_RETRY_SECONDS))
    warn "Pulling the images failed (attempt $REGISTRY_PULL_ATTEMPT of $DOCKER_PULL_ATTEMPTS); retrying in ${REGISTRY_PULL_WAIT}s with the layers already downloaded."
    sleep "$REGISTRY_PULL_WAIT"
    REGISTRY_PULL_ATTEMPT=$((REGISTRY_PULL_ATTEMPT + 1))
  done
  if [ -n "$DOCKER_BUILD_CONTEXT" ]; then
    fail "Could not pull the required $IMAGE_REPO images at tag $IMAGE_TAG after $DOCKER_PULL_ATTEMPTS attempts; the output above names the request that failed. Check this host's network connection to the registry and re-run, which keeps the layers already downloaded, or build the images from $DOCKER_BUILD_CONTEXT instead by re-running with --build."
  fi
  fail "Could not pull the required $IMAGE_REPO images at tag $IMAGE_TAG after $DOCKER_PULL_ATTEMPTS attempts; the output above names the request that failed. Check this host's network connection to the registry and re-run, which keeps the layers already downloaded. A checkout of the repository can build the images itself: scripts/install.sh --docker --build."
}

# One pass over the images still to pull, one service at a time, each with a
# line of its own. Compose's own progress is left out: written anywhere but a
# terminal it is a line per layer per state change, hundreds of them, and the
# errors are the only part worth keeping. Those are shown and kept in
# REGISTRY_DIAGNOSTIC for classification. A service pulled by an earlier pass
# is not pulled again.
docker_pull_images_once() {
  : > "$REGISTRY_DIAGNOSTIC"
  set -- $(docker_pull_services)
  PULL_TOTAL=$#
  PULL_INDEX=0
  for PULL_SERVICE in "$@"; do
    PULL_INDEX=$((PULL_INDEX + 1))
    case " $DOCKER_PULLED_SERVICES " in *" $PULL_SERVICE "*) continue ;; esac
    info "  [$PULL_INDEX/$PULL_TOTAL] $(docker_service_image "$PULL_SERVICE"):$IMAGE_TAG"
    if docker compose -f "$COMPOSE_FILE" --profile update pull --quiet "$PULL_SERVICE" 2>"$REGISTRY_DIAGNOSTIC"; then
      DOCKER_PULLED_SERVICES="$DOCKER_PULLED_SERVICES $PULL_SERVICE"
      continue
    fi
    cat "$REGISTRY_DIAGNOSTIC" >&2
    return 1
  done
}

# The services this install pulls, in the order the compose file declares them.
docker_pull_services() {
  [ "$COLLECTOR" = 1 ] || printf 'gateway\n'
  if [ "$DOCKER_COMBINED" = 0 ] && [ "$DOCKER_GATEWAY_ONLY" = 0 ]; then printf 'collector\n'; fi
  printf 'updater\n'
}

# The image a service runs, without the registry, as a pull names it.
docker_service_image() {
  case "$1" in
    gateway) if [ "$DOCKER_COMBINED" = 1 ]; then printf 'omnesis-combined'; else printf 'omnesis-gateway'; fi ;;
    *) printf 'omnesis-%s' "$1" ;;
  esac
}

docker_up() {
  info "Starting the $1 container..."
  docker compose -f "$COMPOSE_FILE" up -d "$1" && return 0
  if [ "$1" = collector ] && [ "$OAUTH_HOST_PORTS" != ephemeral ]; then
    fail "Could not start the collector container. It publishes the OAuth callback ports 3000-3003, which a provider redirects a browser to, so they cannot be moved without re-registering every OAuth client. Free them, or re-run with OMNESIS_OAUTH_HOST_PORTS=ephemeral if this host will never complete an OAuth flow. Logs: docker compose -f $COMPOSE_FILE logs collector"
  fi
  fail "Could not start the $1 container. Check: docker compose -f $COMPOSE_FILE logs $1"
}

# Redeem the pairing code from a throwaway collector container, so the device
# token lands in the collector's own config directory — the one the daemon
# reads when it starts.
docker_collector_pair() {
  set -- pair "$PAIR_CODE" --gateway-url "$PAIR_GATEWAY_URL"
  # An image older than `pair --code-file` takes the code as its argument.
  if "$OMNESIS_BIN" pair --help 2>/dev/null | grep -q -- '--code-file'; then
    # The container reads the private copy as the daemon's user, which is not
    # this one under root; the copy is then handed to that user alone.
    write_pairing_code_tmp "$CONFIG_DIR/collector"
    docker_own_path "$PAIR_CODE_TMP"
    set -- pair --code-file "$PAIR_CODE_TMP" --gateway-url "$PAIR_GATEWAY_URL"
  fi
  if [ -n "$PAIR_FINGERPRINT" ]; then
    set -- "$@" --trust-fingerprint "$PAIR_FINGERPRINT"
  fi
  set -- "$@" --save "$CONFIG_DIR/collector/collector-token"
  info "Pairing with $PAIR_GATEWAY_URL..."
  # The output is shown as it comes and kept, for the name the gateway gave
  # this device: the code may have named it, and otherwise it is the hostname.
  # A pipe has no portable exit status of its own, so the CLI's goes in a file.
  PAIR_OUTPUT="$REGISTRY_TMP_DIR/pair.out"
  PAIR_STATUS_FILE="$REGISTRY_TMP_DIR/pair.status"
  printf '1\n' > "$PAIR_STATUS_FILE"
  if is_promptable; then
    { PAIR_RC=0; "$OMNESIS_BIN" "$@" </dev/tty || PAIR_RC=$?; printf '%s\n' "$PAIR_RC" > "$PAIR_STATUS_FILE"; } | tee "$PAIR_OUTPUT"
  else
    { PAIR_RC=0; "$OMNESIS_BIN" "$@" </dev/null || PAIR_RC=$?; printf '%s\n' "$PAIR_RC" > "$PAIR_STATUS_FILE"; } | tee "$PAIR_OUTPUT"
  fi
  PAIR_STATUS="$(cat "$PAIR_STATUS_FILE")"
  PAIR_ESC="$(printf '\033')"
  DOCKER_DEVICE_NAME="$(tr -d '\r' < "$PAIR_OUTPUT" 2>/dev/null | sed "s/$PAIR_ESC\[[0-9;]*m//g" \
    | sed -n 's/^Paired as \(.*\) (collector) id=.*$/\1/p' | head -n 1)"
  [ -z "$PAIR_CODE_TMP" ] || rm -f "$PAIR_CODE_TMP"
  PAIR_OK=0; [ "$PAIR_STATUS" = 0 ] && PAIR_OK=1
  if [ "$PAIR_OK" = 0 ]; then
    RETRY_FLAGS="--docker --collector --gateway-url $PAIR_GATEWAY_URL"
    if [ -n "$PAIR_FINGERPRINT" ]; then
      RETRY_FLAGS="$RETRY_FLAGS --trust-fingerprint $PAIR_FINGERPRINT"
    fi
    # 64 is EXIT_GATEWAY_DOWN: the redeem never reached the gateway, so the code
    # was not consumed. Same reasoning as the non-Docker collector path.
    if [ "$PAIR_STATUS" = 64 ]; then
      fail "Pairing failed — the gateway could not be reached, so no container was started and your code was not used. Fix reachability (see the address above), then re-run with $RETRY_FLAGS --code <code>."
    fi
    fail "Pairing failed — no container was started. A code is single-use and short-lived: mint a fresh one on the gateway host (omnesis devices pair --kind collector) and re-run with $RETRY_FLAGS --code <code>."
  fi
}

# A collector-only host reads the .env in its own config directory, while the
# compose project's .env sits beside the compose file one level up. So the
# keyring wiring this run armed is written to the collector's too — without it
# the daemon would open plaintext secret files beside sealed ones. A gateway
# host needs none of this: its collector shares the gateway's directory.
docker_propagate_keyring() {
  [ "$COLLECTOR" = 1 ] || return 0
  [ "$KEYRING_READY" = 1 ] || return 0
  [ "$KEYRING_BACKEND" = passphrase ] || return 0
  COLLECTOR_ENV="$CONFIG_DIR/collector/.env"
  ( umask 077; touch "$COLLECTOR_ENV" )
  chmod 600 "$COLLECTOR_ENV" 2>/dev/null || true
  grep -q '^OMNESIS_SECRET_STORE=' "$COLLECTOR_ENV" 2>/dev/null || \
    printf 'OMNESIS_SECRET_STORE=passphrase\n' >> "$COLLECTOR_ENV"
  grep -q '^OMNESIS_KEYRING_PASSPHRASE_FILE=' "$COLLECTOR_ENV" 2>/dev/null || \
    printf 'OMNESIS_KEYRING_PASSPHRASE_FILE=%s\n' "$KEYRING_CRED_FILE" >> "$COLLECTOR_ENV"
  docker_own_path "$COLLECTOR_ENV"
}

# A host that only collects has no gateway and no admin token: its CLI holds a
# collector token alone, so sources and status are run where the gateway is.
print_docker_collector_banner() {
  echo ""
  printf ''"$C_BOLD"''"$C_GREEN"'Collector container is running.'"$C_RESET"'\n'
  echo ""
  echo "  Gateway:  $PAIR_GATEWAY_URL"
  [ -z "$DOCKER_DEVICE_NAME" ] || echo "  Device:   $DOCKER_DEVICE_NAME"
  echo "  Token:    $CONFIG_DIR/collector/collector-token"
  print_collector_encryption_line
  echo ""
  printf ''"$C_BOLD"'Add a source'"$C_RESET"' — on the gateway host, or in the portal at %s/portal/:\n' "$PAIR_GATEWAY_URL"
  echo ""
  if [ -n "$DOCKER_DEVICE_NAME" ]; then
    echo "    omnesis sources add --device '$DOCKER_DEVICE_NAME'"
  else
    echo "    omnesis sources add --device <this collector>    # omnesis devices list names it"
  fi
  echo ""
  echo "  This host holds a collector token, not the gateway's admin token, so source,"
  echo "  device and status commands run on the gateway host."
  echo ""
  echo "  Compose file:  $COMPOSE_FILE  (image tag: $IMAGE_TAG)"
  echo "  Stop:          docker compose -f $COMPOSE_FILE down"
  echo "  Logs:          docker compose -f $COMPOSE_FILE logs -f"
  echo "  Update later:  omnesis update"
  echo ""
  printf ''"$C_BOLD"'What a container cannot do:'"$C_RESET"'\n'
  echo ""
  echo "  - The Apple sources (Notes, Messages, Calendar, ...) read macOS databases"
  echo "    that do not exist in a Linux container. Run a native collector on the Mac"
  echo "    and pair it with the same gateway. On this machine it installs beside this"
  echo "    Docker install, with its own command (omnesis-collector), config directory"
  echo "    and device:"
  echo ""
  if [ -n "$PAIR_FINGERPRINT" ]; then
    echo "      curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\"
    echo "        --gateway-url $PAIR_GATEWAY_URL \\"
    echo "        --trust-fingerprint $PAIR_FINGERPRINT"
  else
    echo "      curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\"
    echo "        --gateway-url $PAIR_GATEWAY_URL"
  fi
  if [ "$KEYRING_READY" = 1 ]; then
    echo ""
    echo "  - A container has no OS keyring: encryption at rest runs on the passphrase"
    echo "    backend, sealed by $KEYRING_CRED_FILE (keep it, and keep it mode 0600)."
    [ "$RECOVERY_CODE_SHOWN" = 0 ] || echo "    The recovery code shown above recovers your data if that file is lost."
  fi
  print_path_hints
  echo ""
}

print_docker_banner() {
  if [ "$COLLECTOR" = 1 ]; then
    print_docker_collector_banner
    return 0
  fi
  print_mac_server_guidance
  echo ""
  printf ''"$C_BOLD"''"$C_GREEN"'Omnesis is running in Docker.'"$C_RESET"'\n'
  echo ""
  print_portal_lines "https://$PORTAL_HOST:$GATEWAY_PORT/portal/"
  if [ -n "$TLS_CERT_PATH" ]; then
    echo "  Certificate: $TLS_CERT_PATH (sha256:$TLS_FINGERPRINT)"
    if [ "$TS_RENEW_WANTED" = 1 ] && [ "$TS_RENEW_KIND" != none ]; then
      echo "           Issued by Tailscale on this host and renewed here daily; the gateway picks"
      echo "           each renewal up within the hour, or at once with: omnesis tls reload"
    elif [ "$TS_RENEW_WANTED" = 1 ]; then
      echo "           Issued by Tailscale on this host. Renew it before it expires by running"
      echo "           $TS_RENEW_SCRIPT (the gateway picks the renewal up within the hour)."
    else
      echo "           Renew it in place with the tool that issued it; the gateway picks the"
      echo "           renewal up within the hour, or at once with: omnesis tls reload"
    fi
  fi
  echo ""
  print_trust_warning
  # The host's omnesis is the wrapper docker_write_wrapper wrote: each command
  # runs in the gateway container, so nothing is to be entered by hand.
  if [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
    printf ''"$C_BOLD"'Pair a collector'"$C_RESET"' — in this terminal, as usual:\n'
    echo ""
    echo "    omnesis devices pair --kind collector"
  else
    printf ''"$C_BOLD"'Add your first source'"$C_RESET"' — in this terminal, as usual:\n'
    echo ""
    echo "    omnesis sources add gmail"
  fi
  echo "    omnesis status"
  echo ""
  case "$OMNESIS_BIN" in
    "$HOME"/*) OMNESIS_BIN_SHOWN="~/${OMNESIS_BIN#"$HOME"/}" ;;
    *) OMNESIS_BIN_SHOWN="$OMNESIS_BIN" ;;
  esac
  echo "  The omnesis command here ($OMNESIS_BIN_SHOWN) runs each one inside the gateway"
  echo "  container for you; there is no container to open or enter."
  echo ""
  print_phone_lines
  print_browser_lines
  print_agent_certificate_lines
  echo "  Compose file:  $COMPOSE_FILE  (image tag: $IMAGE_TAG)"
  echo "  Stop:          docker compose -f $COMPOSE_FILE down"
  echo "  Logs:          docker compose -f $COMPOSE_FILE logs -f"
  echo "  Update later:  omnesis update"
  echo ""
  printf ''"$C_BOLD"'What a container cannot do:'"$C_RESET"'\n'
  echo ""
  echo "  - The Apple sources (Notes, Messages, Calendar, ...) read macOS databases"
  echo "    that do not exist in a Linux container. Run a native collector on the Mac"
  echo "    and pair it with this gateway. On this machine it installs beside this"
  echo "    Docker install, with its own command (omnesis-collector), config directory"
  echo "    and device, and mints its pairing code here:"
  echo ""
  echo "      curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\"
  if [ -n "$TLS_PRIMARY_NAME" ]; then
    echo "        --gateway-url https://$TLS_PRIMARY_NAME:$GATEWAY_PORT"
  else
    print_docker_self_signed_join
  fi
  echo ""
  # Host networking puts a container on the LAN only where the daemon runs on
  # this host's own network stack: Linux. Elsewhere the tip has no use.
  if [ "$DOCKER_NETWORK" = bridge ] && [ "$PLATFORM" = linux ]; then
    echo "  - Multicast does not cross the Docker bridge. For Linux LAN discovery,"
    echo "    use --docker-network host; collectors can always use --gateway-url."
  fi
  if [ "$KEYRING_READY" = 1 ]; then
    echo "  - A container has no OS keyring: encryption at rest runs on the passphrase"
    echo "    backend, sealed by $KEYRING_CRED_FILE (keep it, and keep it mode 0600)."
    [ "$RECOVERY_CODE_SHOWN" = 0 ] || echo "    The recovery code shown above recovers your data if that file is lost."
  else
    echo "  - A container has no OS keyring, so nothing is encrypted at rest yet. Arm"
    echo "    the passphrase backend with: omnesis secure"
  fi
  if [ "$DOCKER_GATEWAY_ONLY" = 0 ]; then
    echo "  - The collector container sees only $CONFIG_DIR and the folders shared"
    echo "    with it. A source that reads a folder on this machine (an Obsidian vault,"
    echo "    a mail archive) offers to share it; or: omnesis folders share <path>"
  fi
  print_path_hints
  echo ""
}

# A native install does not go away because a Docker one arrives: its service
# units keep running ~/.local/bin/omnesis against its config directory, which
# this run is about to replace with the Docker launcher and take over. So a
# Docker install is refused while one is in use here, with the way out named,
# rather than leaving two installs sharing one command and one device token.
# A native collector installed beside an earlier Docker install has its own
# command and config directory, and is no reason to stop.
docker_refuse_native_install() {
  DOCKER_MARKED=0
  [ "$(cat "$CONFIG_DIR/install-method" 2>/dev/null)" != docker ] || DOCKER_MARKED=1
  NATIVE_LAUNCHER_HERE=0
  if [ -f "$HOME/.local/bin/omnesis" ] && [ "$(sed -n 2p "$HOME/.local/bin/omnesis" 2>/dev/null)" != "$DOCKER_LAUNCHER_MARKER" ]; then
    NATIVE_LAUNCHER_HERE=1
  fi
  if [ -n "$REGISTERED_BEFORE_RUN" ] && ! beside_docker_shim_present; then
    fail "This machine runs a native Omnesis install:$REGISTERED_BEFORE_RUN service registered, run by $HOME/.local/bin/omnesis. A Docker install would replace that command and take over its config directory ($CONFIG_DIR), so nothing was changed. Remove the native install first — omnesis uninstall (its data stays unless --purge) — then re-run this line. A native collector for the macOS sources can be installed again afterwards: it installs beside the Docker install with its own command, omnesis-collector."
  fi
  if [ "$DOCKER_MARKED" = 0 ] && [ -f "$CONFIG_DIR/collector-token" ] && [ ! -f "$CONFIG_DIR/omnesis.db" ]; then
    fail "$CONFIG_DIR holds a native collector's device token (collector-token) and no gateway. The Docker install's collector would authenticate as that device, so nothing was changed. Move it aside first — omnesis uninstall --purge, or point this Docker install at another directory with OMNESIS_CONFIG_DIR — then re-run this line."
  fi
  if [ "$DOCKER_MARKED" = 0 ] && [ -f "$CONFIG_DIR/omnesis.db" ]; then
    # `omnesis uninstall` of a Docker install keeps its data and its .env,
    # which records the image tag; a native install never writes that.
    if grep -q '^OMNESIS_IMAGE_TAG=' "$CONFIG_DIR/.env" 2>/dev/null; then
      info "Using the data an earlier Docker install left in $CONFIG_DIR."
    else
      fail "$CONFIG_DIR already holds a native gateway's corpus. Use a separate OMNESIS_CONFIG_DIR for Docker or explicitly move the library first."
    fi
  fi
  if [ "$NATIVE_LAUNCHER_HERE" = 1 ] && [ "$DOCKER_MARKED" = 0 ]; then
    warn "$HOME/.local/bin/omnesis is replaced by the Docker install's launcher."
  fi
  return 0
}

# One line turns this host into an Omnesis machine running in containers.
# Use the existing project's exact file and service list before replacing it.
# A split collector must stop before a combined process can open its state.
docker_validate_topology_transition() {
  PREVIOUS_COMPOSE="$CONFIG_DIR/docker-compose.yml"
  [ -f "$PREVIOUS_COMPOSE" ] || return 0
  PREVIOUS_SERVICES="$(docker compose -f "$PREVIOUS_COMPOSE" config --services)" ||
    fail "Could not inspect $PREVIOUS_COMPOSE. Repair the existing Compose project before changing its topology."
  if printf '%s\n' "$PREVIOUS_SERVICES" | grep -qx gateway; then
    [ "$COLLECTOR" = 0 ] || fail "This config directory holds a Docker gateway. A collector-only installation needs a separate OMNESIS_CONFIG_DIR; changing roles here would mix gateway and remote collector state."
  else
    [ "$COLLECTOR" = 1 ] || fail "This config directory holds a collector-only Docker installation. A gateway needs a separate OMNESIS_CONFIG_DIR; changing roles here does not migrate its state."
  fi
}

docker_prepare_topology_transition() {
  [ -f "$PREVIOUS_COMPOSE" ] || return 0
  if [ "$DOCKER_COMBINED" = 1 ] || [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
    if printf '%s\n' "$PREVIOUS_SERVICES" | grep -qx collector; then
      info "Stopping the previous project's separate collector before changing topology..."
      docker compose -f "$PREVIOUS_COMPOSE" stop -t 90 collector || fail "Could not stop the previous collector; the existing Compose file was preserved."
      docker compose -f "$PREVIOUS_COMPOSE" rm -f collector || fail "Could not remove the stopped collector; the existing Compose file was preserved."
    fi
  fi
}

# A host that only collects and is paired already keeps its device on a
# re-run. The token its collector holds is this machine's identity on the
# gateway: redeeming another code would make it a new device and leave the old
# one, with its sources, behind. A --code given anyway, or a gateway other
# than the one it is paired with, pairs again.
docker_collector_paired_here() {
  [ "$COLLECTOR" = 1 ] && [ -z "$PAIR_CODE" ] || return 1
  [ -s "$CONFIG_DIR/collector/collector-token" ] || return 1
  PAIRED_STATE="$CONFIG_DIR/collector/collector-pairing-state.json"
  PAIRED_URL="$(sed -n 's/^[[:space:]]*"gatewayUrl"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PAIRED_STATE" 2>/dev/null | head -n 1)"
  [ -z "$PAIRED_URL" ] || [ "$PAIRED_URL" = "$PAIR_GATEWAY_URL" ] || return 1
  DOCKER_DEVICE_NAME="$(sed -n 's/^[[:space:]]*"deviceName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PAIRED_STATE" 2>/dev/null | head -n 1)"
  return 0
}

# Without a terminal, a Docker run reaches its first question only once every
# image is pulled. A question with a default takes it, as Enter would; one
# without (a collector's pairing code) is checked here, before anything is
# pulled or written, so the refusal names its flag and changes nothing.
docker_require_unattended_answers() {
  is_promptable && return 0
  if [ "$COLLECTOR" = 1 ] && [ -z "$PAIR_CODE" ] && ! docker_collector_paired_here; then
    fail "No terminal to ask for this collector's pairing code, so nothing was pulled or changed. Re-run with --code <code>, minted on the gateway host with: omnesis devices pair --kind collector"
  fi
}

# A first Docker install that stops before anything runs — the images would
# not pull, the pairing code was refused — leaves nothing it wrote behind: no
# compose file, launcher or install marker that would tell the next install
# (or a native one) that Docker runs Omnesis here. The .env goes too unless
# this run armed a keyring, whose wiring it records; keys, certificates and a
# passphrase file stay, and the images already pulled stay to make the re-run
# fast. An install that existed before this run is never undone, and once a
# container is started the run is past undoing: its logs are what to read.
DOCKER_UNDO=0
docker_arm_undo() {
  DOCKER_UNDO=0
  [ ! -f "$CONFIG_DIR/docker-compose.yml" ] || return 0
  DOCKER_UNDO=1
  DOCKER_UNDO_ENV=0; [ -e "$CONFIG_DIR/.env" ] || DOCKER_UNDO_ENV=1
  DOCKER_UNDO_COLLECTOR_ENV=0; [ -e "$CONFIG_DIR/collector/.env" ] || DOCKER_UNDO_COLLECTOR_ENV=1
  DOCKER_UNDO_LAUNCHER=0; [ -e "$HOME/.local/bin/omnesis" ] || DOCKER_UNDO_LAUNCHER=1
  DOCKER_UNDO_TLS_DIR=0; [ -e "$CONFIG_DIR/tls" ] || DOCKER_UNDO_TLS_DIR=1
}

docker_undo_fresh_install() {
  [ "${DOCKER_UNDO:-0}" = 1 ] || return 0
  DOCKER_UNDO=0
  DOCKER_UNDONE=""
  for UNDO_PATH in "$CONFIG_DIR/docker-compose.yml" "$CONFIG_DIR/install-method"; do
    [ -e "$UNDO_PATH" ] || continue
    rm -f "$UNDO_PATH" && DOCKER_UNDONE="$DOCKER_UNDONE $UNDO_PATH"
  done
  if [ "$DOCKER_UNDO_LAUNCHER" = 1 ] && [ -e "$HOME/.local/bin/omnesis" ]; then
    rm -f "$HOME/.local/bin/omnesis" && DOCKER_UNDONE="$DOCKER_UNDONE $HOME/.local/bin/omnesis"
  fi
  if [ "${KEYRING_READY:-0}" != 1 ]; then
    if [ "$DOCKER_UNDO_ENV" = 1 ] && [ -e "$CONFIG_DIR/.env" ]; then
      rm -f "$CONFIG_DIR/.env" && DOCKER_UNDONE="$DOCKER_UNDONE $CONFIG_DIR/.env"
    fi
    if [ "$DOCKER_UNDO_COLLECTOR_ENV" = 1 ] && [ -e "$CONFIG_DIR/collector/.env" ]; then
      rm -f "$CONFIG_DIR/collector/.env" && DOCKER_UNDONE="$DOCKER_UNDONE $CONFIG_DIR/collector/.env"
    fi
  fi
  # Directories this run made and left empty.
  [ "$DOCKER_UNDO_TLS_DIR" = 0 ] || rmdir "$CONFIG_DIR/tls" 2>/dev/null || true
  [ -n "$DOCKER_UNDONE" ] || return 0
  printf '\033[1;33m[omnesis]\033[0m %s\n' "This first install did not finish, so what it wrote is removed again:$DOCKER_UNDONE. Re-run the installer once the problem above is fixed." >&2
}

# An installer re-run that moves an install to another release — the
# documented upgrade for a release older than `omnesis update` — leaves the
# release it came from behind, a gigabyte or more an image. Once the new one is
# running, exactly this install's release images at that previous tag go, as
# `omnesis update` removes them after its own move. Docker refuses an image a
# container still uses, so another install's stays.
DOCKER_PREVIOUS_TAG=""
# The previous tag is the one the .env file records and the one this install's
# containers still run: a run stopped after writing the new .env (before its
# containers moved) leaves those two different, and the next run removes both.
docker_previous_tags() {
  [ -f "$CONFIG_DIR/docker-compose.yml" ] || return 0
  PREVIOUS_RECORDED="$(dotenv_value OMNESIS_IMAGE_TAG 2>/dev/null || true)"
  [ -z "$PREVIOUS_RECORDED" ] || printf '%s\n' "$PREVIOUS_RECORDED"
  PREVIOUS_IMAGES="$(docker ps -a --filter "label=com.docker.compose.project=${COMPOSE_PROJECT:-$(docker_project_name)}" \
    --format '{{.Image}}')" || fail "Cannot check the running Docker image versions."
  printf '%s\n' "$PREVIOUS_IMAGES" | while IFS= read -r PREVIOUS_RUNNING; do
    case "$PREVIOUS_RUNNING" in "$IMAGE_REPO"/omnesis-*:*) printf '%s\n' "${PREVIOUS_RUNNING##*:}" ;; esac
  done
  # An update keeps an image a container still used (the updater it ran from)
  # and records it for the next update; a re-run of this installer may come
  # first, and takes those tags back too.
  for PREVIOUS_PENDING in $(docker_pending_cleanup_images); do
    printf '%s\n' "${PREVIOUS_PENDING##*:}"
  done
}
# The release images of this install that an update recorded as kept, one per
# line: only references in this install's repositories, so an edited record
# cannot name anything else.
docker_pending_cleanup_images() {
  [ -f "$CONFIG_DIR/update-image-cleanup.json" ] || return 0
  PENDING_REPO_RE="$(printf '%s' "$IMAGE_REPO" | sed 's/[.]/\\./g')"
  grep -oE "\"$PENDING_REPO_RE/omnesis-(gateway|collector|combined|updater):[A-Za-z0-9][A-Za-z0-9._-]*\"" \
    "$CONFIG_DIR/update-image-cleanup.json" 2>/dev/null | tr -d '"' || true
}
# Drop the update's record of kept images once none of them is left.
docker_settle_pending_cleanup() {
  [ -f "$CONFIG_DIR/update-image-cleanup.json" ] || return 0
  for PENDING_IMAGE in $(docker_pending_cleanup_images); do
    ! docker image inspect "$PENDING_IMAGE" >/dev/null 2>&1 || return 0
  done
  rm -f "$CONFIG_DIR/update-image-cleanup.json"
}
docker_remove_previous_images() {
  for PREVIOUS_TAG in $(printf '%s\n' $DOCKER_PREVIOUS_TAG | sort -u); do
    [ "$PREVIOUS_TAG" != "$IMAGE_TAG" ] || continue
    PREVIOUS_REMOVED=""
    PREVIOUS_KEPT=""
    for PREVIOUS_NAME in omnesis-gateway omnesis-collector omnesis-combined omnesis-updater; do
      PREVIOUS_IMAGE="$IMAGE_REPO/$PREVIOUS_NAME:$PREVIOUS_TAG"
      docker image inspect "$PREVIOUS_IMAGE" >/dev/null 2>&1 || continue
      if docker image rm "$PREVIOUS_IMAGE" >/dev/null 2>&1; then
        PREVIOUS_REMOVED="$PREVIOUS_REMOVED $PREVIOUS_NAME"
      else
        PREVIOUS_KEPT="$PREVIOUS_KEPT $PREVIOUS_IMAGE"
      fi
    done
    [ -z "$PREVIOUS_REMOVED" ] || info "Removed the $PREVIOUS_TAG images this install no longer uses:$PREVIOUS_REMOVED."
    [ -z "$PREVIOUS_KEPT" ] || warn "Kept$PREVIOUS_KEPT: a container still uses it. Remove it once nothing does: docker image rm$PREVIOUS_KEPT"
  done
  docker_settle_pending_cleanup
  return 0
}

# Docker hosts need no Node. Compare stable release components as decimal
# strings before writing compose, replacing launchers or pulling images.
docker_require_forward_release() {
  [ -f "$CONFIG_DIR/docker-compose.yml" ] || return 0
  [ -n "$DOCKER_PREVIOUS_TAG" ] || fail "Cannot verify the previous Docker version."
  printf '%s\n' "$DOCKER_PREVIOUS_TAG" | LC_ALL=C awk -v target="${IMAGE_TAG%-local}" '
    {
      sub(/-local$/, "")
      if ($0 !~ /^[0-9]+[.][0-9]+[.][0-9]+$/ || target !~ /^[0-9]+[.][0-9]+[.][0-9]+$/) exit 1
      split($0, before, "[.]")
      split(target, after, "[.]")
      for (i = 1; i <= 3; i++) {
        if (length(before[i]) != length(after[i])) {
          if (length(before[i]) > length(after[i])) exit 1
          break
        }
        if ("v" before[i] > "v" after[i]) exit 1
        if ("v" before[i] < "v" after[i]) break
      }
    }
  ' || fail "Cannot verify a same or newer Docker release. Downgrades are not supported."
}

docker_install() {
  # Everything a Docker install writes into the config directory is owner-only,
  # whatever the account's umask: Ubuntu's 002 would leave the compose file and
  # the install record group-writable, and the doctor's permission check fails.
  umask 077
  ensure_docker
  if [ "$DOCKER_NETWORK" = host ] && [ "$(uname -s)" != Linux ]; then warn "Host networking LAN multicast is supported on Linux; Docker Desktop discovery is not verified."; fi
  docker_socket_facts
  docker_validate_values
  docker_require_writable_dirs
  docker_recorded_passphrase_file
  docker_require_unattended_answers
  docker_runtime_identity
  docker_refuse_foreign_project
  docker_registry_prepare
  docker_refuse_native_install
  docker_resolve_build_context
  docker_resolve_tag
  DOCKER_PREVIOUS_TAG="$(docker_previous_tags)"
  docker_require_forward_release
  docker_require_build_disk
  docker_require_pull_disk
  docker_preflight_images
  docker_validate_topology_transition
  docker_arm_undo
  docker_prepare_dirs
  docker_tls_tailscale
  docker_tls_adopt
  docker_own_path "$TLS_CERT_PATH"
  docker_own_path "$TLS_KEY_PATH"
  docker_own_path "$TLS_CA_PATH"
  docker_tls_prepare
  docker_self_signed_names
  docker_prepare_topology_transition
  docker_write_compose
  docker_write_wrapper
  docker_record_method
  docker_tls_renewal_install
  docker_fetch_images
  docker_probe_socket_group
  # Like every command, this records the host's network for the gateway
  # (host-network), before the gateway first starts.
  INSTALLED_VERSION="$("$OMNESIS_BIN" --version 2>/dev/null || true)"
  info "Installed: ${INSTALLED_VERSION:-(version unavailable)}"
  # The catalog answers from the image, so the question can be asked — and
  # answered — before anything is started. Its JSON is read with the Node in
  # the image just pulled, since this host needs none of its own.
  DOCKER_NODE_TAG="$IMAGE_TAG"
  choose_embedder final
  # Before the first boot, so a corpus that is going to be encrypted is born
  # that way rather than migrated into it.
  setup_keyring_init
  setup_keyring_migrate
  docker_propagate_keyring
  if [ "$COLLECTOR" = 1 ]; then
    setup_collector_storage_keys
    if docker_collector_paired_here; then
      info "This collector is paired already ($CONFIG_DIR/collector/collector-token), so it keeps that device${DOCKER_DEVICE_NAME:+ ($DOCKER_DEVICE_NAME)}. Re-run with --code <code> to pair it again as a new device."
    else
      read_pairing_code collector
      docker_collector_pair
    fi
    DOCKER_UNDO=0
    docker_up collector
    docker_remove_previous_images
    print_docker_banner
    return 0
  fi
  DOCKER_UNDO=0
  docker_up gateway
  if wait_for_gateway; then
    GATEWAY_HEALTHY=1
    if [ "$DOCKER_COMBINED" = 0 ] && [ "$DOCKER_GATEWAY_ONLY" = 0 ]; then docker_up collector; fi
    docker_remove_previous_images
    install_model
  else
    # Compose holds the collector until the gateway is healthy, so starting it
    # now lets it follow the gateway once that recovers.
    if [ "$DOCKER_COMBINED" = 0 ] && [ "$DOCKER_GATEWAY_ONLY" = 0 ]; then docker_up collector; fi
    fail_unhealthy_gateway
  fi
  print_docker_banner
}

# ── Step 7: the next step, then the optional follow-ons ──────────────────────

# Every banner closes with the same PATH advice: whatever this run had to put
# on PATH itself will not be there in the operator's next shell.
print_path_hints() {
  warn_path_shadow
  if [ -n "$PATH_HINT_DIR" ]; then
    echo ""
    print_path_hint "$PATH_HINT_DIR"
  fi
}

# Check the path inherited from the invoking shell, not the temporary PATH this
# process extended for itself. An earlier stale command can otherwise make a
# successful install look like it did not update.
warn_path_shadow() {
  [ -n "${OMNESIS_BIN:-}" ] || return 0
  PATH_COMMAND="$(PATH="$ORIGINAL_PATH" command -v "$NATIVE_CMD" 2>/dev/null || true)"
  [ -n "$PATH_COMMAND" ] || return 0
  case "$PATH_COMMAND" in
    "$OMNESIS_BIN"|"$HOME/.local/bin/$NATIVE_CMD") return 0 ;;
  esac
  if [ -x "$HOME/.local/bin/$NATIVE_CMD" ]; then FRESH_COMMAND="$HOME/.local/bin/$NATIVE_CMD"
  else FRESH_COMMAND="$OMNESIS_BIN"; fi
  warn "Your shell resolves '$NATIVE_CMD' to $PATH_COMMAND, ahead of the freshly installed command at $FRESH_COMMAND."
  warn "Put $(dirname "$FRESH_COMMAND") before $(dirname "$PATH_COMMAND") on PATH, or remove the stale command."
}

# The grant the Apple sources need, on the platform that has it. Printed by
# every banner whose machine will run a collector.
print_full_disk_access_hint() {
  [ "$PLATFORM" = darwin ] || return 0
  echo "  Apple sources (Notes, Messages, ...) need Full Disk Access for the"
  echo "  collector — System Settings → Privacy & Security → Full Disk Access."
  echo ""
}

# ── The gateway account ──────────────────────────────────────────────────────
#
# A gateway runs as the login account by default. On Linux with systemd it can
# run as a dedicated account instead (`omnesis service install gateway
# --hardened`), with its state where the login account cannot read it. That is
# a different gateway with fresh state, not this account's gateway moved, so it
# is offered only where there is no gateway of this account's to leave behind,
# and chosen deliberately everywhere else.

# The user-level gateway unit this account registers.
user_gateway_unit() {
  printf '%s' "$HOME/.config/systemd/user/omnesis-gateway.service"
}

# Whether systemd supervises this host, which a dedicated account needs: its
# unit is a system service. A container or a shell without systemd answers no.
systemd_available() {
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl --version >/dev/null 2>&1 || return 1
  [ -d /run/systemd/system ]
}

# The flag combinations a dedicated-account gateway cannot honour, refused
# before anything is installed.
validate_hardened_flags() {
  if [ "$HARDENED_FLAG" = 1 ] && [ "$NO_HARDENED_FLAG" = 1 ]; then
    fail "--hardened and --no-hardened answer the same question two ways; pass one."
  fi
  [ "$HARDENED_FLAG" = 1 ] || return 0
  [ "$DOCKER" = 0 ] || \
    fail "--hardened runs the gateway as a dedicated system account through systemd; --docker runs it in a container. They are different boundaries, not two spellings of one: pick one."
  [ "$CLIENT_ONLY_FLAG" = 0 ] || fail "--hardened applies to a gateway, and --client-only installs none."
  [ "$COLLECTOR" = 0 ] || \
    fail "--hardened applies to the gateway alone: a collector stays under the account whose data it reads. Install the dedicated gateway first, then pair this machine's collector with --collector."
  [ -z "$HARNESS" ] || fail "--hardened applies to a gateway; --$HARNESS connects an agent harness and installs none."
  [ "$NO_SERVICE_FLAG" = 0 ] || fail "--hardened installs the gateway as a system service; --no-service registers none."
  if [ "$KEYRING_PASSPHRASE_FLAG" = 1 ]; then
    case "$KEYRING_PASSPHRASE_FILE" in
      /*) ;;
      *) fail "--keyring-passphrase-file must be an absolute path under --hardened: root copies the passphrase from that path into /etc/omnesis-gateway." ;;
    esac
  fi
  [ "$MKCERT_EXPLICIT" = 0 ] || \
    fail "--mkcert provisions a certificate under your account, which the dedicated gateway account cannot read. A hardened gateway serves its own certificate; for a browser-trusted address, put a reverse proxy in front of it: https://omnesis.dev/docs/setup#public-domain"
}

# Whether a dedicated-account gateway unit is installed on this host. Listed
# through systemd, which sees the root-owned unit a login account cannot read.
dedicated_gateway_installed() {
  systemctl --system list-unit-files omnesis-gateway.service --no-legend 2>/dev/null | grep -q 'omnesis-gateway\.service'
}

hardened_platform_refusal() {
  if [ "$PLATFORM" = darwin ]; then
    fail "--hardened needs Linux with systemd; macOS has no dedicated-account gateway service. Install without it to run the gateway as your user, or use --docker, where the container rather than a separate account separates the gateway from your other programs — a different boundary, not the same protection. See https://omnesis.dev/docs/security#hardened-gateway"
  fi
  fail "--hardened needs systemd supervising this host, and it is not: the dedicated account is a systemd system service. Install without --hardened to run the gateway as your user."
}

choose_gateway_account() {
  DEDICATED_GATEWAY_PRESENT=0
  if [ "$PLATFORM" = linux ] && systemd_available && dedicated_gateway_installed; then
    DEDICATED_GATEWAY_PRESENT=1
    [ "$HARDENED_FLAG" = 1 ] || \
      fail "A dedicated-account gateway is installed on this host (omnesis-gateway.service). A gateway under your account beside it would contend for its port and its devices. Re-run with --hardened to print the command that moves it to this release, or remove it first with 'sudo omnesis-gateway-admin uninstall'; its state stays in /var/lib/omnesis-gateway."
  fi
  if [ "$HARDENED_FLAG" = 1 ]; then
    { [ "$PLATFORM" = linux ] && systemd_available; } || hardened_platform_refusal
    if [ -f "$(user_gateway_unit)" ]; then
      fail "A gateway service of this account is registered ($(user_gateway_unit)). --hardened installs a separate gateway with fresh state under /var/lib/omnesis-gateway: nothing is moved, devices pair again and sources sync again. Keep the current gateway by re-running without --hardened, or remove its service first with 'omnesis service uninstall gateway' and re-run."
    fi
    if [ -f "$CONFIG_DIR/omnesis.db" ]; then
      warn "$CONFIG_DIR holds an earlier gateway's data. The dedicated gateway starts fresh and does not read it; it stays where it is."
    fi
    if [ "$DEDICATED_GATEWAY_PRESENT" = 1 ]; then
      info "A dedicated gateway is already installed here; the command below moves it to this release and keeps its state."
    fi
    WANT_HARDENED=1
  elif [ "$NO_HARDENED_FLAG" = 0 ] && [ "$PLATFORM" = linux ] && [ "$WANT_SERVICE" = 1 ] &&
       [ ! -f "$(user_gateway_unit)" ] && [ ! -f "$CONFIG_DIR/omnesis.db" ] &&
       [ ! -f "$CONFIG_DIR/install-method" ] && is_promptable && systemd_available; then
    # Offered, never assumed: only where it is supported, with a terminal to
    # answer, and with no gateway of this account's (native or Docker) already
    # installed here. A dry-run preview records the unresolved choice without
    # asking or guessing.
    if [ "${1:-}" = preview ]; then ACCOUNT_CHOICE_DEFERRED=1
    else ask_gateway_account; fi
  fi
  if [ "$WANT_HARDENED" = 1 ]; then
    # The dedicated gateway downloads its model into its own state; this
    # account's copy would sit where that gateway cannot read it, so no model
    # is chosen or downloaded here.
    WANT_MODEL=0
  fi
}

ask_gateway_account() {
  echo "" >/dev/tty
  printf 'Which account should run the gateway?\n' >/dev/tty
  printf '\n' >/dev/tty
  printf '   1) Yours (default). Its files are owner-only, so other accounts cannot read\n' >/dev/tty
  printf '      them, but any program you run can.\n' >/dev/tty
  printf '   2) A dedicated system account. A fresh gateway whose state lives under\n' >/dev/tty
  printf '      /var/lib/omnesis-gateway, unreadable by your account, running from a copy\n' >/dev/tty
  printf '      of Omnesis that only root can change. One sudo command installs it; this\n' >/dev/tty
  printf '      installer prints it and runs none. Your collector then pairs with a code\n' >/dev/tty
  printf '      and keeps reading your data as you. It does not protect against root, or\n' >/dev/tty
  printf '      against a compromised gateway.\n' >/dev/tty
  printf '\n' >/dev/tty
  ACCOUNT_TRIES=0
  while [ "$ACCOUNT_TRIES" -lt 5 ]; do
    ACCOUNT_TRIES=$((ACCOUNT_TRIES + 1))
    ANSWER="$(ask_tty "Choice [1]: ")"
    case "${ANSWER:-1}" in
      1) return 0 ;;
      2) WANT_HARDENED=1; return 0 ;;
      *) warn "Enter 1 or 2." ;;
    esac
  done
  fail "No valid answer after $ACCOUNT_TRIES attempts. Re-run with --hardened or --no-hardened."
}

# Print the root command that installs the dedicated-account gateway. That
# gateway runs from a release root fetches and owns, never from this account's
# files, so this account's part is the command, which the CLI renders for the
# release this installer installed; the installer runs no sudo. Nothing is
# registered for this account, and a collector cannot pair itself with a gateway
# whose admin token this account cannot read.
hardened_install() {
  set -- service install gateway --hardened
  if [ "$GATEWAY_PORT" != 7600 ]; then
    set -- "$@" --env "OMNESIS_GATEWAY_PORT=$GATEWAY_PORT"
  fi
  if [ "$WANT_KEYRING" != 1 ]; then
    set -- "$@" --no-keyring
  elif [ "$KEYRING_PASSPHRASE_FLAG" = 1 ]; then
    set -- "$@" --keyring-passphrase-file "$KEYRING_PASSPHRASE_FILE"
  fi
  echo ""
  "$OMNESIS_BIN" "$@" || \
    fail "Could not print the dedicated gateway's install command. The message above names the cause."
}

# The dedicated gateway is administered as root through its admin command, and
# this account's collector joins it with a code like a collector on any other
# machine.
print_hardened_banner() {
  echo ""
  printf ''"$C_BOLD"''"$C_YELLOW"'Omnesis is installed'"$C_RESET"' (the dedicated gateway waits for the root command above):\n'
  echo ""
  echo "  1. Run the command printed above. As root, it fetches this release from the"
  echo "     repository, builds it as a throwaway account, installs it under"
  echo "     /opt/omnesis-gateway where only root can change it, and starts the gateway as a"
  echo "     dedicated account whose state, under /var/lib/omnesis-gateway, this account"
  echo "     cannot read."
  if [ "$WANT_KEYRING" = 1 ]; then
    echo "     Its keys are sealed by a passphrase in /etc/omnesis-gateway, readable by root alone."
  else
    echo "     It runs without encryption at rest (--no-keyring)."
  fi
  echo "  2. Administer that gateway as root:"
  echo ""
  if [ "$WANT_KEYRING" = 1 ]; then
    echo "    sudo omnesis-gateway-admin cli keyring export-recovery --backend passphrase"
  fi
  echo "    sudo omnesis-gateway-admin cli model install $EMBEDDER_ID"
  echo "    sudo omnesis-gateway-admin cli tls status"
  echo "    sudo omnesis-gateway-admin cli devices pair --kind collector"
  echo ""
  if [ "$WANT_KEYRING" = 1 ]; then
    echo "     The first prints a one-time recovery code; store it away from this machine."
  fi
  echo "     'tls status' shows the certificate fingerprint the collector confirms below."
  echo ""
  echo "  3. Pair this account's collector with that code; it keeps reading your data as you:"
  echo ""
  echo "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url https://localhost:$GATEWAY_PORT --trust-fingerprint sha256:<fingerprint> --code <code>"
  echo ""
  echo "  Status:        sudo omnesis-gateway-admin status"
  echo "  Update later:  omnesis update (it prints the root command that moves the dedicated gateway)"
  echo "  https://omnesis.dev/docs/security#hardened-gateway"
  print_path_hints
  echo ""
}

print_mac_server_guidance() {
  [ "$PLATFORM" = darwin ] || return 0
  echo ""
  echo "  Keep this Mac available for your other devices:"
  echo "    Required gateway setup: prevent automatic system sleep while connected to power."
  echo "    A desktop Mac left powered on is a good library host."
  echo "    Desktop: System Settings > Energy (Energy Saver on Sonoma) >"
  echo "      Prevent automatic sleeping when the display is off."
  echo "    MacBook: connect power, then Battery > Options >"
  echo "      Prevent automatic sleeping on power adapter when the display is off."
  echo "      Keep the lid open unless using Apple's supported external-display setup."
  echo "    The display can turn off and the screen can stay locked."
  echo "    Wake for network access alone does not keep this library connected."
  echo "    https://omnesis.dev/docs/install#mac-server"
  echo ""
}

print_banner() {
  PORTAL_URL="https://$PORTAL_HOST:$GATEWAY_PORT/portal/"
  echo ""
  if [ "$WANT_SERVICE" = 1 ]; then
    printf ''"$C_BOLD"''"$C_GREEN"'Omnesis is running.'"$C_RESET"'\n'
  else
    printf ''"$C_BOLD"''"$C_GREEN"'Omnesis is installed'"$C_RESET"' (services not registered — start the daemons yourself):\n'
    echo ""
    echo "    omnesis gateway serve    # terminal 1"
    [ "$DOCKER_GATEWAY_ONLY" = 1 ] || echo "    omnesis collector run    # terminal 2"
  fi
  echo ""
  print_portal_lines "$PORTAL_URL"
  echo ""
  print_trust_warning
  if [ "$DOCKER_GATEWAY_ONLY" = 1 ]; then
    echo "  Pair a collector before adding a source."
  else
    printf ''"$C_BOLD"'Add your first source:'"$C_RESET"'\n'
    echo ""
    echo "    omnesis sources add gmail"
    echo ""
    print_full_disk_access_hint
  fi
  print_mac_server_guidance
  print_phone_lines
  print_browser_lines
  print_second_machine_lines
  print_port_move_lines
  print_agent_certificate_lines
  echo "  Manage services:  omnesis service status|logs|restart"
  if [ "$SETUP_INSTALLED" = 1 ]; then
    echo "  Update later using the same installation method."
  else
    echo "  Update later:     omnesis update"
  fi
  print_path_hints
  echo ""
}

# Where the phone apps come in. Printed only where a gateway was installed,
# since only the gateway host mints the codes. Nothing here asks for Apple or
# Google credentials: an official app wakes through the hosted relay once its
# owner approves that on the phone, and only a self-built app needs its own.
print_phone_lines() {
  printf ''"$C_BOLD"'Pair a phone (optional):'"$C_RESET"'\n'
  echo ""
  echo "    omnesis devices pair --kind ios       # or --kind android; scan the code in the app"
  echo ""
  echo "  The official apps wake through the hosted relay once you approve it on the phone;"
  echo "  a self-built app needs your own APNs or FCM credentials: omnesis push setup"
  echo "  https://omnesis.dev/docs/apps · https://omnesis.dev/docs/notifications"
  echo ""
}

# The browser extension, from the store. Printed only where a gateway was
# installed, since only the gateway host mints the code. The extension's
# service worker cannot click through a certificate warning, so a gateway on
# its self-signed certificate is told how a trusted one is provisioned: on the
# host for a native install, or issued on the host and handed to a Docker
# gateway, whose CLI cannot provision one from inside the container.
print_browser_lines() {
  if ! browser_trusted_certificate; then
    # Pairing steps that cannot work are not presented as if they would: the
    # extension's service worker cannot click through a certificate warning,
    # so it fails before the gateway answers.
    printf ''"$C_BOLD"'Connect your browser (optional)'"$C_RESET"' — not yet: it needs a trusted certificate first.\n'
    echo ""
    echo "  The Chrome extension cannot connect to this gateway while it serves a self-signed"
    echo "  certificate (see the warning above). Once it has a trusted one, install Omnesis"
    echo "  Browser Capture from the Chrome Web Store and pair it:"
    echo "    $CHROME_WEB_STORE_URL"
    echo "    omnesis devices pair --kind browser"
    echo "  https://omnesis.dev/docs/setup#browser-extension"
    echo ""
    return 0
  fi
  printf ''"$C_BOLD"'Connect your browser (optional):'"$C_RESET"'\n'
  echo ""
  echo "    Install Omnesis Browser Capture from the Chrome Web Store:"
  echo "    $CHROME_WEB_STORE_URL"
  echo "    omnesis devices pair --kind browser    # then enter the gateway URL and code in its Options page"
  echo ""
  echo "  Pair it by the name the certificate covers; the extension needs a browser-trusted HTTPS gateway."
  if [ -n "$TLS_CA_PATH" ]; then
    echo "  A browser trusts this certificate once its issuing CA is installed in it: $TLS_CA_PATH"
  fi
  echo "  https://omnesis.dev/docs/setup#browser-extension"
  echo ""
}

# The portal address, signed in: on a terminal, a one-time pairing code minted
# here rides in the link (`?token=`, which the portal redeems and strips), so a
# click logs in. A code is single-use and short-lived, and is printed only to a
# terminal, never into output a log could keep; a long-lived token never is.
print_portal_lines() {
  mint_portal_login_link "$1"
  if [ -n "$PORTAL_LOGIN_URL" ]; then
    echo "  Portal:  $PORTAL_LOGIN_URL"
    echo "           (this link signs you in once, within $PORTAL_LOGIN_MINUTES minutes. For a fresh code, run"
    echo "           'omnesis devices pair --kind portal' in this terminal and paste it in the portal.)"
  else
    echo "  Portal:  $1"
    echo "           (to sign in, run 'omnesis devices pair --kind portal' in this terminal and paste"
    echo "           the code it prints)"
  fi
}

# Mint a one-time portal pairing code with this host's omnesis, as
# `omnesis devices pair --kind portal` does, and build the login link for the
# portal at $1. Leaves PORTAL_LOGIN_URL empty without a terminal on stdout, a
# healthy gateway, or a code.
mint_portal_login_link() {
  PORTAL_LOGIN_URL=""
  [ -t 1 ] || return 0
  [ "$GATEWAY_HEALTHY" = 1 ] || return 0
  [ -n "${OMNESIS_BIN:-}" ] || return 0
  PORTAL_PAIR_OUT="$("$OMNESIS_BIN" devices pair --kind portal </dev/null 2>/dev/null)" || return 0
  PORTAL_ESC="$(printf '\033')"
  PORTAL_PAIR_OUT="$(printf '%s\n' "$PORTAL_PAIR_OUT" | tr -d '\r' | sed "s/$PORTAL_ESC\[[0-9;]*m//g")"
  PORTAL_CODE="$(printf '%s\n' "$PORTAL_PAIR_OUT" \
    | sed -n 's/^[[:space:]]*Pairing code:[[:space:]]*\([0-9A-Fa-f]\{10\}\)[[:space:]]*$/\1/p' | head -n 1)"
  [ -n "$PORTAL_CODE" ] || return 0
  PORTAL_TTL="$(printf '%s\n' "$PORTAL_PAIR_OUT" | sed -n 's/^[[:space:]]*Expires in \([0-9][0-9]*\)s\..*$/\1/p' | head -n 1)"
  case "$PORTAL_TTL" in
    ''|*[!0-9]*) PORTAL_LOGIN_MINUTES=10 ;;
    *) PORTAL_LOGIN_MINUTES=$(((PORTAL_TTL + 59) / 60)) ;;
  esac
  [ "$PORTAL_LOGIN_MINUTES" -gt 0 ] || return 0
  PORTAL_LOGIN_URL="$1?token=$PORTAL_CODE"
}

# The warning a gateway on its self-signed certificate ends with, prominent
# because it decides what can connect at all, and the one thing that fixes it.
print_trust_warning() {
  browser_trusted_certificate && return 0
  TRUST_FIX="$(tls_fix_command)"
  printf ''"$C_BOLD_RED"'%s'"$C_RESET"'\n' "================================================================================"
  printf ''"$C_BOLD_RED"'%s'"$C_RESET"'\n' " WARNING: no trusted HTTPS certificate — browsers and the Chrome extension"
  printf ''"$C_BOLD_RED"'%s'"$C_RESET"'\n' " cannot connect to this gateway."
  printf ''"$C_BOLD_RED"'%s'"$C_RESET"'\n' "================================================================================"
  echo ""
  echo "  It serves its own self-signed certificate. Browsers warn on every device, and the"
  echo "  Chrome extension and Claude Code cannot connect at all (\"The connection to the"
  echo "  gateway failed before it answered\"). The CLI, collectors and the phone apps work."
  echo ""
  case "$TLS_TRUST_REASON" in
    declined)
      echo "  You declined the Tailscale certificate. To set it up, run:" ;;
    skipped)
      echo "  --no-tls skipped the Tailscale certificate. To set it up, run:" ;;
    disabled)
      echo "  Tailscale is connected, but HTTPS certificates are off for your tailnet. Turn on"
      echo "  HTTPS Certificates at https://login.tailscale.com/admin/dns, then run:" ;;
    nomagicdns)
      echo "  Tailscale reported no MagicDNS name. Turn on MagicDNS and HTTPS Certificates at"
      echo "  https://login.tailscale.com/admin/dns, then run:" ;;
    failed)
      echo "  Tailscale could not issue a certificate (the reason is above). Once that is fixed, run:" ;;
    mkcert)
      echo "  mkcert is not installed (https://mkcert.dev). Install it and re-run with --mkcert, or"
      echo "  use Tailscale instead: join your tailnet with MagicDNS and HTTPS certificates on, then run:" ;;
    *)
      if [ "$DOCKER" = 1 ]; then
        echo "  The fix: install Tailscale on this host (the one running Docker), join your"
      else
        echo "  The fix: install Tailscale on this machine, join your"
      fi
      echo "  tailnet with 'tailscale up', turn on MagicDNS and HTTPS Certificates in its admin"
      echo "  console (https://tailscale.com/kb/1153/enabling-https), then run:" ;;
  esac
  echo ""
  echo "    $TRUST_FIX"
  echo ""
}

# Which agents can connect to the certificate this gateway ends up serving,
# read from what .env records: nothing for the gateway's self-signed default,
# the fixed mkcert path for the mkcert tier. A Tailscale certificate, or an
# operator's own, prints nothing; those are either publicly trusted or chosen
# by someone who knows what trusts them.
print_agent_certificate_lines() {
  AGENT_CERT="$(dotenv_value OMNESIS_TLS_CERT 2>/dev/null || true)"
  if [ -z "$AGENT_CERT" ]; then
    printf ''"$C_BOLD"''"$C_YELLOW"'Connecting AI agents — this gateway has no Tailscale certificate:'"$C_RESET"'\n'
    echo ""
    echo "  It serves its own self-signed certificate. Without a Tailscale certificate (or a"
    echo "  domain of your own), Claude Code, ChatGPT and the Claude apps cannot connect."
    echo "  OpenClaw, Hermes and the phone apps work as they are. Codex works with one setting"
    echo "  (SSL_CERT_FILE), shown in the portal under Settings → Access → Connect an agent."
    echo "  The fix is the Tailscale certificate in the warning above:"
    echo "    $(tls_fix_command)"
    [ "$DOCKER" = 0 ] || echo "  https://omnesis.dev/docs/install#docker-tls"
    echo "  ChatGPT and the Claude apps also need the gateway published (Tailscale Funnel or a"
    echo "  domain of your own): https://omnesis.dev/docs/connect#bring-your-own-agent"
    echo ""
  elif [ "$AGENT_CERT" = "$CONFIG_DIR/tls/mkcert.crt" ]; then
    printf ''"$C_BOLD"''"$C_YELLOW"'Connecting AI agents — this gateway serves a mkcert certificate:'"$C_RESET"'\n'
    echo ""
    echo "  Only this machine trusts it. Claude Code and Codex need a one-time trust setting"
    echo "  first, shown in the portal under Settings → Access → Connect an agent. OpenClaw,"
    echo "  Hermes and the phone apps work as they are. ChatGPT and the Claude apps cannot"
    echo "  connect: they need a public address (Tailscale Funnel or a domain of your own)."
    echo "  https://omnesis.dev/docs/connect#trust-certificate"
    echo ""
  fi
}

# Whether the gateway serves a certificate other than its self-signed default:
# one recorded in .env by this or an earlier run (Tailscale, mkcert, an
# operator's own, or the pair handed to a Docker gateway). A private CA's
# certificate is trusted by a browser only once the CA is installed there,
# which the banner says beside the CA file when one was given.
browser_trusted_certificate() {
  [ -n "$(dotenv_value OMNESIS_TLS_CERT 2>/dev/null || true)" ]
}

# The exact lines another machine runs to join THIS gateway, carrying the URL
# this install wrote and the fingerprint of the certificate it is serving.
# Printed here because that pair is the one piece of the other machine's
# command that only this machine knows, and an operator who has to reconstruct
# it by hand usually reconstructs `install.sh` with no flag at all — which
# installs a second gateway.
print_second_machine_lines() {
  SECOND_URL="$(banner_gateway_url)"
  SECOND_FP="$(cert_fingerprint "$(banner_cert_path)" || true)"
  echo ""
  printf ''"$C_BOLD"'Add another machine'"$C_RESET"' — one line there, one code minted here:\n'
  echo ""
  echo "  A collector, to sync that machine's sources:"
  echo ""
  print_second_machine_line --collector "$SECOND_URL" "$SECOND_FP"
  echo "    omnesis devices pair --kind collector"
  echo ""
  echo "  An agent harness, on the machine OpenClaw or Hermes runs on:"
  echo ""
  print_second_machine_line --openclaw "$SECOND_URL" "$SECOND_FP"
  echo "    omnesis devices pair --kind agent"
  echo ""
  echo "  (--hermes for Hermes; either code can also be minted in the portal,"
  echo "  under Settings → Devices.)"
  if [ -z "$SECOND_FP" ]; then
    echo ""
    echo "  Each will show you this gateway's certificate fingerprint to confirm."
  fi
  echo ""
}

# One installer line: the role flag in $1, dialling $2, verifying $3 when this
# gateway has a certificate to be verified against.
print_second_machine_line() {
  if [ -n "${3:-}" ]; then
    echo "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- $1 \\"
    echo "      --gateway-url $2 \\"
    echo "      --trust-fingerprint sha256:$3"
  else
    echo "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- $1 \\"
    echo "      --gateway-url $2"
  fi
  echo ""
}

# The URL another machine should dial: the name this gateway's certificate
# covers, spelled so that it resolves from somewhere other than here.
#
# The .env value wins when it names a real host, because TLS provisioning wrote
# it precisely to name the certificate it minted. It does not always: .env also
# carries the `https://localhost:<port>` fallback of a run that minted no named
# certificate, and localhost is the one name that resolves from every machine
# and points at none of them. So the fallbacks are, in order: the name a
# provisioned certificate covers for other machines (mkcert's `<host>.local`),
# the portal host when TLS provisioning claimed one (a Tailscale MagicDNS
# name), and finally `omnesis.local` — which the gateway's own self-signed
# certificate covers and the gateway itself advertises over mDNS, so it works
# from any machine on this LAN.
configured_remote_gateway_url() {
  ENV_URL="$(dotenv_value OMNESIS_GATEWAY_URL)" || return 1
  node -e '
const { BlockList, isIP } = require("node:net");
const value = process.argv[1];
if (value.length === 0) process.exit(1);

let url;
try {
  url = new URL(value);
} catch {
  process.exit(1);
}
if (url.protocol !== "https:") process.exit(1);
let host = url.hostname.toLowerCase();
if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
if (host.endsWith(".")) host = host.slice(0, -1);
if (host === "localhost" || host.endsWith(".localhost")) process.exit(1);

const family = isIP(host);
if (family !== 0) {
  const blocked = new BlockList();
  blocked.addSubnet("127.0.0.0", 8, "ipv4");
  blocked.addAddress("0.0.0.0", "ipv4");
  blocked.addAddress("::", "ipv6");
  blocked.addAddress("::1", "ipv6");
  blocked.addSubnet("fe80::", 10, "ipv6");
  blocked.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
  blocked.addAddress("::ffff:0.0.0.0", "ipv6");
  const type = family === 4 ? "ipv4" : "ipv6";
  if (blocked.check(host, type)) process.exit(1);
}

process.stdout.write(value);
' "$ENV_URL" 2>/dev/null
}

banner_gateway_url() {
  if ENV_URL="$(configured_remote_gateway_url)"; then
    printf '%s' "$ENV_URL"
    return 0
  fi
  for HOST_CANDIDATE in "$BANNER_HOST" "$PORTAL_HOST" omnesis.local; do
    case "$HOST_CANDIDATE" in
      ''|localhost) ;;
      *) printf 'https://%s:%s' "$HOST_CANDIDATE" "$GATEWAY_PORT"; return 0 ;;
    esac
  done
}

# The certificate the gateway is actually serving: the one this run provisioned
# when it provisioned one, else the self-signed certificate the gateway minted
# for itself on first boot.
banner_cert_path() {
  if ENV_CERT="$(dotenv_value OMNESIS_TLS_CERT)"; then
    if [ -n "$ENV_CERT" ] && [ -f "$ENV_CERT" ]; then printf '%s' "$ENV_CERT"; return 0; fi
  fi
  printf '%s' "$CONFIG_DIR/tls/cert.pem"
}

print_client_banner() {
  echo ""
  printf ''"$C_BOLD"''"$C_GREEN"'Omnesis client is installed.'"$C_RESET"'\n'
  echo ""
  echo "  This machine will not run a gateway, collector, or embedding model."
  echo "  Omnesis executable: $OMNESIS_BIN"
  echo "  Pair it with a remote gateway using the command for your client workflow."
  echo ""
  echo "  Update later:  omnesis update"
  print_path_hints
  echo ""
}

# ── Updating an existing install ─────────────────────────────────────────────
#
# A machine this installer already set up records its source checkout in
# update-state.json. Re-running the installer there, for the role the machine
# already has, is an update: the installer makes sure the checkout can fetch
# from its origin and then hands the update to the machine's own updater
# (`omnesis update`), which moves and rebuilds the checkout, refreshes and
# restarts the services it runs, refreshes agent integrations, and rolls back
# on failure. Certificate, keyring, embedding model and pairing are left as
# they are. --reconfigure runs the full installer on the machine instead.

# The checkout an earlier run of this installer manages here: an update-state
# record of a source install whose checkout still carries the installer's
# marker. Fails when there is none.
recorded_source_root() {
  [ -f "$CONFIG_DIR/update-state.json" ] || return 1
  # Homebrew installs node@24 keg-only, and a non-login shell may not have
  # Homebrew on PATH at all: look where the source wrapper looks.
  case "$(node --version 2>/dev/null)" in
    v2[4-9].*|v[3-9][0-9].*|v[1-9][0-9][0-9].*) ;;
    *)
      for RECORDED_NODE_PREFIX in "${HOMEBREW_PREFIX:-}" /opt/homebrew /usr/local /home/linuxbrew/.linuxbrew; do
        if [ -n "$RECORDED_NODE_PREFIX" ] && [ -x "$RECORDED_NODE_PREFIX/opt/node@24/bin/node" ]; then
          PATH="$RECORDED_NODE_PREFIX/opt/node@24/bin:$PATH"
          break
        fi
      done
      ;;
  esac
  command -v node >/dev/null 2>&1 && command -v git >/dev/null 2>&1 || return 1
  RECORDED_ROOT="$(node -e '
const fs = require("node:fs");
try {
  const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const exactCommit = /^[0-9a-f]{40}$/;
  // The record the source wrapper accepts. One it refuses sends its repair
  // back to this installer, so it takes the full install, not the updater.
  const usable = state?.phase === "complete"
    ? exactCommit.test(state.commit)
    : ["applying", "rolling-back"].includes(state?.phase) &&
      exactCommit.test(state.targetCommit) && exactCommit.test(state.lastCompletedCommit);
  if (state?.version === 1 && state?.method === "source" &&
      typeof state.rootDir === "string" && state.rootDir.startsWith("/") && usable) {
    process.stdout.write(state.rootDir);
  }
} catch {}
' "$CONFIG_DIR/update-state.json" 2>/dev/null)" || return 1
  [ -n "$RECORDED_ROOT" ] && [ -d "$RECORDED_ROOT/.git" ] || return 1
  [ "$(git -C "$RECORDED_ROOT" config --local --no-includes --get omnesis.install 2>/dev/null)" = managed ] || return 1
  printf '%s' "$RECORDED_ROOT"
}

# Whether this account's user service for $1 (gateway or collector) exists.
service_registered() {
  case "$PLATFORM" in
    darwin) [ -f "$HOME/Library/LaunchAgents/dev.omnesis.$1.plist" ] ;;
    *) [ -f "$HOME/.config/systemd/user/omnesis-$1.service" ] ;;
  esac
}

# The services this machine had before this run registered anything.
REGISTERED_BEFORE_RUN=""
note_registered_services() {
  for component in gateway collector; do
    service_registered "$component" && REGISTERED_BEFORE_RUN="$REGISTERED_BEFORE_RUN $component"
  done
  return 0
}
registered_before_run() {
  case " $REGISTERED_BEFORE_RUN " in *" $1 "*) return 0 ;; esac
  return 1
}

# A checkout first cloned from one release tag is configured to fetch only
# that tag, and a plain `git fetch` fails once origin no longer has it. Fetch
# origin's main branch instead, so any updater version can fetch from it.
repair_source_fetch_config() {
  CURRENT_FETCH="$(git -C "$1" config --get-all remote.origin.fetch 2>/dev/null || true)"
  case "$CURRENT_FETCH" in
    '+refs/heads/main:refs/remotes/origin/main'|'+refs/heads/*:refs/remotes/origin/*') return 0 ;;
  esac
  git -C "$1" config --unset-all remote.origin.fetch 2>/dev/null || true
  git -C "$1" config --add remote.origin.fetch '+refs/heads/main:refs/remotes/origin/main'
}

# Use the recorded checkout when this run named none, and choose an update when
# the machine already has the role this run asks for and nothing on the
# command line asks to set it up again. The role is read from the services
# registered here: a plain run updates a gateway or collector machine,
# --collector a collector machine, and --client-only a machine with neither.
# Anything else — a first install that stopped before its services were
# registered, a role change, a pinned commit — runs the full installer.
plan_existing_update() {
  [ "$DOCKER" = 0 ] || return 0
  RECORDED_SOURCE_ROOT="$(recorded_source_root)" || return 0
  if [ "$SOURCE_DIR_EXPLICIT" = 0 ]; then
    SOURCE_DIR="$RECORDED_SOURCE_ROOT"
  elif [ "$(cd "$SOURCE_DIR" 2>/dev/null && pwd -P)" != "$(cd "$RECORDED_SOURCE_ROOT" && pwd -P)" ]; then
    return 0
  fi
  [ "$DOCKER_GATEWAY_ONLY" = 0 ] || [ "$REGISTERED_BEFORE_RUN" = " gateway" ] || fail "Changing the services of an existing install requires an explicit migration."
  [ "$RECONFIGURE_FLAG" = 0 ] && [ -z "$HARNESS" ] && [ "$METHOD" = source ] && [ -z "$PIN_COMMIT" ] || return 0
  [ "$PAIR_CODE_FLAG$PAIR_GATEWAY_URL_FLAG$PAIR_FINGERPRINT_FLAG" = 000 ] || return 0
  [ "$MKCERT_EXPLICIT$EMBEDDER_FLAG$KEYRING_PASSPHRASE_FLAG$GATEWAY_PORT_EXPLICIT" = 0000 ] || return 0
  [ "$HARDENED_FLAG$REPLACE_SOURCE_WRAPPER" = 00 ] || return 0
  if [ "$COLLECTOR" = 1 ]; then
    [ "$REGISTERED_BEFORE_RUN" = " collector" ] || return 0
  elif [ "$CLIENT_ONLY_FLAG" = 1 ]; then
    [ -z "$REGISTERED_BEFORE_RUN" ] || return 0
  else
    [ -n "$REGISTERED_BEFORE_RUN" ] || return 0
  fi
  [ -x "$NATIVE_LAUNCHER" ] || return 0
  UPDATE_EXISTING=1
}

update_existing_install() {
  show_install_plan
  configure_network_budget
  stage "Preparing the host"
  ensure_node
  [ -z "$RECORDED_SOURCE_ROOT" ] || ensure_node source
  ensure_git
  OMNESIS_BIN="$NATIVE_LAUNCHER"
  if [ "$BESIDE_DOCKER" = 1 ]; then
    # The front door names the launcher an update rewrites; an older one is
    # brought up to this installer first.
    write_beside_docker_shim
  fi
  run_machine_update "$RECORDED_SOURCE_ROOT"
  print_update_banner
}

# Run this machine's own `omnesis update` at $OMNESIS_BIN, toward --version or
# --edge when given. $1 is the checkout this installer recorded, or empty for
# an install it did not record, which its updater moves on its own.
run_machine_update() {
  MACHINE_UPDATE_ROOT="$1"
  set -- update --yes
  [ -z "$PIN_VERSION" ] || set -- "$@" --target-version "$PIN_VERSION"
  [ "$EDGE" = 0 ] || set -- "$@" --edge
  if [ -n "$MACHINE_UPDATE_ROOT" ]; then
    repair_source_fetch_config "$MACHINE_UPDATE_ROOT"
    # Updaters before 0.5.6 refuse a newer target that shares no history with
    # the installed build. Their --force also skips the downgrade refusal, so
    # it is added only when the target is not older than the installed build.
    # The installed build is the last completed one: after an interrupted
    # update the wrapper returns to it before running its updater.
    INSTALLED_VERSION="$(source_version_at "$(source_last_completed_commit "$MACHINE_UPDATE_ROOT" HEAD)")"
    [ -z "$PIN_VERSION" ] || require_forward_install "$INSTALLED_VERSION" "$PIN_VERSION"
    if version_is_newer 0.5.6 "$INSTALLED_VERSION"; then
      set -- "$@" --force
    fi
  fi
  stage "Updating with this machine's own updater"
  info "Running: omnesis $*"
  UPDATE_STATUS=0
  "$OMNESIS_BIN" "$@" </dev/null || UPDATE_STATUS=$?
  [ "$UPDATE_STATUS" = 0 ] || \
    fail "The update did not finish (exit $UPDATE_STATUS); its own messages above say why. Fix that and re-run this installer, or run: omnesis update"
}

print_update_banner() {
  echo ""
  printf ''"$C_BOLD"''"$C_GREEN"'Omnesis is up to date.'"$C_RESET"'\n'
  echo ""
  echo "  Version:   $("$OMNESIS_BIN" --version 2>/dev/null || echo '(unavailable)')"
  echo "  Checkout:  $SOURCE_DIR"
  echo ""
  echo "  Its certificate, keyring, embedding model and pairing are unchanged."
  echo "  To set this machine up again, re-run with --reconfigure."
  echo "  Update later:  omnesis update"
  print_path_hints
  echo ""
}

# ── Argument parsing + main ──────────────────────────────────────────────────

# One harness per invocation. Refused here rather than in main() because the
# two flags write the same variable, so by the time main() runs the second one
# has already erased the evidence of the first.
set_harness_role() {
  if [ -n "$HARNESS" ] && [ "$HARNESS" != "$1" ]; then
    fail "--openclaw and --hermes name two different harnesses; connect one per invocation."
  fi
  HARNESS="$1"
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --method|--source)
        if [ "$1" = --source ]; then
          REQUESTED_METHOD=source
          shift
        else
          [ "$#" -ge 2 ] || fail "--method requires an installation method."
          REQUESTED_METHOD="$2"
          shift 2
        fi
        [ "$METHOD_FLAG" = 0 ] || [ "$METHOD" = "$REQUESTED_METHOD" ] || fail "Choose one installation method."
        METHOD="$REQUESTED_METHOD"
        METHOD_FLAG=1 ;;
      --channel)    CHANNEL="$2"; shift 2 ;;
      --registry)   REGISTRY="$2"; shift 2 ;;
      --version)    PIN_VERSION="$2"; shift 2 ;;
      --commit)     PIN_COMMIT="$2"; shift 2 ;;
      --edge)       EDGE=1; shift ;;
      --force)      fail "Downgrades are not supported. Remove --force." ;;
      --replace-source-wrapper) REPLACE_SOURCE_WRAPPER=1; shift ;;
      --source-dir) SOURCE_DIR="$2"; SOURCE_DIR_FLAG=1; SOURCE_DIR_EXPLICIT=1; shift 2 ;;
      --port)       GATEWAY_PORT="$2"; GATEWAY_PORT_EXPLICIT=1; shift 2 ;;
      --mkcert)     USE_MKCERT=1; MKCERT_EXPLICIT=1; shift ;;
      --client-only) CLIENT_ONLY=1; CLIENT_ONLY_FLAG=1; WANT_SERVICE=0; WANT_MODEL=0; WANT_TLS=0; shift ;;
      --resume-paired) [ "$SETUP_INSTALLED" = 1 ] || fail "Unknown flag: $1"; RESUME_PAIRED=1; shift ;;
      --collector)  COLLECTOR=1; shift ;;
      --openclaw)   set_harness_role openclaw; shift ;;
      --hermes)     set_harness_role hermes; shift ;;
      --gateway-url) PAIR_GATEWAY_URL="$2"; PAIR_GATEWAY_URL_FLAG=1; shift 2 ;;
      --trust-fingerprint) PAIR_FINGERPRINT="$2"; PAIR_FINGERPRINT_FLAG=1; shift 2 ;;
      --code)       PAIR_CODE="$2"; PAIR_CODE_FLAG=1; shift 2 ;;
      --access-client-id) ACCESS_CLIENT_ID="$2"; shift 2 ;;
      --access-client-secret-file) ACCESS_CLIENT_SECRET_FILE="$2"; shift 2 ;;
      --code-file)  PAIR_CODE_FILE="$2"; PAIR_CODE_FILE_FLAG=1; shift 2 ;;
      --docker)     DOCKER=1; shift ;;
      --combined) DOCKER_COMBINED=1; shift ;;
      --gateway-only) DOCKER_GATEWAY_ONLY=1; shift ;;
      --docker-network) DOCKER_NETWORK="$2"; DOCKER_NETWORK_FLAG=1; shift 2 ;;
      --build)      DOCKER_BUILD_FLAG=1; shift ;;
      --tls-cert)   TLS_CERT_PATH="$2"; TLS_FILES_FLAG=1; shift 2 ;;
      --tls-key)    TLS_KEY_PATH="$2"; TLS_FILES_FLAG=1; shift 2 ;;
      --tls-ca)     TLS_CA_PATH="$2"; TLS_FILES_FLAG=1; shift 2 ;;
      --no-service) WANT_SERVICE=0; NO_SERVICE_FLAG=1; shift ;;
      --no-modify-path) MODIFY_PATH=0; shift ;;
      --hardened)   HARDENED_FLAG=1; shift ;;
      --no-hardened) NO_HARDENED_FLAG=1; shift ;;
      --embedder)   EMBEDDER_ID="$2"; EMBEDDER_EXPLICIT=1; EMBEDDER_FLAG=1; shift 2 ;;
      --no-model)   WANT_MODEL=0; shift ;;
      --no-tls)     WANT_TLS=0; NO_TLS_FLAG=1; shift ;;
      --no-keyring) WANT_KEYRING=0; shift ;;
      --keyring-passphrase-file) KEYRING_PASSPHRASE_FILE="$2"; KEYRING_PASSPHRASE_FLAG=1; shift 2 ;;
      --reconfigure) RECONFIGURE_FLAG=1; shift ;;
      --dry-run)     DRY_RUN=1; shift ;;
      --no-prompt)   NO_PROMPT=1; shift ;;
      # The header runs to the first empty line, so it stays whole as flags
      # are added to it.
      -h|--help)    sed -n '2,/^$/p' "$0" 2>/dev/null || true; exit 0 ;;
      *) fail "Unknown flag: $1" ;;
    esac
  done
}

print_telemetry_notice() {
  [ "$CLIENT_ONLY" = 0 ] || return 0
  info "Omnesis includes minimal installation telemetry, enabled by default."
  info "Once a day it shares the gateway version, public Git commit (or custom), OS,"
  info "CPU architecture, installation method and a random identifier derived locally"
  info "that rotates monthly."
  info "No personal content, connected accounts or conversations are collected."
  info "Disable at any time: omnesis config set /telemetry/enabled false"
  info "or set OMNESIS_TELEMETRY=off in the gateway environment before starting it."
  info "Details: https://github.com/omnesis-dev/Omnesis/blob/main/TELEMETRY.md"
  echo ""
}

record_telemetry_notice() {
  # This records installer disclosure, independently of the portal's acknowledgement.
  # Failure leaves reporting waiting for the portal; installation still works.
  [ "$CLIENT_ONLY" = 0 ] || return 0
  ( umask 077; mkdir -p "$CONFIG_DIR" && touch "$CONFIG_DIR/telemetry-notice-v1" ) || \
    warn "Telemetry notice could not be recorded; reporting will wait for the portal."
  TELEMETRY_ENV_NORMALIZED=$(printf '%s' "${OMNESIS_TELEMETRY:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
  case "$TELEMETRY_ENV_NORMALIZED" in
    off|false|0|no) set_env OMNESIS_TELEMETRY off ;;
  esac
  # A fixture's service manager starts with a fresh environment. Retain its
  # explicit isolation identity even if a test later enables the preference.
  if [ "${OMNESIS_TEST_INSTANCE:-}" = 1 ]; then
    set_env OMNESIS_TEST_INSTANCE 1
  fi
}

# Even a launcher outside the active PATH or an unfinished setup deserves
# attention before another manager writes its files.
has_installation() {
  [ -e "$CONFIG_DIR" ] || [ -L "$CONFIG_DIR" ] ||
    [ -e "$NATIVE_LAUNCHER" ] || [ -L "$NATIVE_LAUNCHER" ] ||
    service_registered gateway || service_registered collector ||
    command -v omnesis >/dev/null 2>&1
}

apt_distribution() {
  # APT can be installed on other distributions. Read the distribution ID
  # without executing the contents of the release file.
  OS_RELEASE="${OMNESIS_TEST_HOST_ROOT:-}/etc/os-release"
  [ -r "$OS_RELEASE" ] || OS_RELEASE="${OMNESIS_TEST_HOST_ROOT:-}/usr/lib/os-release"
  command -v apt-get >/dev/null 2>&1 &&
    grep -Eq "^ID=(debian|ubuntu|'debian'|'ubuntu'|\"debian\"|\"ubuntu\")$" "$OS_RELEASE" 2>/dev/null
}

# Probe only the local tools. The selected path still performs its own checks
# (including the Docker daemon connection) before making any changes.
npm_available_for_install() (
  unset -f npm
  command -v npm >/dev/null && node_install_compatible || return 1
  prefix=$(npm_config_update_notifier=false npm_config_logs_max=0 npm prefix -g) || return 1
  case "$prefix" in /*) ;; *) return 1 ;; esac
  package_prefix_layout_is_safe "$prefix" && package_prefix_directories_are_writable "$prefix"
)

choose_install_method() {
  set --
  if (ensure_supported_linux_libc) >/dev/null 2>&1; then
    if [ "$(id -u)" != 0 ] && { [ "$PLATFORM" != linux ] || getconf GNU_LIBC_VERSION >/dev/null 2>&1; }; then
      if [ "$PLATFORM" = linux ] && apt_distribution && (resolve_sudo); then set -- "$@" apt; fi
      if find_brew >/dev/null; then set -- "$@" brew; fi
      if npm_available_for_install >/dev/null 2>&1; then set -- "$@" npm; fi
    fi
    set -- "$@" source
  fi
  if (ensure_compose) >/dev/null 2>&1; then set -- "$@" docker; fi
  [ "$#" -gt 0 ] || fail "No supported installation method found. Install Docker with Compose v$DOCKER_COMPOSE_MIN or later and rerun."

  {
    echo "How would you like to install Omnesis?"
    number=0
    for option do
      number=$((number + 1))
      case "$option" in
        apt) description="Add the signed APT repository and install as administrator" ;;
        brew) description="Install with Homebrew from the official tap" ;;
        npm) description="Install the npm package globally" ;;
        source) description="Build from the latest stable source release" ;;
        docker) description="Run with Docker Compose" ;;
      esac
      printf '  %s) %s — %s\n' "$number" "$option" "$description"
    done
  } >/dev/tty
  reply=$(ask_tty "Enter a number or method name (Enter or q cancels): ")
  case "$reply" in
    ""|q|Q) info "Installation cancelled."; exit 0 ;;
  esac
  number=0
  for option do
    number=$((number + 1))
    if [ "$reply" = "$number" ] || [ "$reply" = "$option" ]; then
      SELECTED_METHOD=$option
      return 0
    fi
  done
  fail "Invalid choice. Rerun and choose a listed installation method."
}

recommend_install() {
  detect_platform
  if has_installation; then
    info "Found an existing command, service or configuration. Keep its installer. For managed headless services preview an update with the original command: omnesis update --dry-run"
    return
  fi
  if [ "$PLATFORM" = linux ]; then
    if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1 || ! (ensure_supported_linux_libc) >/dev/null 2>&1; then
      info "Prebuilt packages require glibc 2.35 or newer on Linux. Consider --docker."
      return
    fi
    if apt_distribution; then
      info "With administrator access, use --method apt to add the signed repository and install."
    fi
  elif find_brew >/dev/null; then
    info "Use --method brew to install from the official tap."
  fi
  if node_install_compatible && (unset -f npm; command -v npm >/dev/null); then
    info "With a writable npm prefix, use --method npm."
  elif [ "$PLATFORM" = linux ] && find_brew >/dev/null; then
    info "Use --method brew to install from the official tap."
  fi
  info "To build from source, use --method source."
}

# Keep the key scoped to one source. Do not replace locally managed repository
# files, including on a retry after an interrupted install.
configure_omnesis_apt() (
  repo=https://packages.omnesis.dev/apt
  expected=30DB5803413C8067391EAA2C627DB0372D90AE81
  keyring=/etc/apt/keyrings/omnesis-archive-keyring.gpg
  source_file=/etc/apt/sources.list.d/omnesis.sources
  tmp=$(mktemp -d)
  trap 'rm -rf -- "$tmp"' EXIT
  export GNUPGHOME="$tmp"
  download_https_script "$repo/omnesis-archive-keyring.gpg" "$tmp/key" ||
    fail "Could not download the Omnesis APT signing key."
  gpg --batch --no-autostart --import "$tmp/key"
  gpg --batch --no-autostart --with-colons --list-keys > "$tmp/list"
  actual=$(awk -F: '$1=="pub" {primary=1} $1=="fpr" && primary {print $10; primary=0}' "$tmp/list")
  [ "$actual" = "$expected" ] || fail "Unexpected Omnesis signing key. Check the installation guide before continuing."
  gpg --batch --no-autostart --export "$expected" > "$tmp/keyring"
  [ -s "$tmp/keyring" ] || fail "Could not export the verified APT signing key."
  printf '%s\n' 'Types: deb' "URIs: $repo" 'Suites: stable' \
    'Components: main' 'Architectures: amd64 arm64' \
    "Signed-By: $keyring" > "$tmp/source"

  for dest in "$keyring" "$source_file"; do
    if [ -e "$dest" ] || [ -L "$dest" ]; then
      case "$dest" in "$keyring") file=keyring ;; *) file=source ;; esac
      [ -f "$dest" ] && [ ! -L "$dest" ] && cmp -s "$tmp/$file" "$dest" ||
        fail "Existing $dest differs from the official configuration. Review it before installing with APT."
    fi
  done
  if [ ! -e "$keyring" ]; then
    [ -d "${keyring%/*}" ] || run_privileged install -d -m 0755 "${keyring%/*}"
    run_privileged install -m 0644 "$tmp/keyring" "$keyring"
  fi
  if [ ! -e "$source_file" ]; then
    run_privileged install -m 0644 "$tmp/source" "$source_file"
  fi
  apt_get update --error-on=any || fail "Could not refresh APT indexes. Check the repository errors above."
)

# Acquisition only. The package's command performs all role-specific setup.
install_prebuilt() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --method) [ "$2" = "$METHOD" ] || fail "Choose one installation method."; shift 2 ;;
      --gateway-only|--collector|--dry-run|--no-prompt|--no-model|--no-service) shift ;;
      --gateway-url|--trust-fingerprint|--code-file|--port|--keyring-passphrase-file) shift 2 ;;
      *) fail "Unsupported package option $1. Install the package directly and run omnesis setup --help." ;;
    esac
  done
  [ "$CHANNEL" = stable ] && [ "$EDGE" = 0 ] && [ -z "$REGISTRY" ] || fail "Package installs require the manager's stable channel."
  case "$DRY_RUN:$NO_PROMPT" in 0:0|0:1|1:0|1:1) ;; *) fail "Dry-run and prompt settings must be 0 or 1." ;; esac
  [ "$COLLECTOR$DOCKER_GATEWAY_ONLY" != 11 ] || fail "Choose either --collector or --gateway-only."
  valid_gateway_port "$GATEWAY_PORT" || fail "Invalid --port."
  if [ "$KEYRING_PASSPHRASE_FLAG" = 1 ]; then
    case "$KEYRING_PASSPHRASE_FILE" in
      /*) ;;
      *) fail "--keyring-passphrase-file requires an absolute path." ;;
    esac
    [ -f "$KEYRING_PASSPHRASE_FILE" ] && [ -r "$KEYRING_PASSPHRASE_FILE" ] ||
      fail "--keyring-passphrase-file must name a readable file."
  fi
  HEADLESS_ROLE=both
  if [ "$COLLECTOR" = 1 ]; then
    HEADLESS_ROLE=collector
    [ "$GATEWAY_PORT_EXPLICIT" = 0 ] || fail "--collector cannot set a local --port."
  else
    [ "$PAIR_GATEWAY_URL_FLAG$PAIR_FINGERPRINT_FLAG$PAIR_CODE_FILE_FLAG" = 000 ] || fail "Pairing options require --collector."
    [ "$DOCKER_GATEWAY_ONLY" = 0 ] || HEADLESS_ROLE=gateway
  fi
  detect_platform
  if has_installation; then
    fail "Existing command, service or configuration found. Use the original command by its full path. If update --help lists --method, install the target separately and preview with: update --method $METHOD --dry-run"
  fi
  if [ "$PLATFORM" = linux ]; then
    getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail "Prebuilt packages require glibc on Linux."
  fi
  ensure_supported_linux_libc
  case "$METHOD" in
    apt)
      [ "$PLATFORM" = linux ] && command -v apt-get >/dev/null || fail "APT requires Linux with apt-get."
      info "Verify the Omnesis signing key, add the signed APT repository, update APT indexes and install omnesis with administrator privileges." ;;
    brew)
      BREW="$(find_brew)" || fail "Homebrew is required. Install Homebrew first."
      info "Run brew install --formula omnesis-dev/tap/omnesis to install from the official tap." ;;
    npm)
      node_install_compatible && (unset -f npm; command -v npm >/dev/null) || fail "Use supported Node and npm with a writable global prefix."
      info "Run npm install -g --ignore-scripts @omnesis/omnesis." ;;
  esac
  info "Then run omnesis setup --role $HEADLESS_ROLE as this user."
  [ "$DRY_RUN" = 0 ] || return 0
  [ "$(id -u)" != 0 ] || fail "Run this as your own user. Only the APT install step needs administrator privileges."
  case "$METHOD" in
    apt)
      OMNESIS_BIN=/usr/bin/omnesis
      [ ! -e "$OMNESIS_BIN" ] && [ ! -L "$OMNESIS_BIN" ] || fail "An APT command already exists."
      resolve_sudo || fail "Install the package through APT as an administrator, then run omnesis setup as your user."
      if ! command -v curl >/dev/null || ! command -v gpg >/dev/null; then
        info "Install curl and gpg from your distribution to verify the repository."
        apt_get update --error-on=any
        apt_get install --no-remove -y curl gpg ca-certificates
      fi
      configure_omnesis_apt
      apt_get install --no-upgrade --no-remove -y omnesis || fail "Check the signed Omnesis repository and apt update." ;;
    brew)
      PREFIX_DIR="$("$BREW" --prefix)" || fail "Unable to identify the Homebrew prefix."
      OMNESIS_BIN="$PREFIX_DIR/bin/omnesis"
      [ ! -e "$OMNESIS_BIN" ] && [ ! -L "$OMNESIS_BIN" ] || fail "An Omnesis command already exists under Homebrew."
      "$BREW" install --formula omnesis-dev/tap/omnesis || fail "Check the Omnesis tap."
      [ "$OMNESIS_BIN" -ef "$PREFIX_DIR/opt/omnesis/bin/omnesis" ] || fail "Homebrew did not link the Omnesis formula." ;;
    npm)
      ensure_node
      PREFIX_DIR="$(npm prefix -g)" || fail "Unable to identify the npm global prefix."
      case "$PREFIX_DIR" in /*) ;; *) fail "npm requires an absolute global prefix." ;; esac
      package_prefix_layout_is_safe "$PREFIX_DIR" && package_prefix_directories_are_writable "$PREFIX_DIR" ||
        fail "Use a safe, writable npm prefix."
      OMNESIS_BIN="$PREFIX_DIR/bin/omnesis"
      SCOPED_DIR="$PREFIX_DIR/lib/node_modules/@omnesis"
      [ ! -L "$SCOPED_DIR" ] && [ ! -L "$SCOPED_DIR/omnesis" ] && [ ! -e "$SCOPED_DIR/omnesis" ] &&
        [ ! -e "$OMNESIS_BIN" ] && [ ! -L "$OMNESIS_BIN" ] || fail "Check existing entries under your npm prefix."
      npm install -g --prefix "$PREFIX_DIR" --ignore-scripts @omnesis/omnesis || fail "Check the npm registry and your global prefix."
      [ "$OMNESIS_BIN" -ef "$SCOPED_DIR/omnesis/bin/omnesis.cjs" ] || fail "npm did not link @omnesis/omnesis." ;;
  esac
  [ -x "$OMNESIS_BIN" ] || fail "The package did not supply $OMNESIS_BIN."
  if ! "$OMNESIS_BIN" setup --help </dev/null | grep -q -- 'setup'; then
    fail "The installed package does not offer setup. No services were configured."
  fi
  set -- setup --role "$HEADLESS_ROLE"
  [ "$GATEWAY_PORT_EXPLICIT" = 0 ] || set -- "$@" --port "$GATEWAY_PORT"
  [ "$PAIR_GATEWAY_URL_FLAG" = 0 ] || set -- "$@" --gateway-url "$PAIR_GATEWAY_URL"
  [ "$PAIR_FINGERPRINT_FLAG" = 0 ] || set -- "$@" --trust-fingerprint "$PAIR_FINGERPRINT"
  [ "$PAIR_CODE_FILE_FLAG" = 0 ] || set -- "$@" --code-file "$PAIR_CODE_FILE"
  [ "$KEYRING_PASSPHRASE_FLAG" = 0 ] || set -- "$@" --keyring-passphrase-file "$KEYRING_PASSPHRASE_FILE"
  [ "$NO_PROMPT" = 0 ] || set -- "$@" --no-prompt
  [ "$NO_SERVICE_FLAG" = 0 ] || set -- "$@" --no-service
  [ "$WANT_MODEL" = 1 ] || set -- "$@" --no-model
  # Under curl | sh the CLI would see piped stdin and suppress required
  # setup questions, even though the operator has a controlling terminal.
  if is_promptable; then
    "$OMNESIS_BIN" "$@" </dev/tty
  else
    "$OMNESIS_BIN" "$@" </dev/null
  fi
}

# A staging build is deliberately narrower than installation. Requiring
# a fresh directory keeps a failed build away from an existing checkout.
prepare_source() {
  PREPARE_SOURCE=1
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --source-dir) SOURCE_DIR="${2:?Missing checkout path}"; shift 2 ;;
      --version) PIN_VERSION="${2:?Missing release version}"; shift 2 ;;
      --dry-run) DRY_RUN=1; shift ;;
      --no-prompt) NO_PROMPT=1; shift ;;
      *) fail "--prepare-source accepts only --source-dir, --version, --dry-run and --no-prompt." ;;
    esac
  done
  case "$DRY_RUN:$NO_PROMPT" in 0:0|0:1|1:0|1:1) ;; *) fail "Dry-run and prompt settings must be 0 or 1." ;; esac
  [ "$METHOD" = source ] && [ "$EDGE" = 0 ] || fail "--prepare-source requires a stable source release."
  validate_method
  detect_platform
  ensure_supported_linux_libc
  case "$SOURCE_DIR" in /*) ;; *) fail "--prepare-source requires an absolute --source-dir." ;; esac
  [ ! -e "$SOURCE_DIR" ] && [ ! -L "$SOURCE_DIR" ] || fail "Preparing source needs a new --source-dir."
  info "Prepare a source checkout at $SOURCE_DIR. The active installation keeps its services and data."
  [ "$DRY_RUN" = 0 ] || return 0
  configure_network_budget
  prepare_node_for_install
  require_source_build_memory
  ensure_git
  ensure_source_build_tools
  install_source
  info "Use the original command by its full path. If update --help lists --method, preview with these arguments: update --method source --target-bin $(shell_single_quote "$OMNESIS_BIN") --dry-run"
}

main() {
  if [ "${1:-}" = --prepare-source ]; then
    shift
    prepare_source "$@"
    return 0
  fi
  # Internal: the Docker launcher for a compose file and service, on stdout,
  # with nothing else done. The updater image runs this to refresh an older
  # install's launcher.
  if [ "${1:-}" = --print-docker-launcher ]; then
    [ "$#" = 3 ] || fail "--print-docker-launcher takes a compose file and a service."
    COMPOSE_FILE="$2"
    DOCKER_CLI_SERVICE="$3"
    case "$COMPOSE_FILE" in *\'*) fail "A compose file path cannot contain a single quote." ;; /*) ;; *) fail "The compose file path must be absolute." ;; esac
    case "$DOCKER_CLI_SERVICE" in gateway|collector) ;; *) fail "The service must be gateway or collector." ;; esac
    docker_render_wrapper
    exit 0
  fi
  # A packaged CLI uses this same setup adapter after installation. No
  # acquisition, launcher replacement or update is allowed on this path.
  if [ "${1:-}" = --setup-installed ]; then
    SETUP_INSTALLED=1
    OMNESIS_BIN="$2"
    shift 2
    METHOD=source
    CHANNEL=stable
    REGISTRY=""
    EDGE=0
    NO_HARDENED_FLAG=1
  fi
  if [ "${1:-}" = --recommend ]; then
    [ "$#" = 1 ] || fail "--recommend takes no other arguments."
    recommend_install
    return 0
  fi
  # Preserve reruns, scripted invocations and the package's own setup adapter.
  if [ "$#" = 0 ] && [ "$SETUP_INSTALLED$DRY_RUN$EDGE$SOURCE_DIR_EXPLICIT" = 0000 ] &&
     [ -z "${OMNESIS_INSTALL_METHOD:-}${OMNESIS_INSTALL_CHANNEL:-}$REGISTRY${OMNESIS_REPO_URL:-}" ] &&
     [ ! -e "$SOURCE_DIR/.git" ] && is_promptable; then
    detect_platform >/dev/null
    if ! has_installation && ! { [ "$PLATFORM" = linux ] && systemd_available && dedicated_gateway_installed; }; then
      choose_install_method
      case "$SELECTED_METHOD" in
        docker) set -- --docker ;;
        *) set -- --method "$SELECTED_METHOD" ;;
      esac
    fi
  fi
  parse_args "$@"
  case "$METHOD" in
    npm|brew|apt)
      [ "$SETUP_INSTALLED" = 0 ] || fail "Setup cannot change the installation method."
      install_prebuilt "$@"
      return 0 ;;
  esac
  valid_gateway_port "$GATEWAY_PORT" || fail "--port must be a whole number from 1 through 65535."
  validate_hardened_flags
  if [ "$DOCKER_COMBINED" = 1 ] || [ "$DOCKER_NETWORK_FLAG" = 1 ]; then
    [ "$DOCKER" = 1 ] || fail "--combined and --docker-network are only meaningful with --docker."
  fi
  case "$DOCKER_NETWORK" in host|bridge) ;; *) fail "--docker-network must be host or bridge." ;; esac
  if [ "$DOCKER_COMBINED" = 1 ]; then
    [ "$COLLECTOR" = 0 ] && [ "$DOCKER_GATEWAY_ONLY" = 0 ] || fail "--combined cannot be used with --collector or --gateway-only."
  fi
  [ "$DOCKER_GATEWAY_ONLY" = 0 ] || [ "$COLLECTOR" = 0 ] || fail "--gateway-only cannot be used with --collector."
  if [ "$DOCKER" = 1 ]; then
    [ -z "$PIN_COMMIT" ] || \
      fail "--commit is source-only; Docker installs published images."
    [ "$REPLACE_SOURCE_WRAPPER" = 0 ] || \
      fail "--replace-source-wrapper applies only to a native package install; --docker has no source launcher to replace."
    [ "$EDGE" != 1 ] || \
      fail "--edge cannot be used with --docker: the Docker installer resolves images cut at releases; it does not map --edge to a branch image. Use --version X.Y.Z to install a released image. For an arbitrary commit, dispatch the 'docker' workflow with publishing enabled, then follow https://omnesis.dev/docs/install#docker to pin its sha-* image tag."
    # A Docker install runs the CLI out of the images, so every flag that
    # selects how a CLI is installed on this host has nothing to act on.
    [ "$CLIENT_ONLY_FLAG" = 0 ] || \
      fail "--client-only installs the CLI on this machine; --docker runs the daemons in containers. One role per invocation."
    # A harness plugin runs inside the harness process, so there is no
    # container for it and no half of this role that would help.
    [ -z "$HARNESS" ] || \
      fail "--$HARNESS connects an agent harness installed on this machine, and its plugin runs inside the harness process — there is no container for it. Install that role natively, without --docker."
    [ "$METHOD_FLAG" = 0 ] || \
      fail "--method selects how the CLI is installed on this host; --docker runs it from published images. Pin a release with --version X.Y.Z."
    [ "$SOURCE_DIR_FLAG" = 0 ] || \
      fail "--source-dir is where a source install is checked out; --docker keeps no checkout."
    [ "$CHANNEL" = stable ] || \
      fail "--channel selects an npm dist-tag; --docker resolves images from a container registry. Pin a release with --version X.Y.Z."
    [ -z "$REGISTRY" ] || \
      fail "--registry selects the npm registry a package is installed from; --docker resolves and pulls images from the container repository named by OMNESIS_IMAGE_REPO."
    [ "$MKCERT_EXPLICIT" = 0 ] || \
      fail "--mkcert provisions a certificate on this host; the gateway container mints its own on first boot. To serve an mkcert certificate from the container, mint it on this host into the config directory — mkcert -cert-file $CONFIG_DIR/tls/mkcert.crt -key-file $CONFIG_DIR/tls/mkcert.key <names> — copy \"\$(mkcert -CAROOT)/rootCA.pem\" to $CONFIG_DIR/tls/rootCA.pem, and re-run with --tls-cert, --tls-key and --tls-ca naming those files. See https://omnesis.dev/docs/install#docker-tls."
    [ "$NO_TLS_FLAG" = 0 ] || [ -z "$TLS_CERT_PATH$TLS_KEY_PATH" ] || \
      fail "--no-tls skips issuing a certificate on this host, and --tls-cert/--tls-key hand the gateway container one; pass one or the other."
    docker_validate_tls_flags
    [ "$NO_SERVICE_FLAG" = 0 ] || \
      fail "--no-service skips user service registration; --docker registers no services — the containers restart themselves."
    # The passphrase is read by a container, and a bind mount cannot reach
    # outside itself: a path elsewhere on this host would leave encryption at
    # rest silently unarmed.
    if [ "$WANT_KEYRING" = 1 ] && [ -n "$KEYRING_PASSPHRASE_FILE" ]; then
      case "$KEYRING_PASSPHRASE_FILE" in
        "$CONFIG_DIR"/*) ;;
        *) fail "--keyring-passphrase-file has to name a file inside $CONFIG_DIR under --docker: the containers see that directory and nothing else on this host." ;;
      esac
    fi
    if [ "$COLLECTOR" = 1 ]; then
      # Multicast does not cross the Docker bridge, so the discovery the
      # native collector role falls back to cannot work here. Refusing beats
      # browsing a network the container cannot see.
      [ "$PAIR_GATEWAY_URL_FLAG" = 1 ] || \
        fail "--docker --collector needs --gateway-url: multicast does not cross the Docker bridge, so a container cannot browse the LAN for a gateway. The gateway's own install printed the exact line."
      DOCKER_CLI_SERVICE="collector"
      WANT_MODEL=0
    fi
    # Nothing on this host is registered with a service manager. The
    # certificate is the gateway container's own, the one --tls-cert names,
    # or a Tailscale one issued on this host (docker_tls_tailscale); the
    # native provisioning step does not run.
    WANT_SERVICE=0
    WANT_TLS=0
    PORTAL_HOST="localhost"
  else
    [ "$DOCKER_BUILD_FLAG" = 0 ] || fail "--build builds the container images and is only meaningful with --docker."
    [ "$TLS_FILES_FLAG" = 0 ] || \
      fail "--tls-cert, --tls-key and --tls-ca hand a certificate to the gateway container under --docker. A native gateway serves your own certificate when OMNESIS_TLS_CERT and OMNESIS_TLS_KEY in $CONFIG_DIR/.env name it; see https://omnesis.dev/docs/setup#public-domain."
  fi
  validate_method
  case "$EDGE" in 0|1) ;; *) fail "OMNESIS_INSTALL_EDGE must be 0 or 1." ;; esac
  case "$GATEWAY_WAIT_SECONDS" in
    ''|*[!0-9]*|0) fail "OMNESIS_GATEWAY_WAIT_SECONDS must be a positive whole number of seconds." ;;
  esac
  case "$GATEWAY_STARTUP_MAX_SECONDS" in
    ''|*[!0-9]*) fail "OMNESIS_GATEWAY_STARTUP_MAX_SECONDS must be a whole number of seconds (0 turns the extra wait off)." ;;
  esac
  case "$GATEWAY_STARTUP_POLL_SECONDS" in
    ''|*[!0-9]*|0) fail "OMNESIS_GATEWAY_STARTUP_POLL_SECONDS must be a positive whole number of seconds." ;;
  esac
  case "$COLLECTOR_WAIT_SECONDS" in
    ''|*[!0-9]*|0) fail "OMNESIS_COLLECTOR_WAIT_SECONDS must be a positive whole number of seconds." ;;
  esac
  case "$DISCOVER_MS" in
    ''|*[!0-9]*|0) fail "OMNESIS_DISCOVER_MS must be a positive whole number of milliseconds." ;;
  esac
  case "$NETWORK_TIMEOUT_SECONDS" in
    ''|*[!0-9]*|0) fail "OMNESIS_NETWORK_TIMEOUT_SECONDS must be a positive whole number of seconds." ;;
  esac
  if [ "${#NETWORK_TIMEOUT_SECONDS}" -gt 5 ] || [ "$NETWORK_TIMEOUT_SECONDS" -gt 86400 ]; then
    fail "OMNESIS_NETWORK_TIMEOUT_SECONDS must not exceed 86400 seconds."
  fi
  case "$DRY_RUN" in 0|1) ;; *) fail "OMNESIS_DRY_RUN must be 0 or 1." ;; esac
  case "$NO_PROMPT" in 0|1) ;; *) fail "OMNESIS_NO_PROMPT must be 0 or 1." ;; esac
  # `--collector`, `--openclaw` and `--hermes` are three names for the same
  # shape: a client install plus a pairing with a gateway running elsewhere.
  # ROLE_FLAG names whichever was typed, so one set of refusals covers all of
  # them and each names the flag the operator actually used.
  ROLE_FLAG=""
  [ "$COLLECTOR" = 0 ] || ROLE_FLAG="--collector"
  if [ -n "$HARNESS" ]; then
    [ -z "$ROLE_FLAG" ] || \
      fail "--collector and --$HARNESS are two roles for one machine; install one role per invocation."
    ROLE_FLAG="--$HARNESS"
  fi
  if [ "$DOCKER_GATEWAY_ONLY" = 1 ] && [ "$DOCKER" = 0 ]; then
    [ "$CLIENT_ONLY_FLAG$HARDENED_FLAG" = 00 ] && [ -z "$ROLE_FLAG" ] || fail "--gateway-only cannot be combined with another role."
    NO_HARDENED_FLAG=1
  fi
  if [ -n "$ROLE_FLAG" ]; then
    # One role per invocation. Each of these already installs the CLI the way
    # `--client-only` does, so naming both is a contradiction, not a shorthand.
    [ "$CLIENT_ONLY_FLAG" = 0 ] || \
      fail "$ROLE_FLAG already installs the CLI without local gateway services; --client-only cannot be combined with it."
    [ "$GATEWAY_PORT_EXPLICIT" = 0 ] || \
      fail "--port sets the port of a LOCAL gateway; $ROLE_FLAG pairs with one elsewhere. Name it with --gateway-url https://<host>:<port>."
    [ "$MKCERT_EXPLICIT" = 0 ] || \
      fail "--mkcert provisions a certificate for a LOCAL gateway; $ROLE_FLAG pairs with one elsewhere. Verify its certificate with --trust-fingerprint sha256:… instead."
    # These roles are a client install plus a pairing: no local gateway, no
    # certificate to provision, and no embedding model — the gateway they pair
    # with owns the index and everything that searches it.
    CLIENT_ONLY=1
    WANT_MODEL=0
    WANT_TLS=0
  else
    [ "$PAIR_GATEWAY_URL_FLAG" = 0 ] || fail "--gateway-url is only meaningful with --collector, --openclaw or --hermes."
    [ "$PAIR_FINGERPRINT_FLAG" = 0 ] || fail "--trust-fingerprint is only meaningful with --collector, --openclaw or --hermes."
    [ "$PAIR_CODE_FLAG" = 0 ] || fail "--code is only meaningful with --collector, --openclaw or --hermes."
  fi
  [ "$RESUME_PAIRED" = 1 ] || read_pairing_code_file
  if [ "$EMBEDDER_FLAG" = 1 ] && [ "$WANT_MODEL" = 0 ]; then
    fail "--embedder names a model to install; it cannot be combined with --no-model, --client-only, --collector, --openclaw or --hermes."
  fi
  validate_access_flags
  if [ "$CLIENT_ONLY_FLAG" = 1 ]; then
    [ "$GATEWAY_PORT_EXPLICIT" = 0 ] || fail "--port cannot be used with --client-only."
    [ "$MKCERT_EXPLICIT" = 0 ] || fail "--mkcert cannot be used with --client-only."
    # A plain CLI host holds no index and no daemon credential worth sealing.
    # A collector host holds its device token, so `--collector` keeps the flag:
    # headless collector boxes are exactly where no OS keyring is available.
    [ "$KEYRING_PASSPHRASE_FLAG" = 0 ] || \
      fail "--keyring-passphrase-file cannot be used with --client-only. Use the local OS keyring."
  fi
  if [ -n "$HARNESS" ]; then
    # The harness keeps its own credentials in its own home, which this keyring
    # does not reach. Nothing this install writes here is worth sealing.
    [ "$KEYRING_PASSPHRASE_FLAG" = 0 ] || \
      fail "--keyring-passphrase-file cannot be used with $ROLE_FLAG. The harness keeps its credentials in its own home; nothing this install writes here needs sealing."
    # Accepting it silently would say this run had a daemon it chose not to
    # register, when the harness runs its own and this role registers none.
    [ "$WANT_SERVICE" = 1 ] || \
      fail "--no-service skips registering a daemon; $ROLE_FLAG registers none. The harness runs its own."
  fi
  echo ""
  printf ''"$C_BOLD"'Omnesis installer'"$C_RESET"' — fully local, fully private.\n'
  echo ""
  detect_platform
  print_telemetry_notice
  if [ -e "$CONFIG_DIR/managed-installation.json" ] || [ -L "$CONFIG_DIR/managed-installation.json" ] ||
     [ -e "$CONFIG_DIR/desktop-install.json" ] || [ -L "$CONFIG_DIR/desktop-install.json" ]; then
    fail "This profile is managed by another application. Use that application or a separate OMNESIS_CONFIG_DIR."
  fi
  if [ "$SETUP_INSTALLED" = 0 ] && [ -e "$CONFIG_DIR/headless-setup.json" ]; then
    fail "This profile belongs to an installed CLI. Use its own updater or a separate OMNESIS_CONFIG_DIR."
  fi
  if [ "$SETUP_INSTALLED" = 1 ]; then
    [ "$DOCKER$HARDENED_FLAG$METHOD_FLAG$CLIENT_ONLY_FLAG" = 0000 ] && [ -z "$HARNESS" ] || fail "Setup cannot change the installation method."
    [ ! -e "$CONFIG_DIR/install-method" ] || fail "This configuration is managed by another installer."
    ensure_supported_linux_libc
    [ "$CLIENT_ONLY" = 1 ] || choose_gateway_account
    show_install_plan
    [ "$DRY_RUN" = 0 ] || return 0
    [ -x "$OMNESIS_BIN" ] || fail "The installed CLI is missing."
    if [ "$CLIENT_ONLY" = 0 ] && [ "$WANT_SERVICE" = 1 ]; then
      command -v curl >/dev/null 2>&1 || fail "Install curl before starting the gateway service."
    fi
    configure_network_budget
    choose_embedder final
    configure_native
    return 0
  fi
  plan_beside_docker
  note_registered_services
  plan_existing_update
  plan_existing_harness
  # Before Node, before the CLI, and above all before a single-use pairing code
  # is asked for: a harness role on a machine with no harness is refused now,
  # not after an install that cannot be used and a code that cannot be reused.
  # After detect_platform only, so an unsupported OS is named as one.
  harness_preflight
  if [ "$DOCKER" = 1 ]; then
    [ "$DOCKER_BUILD_FLAG" = 0 ] || docker_resolve_build_context
    show_install_plan
    [ "$DRY_RUN" = 0 ] || return 0
    stage "Installing the Docker stack"
    docker_install
    return 0
  fi
  ensure_supported_linux_libc
  if [ "$DRY_RUN" = 1 ]; then
    # Validate all read-only gateway-account state. An implicit interactive
    # first-run choice stays clearly deferred rather than being guessed.
    if [ "$CLIENT_ONLY" != 1 ] && [ "$UPDATE_EXISTING" = 0 ]; then choose_gateway_account preview; fi
    show_install_plan
    return 0
  fi
  if [ "$UPDATE_EXISTING" = 1 ]; then
    record_telemetry_notice
    update_existing_install
    return 0
  fi
  if [ "$HARNESS_EXISTING" = 1 ]; then
    harness_on_existing_install
    return 0
  fi
  # Asked before the plan and every mutation, so the printed role is the one
  # this run will actually install.
  [ "$CLIENT_ONLY" = 1 ] || choose_gateway_account
  show_install_plan
  configure_network_budget
  stage "Preparing the host"
  prepare_node_for_install
  if [ "$METHOD" = source ]; then
    require_source_build_memory
    ensure_git
    ensure_source_build_tools
  fi
  [ "$REPLACE_SOURCE_WRAPPER" = 0 ] || [ "$METHOD" = package ] || \
    fail "--replace-source-wrapper needs a package install. Use --method package, or use --method auto without --edge."
  # Ask before the clone and the build, so the operator can walk away. A first
  # install has no CLI to read the model catalog from yet; that run asks the
  # moment one exists, still before anything is downloaded or started.
  choose_embedder
  stage "Installing the CLI"
  if [ "$METHOD" = package ]; then install_package; else install_source; fi
  choose_embedder final
  info "Installed: $("$OMNESIS_BIN" --version 2>/dev/null || echo '(version unavailable)')"
  configure_native
}

# Source, npm and preassembled installations converge here. Keep this in the
# standalone script so old release tags and piped source installs still work.
configure_native() {
  stage "Configuring this machine"
  if [ "$CLIENT_ONLY" = 1 ]; then
    # A harness host has nothing of Omnesis's to seal — the harness keeps its
    # credentials in its own home — and a keyring armed here would seal
    # whatever else of Omnesis this account holds as a side effect.
    if [ -z "$HARNESS" ]; then
      setup_keyring_init
      setup_keyring_migrate
    fi
    if [ "$COLLECTOR" = 1 ]; then
      setup_collector_storage_keys
      if [ "$RESUME_PAIRED" = 1 ]; then
        # A retry after a successful redeem must neither consume another
        # pairing code nor point the saved token at a different host.
        SAVED_ORIGIN=$(node -e '
          const u = new URL(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).gatewayUrl);
          if (u.protocol !== "https:") process.exit(1);
          process.stdout.write(u.origin);
        ' "$CONFIG_DIR/collector-pairing-state.json" 2>/dev/null) || fail "Check the existing collector pairing before resuming setup."
        [ -z "$PAIR_GATEWAY_URL" ] || [ "${PAIR_GATEWAY_URL%/}" = "$SAVED_ORIGIN" ] || fail "This collector was paired to a different gateway."
        PAIR_GATEWAY_URL="$SAVED_ORIGIN"
      else
        resolve_gateway
        collector_save_access_token
        read_pairing_code collector
        collector_pair
      fi
      collector_register_service
      PACKAGE_SERVICE_REBOUND=1
      if [ "$WANT_SERVICE" = 1 ] && { ! restart_package_service_for_wrapper collector ||
         ! restart_moved_source_service collector; }; then
        PACKAGE_SERVICE_REBOUND=0
      fi
      collector_wait_online
      if [ "$SETUP_INSTALLED" = 1 ] && [ "$WANT_SERVICE" = 1 ] && { [ "$COLLECTOR_ONLINE" != 1 ] || ! package_service_is_running collector; }; then
        fail "The collector is paired but its connection has not been verified. Check service status, then retry setup."
      fi
      if [ "$WANT_SERVICE" = 1 ] && [ "$COLLECTOR_ONLINE" = 1 ] && [ "$PACKAGE_SERVICE_REBOUND" = 1 ]; then
        finalize_package_source_wrapper healthy
      else
        finalize_package_source_wrapper unsafe
      fi
      rm -f "$CONFIG_DIR/install-method"
      print_collector_banner
      return 0
    fi
    if [ -n "$HARNESS" ]; then
      harness_pair_and_connect
      finalize_package_source_wrapper unsafe
      rm -f "$CONFIG_DIR/install-method"
      print_harness_banner
      return 0
    fi
    finalize_package_source_wrapper unsafe
    rm -f "$CONFIG_DIR/install-method"
    print_client_banner
    return 0
  fi
  note_port_move
  if [ "$GATEWAY_PORT_EXPLICIT" = 1 ]; then
    set_env OMNESIS_GATEWAY_PORT "$GATEWAY_PORT"
  elif SAVED_GATEWAY_PORT="$(dotenv_value OMNESIS_GATEWAY_PORT)"; then
    valid_gateway_port "$SAVED_GATEWAY_PORT" || \
      fail "OMNESIS_GATEWAY_PORT in $CONFIG_DIR/.env must be a whole number from 1 through 65535."
    GATEWAY_PORT="$SAVED_GATEWAY_PORT"
  fi
  GATEWAY_BIND="$(dotenv_value OMNESIS_BIND || printf '%s' '0.0.0.0')"
  GATEWAY_HEALTH_ORIGIN="$(local_gateway_health_origin "$GATEWAY_BIND" "$GATEWAY_PORT")" || \
    fail "OMNESIS_BIND in $CONFIG_DIR/.env is not a valid local gateway bind address."
  align_configured_gateway_url_port
  if [ "$WANT_HARDENED" = 1 ]; then
    hardened_install
    finalize_package_source_wrapper unsafe
    rm -f "$CONFIG_DIR/install-method"
    print_hardened_banner
    return 0
  fi
  provision_tls
  # The gateway URL has to name whatever the certificate covers, so TLS
  # provisioning claims the key first: Tailscale and mkcert certificates are
  # valid only for the names they minted, and a client dialling a stale host
  # against either one fails the handshake. localhost is the fallback for a
  # run that minted no named cert.
  if [ "$GATEWAY_PORT" != 7600 ] && ! env_key_set OMNESIS_GATEWAY_URL; then
    append_env OMNESIS_GATEWAY_URL "https://localhost:$GATEWAY_PORT"
  fi
  setup_keyring_init
  setup_keyring_migrate
  record_telemetry_notice
  start_services
  PACKAGE_SERVICE_REBOUND=1
  if [ "$WANT_SERVICE" = 1 ] && { ! restart_package_service_for_wrapper gateway ||
     ! restart_moved_source_service gateway; }; then
    PACKAGE_SERVICE_REBOUND=0
  fi
  if [ "$WANT_SERVICE" != 1 ]; then
    finalize_package_source_wrapper unsafe
    if [ "$WANT_MODEL" = 1 ]; then
      warn "Services not registered — start the gateway, then run: omnesis model install $EMBEDDER_ID"
    fi
  elif [ "$PACKAGE_SERVICE_REBOUND" = 1 ] && wait_for_gateway; then
    if { [ "$METHOD" != package ] && [ "$SETUP_INSTALLED" = 0 ]; } || package_service_is_running gateway; then
      GATEWAY_HEALTHY=1
      if [ "$DOCKER_GATEWAY_ONLY" = 1 ] || { restart_package_service_for_wrapper collector && restart_moved_source_service collector; }; then
        install_model
        setup_codex_agent
        setup_claude_code_agent
        choose_certificate_gateway_url
        finalize_package_source_wrapper healthy
      else
        PACKAGE_SERVICE_REBOUND=0
        finalize_package_source_wrapper unsafe
      fi
    else
      PACKAGE_SERVICE_REBOUND=0
      warn "The gateway stopped being supervised after its health response. The source launcher will be retained."
      finalize_package_source_wrapper unsafe
      fail_unhealthy_gateway
    fi
  else
    finalize_package_source_wrapper unsafe
    fail_unhealthy_gateway
  fi
  rm -f "$CONFIG_DIR/install-method"
  print_banner
}

main "$@"
