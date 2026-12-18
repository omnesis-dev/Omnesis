// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Drives the real installer's `--docker` role against a fake `docker`.
 *
 * The seam here is that binary. Every effect the role has on this host goes
 * through it — the pre-flight, the pull, `up -d`, and the CLI itself, which in
 * this mode runs inside a container — so a recorder planted as `docker` sees
 * the whole run, and the CLI calls it makes land in the same log the other
 * installer suites read.
 *
 * Nothing is built and no container is started: what the role produces on this
 * host is a compose file, an image tag, a marker naming how this install runs,
 * and a wrapper — and those four artifacts are what these tests read.
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  HAS_REAL_OPENSSL,
  callStartingWith,
  createFixture,
  destroyFixture,
  fixturePath,
  HAS_PTY,
  installUnresolvableLocalNames,
  installer,
  mintCert,
  plantGatewayCert,
  prepareHome,
  repoRoot,
  runInstaller as runInstallerRaw,
  runInstallerOnTty as runInstallerOnTtyRaw,
  writeExecutable,
} from "./installer-harness.mjs";

const GATEWAY_URL = "https://gateway.example.com:7600";
const GATEWAY_FP = "b".repeat(64);
const PAIRING_CODE = "R4TN8W2QJ6";

/**
 * The `docker` a Docker-role run sees. It records every invocation, answers
 * the pre-flight, and — when a compose command ends in `omnesis <args>` —
 * stands in for the CLI, appending those arguments to the same call log the
 * other suites assert against.
 */
const DOCKER_SHIM = `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$OMNESIS_TEST_DOCKER"
case "$1" in
  info)
    if [ -n "\${OMNESIS_TEST_DOCKER_INFO_ERROR:-}" ]; then printf '%s\\n' "$OMNESIS_TEST_DOCKER_INFO_ERROR" >&2; exit 1; fi
    [ -z "\${OMNESIS_TEST_DOCKER_ROOT:-}" ] || printf '%s\\n' "$OMNESIS_TEST_DOCKER_ROOT"; exit 0 ;;
  context) printf '%s\\n' "\${OMNESIS_TEST_DOCKER_ENDPOINT:-unix:///var/run/docker.sock}"; exit 0 ;;
  image)
    [ -z "\${OMNESIS_TEST_IMAGES_ABSENT:-}" ] || exit 1
    # An image this run removed is gone from then on.
    case "$2" in
      rm) printf '%s\\n' "$3" >> "$OMNESIS_TEST_DOCKER.removed" ;;
      inspect) ! grep -qxF -- "$3" "$OMNESIS_TEST_DOCKER.removed" 2>/dev/null || exit 1 ;;
    esac
    exit 0 ;;
  # The images this install's containers run, one per line.
  ps)
    # Which compose files own a project's containers; another install's, when a test names one.
    case "$*" in
      *project.config_files*) [ -z "\${OMNESIS_TEST_DOCKER_PS_OWNERS:-}" ] || printf '%s\\n' "$OMNESIS_TEST_DOCKER_PS_OWNERS"; exit 0 ;;
    esac
    [ -z "\${OMNESIS_TEST_DOCKER_PS_IMAGES:-}" ] || printf '%s\\n' $OMNESIS_TEST_DOCKER_PS_IMAGES; exit 0 ;;
  manifest)
    case "\${OMNESIS_TEST_MANIFEST_MODE:-success}" in
      success) exit 0 ;;
      auth) echo 'unauthorized: authentication required' >&2; exit 1 ;;
      network) echo "\${OMNESIS_TEST_MANIFEST_ERROR:-dial tcp: connection refused}" >&2; exit 1 ;;
      missing) echo 'manifest unknown: manifest unknown' >&2; exit 1 ;;
      unsupported) echo 'docker: manifest inspect is not supported' >&2; exit 1 ;;
    esac ;;
  compose)
    if [ "$2" = version ]; then
      [ -z "\${OMNESIS_TEST_COMPOSE_VERSION:-}" ] || printf '%s\\n' "$OMNESIS_TEST_COMPOSE_VERSION"
      exit 0
    fi ;;
  run)
    # The gateway image's runtime, stood in for by this host's node — the real
    # one, when a test has hidden it from the installer.
    while [ "$#" -gt 0 ]; do
      if [ "$1" = -e ]; then shift; exec "\${OMNESIS_TEST_REAL_NODE:-node}" -e "$@"; fi
      shift
    done
    exit 0 ;;
  *) exit 0 ;;
esac

# Everything after the literal word \`omnesis\` is a CLI invocation. The compose
# file path also contains "omnesis", but as one path component of one argument,
# so an exact word match cannot confuse the two.
SEEN=0
CLI_ARGS=""
# Compose gives the container a terminal unless it is run with -T, and the CLI
# answers a person on one and a program, in JSON, without.
CLI_TTY=1
for ARG in "$@"; do
  if [ "$SEEN" = 1 ]; then CLI_ARGS="$CLI_ARGS $ARG"; continue; fi
  if [ "$ARG" = -T ]; then CLI_TTY=0; fi
  if [ "$ARG" = omnesis ]; then SEEN=1; fi
done

if [ "$SEEN" = 1 ]; then
  # pair --help answers before anything is logged, as the real CLI's does; a
  # test can drop --code-file to stand in for an image from before it.
  case "$CLI_ARGS" in
    " pair --help")
      [ -n "\${OMNESIS_TEST_PAIR_NO_CODE_FILE:-}" ] || echo "  --code-file  Read the code from a file"
      exit 0 ;;
  esac
  printf '%s\\n' "\${CLI_ARGS# }" >> "$OMNESIS_TEST_CALLS"
  # shellcheck disable=SC2086
  set -- $CLI_ARGS
  case "$1" in
    --version) echo "9.9.0" ;;
    model)
      if [ "$2" = catalog ]; then
        printf '{"default":"fast-embed","assignedId":"%s","entries":[{"id":"fast-embed","name":"Fast embed","sizeBytes":140000000,"embedDim":768},{"id":"wide-embed","name":"Wide embed","sizeBytes":600000000,"embedDim":1024}]}\\n' "\${OMNESIS_TEST_ASSIGNED_EMBEDDER:-}"
      fi
      ;;
    devices)
      # What the real "devices pair --kind portal" prints, colours and all.
      if [ "$2 \${3:-} \${4:-}" = "pair --kind portal" ]; then
        printf '\\n\\033[1mPairing code:\\033[0m \\033[36m%s\\033[0m\\n\\033[2mExpires in 599s. Scopes: admin\\033[0m\\n' "\${OMNESIS_TEST_PORTAL_CODE:-3F9A0C21BE}"
      fi
      ;;
    keyring)
      # What the real commands print, for a person and for a program. The
      # recovery code is a fixture's, recognisable wherever it lands.
      case "$2" in
        init)
          if [ "$CLI_TTY" = 1 ]; then echo "Install root key ready (passphrase)."
          else printf '{ "keyName": "install-root-key-v1", "created": true }\n'; fi ;;
        export-recovery)
          if [ "$CLI_TTY" = 1 ]; then
            printf '\nOmnesis recovery code\n\n    RCVR-FIXT-CODE-0001\n\nWrite this down and keep it offline — it is shown only once.\n'
          else printf '{ "recoveryCode": "RCVR-FIXT-CODE-0001", "envelopePath": "/x" }\n'; fi ;;
        migrate|storage-init)
          if [ "$CLI_TTY" = 1 ]; then echo "Migrated 2 secret files."
          else printf '{ "candidates": 2, "present": 0, "encrypted": 0 }\n'; fi ;;
      esac
      ;;
    pair)
      prev=""
      for arg in "$@"; do
        if [ "$prev" = "--code-file" ]; then
          printf '%s %s\n' "$(ls -ln "$arg" | cut -c1-10)" "$(cat "$arg")" >> "$OMNESIS_TEST_CALLS.codes"
        fi
        prev="$arg"
      done
      if [ -t 0 ]; then printf 'pair stdin is a tty\n' >> "$OMNESIS_TEST_CALLS"; fi
      if [ -n "\${OMNESIS_TEST_PAIR_FAIL:-}" ]; then
        # The value is the exit status, so a test can drive the CLI's real
        # EXIT_GATEWAY_DOWN (64) and not only a generic refusal. "1" keeps its
        # existing meaning: a code the gateway saw and rejected.
        if [ "\${OMNESIS_TEST_PAIR_FAIL}" = 64 ]; then
          echo "Cannot reach the gateway. Check that it is running, and that its port is reachable from here." >&2
          exit 64
        fi
        echo "Invalid or expired pairing code." >&2
        exit 1
      fi
      # What the real command prints on success, bold name and all.
      printf 'Paired as \\033[1m%s\\033[0m (collector) id=0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a\\r\\n' "\${OMNESIS_TEST_PAIRED_NAME:-studio-northstar}"
      ;;
    *) : ;;
  esac
  exit 0
fi

for ARG in "$@"; do
  case "$ARG" in
    config)
      if [ -n "\${OMNESIS_TEST_OLD_SERVICES:-}" ]; then
        printf '%s\\n' "$OMNESIS_TEST_OLD_SERVICES"
      else
        awk '/^  [a-z-]+:/ { sub(/:$/, "", $1); print $1 }' "$3"
      fi
      exit 0 ;;
    stat)
      # The socket's group as a container sees it, asked through the updater.
      [ -z "\${OMNESIS_TEST_SOCKET_GID:-}" ] || printf '%s\r\n' "$OMNESIS_TEST_SOCKET_GID"
      exit 0 ;;
    pull)
      for PULLED in "$@"; do :; done
      # Compose's progress, written anywhere but a terminal: a line per layer
      # per state change.
      case " $* " in
        *" --quiet "*) ;;
        *) for LAYER in a290a7533579 b3c1d2e4f5a6; do
             printf ' %s Downloading 358.6MB\n %s Extracting 3B\n' "$LAYER" "$LAYER" >&2
           done ;;
      esac
      # Failures are counted across every pull, or across one service's when
      # OMNESIS_TEST_PULL_FAIL_SERVICE names it.
      PULL_PATTERN='--profile update pull'
      if [ -n "\${OMNESIS_TEST_PULL_FAIL_SERVICE:-}" ]; then
        [ "$PULLED" = "$OMNESIS_TEST_PULL_FAIL_SERVICE" ] || exit 0
        PULL_PATTERN="--profile update pull.* $PULLED$"
      fi
      if [ -n "\${OMNESIS_TEST_PULL_FAIL_TIMES:-}" ] && \\
         [ "$(grep -c -- "$PULL_PATTERN" "$OMNESIS_TEST_DOCKER")" -le "$OMNESIS_TEST_PULL_FAIL_TIMES" ]; then
        echo "\${OMNESIS_TEST_PULL_ERROR:-dial tcp 20.26.156.211:443: connect: connection refused}" >&2
        exit 1
      fi
      if [ -n "\${OMNESIS_TEST_PULL_FAIL:-}" ]; then
        [ -z "\${OMNESIS_TEST_PULL_ERROR:-}" ] || printf '%s\\n' "$OMNESIS_TEST_PULL_ERROR" >&2
        exit 1
      fi ;;
  esac
done
exit 0
`;

/** A CLI shim the Docker role never reaches — no npm install happens here. */
const UNUSED_CLI_SHIM = "#!/bin/sh\nexit 1\n";

const REGISTRY_CURL_SHIM = `#!/bin/sh
OUT=""
HEADERS=""
AUTH=""
URL=""
MAX_FILESIZE=""
FORMAT=""
printf '%s\\n' "$*" >> "$OMNESIS_TEST_CURL_LOG"
while [ "$#" -gt 0 ]; do
  case "$1" in
    -D|-o|-w|-H|--max-time|--max-filesize|--data-urlencode)
      [ "$1" = -D ] && HEADERS="$2"
      [ "$1" = -o ] && OUT="$2"
      [ "$1" = -w ] && FORMAT="$2"
      [ "$1" = -H ] && AUTH="$2"
      [ "$1" = --max-filesize ] && MAX_FILESIZE="$2"
      shift 2 ;;
    --config)
      AUTH="$(sed -n 's/^header = "\\(.*\\)"$/\\1/p' "$2")"
      shift 2 ;;
    -*) shift ;;
    *) URL="$1"; shift ;;
  esac
done
case "$URL" in
  */token)
    [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = token-fail ] && exit 7
    if [ -n "\${OMNESIS_TEST_TOKEN_STATUS_TIMES:-}" ] && [ "$(grep -c 'example.test/token' "$OMNESIS_TEST_CURL_LOG")" -le "$OMNESIS_TEST_TOKEN_STATUS_TIMES" ]; then
      : > "$OUT"
      printf '%s' "$OMNESIS_TEST_TOKEN_STATUS"
      exit 0
    fi
    if [ "\${OMNESIS_TEST_OVERSIZE:-}" = token ] && [ -n "$MAX_FILESIZE" ]; then exit 63; fi
    if [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = token-auth ]; then
      : > "$OUT"
      [ -z "$FORMAT" ] || printf 403
      exit 0
    fi
    if [ "\${OMNESIS_TEST_TOKEN_FIELD:-token}" = access_token ]; then
      TOKEN_BODY='{"access_token":"fixture-token"}'
    else
      TOKEN_BODY='{"token":"fixture-token"}'
    fi
    if [ -n "$OUT" ]; then printf '%s\\n' "$TOKEN_BODY" > "$OUT"; else printf '%s\\n' "$TOKEN_BODY"; fi
    [ -z "$FORMAT" ] || printf 200
    exit 0 ;;
  */v2/*/tags/list*)
    [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = fail ] && exit 7
    if [ -n "\${OMNESIS_TEST_TAGS_FAIL_TIMES:-}" ] && [ "$(grep -c 'tags/list' "$OMNESIS_TEST_CURL_LOG")" -le "$OMNESIS_TEST_TAGS_FAIL_TIMES" ]; then
      if [ -n "\${OMNESIS_TEST_TAGS_FAIL_STATUS:-}" ]; then
        printf 'HTTP/1.1 %s Failure\\r\\n\\r\\n' "$OMNESIS_TEST_TAGS_FAIL_STATUS" > "$HEADERS"
        : > "$OUT"
        printf '%s' "$OMNESIS_TEST_TAGS_FAIL_STATUS"
        exit 0
      fi
      echo "curl: (28) Operation timed out after 10002 milliseconds" >&2
      exit 28
    fi
    [ "\${OMNESIS_TEST_OVERSIZE:-}" = tags ] && [ -n "$MAX_FILESIZE" ] && exit 63
    if [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = direct-auth ]; then
      printf 'HTTP/1.1 403 Forbidden\\r\\n\\r\\n' > "$HEADERS"
      : > "$OUT"
      printf 403
      exit 0
    fi
    if [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = direct-unauthorized ]; then
      printf 'HTTP/1.1 401 Unauthorized\\r\\n\\r\\n' > "$HEADERS"
      : > "$OUT"
      printf 401
      exit 0
    fi
    case "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" in
      challenge|authenticated-auth|token-auth|token-fail) NEED_CHALLENGE=1 ;;
      *) NEED_CHALLENGE=0 ;;
    esac
    if [ "$NEED_CHALLENGE" = 1 ] && [ "$AUTH" != "Authorization: Bearer fixture-token" ]; then
      TOKEN_REALM="\${OMNESIS_TEST_TOKEN_REALM:-https://auth.example.test/token}"
      SECOND_CHALLENGE=""
      [ -z "\${OMNESIS_TEST_SECOND_CHALLENGE:-}" ] || SECOND_CHALLENGE=', Basic realm="https://login.example.test/"'
      printf 'HTTP/1.1 401 Unauthorized\\r\\nWWW-Authenticate: Bearer realm="%s",service="registry.example.test"%s\\r\\n\\r\\n' "$TOKEN_REALM" "$SECOND_CHALLENGE" > "$HEADERS"
      : > "$OUT"
      printf 401
      exit 0
    fi
    if [ "\${OMNESIS_TEST_REGISTRY_MODE:-challenge}" = authenticated-auth ]; then
      printf 'HTTP/1.1 401 Unauthorized\\r\\n\\r\\n' > "$HEADERS"
      : > "$OUT"
      printf 401
      exit 0
    fi
    TAGS="$OMNESIS_TEST_REGISTRY_TAGS"
    case "$URL" in
      */omnesis-gateway/tags/list*) [ -z "\${OMNESIS_TEST_GATEWAY_TAGS:-}" ] || TAGS="$OMNESIS_TEST_GATEWAY_TAGS" ;;
      */omnesis-collector/tags/list*) [ -z "\${OMNESIS_TEST_COLLECTOR_TAGS:-}" ] || TAGS="$OMNESIS_TEST_COLLECTOR_TAGS" ;;
      */omnesis-updater/tags/list*) [ -z "\${OMNESIS_TEST_UPDATER_TAGS:-}" ] || TAGS="$OMNESIS_TEST_UPDATER_TAGS" ;;
    esac
    LINK=""
    case "$URL" in
      */omnesis-gateway/tags/list*last=*) TAGS="$OMNESIS_TEST_REGISTRY_TAGS_PAGE_2" ;;
      */omnesis-gateway/tags/list*) LINK="\${OMNESIS_TEST_REGISTRY_LINK:-}" ;;
    esac
    if [ -n "\${OMNESIS_TEST_ENDLESS_PAGES:-}" ]; then
      PAGE="$(grep -c 'omnesis-gateway/tags/list' "$OMNESIS_TEST_CURL_LOG")"
      LINK="/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000&last=$PAGE"
    fi
    if [ -n "$LINK" ]; then
      if [ "\${OMNESIS_TEST_LINK_REL:-quoted}" = unquoted ]; then
        printf 'HTTP/1.1 200 OK\\r\\nLink: <%s>; rel=next\\r\\n\\r\\n' "$LINK" > "$HEADERS"
      elif [ "\${OMNESIS_TEST_LINK_REL:-quoted}" = invalid ]; then
        printf 'HTTP/1.1 200 OK\\r\\nLink: <%s>; rel=previous\\r\\n\\r\\n' "$LINK" > "$HEADERS"
      else
        printf 'HTTP/1.1 200 OK\\r\\nLink: <%s>; rel="next"\\r\\n\\r\\n' "$LINK" > "$HEADERS"
      fi
    else
      printf 'HTTP/1.1 200 OK\\r\\n\\r\\n' > "$HEADERS"
    fi
    printf '%s\\n' "$TAGS" > "$OUT"
    printf 200
    exit 0 ;;
  *) exit "\${OMNESIS_TEST_CURL_EXIT:-0}" ;;
esac
`;

/** Where this suite's fake `docker` writes what it was asked to do. */
function dockerLog(home) {
  return join(home, "docker-calls.log");
}

function withDockerEnv(home, extra) {
  // A failed pull or registry read is retried after a pause; no run here waits
  // for it.
  return {
    OMNESIS_TEST_DOCKER: dockerLog(home),
    OMNESIS_DOCKER_PULL_RETRY_SECONDS: "0",
    OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS: "0",
    ...extra,
  };
}

function readDockerCalls(home) {
  const path = dockerLog(home);
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
}

/**
 * A single run of the Docker role. The home is prepared first so the fake
 * `docker` has a log to append to before the installer starts.
 */
function runInstaller(name, args, extraEnv = {}) {
  const home = prepareHome(name);
  const run = runInstallerRaw(name, args, withDockerEnv(home, extraEnv));
  return { ...run, docker: readDockerCalls(run.home) };
}

function runInstallerOnTty(name, args, answers, extraEnv = {}) {
  const home = prepareHome(name);
  const run = runInstallerOnTtyRaw(name, args, answers, withDockerEnv(home, extraEnv));
  return { ...run, docker: readDockerCalls(run.home) };
}

const composeAt = (run) => readFileSync(join(run.configDir, "docker-compose.yml"), "utf8");

beforeEach(() => {
  createFixture({ name: "docker", versions: ["9.9.0"], cliShim: UNUSED_CLI_SHIM });
  writeExecutable(fixturePath("fake-bin", "docker"), DOCKER_SHIM);
});

afterEach(destroyFixture);

/** The flags every non-interactive Docker run here shares. */
const QUIET = ["--docker", "--no-model", "--no-keyring", "--version", "9.9.0"];
/** QUIET for a build: a build is tagged with its checkout's version, so it names no release. */
const BUILD = ["--docker", "--no-model", "--no-keyring", "--build"];
/** The version of the checkout these tests build: the installer's own. */
const CHECKOUT_VERSION = JSON.parse(
  readFileSync(join(repoRoot, "packages", "cli", "package.json"), "utf8"),
).version;

describe("install.sh --docker: what it puts on this host", () => {
  test.each([
    ["Darwin", true],
    ["Linux", false],
  ])("host sleep guidance follows the %s Docker host", (platform, expected) => {
    writeExecutable(
      fixturePath("fake-bin", "uname"),
      `#!/bin/sh\ncase "$1" in -m) echo ${platform === "Darwin" ? "arm64" : "x86_64"} ;; *) echo ${platform} ;; esac\n`,
    );
    const run = runInstaller(`sleep-guide-${platform}`, QUIET);
    expect(run.status, run.output).toBe(0);
    expect(run.output.includes("Keep this Mac available for your other devices")).toBe(expected);
    if (expected) expect(run.output).toContain("https://omnesis.dev/docs/install#mac-server");
  });

  test.each(["--combined", "--gateway-only"])(
    "%s removes only the prior separate collector",
    (flag) => {
      const name = `transition-${flag}`;
      const home = prepareHome(name);
      const configDir = join(home, ".config", "omnesis");
      mkdirSync(configDir, { recursive: true });
      writeFileSync(
        join(configDir, "docker-compose.yml"),
        "name: old-project\nservices:\n  gateway: {}\n  collector: {}\n",
      );
      writeFileSync(join(configDir, ".env"), "OMNESIS_IMAGE_TAG=9.9.0\n");
      const run = runInstaller(name, [...QUIET, flag], {
        OMNESIS_TEST_OLD_SERVICES: "gateway\ncollector",
      });
      expect(run.status).toBe(0);
      expect(run.docker.filter((call) => / (stop|rm) /.test(call))).toEqual([
        `docker compose -f ${configDir}/docker-compose.yml stop -t 90 collector`,
        `docker compose -f ${configDir}/docker-compose.yml rm -f collector`,
      ]);
      expect(parseYaml(composeAt(run)).services.collector).toBeUndefined();
    },
  );

  test("an existing compose file without a recorded or running version fails closed", () => {
    const name = "unknown-previous";
    const config = join(prepareHome(name), ".config/omnesis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "docker-compose.yml"), "services:\n  gateway: {}\n");
    const result = runInstaller(name, QUIET);
    expect(result.status).toBe(1);
    expect(result.output).toContain("Cannot verify the previous Docker version");
    expect(result.docker.some((call) => call.includes("up -d"))).toBe(false);
  });

  test("refuses to change a collector-only config into a gateway", () => {
    const home = prepareHome("refuse-role-move");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true });
    const previous = "services:\n  collector: {}\n";
    writeFileSync(join(configDir, "docker-compose.yml"), previous);
    writeFileSync(join(configDir, ".env"), "OMNESIS_IMAGE_TAG=9.9.0\n");
    const run = runInstaller("refuse-role-move", QUIET, { OMNESIS_TEST_OLD_SERVICES: "collector" });
    expect(run.status).toBe(1);
    expect(run.output).toContain("separate OMNESIS_CONFIG_DIR");
    expect(composeAt(run)).toBe(previous);
    expect(run.docker.some((call) => / (stop|rm) /.test(call))).toBe(false);
  });

  test("a root installer keeps daemons unprivileged without recursively changing state", () => {
    writeExecutable(
      fixturePath("fake-bin", "id"),
      '#!/bin/sh\ncase "$1" in -u|-g) echo 0 ;; *) echo root ;; esac\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "chown"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$OMNESIS_TEST_CHOWN"\n',
    );
    const ownershipLog = fixturePath("ownership.log");
    const run = runInstaller("root-install", QUIET, { OMNESIS_TEST_CHOWN: ownershipLog });
    expect(run.status).toBe(0);
    const compose = parseYaml(composeAt(run));
    expect(compose.services.gateway.user).toBe("10001:10001");
    expect(compose.services.collector.user).toBe("10001:10001");
    expect(compose.services.updater.user).toBe("0:0");
    const ownership = readFileSync(ownershipLog, "utf8");
    expect(ownership).toContain(`-h 10001:10001 ${run.configDir}`);
    expect(ownership).not.toMatch(/(^|\s)-[a-zA-Z]*[Rr]/);
  });

  test("a root re-install keeps an existing root project's daemons on root", () => {
    // Earlier root installs ran every service as 0:0, so their databases,
    // token and keys are root's, and the installer never re-owns them.
    writeExecutable(
      fixturePath("fake-bin", "id"),
      '#!/bin/sh\ncase "$1" in -u|-g) echo 0 ;; *) echo root ;; esac\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "chown"),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$OMNESIS_TEST_CHOWN"\n',
    );
    const ownershipLog = fixturePath("ownership.log");
    const home = prepareHome("root-reinstall");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, "docker-compose.yml"),
      'services:\n  gateway:\n    user: "0:0"\n  collector:\n    user: "0:0"\n  updater:\n    user: "0:0"\n',
    );
    writeFileSync(join(configDir, ".env"), "OMNESIS_IMAGE_TAG=9.9.0\n");
    const run = runInstaller("root-reinstall", QUIET, {
      OMNESIS_TEST_CHOWN: ownershipLog,
      OMNESIS_TEST_OLD_SERVICES: "gateway\ncollector\nupdater",
    });
    expect(run.status).toBe(0);
    const compose = parseYaml(composeAt(run));
    expect(compose.services.gateway.user).toBe("0:0");
    expect(compose.services.collector.user).toBe("0:0");
    expect(readFileSync(ownershipLog, "utf8")).not.toContain("10001");

    // A project already on the unprivileged account, beside its root updater, stays there.
    writeFileSync(
      join(configDir, "docker-compose.yml"),
      'services:\n  gateway:\n    user: "10001:10001"\n  collector:\n    user: "10001:10001"\n  updater:\n    user: "0:0"\n',
    );
    const again = runInstaller("root-reinstall", QUIET, {
      OMNESIS_TEST_CHOWN: ownershipLog,
      OMNESIS_TEST_OLD_SERVICES: "gateway\ncollector\nupdater",
    });
    expect(again.status).toBe(0);
    expect(parseYaml(composeAt(again)).services.gateway.user).toBe("10001:10001");
  });

  test.each(
    [
      [],
      ["--combined"],
      ["--gateway-only"],
      [
        "--collector",
        "--gateway-url",
        GATEWAY_URL,
        "--trust-fingerprint",
        GATEWAY_FP,
        "--code",
        PAIRING_CODE,
      ],
    ].map((args) => [args]),
  )("Docker daemons have a private home writable by their runtime uid (%j)", (args) => {
    writeExecutable(
      fixturePath("fake-bin", "id"),
      '#!/bin/sh\ncase "$1" in -u) echo 23456 ;; -g) echo 23457 ;; *) echo fixture ;; esac\n',
    );
    const run = runInstaller("writable-home", [...QUIET, ...args]);
    expect(run.status, run.stderr).toBe(0);
    const { gateway, collector } = parseYaml(composeAt(run)).services;
    for (const service of [gateway, collector].filter(Boolean)) {
      expect(service.user).toBe("23456:23457");
      expect(service.tmpfs).toContain("/home/omnesis:uid=23456,gid=23457,mode=0700,size=16m");
    }
  });

  test("combined topology runs both daemons in the gateway service", () => {
    const run = runInstaller("combined", [...BUILD, "--combined"]);
    expect(run.status).toBe(0);
    const compose = parseYaml(composeAt(run));
    expect(Object.keys(compose.services)).toEqual(["gateway", "updater"]);
    expect(compose.services.gateway.image).toContain("/omnesis-combined:");
    expect(compose.services.gateway.build.target).toBe("combined-runtime");
    expect(compose.services.gateway.stop_grace_period).toBe("120s");
    expect(compose.services.gateway.environment).toContain(
      "OMNESIS_GATEWAY_URL=https://localhost:7600",
    );
    expect(compose.services.gateway.ports).toContain("127.0.0.1:3000:3000");
    expect(compose.services.updater.environment).toContain(
      "OMNESIS_GATEWAY_URL=https://gateway:7600",
    );
    expect(run.docker.some((call) => / up -d collector$/.test(call))).toBe(false);
  });

  test("gateway-only omits the collector", () => {
    const run = runInstaller("gateway-only", [...QUIET, "--gateway-only"]);
    expect(run.status).toBe(0);
    expect(Object.keys(parseYaml(composeAt(run)).services)).toEqual(["gateway", "updater"]);
    expect(run.docker.some((call) => / up -d collector$/.test(call))).toBe(false);
  });

  test("host networking publishes the configured gateway port directly", () => {
    const run = runInstaller("host-network", [
      ...QUIET,
      "--docker-network",
      "host",
      "--port",
      "17600",
    ]);
    expect(run.status).toBe(0);
    const compose = parseYaml(composeAt(run));
    expect(compose.services.gateway.network_mode).toBe("host");
    expect(compose.services.collector.network_mode).toBe("host");
    for (const service of [compose.services.gateway, compose.services.collector]) {
      expect(service.init).toBe(true);
      expect(service.cap_drop).toEqual(["ALL"]);
      expect(service.security_opt).toEqual(["no-new-privileges:true"]);
    }
    expect(compose.services.updater.network_mode).toBe("host");
    expect(compose.services.gateway.ports).toBeUndefined();
    expect(compose.services.collector.ports).toBeUndefined();
    expect(compose.services.gateway.environment).toContain("OMNESIS_GATEWAY_PORT=17600");
    expect(compose.services.gateway.environment).toContain("OMNESIS_OAUTH_CALLBACK_HOST=127.0.0.1");
    expect(compose.services.collector.environment).toContain(
      "OMNESIS_OAUTH_CALLBACK_HOST=127.0.0.1",
    );
    expect(compose.services.collector.environment).toContain(
      "OMNESIS_GATEWAY_URL=https://localhost:17600",
    );
    expect(compose.services.gateway.healthcheck.test.at(-1)).toBe("https://localhost:17600/health");
  });

  test.skipIf(!HAS_PTY)("never offers native Codex or Claude Code setup", () => {
    writeExecutable(fixturePath("fake-bin", "codex"), "#!/bin/sh\nexit 0\n");
    writeExecutable(fixturePath("fake-bin", "claude"), "#!/bin/sh\nexit 0\n");
    const run = runInstallerOnTty("docker-codex", QUIET, []);

    expect(run.status).toBe(0);
    expect(run.output).not.toContain(["Set up the agent with Codex", "Luna"].join(" "));
    expect(run.output).not.toContain(["Set up the agent with Claude", "Code"].join(" "));
  });

  test("a gateway that never becomes healthy fails the install and shows its compose log", () => {
    const run = runInstaller("stack-unhealthy", QUIET, {
      OMNESIS_TEST_CURL_EXIT: "7",
      OMNESIS_GATEWAY_WAIT_SECONDS: "1",
    });
    expect(run.status).toBe(1);
    expect(run.docker.some((call) => / compose .* logs .*gateway$/.test(call))).toBe(true);
    expect(run.output).toContain("The gateway is not running, so Omnesis is not ready.");
    expect(run.output).not.toContain("Omnesis is running in Docker.");
  });

  test.each([false, true])(
    "a Docker re-run refuses an older image before changing compose (live mismatch: %s)",
    (live) => {
      const name = "docker-backward-" + live;
      const first = runInstaller(name, QUIET);
      expect(first.status, first.output).toBe(0);
      const env = first.envFile();
      const compose = composeAt(first);
      writeFileSync(dockerLog(first.home), "");
      const attempt = runInstaller(
        name,
        live ? QUIET : [...QUIET.slice(0, -1), "9.8.0"],
        live
          ? {
              OMNESIS_TEST_DOCKER_PS_IMAGES: "ghcr.io/omnesis-dev/omnesis-gateway:10.0.0",
            }
          : {},
      );
      expect(attempt.status, attempt.output).toBe(1);
      expect(attempt.output).toContain("Downgrades are not supported");
      expect(attempt.envFile()).toBe(env);
      expect(composeAt(attempt)).toBe(compose);
      expect(
        attempt.docker.some((call) => call.includes("up -d") || call.includes("image rm")),
      ).toBe(false);
    },
  );

  // An installer re-run onto another release is the upgrade for a release
  // older than `omnesis update`; the release it came from is not left behind.
  test("a re-run onto another release removes the previous release's images once it runs", () => {
    expect(runInstaller("rerun-images", QUIET).status).toBe(0);
    const envPath = join(prepareHome("rerun-images"), ".config", "omnesis", ".env");
    writeFileSync(
      envPath,
      readFileSync(envPath, "utf8").replace("OMNESIS_IMAGE_TAG=9.9.0", "OMNESIS_IMAGE_TAG=9.8.0"),
    );
    const run = runInstaller("rerun-images", QUIET);
    expect(run.status, run.output).toBe(0);
    const removed = run.docker.filter((call) => call.startsWith("docker image rm "));
    expect(removed).toEqual(
      ["gateway", "collector", "combined", "updater"].map(
        (name) => `docker image rm ghcr.io/omnesis-dev/omnesis-${name}:9.8.0`,
      ),
    );
    // Only after the new release serves.
    expect(run.docker.findIndex((call) => call.includes("up -d gateway"))).toBeLessThan(
      run.docker.findIndex((call) => call.startsWith("docker image rm ")),
    );
    expect(run.output).toContain("Removed the 9.8.0 images this install no longer uses");
    expect(
      run.docker.some((call) => call.includes(":9.9.0") && call.startsWith("docker image rm")),
    ).toBe(false);
  });

  // A run stopped after writing the new release's .env, before its containers
  // moved, leaves them on the old release; the next run removes that one.
  test("a re-run after one that stopped part way removes the release the containers still ran", () => {
    expect(runInstaller("rerun-stopped", QUIET).status).toBe(0);
    const run = runInstaller("rerun-stopped", QUIET, {
      OMNESIS_TEST_DOCKER_PS_IMAGES:
        "ghcr.io/omnesis-dev/omnesis-combined:9.8.0 ghcr.io/omnesis-dev/omnesis-updater:9.8.0",
    });
    expect(run.status, run.output).toBe(0);
    const removed = run.docker.filter((call) => call.startsWith("docker image rm "));
    expect(removed).toEqual(
      ["gateway", "collector", "combined", "updater"].map(
        (name) => `docker image rm ghcr.io/omnesis-dev/omnesis-${name}:9.8.0`,
      ),
    );
    expect(run.output).toContain("Removed the 9.8.0 images this install no longer uses");
  });

  // `omnesis update` keeps the updater image it ran from and records it for
  // the next update; a re-run of the installer that comes first takes it back.
  test("a re-run takes back an image the last update kept, and drops that record", () => {
    expect(runInstaller("rerun-pending", QUIET).status).toBe(0);
    const record = join(
      prepareHome("rerun-pending"),
      ".config",
      "omnesis",
      "update-image-cleanup.json",
    );
    writeFileSync(
      record,
      JSON.stringify({
        version: 1,
        images: [
          "ghcr.io/omnesis-dev/omnesis-updater:9.8.0",
          "ghcr.io/someone-else/omnesis-updater:1.0.0",
        ],
      }),
    );
    const run = runInstaller("rerun-pending", QUIET);
    expect(run.status, run.output).toBe(0);
    const removed = run.docker.filter((call) => call.startsWith("docker image rm "));
    expect(removed).toContain("docker image rm ghcr.io/omnesis-dev/omnesis-updater:9.8.0");
    expect(removed.some((call) => call.includes("someone-else"))).toBe(false);
    expect(removed.some((call) => call.includes(":9.9.0"))).toBe(false);
    expect(run.output).toContain("Removed the 9.8.0 images this install no longer uses");
    expect(existsSync(record)).toBe(false);
  });

  test("a re-run on the same release, or one whose gateway does not come back, removes no image", () => {
    expect(runInstaller("rerun-same", QUIET).status).toBe(0);
    const same = runInstaller("rerun-same", QUIET);
    expect(same.status).toBe(0);
    expect(same.docker.some((call) => call.startsWith("docker image rm "))).toBe(false);

    expect(runInstaller("rerun-unhealthy", QUIET).status).toBe(0);
    const envPath = join(prepareHome("rerun-unhealthy"), ".config", "omnesis", ".env");
    writeFileSync(
      envPath,
      readFileSync(envPath, "utf8").replace("OMNESIS_IMAGE_TAG=9.9.0", "OMNESIS_IMAGE_TAG=9.8.0"),
    );
    const down = runInstaller("rerun-unhealthy", QUIET, {
      OMNESIS_TEST_CURL_EXIT: "7",
      OMNESIS_GATEWAY_WAIT_SECONDS: "1",
    });
    expect(down.status).toBe(1);
    expect(down.docker.some((call) => call.startsWith("docker image rm "))).toBe(false);
  });

  test("writes a compose file, the image tag, a marker and a wrapper", () => {
    const run = runInstaller("stack", QUIET);
    expect(run.status).toBe(0);

    const compose = composeAt(run);
    expect(compose).toContain('image: "ghcr.io/omnesis-dev/omnesis-gateway:${OMNESIS_IMAGE_TAG}"');
    expect(compose).toContain(
      'image: "ghcr.io/omnesis-dev/omnesis-collector:${OMNESIS_IMAGE_TAG}"',
    );
    expect(compose).toContain('image: "ghcr.io/omnesis-dev/omnesis-updater:${OMNESIS_IMAGE_TAG}"');
    // The config directory is mounted at the path it already has, so a path
    // this run records means one thing on both sides of the boundary.
    expect(compose).toContain(`- ${run.configDir}:${run.configDir}`);
    expect(compose).toContain(`- OMNESIS_CONFIG_DIR=${run.configDir}`);
    // A provider redirects a browser at these, so they stay published.
    for (const port of ["3000:3000", "3001:3001", "3002:3002", "3003:3003"]) {
      expect(compose).toContain(`- "127.0.0.1:${port}"`);
    }
    // The socket is the updater's alone, and the updater never starts with the
    // rest of the stack.
    expect(compose).toContain('profiles: ["update"]');
    expect(compose).toContain("- /var/run/docker.sock:/var/run/docker.sock");
    expect(compose.slice(0, compose.indexOf("  updater:"))).not.toContain("docker.sock");

    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=9.9.0");
    expect(readFileSync(join(run.configDir, "install-method"), "utf8").trim()).toBe("docker");
  });

  test("the collector shares the gateway's config directory, as it does natively", () => {
    // That is where the bootstrap token it self-pairs with, the certificate it
    // verifies and the keyring wiring all are; a directory of its own would
    // leave it with none of them.
    const run = runInstaller("shared-config", QUIET);
    expect(run.status).toBe(0);
    const collector = composeAt(run).slice(
      composeAt(run).indexOf("  collector:"),
      composeAt(run).indexOf("  updater:"),
    );
    expect(collector).toContain(`- OMNESIS_CONFIG_DIR=${run.configDir}\n`);
    expect(collector).toContain(`- ${run.configDir}:${run.configDir}`);
    expect(collector).not.toContain(`${run.configDir}/collector`);
  });

  test("the wrapper runs the CLI in the container, and the update beside it", () => {
    const run = runInstaller("wrapper", QUIET);
    expect(run.status).toBe(0);
    const wrapper = readFileSync(run.wrapper, "utf8");
    const composeFile = join(run.configDir, "docker-compose.yml");

    expect(wrapper).toContain(`COMPOSE_FILE='${composeFile}'`);
    expect(wrapper).toContain("SERVICE='gateway'");
    // Commands run in the live container when there is one...
    expect(wrapper).toContain('exec docker compose -f "$COMPOSE_FILE" exec $TTY_FLAG "$@"');
    // ...and in a throwaway one when there is not.
    // Quietly: Compose's "Container … Creating" lines would wrap the output.
    expect(wrapper).toContain(
      'exec docker compose -f "$COMPOSE_FILE" --progress quiet run --rm --no-deps $TTY_FLAG "$@"',
    );
    // `update` moves the containers themselves, so it is the one command that
    // runs beside them rather than inside one.
    expect(wrapper).toContain('if [ "${1:-}" = update ]; then UPDATE=1; fi');
    expect(wrapper).toContain(
      '--progress quiet --profile update run --rm --no-deps $TTY_FLAG "$@"',
    );
    // The container's own paths, URL and port never come from the host's
    // environment.
    expect(wrapper).toContain("OMNESIS_CONFIG_DIR|OMNESIS_GATEWAY_URL|OMNESIS_GATEWAY_PORT");
  });

  test("pulls the tag it resolved, then starts the gateway before the collector", () => {
    const run = runInstaller("order", QUIET);
    expect(run.status).toBe(0);
    const pull = run.docker.findIndex((call) => call.includes(" pull"));
    const gateway = run.docker.findIndex((call) => call.includes("up -d gateway"));
    const collector = run.docker.findIndex((call) => call.includes("up -d collector"));
    expect(pull).toBeGreaterThanOrEqual(0);
    expect(gateway).toBeGreaterThan(pull);
    expect(collector).toBeGreaterThan(gateway);
  });

  test("registers no service and installs nothing on this host", () => {
    const run = runInstaller("no-host-install", QUIET);
    expect(run.status).toBe(0);
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
    expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(true);
  });

  test("with no version named, the highest stable registry tag decides the tag", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("resolve-tag", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_TAGS:
        '{"name":"omnesis-dev/omnesis-gateway","tags":["7.3.1","main","10.2.0","10.10.0","10.10","11.0.0-beta.1","01.0.0","sha-deadbeef"]}',
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=10.10.0");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("https://ghcr.io/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000");
    expect(calls).toContain("scope=repository:omnesis-dev/omnesis-gateway:pull");
    expect(calls).toContain("scope=repository:omnesis-dev/omnesis-collector:pull");
    expect(calls).toContain("scope=repository:omnesis-dev/omnesis-updater:pull");
    expect(run.output).not.toContain("fixture-token");
  });

  test("chooses the highest stable tag shared by every image in the stack", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("complete-release-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("complete-release", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["3.0.0","3.1.0"]}',
      OMNESIS_TEST_UPDATER_TAGS: '{"tags":["3.0.0"]}',
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=3.0.0");
  });

  test.each([
    ["relative", "/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000&last=4.0.0", "quoted"],
    [
      "absolute",
      "https://ghcr.io/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000&last=4.0.0",
      "unquoted",
    ],
  ])("follows a %s same-origin pagination link", (name, link, relation) => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath(`${name}-pagination-curl.log`);
    writeFileSync(log, "");
    const run = runInstaller(`${name}-pagination`, ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["4.0.0"]}',
      OMNESIS_TEST_COLLECTOR_TAGS: '{"tags":["4.0.0","4.2.0"]}',
      OMNESIS_TEST_UPDATER_TAGS: '{"tags":["4.0.0","4.2.0"]}',
      OMNESIS_TEST_REGISTRY_TAGS_PAGE_2: '{"tags":["4.2.0"]}',
      OMNESIS_TEST_REGISTRY_LINK: link,
      OMNESIS_TEST_LINK_REL: relation,
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=4.2.0");
    expect(readFileSync(log, "utf8")).toContain(
      "https://ghcr.io/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000&last=4.0.0",
    );
  });

  test.each([
    ["off-origin", "https://other.example.test/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000"],
    ["repeated", "/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000"],
  ])("rejects a %s pagination link", (name, link) => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath(`${name}-pagination-curl.log`);
    writeFileSync(log, "");
    const run = runInstaller(`${name}-pagination`, ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["4.0.0"]}',
      OMNESIS_TEST_REGISTRY_LINK: link,
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--version X.Y.Z");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(readFileSync(log, "utf8")).not.toContain("other.example.test/v2");
  });

  test("rejects a Link header that is not a next-page relation", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("invalid-relation-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("invalid-relation", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["4.0.0"]}',
      OMNESIS_TEST_REGISTRY_LINK: "/v2/omnesis-dev/omnesis-gateway/tags/list?n=1000&last=4.0.0",
      OMNESIS_TEST_LINK_REL: "invalid",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--version X.Y.Z");
  });

  test("stops a registry that never ends pagination", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("endless-pagination-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("endless-pagination", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["4.0.0"]}',
      OMNESIS_TEST_REGISTRY_TAGS_PAGE_2: '{"tags":["4.0.0"]}',
      OMNESIS_TEST_REGISTRY_LINK: "start",
      OMNESIS_TEST_ENDLESS_PAGES: "1",
    });
    expect(run.status).not.toBe(0);
    const registryCalls = readFileSync(log, "utf8")
      .split("\n")
      .filter((call) => call.includes("omnesis-gateway/tags/list"));
    expect(registryCalls).toHaveLength(10);
    expect(run.output).toContain("--version X.Y.Z");
  });

  test("a custom image repository drives both discovery and image references", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("custom-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("custom-registry", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "registry.example.test/team/releases",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.4.0","2.11.0"]}',
    });
    expect(run.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      "https://registry.example.test/v2/team/releases/omnesis-gateway/tags/list?n=1000",
    );
    expect(composeAt(run)).toContain(
      'image: "registry.example.test/team/releases/omnesis-gateway:${OMNESIS_IMAGE_TAG}"',
    );
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=2.11.0");
  });

  test.each([
    ["userinfo", "localhost:5000@registry.example.test/team"],
    ["malformed IPv6", "[::1:5000/team"],
    ["unbracketed IPv6", "2001:db8::1/team"],
    ["nonnumeric port", "registry.example.test:https/team"],
    ["bracketed non-IPv6 host", "[deadbeef]/team"],
  ])("rejects an image repository with %s before contacting it", (_name, repository) => {
    const run = runInstaller("invalid-image-repository", QUIET, {
      OMNESIS_IMAGE_REPO: repository,
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("Invalid image repository");
    expect(run.docker.some((call) => call.startsWith("docker manifest"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test("a shorthand repository resolves through registry-1.docker.io", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("docker-hub-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("docker-hub", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "example-team/releases",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
    });
    expect(run.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      "https://registry-1.docker.io/v2/example-team/releases/omnesis-gateway/tags/list?n=1000",
    );
    expect(composeAt(run)).toContain(
      'image: "example-team/releases/omnesis-gateway:${OMNESIS_IMAGE_TAG}"',
    );
  });

  test("shorthand registry authentication uses Docker's default login target", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("docker-hub-auth-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("docker-hub-auth", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "example-team/releases",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct-auth",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["9.9.0"]}',
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("  docker login\n");
    expect(run.output).not.toContain("docker login docker.io");
  });

  test("an explicit registry API hostname remains the login target", () => {
    const run = runInstaller("docker-hub-api-auth", QUIET, {
      OMNESIS_IMAGE_REPO: "registry-1.docker.io/example-team/releases",
      OMNESIS_TEST_MANIFEST_MODE: "auth",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("docker login registry-1.docker.io");
  });

  test("an explicit docker.io prefix resolves the implicit library namespace", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("docker-hub-library-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("docker-hub-library", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "docker.io",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
    });
    expect(run.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      "https://registry-1.docker.io/v2/library/omnesis-gateway/tags/list?n=1000",
    );
    expect(composeAt(run)).toContain('image: "docker.io/omnesis-gateway:${OMNESIS_IMAGE_TAG}"');
  });

  test("a host-only custom registry resolves root-level image repositories", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("root-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("root-registry", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "registry.example.test",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
    });
    expect(run.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      "https://registry.example.test/v2/omnesis-gateway/tags/list?n=1000",
    );
    expect(composeAt(run)).toContain(
      'image: "registry.example.test/omnesis-gateway:${OMNESIS_IMAGE_TAG}"',
    );
  });

  test("IPv6 loopback supports an HTTP bearer realm and access_token response", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("ipv6-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("ipv6-registry", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "[::1]:5000",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
      OMNESIS_TEST_TOKEN_FIELD: "access_token",
      OMNESIS_TEST_TOKEN_REALM: "http://[::1]:5001/token",
    });
    expect(run.status).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("http://[::1]:5000/v2/omnesis-gateway/tags/list?n=1000");
    expect(calls).toContain("http://[::1]:5001/token");
    expect(calls).not.toContain("fixture-token");
    const compose = parseYaml(composeAt(run));
    expect(compose.services.gateway.image).toBe("[::1]:5000/omnesis-gateway:${OMNESIS_IMAGE_TAG}");
    expect(compose.services.collector.image).toBe(
      "[::1]:5000/omnesis-collector:${OMNESIS_IMAGE_TAG}",
    );
  });

  test("a later Basic challenge cannot replace the Bearer realm", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("combined-challenge-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("combined-challenge", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
      OMNESIS_TEST_SECOND_CHALLENGE: "1",
    });
    expect(run.status).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("https://auth.example.test/token");
    expect(calls).not.toContain("login.example.test");
    expect(calls).not.toContain("fixture-token");
  });

  test("rejects a remote plain-HTTP bearer realm before requesting a token", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("plain-http-realm-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("plain-http-realm", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
      OMNESIS_TEST_TOKEN_REALM: "http://auth.example.test/token",
    });
    expect(run.status).not.toBe(0);
    expect(readFileSync(log, "utf8")).not.toContain("http://auth.example.test/token");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test("the portable numeric sort fallback still selects semantic version order", () => {
    const systemSort = spawnSync("sh", ["-c", "command -v sort"], {
      encoding: "utf8",
    }).stdout.trim();
    expect(systemSort).not.toBe("");
    writeExecutable(
      fixturePath("fake-bin", "sort"),
      '#!/bin/sh\nif [ "$1" = -V ]; then exit 2; fi\nexec "$OMNESIS_TEST_SYSTEM_SORT" "$@"\n',
    );
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("portable-sort-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("portable-sort", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["10.2.0","10.10.0"]}',
      OMNESIS_TEST_SYSTEM_SORT: systemSort,
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=10.10.0");
  });

  test.each([
    ["no stable tag", '{"tags":["main","2.0","3.0.0-beta.1"]}'],
    ["malformed JSON", '"999.0.0"'],
  ])("a registry response with %s fails before writing compose state", (name, body) => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath(`${name.replaceAll(" ", "-")}-curl.log`);
    writeFileSync(log, "");
    const run = runInstaller(
      name.replaceAll(" ", "-"),
      ["--docker", "--no-model", "--no-keyring"],
      {
        OMNESIS_TEST_CURL_LOG: log,
        OMNESIS_TEST_REGISTRY_MODE: "direct",
        OMNESIS_TEST_REGISTRY_TAGS: body,
      },
    );
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--version X.Y.Z");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test("ignores semantic versions outside the tags array", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("scoped-tags-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("scoped-tags", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "direct",
      OMNESIS_TEST_REGISTRY_TAGS: '{"errors":["999.0.0"],"tags":["1.0.0"]}',
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=1.0.0");
  });

  test.each(["token", "tags"])("bounds an oversized %s response", (response) => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath(`oversized-${response}-curl.log`);
    writeFileSync(log, "");
    const run = runInstaller(`oversized-${response}`, ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_OVERSIZE: response,
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["2.12.0"]}',
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--version X.Y.Z");
    expect(run.output).not.toContain("fixture-token");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test("an unreachable registry stops before anything is written and names the escape", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("failed-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("resolve-fails", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "fail",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":[]}',
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("Could not resolve the newest release");
    expect(run.output).toContain("--version X.Y.Z");
    expect(run.output).toContain("ghcr.io/omnesis-dev/omnesis-gateway");
    expect(run.output).toContain("network connection");
    expect(run.output).not.toContain("docker login");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test.each([
    ["the token endpoint", "token-auth"],
    ["the authenticated tag request", "authenticated-auth"],
    ["a direct tag request", "direct-auth"],
    ["a direct unauthorized request", "direct-unauthorized"],
  ])("a registry denial from %s explains private image authentication", (_name, mode) => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath(`${mode}-curl.log`);
    writeFileSync(log, "");
    const run = runInstaller(`registry-${mode}`, ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_IMAGE_REPO: "registry.example.test/team/releases",
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: mode,
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["9.9.0"]}',
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("docker login registry.example.test");
    expect(run.output).toContain("permission to read the package");
    expect(run.output).toContain("Never pass the token to this installer");
    expect(run.output).toContain("--version X.Y.Z");
    expect(run.output).not.toContain("fixture-token");
    expect(run.docker.some((call) => call.startsWith("docker login"))).toBe(false);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  describe("a registry read that fails", () => {
    function resolveWith(name, env) {
      writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
      const log = fixturePath(`${name}-curl.log`);
      writeFileSync(log, "");
      const run = runInstaller(name, ["--docker", "--no-model", "--no-keyring"], {
        OMNESIS_TEST_CURL_LOG: log,
        OMNESIS_TEST_REGISTRY_MODE: "direct",
        OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["1.0.0"]}',
        ...env,
      });
      const tagReads = readFileSync(log, "utf8")
        .split("\n")
        .filter((call) => call.includes("tags/list"));
      return { ...run, tagReads };
    }

    test.each([
      ["a timeout", { OMNESIS_TEST_TAGS_FAIL_TIMES: "2" }, "curl: (28) Operation timed out"],
      [
        "a busy registry",
        { OMNESIS_TEST_TAGS_FAIL_TIMES: "2", OMNESIS_TEST_TAGS_FAIL_STATUS: "429" },
        "HTTP 429",
      ],
      [
        "a registry outage",
        { OMNESIS_TEST_TAGS_FAIL_TIMES: "2", OMNESIS_TEST_TAGS_FAIL_STATUS: "503" },
        "HTTP 503",
      ],
    ])("recovers from %s and still installs that release", (_label, env, detail) => {
      const run = resolveWith(`recovers-${env.OMNESIS_TEST_TAGS_FAIL_STATUS ?? "timeout"}`, env);
      expect(run.status).toBe(0);
      expect(run.output).toContain(detail);
      expect(run.output).toContain("attempt 1 of 4");
      expect(run.output).toContain("attempt 2 of 4");
      expect(run.output).not.toContain("attempt 3 of 4");
      expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=1.0.0");
    });

    test("stops after its attempts, names the cause, and writes nothing", () => {
      const run = resolveWith("keeps-failing", { OMNESIS_TEST_TAGS_FAIL_TIMES: "99" });
      expect(run.status).not.toBe(0);
      expect(run.tagReads).toHaveLength(4);
      expect(run.output).toContain("Could not resolve the newest release");
      expect(run.output).toContain("(last error: curl: (28) Operation timed out");
      expect(run.output).toContain("--version X.Y.Z");
      expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    });

    test("a curl failure with nothing on stderr still names its exit code", () => {
      const run = resolveWith("silent-curl", { OMNESIS_TEST_REGISTRY_MODE: "fail" });
      expect(run.status).not.toBe(0);
      expect(run.tagReads).toHaveLength(4);
      expect(run.output).toContain("(last error: curl exit code 7)");
    });

    test("honors a configured number of attempts", () => {
      const run = resolveWith("one-attempt", {
        OMNESIS_TEST_TAGS_FAIL_TIMES: "99",
        OMNESIS_DOCKER_REGISTRY_ATTEMPTS: "1",
      });
      expect(run.status).not.toBe(0);
      expect(run.tagReads).toHaveLength(1);
      expect(run.output).not.toContain("attempt 1 of");
    });

    test.each([
      ["401", "docker login"],
      ["403", "docker login"],
      ["404", "(last error: HTTP 404)"],
    ])("does not try again after a definite HTTP %s", (status, message) => {
      const run = resolveWith(`definite-${status}`, {
        OMNESIS_TEST_TAGS_FAIL_TIMES: "99",
        OMNESIS_TEST_TAGS_FAIL_STATUS: status,
      });
      expect(run.status).not.toBe(0);
      expect(run.tagReads).toHaveLength(1);
      expect(run.output).toContain(message);
      expect(run.output).not.toContain("attempt 1 of");
    });

    test("does not try again after an oversized response", () => {
      const run = resolveWith("oversized-once", { OMNESIS_TEST_OVERSIZE: "tags" });
      expect(run.status).not.toBe(0);
      expect(run.tagReads).toHaveLength(1);
      expect(run.output).not.toContain("attempt 1 of");
    });

    test("recovers when the token endpoint is the part that failed", () => {
      const run = resolveWith("token-recovers", {
        OMNESIS_TEST_REGISTRY_MODE: "challenge",
        OMNESIS_TEST_TOKEN_STATUS_TIMES: "1",
        OMNESIS_TEST_TOKEN_STATUS: "502",
      });
      expect(run.status).toBe(0);
      expect(run.output).toContain("HTTP 502; attempt 1 of 4");
      expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=1.0.0");
    });

    test.each(["0", "two", "03"])("OMNESIS_DOCKER_REGISTRY_ATTEMPTS=%s is refused", (attempts) => {
      const run = resolveWith(`registry-attempts-${attempts}`, {
        OMNESIS_DOCKER_REGISTRY_ATTEMPTS: attempts,
      });
      expect(run.status).not.toBe(0);
      expect(run.output).toContain("OMNESIS_DOCKER_REGISTRY_ATTEMPTS must be a whole number");
      expect(run.tagReads).toHaveLength(0);
    });

    test("OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS must be a whole number", () => {
      const run = resolveWith("registry-seconds", {
        OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS: "soon",
      });
      expect(run.status).not.toBe(0);
      expect(run.output).toContain("OMNESIS_DOCKER_REGISTRY_RETRY_SECONDS must be a whole number");
    });
  });

  test("a token endpoint transport failure remains a network error", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("token-network-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("token-network", ["--docker", "--no-model", "--no-keyring"], {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "token-fail",
      OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["9.9.0"]}',
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("network connection");
    expect(run.output).not.toContain("docker login");
  });

  test("--version remains exact and bypasses registry discovery", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("pinned-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller("pinned-bypass", QUIET, {
      OMNESIS_TEST_CURL_LOG: log,
      OMNESIS_TEST_REGISTRY_MODE: "fail",
    });
    expect(run.status).toBe(0);
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=9.9.0");
    const calls = readFileSync(log, "utf8");
    expect(calls).not.toContain("/v2/");
    expect(calls).not.toContain("/token");
  });

  test("asks Docker to inspect every pinned image", () => {
    const run = runInstaller("manifest-preflight", QUIET);
    expect(run.status).toBe(0);
    const manifests = run.docker.filter((call) => call.startsWith("docker manifest inspect"));
    expect(manifests).toEqual([
      "docker manifest inspect ghcr.io/omnesis-dev/omnesis-gateway:9.9.0",
      "docker manifest inspect ghcr.io/omnesis-dev/omnesis-collector:9.9.0",
      "docker manifest inspect ghcr.io/omnesis-dev/omnesis-updater:9.9.0",
    ]);
  });

  test("classifies a pinned manifest authentication failure before writing compose state", () => {
    const run = runInstaller("manifest-auth", QUIET, { OMNESIS_TEST_MANIFEST_MODE: "auth" });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("docker login ghcr.io");
    expect(run.output).toContain("authentication required");
    expect(run.output).toContain("re-run the same installer command");
    expect(run.output).not.toContain("--version X.Y.Z");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });

  test.each(["network", "missing"])(
    "lets the daemon's pull decide after a manifest %s failure",
    (mode) => {
      const run = runInstaller(`manifest-${mode}-pull-succeeds`, QUIET, {
        OMNESIS_TEST_MANIFEST_MODE: mode,
      });
      expect(run.status).toBe(0);
      expect(run.output).not.toContain("docker login");
      expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(true);
    },
  );

  test("keeps a network permission denial out of authentication guidance", () => {
    const run = runInstaller("manifest-network-policy", QUIET, {
      OMNESIS_TEST_MANIFEST_MODE: "network",
      OMNESIS_TEST_MANIFEST_ERROR: "dial tcp 203.0.113.7:443: connect: permission denied",
    });
    expect(run.status).toBe(0);
    expect(run.output).not.toContain("docker login");
    expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(true);
  });

  test("quotes an IPv6 registry in authentication guidance", () => {
    const run = runInstaller("manifest-ipv6-auth", QUIET, {
      OMNESIS_IMAGE_REPO: "[::1]:5000/team",
      OMNESIS_TEST_MANIFEST_MODE: "auth",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("docker login '[::1]:5000'");
  });

  test("a custom private registry works after login when an exact version is named", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("private-pinned-curl.log");
    writeFileSync(log, "");
    const run = runInstaller(
      "private-pinned",
      ["--docker", "--no-model", "--no-keyring", "--version", "8.7.6"],
      {
        OMNESIS_IMAGE_REPO: "registry.example.test/team/releases",
        OMNESIS_TEST_CURL_LOG: log,
        OMNESIS_TEST_REGISTRY_MODE: "fail",
      },
    );
    expect(run.status).toBe(0);
    const curlCalls = readFileSync(log, "utf8");
    expect(curlCalls).not.toContain("/v2/");
    expect(curlCalls).not.toContain("/token");
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=8.7.6");
    expect(run.docker.filter((call) => call.startsWith("docker manifest inspect"))).toEqual([
      "docker manifest inspect registry.example.test/team/releases/omnesis-gateway:8.7.6",
      "docker manifest inspect registry.example.test/team/releases/omnesis-collector:8.7.6",
      "docker manifest inspect registry.example.test/team/releases/omnesis-updater:8.7.6",
    ]);
    expect(composeAt(run)).toContain(
      'image: "registry.example.test/team/releases/omnesis-gateway:${OMNESIS_IMAGE_TAG}"',
    );
    expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(true);
    expect(run.docker.some((call) => call.includes("up -d gateway"))).toBe(true);
  });

  test.each([
    ["docker-before-edge", ["--docker", "--edge"], {}],
    ["edge-before-docker", ["--edge", "--docker"], {}],
    ["edge-from-environment", ["--docker"], { OMNESIS_INSTALL_EDGE: "1" }],
  ])(
    "refuses --edge under --docker (%s) before writing or contacting Docker",
    (name, args, env) => {
      const run = runInstaller(name, args, env);
      expect(run.status).not.toBe(0);
      expect(run.output).toContain("installer resolves images cut at releases");
      expect(run.output).toContain("--version X.Y.Z");
      expect(run.output).toContain("dispatch the 'docker' workflow");
      expect(run.output).toContain("https://omnesis.dev/docs/install#docker");
      expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
      expect(run.docker).toEqual([]);
    },
  );

  test("a refused edge rerun preserves an existing Docker installation", () => {
    const name = "edge-preserves-existing-install";
    const home = prepareHome(name);
    const configDir = join(home, ".config", "omnesis");
    const wrapper = join(home, ".local", "bin", "omnesis");
    const curlLog = fixturePath("edge-preserves-existing-curl.log");
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    writeFileSync(curlLog, "");
    mkdirSync(configDir, { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const sentinels = [
      [join(configDir, "docker-compose.yml"), "existing compose\n"],
      [join(configDir, ".env"), "OMNESIS_IMAGE_TAG=8.7.6\n"],
      [join(configDir, "install-method"), "docker\n"],
      [wrapper, "existing wrapper\n"],
    ];
    for (const [path, contents] of sentinels) writeFileSync(path, contents);

    const run = runInstaller(name, ["--docker", "--edge"], {
      OMNESIS_TEST_CURL_LOG: curlLog,
    });
    expect(run.status).not.toBe(0);
    for (const [path, contents] of sentinels) expect(readFileSync(path, "utf8")).toBe(contents);
    expect(run.calls).toEqual([]);
    expect(run.docker).toEqual([]);
    expect(readFileSync(curlLog, "utf8")).toBe("");
  });

  test("an invalid edge environment value keeps its validation error under --docker", () => {
    const run = runInstaller("invalid-edge-environment", ["--docker"], {
      OMNESIS_INSTALL_EDGE: "yes",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("OMNESIS_INSTALL_EDGE must be 0 or 1");
    expect(run.output).not.toContain("--edge cannot be used with --docker");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(run.docker).toEqual([]);
  });

  test("a pull the registry refuses stops the install and names --build", () => {
    const run = runInstaller("pull-fails", QUIET, { OMNESIS_TEST_PULL_FAIL: "1" });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("Could not pull");
    expect(run.output).toContain("--build");
    // Nothing is started on a host that has no images, and nothing is built
    // behind the operator's back.
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" build"))).toBe(false);
  });

  test("a first install whose pull fails leaves no compose file, launcher or marker", () => {
    const run = runInstaller("pull-fails-fresh", QUIET, { OMNESIS_TEST_PULL_FAIL: "1" });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("what it wrote is removed again");
    for (const path of ["docker-compose.yml", "install-method", ".env"]) {
      expect(existsSync(join(run.configDir, path)), path).toBe(false);
    }
    expect(existsSync(run.wrapper)).toBe(false);
  });

  test("a re-run whose pull fails keeps the install it found", () => {
    expect(runInstaller("pull-fails-rerun", QUIET).status).toBe(0);
    const run = runInstaller("pull-fails-rerun", QUIET, { OMNESIS_TEST_PULL_FAIL: "1" });
    expect(run.status).not.toBe(0);
    expect(run.output).not.toContain("removed again");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(true);
    expect(existsSync(join(run.configDir, "install-method"))).toBe(true);
    expect(existsSync(run.wrapper)).toBe(true);
  });

  test("a pull a refused connection broke is tried again, keeping what it downloaded", () => {
    const run = runInstaller("pull-transient", QUIET, { OMNESIS_TEST_PULL_FAIL_TIMES: "2" });
    expect(run.status, run.output).toBe(0);
    const pull = (service) =>
      `docker compose -f ${run.configDir}/docker-compose.yml --profile update pull --quiet ${service}`;
    expect(run.docker.filter((call) => call.includes("--profile update pull"))).toEqual([
      pull("gateway"),
      pull("gateway"),
      pull("gateway"),
      pull("collector"),
      pull("updater"),
    ]);
    expect(run.output).toContain("connection refused");
    expect(run.output).toContain("attempt 1 of 3");
    expect(run.output).toContain("attempt 2 of 3");
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(true);
  });

  test("a pull that keeps failing stops after its attempts and points at the network", () => {
    const run = runInstaller("pull-down", QUIET, {
      OMNESIS_TEST_PULL_FAIL_TIMES: "9",
      OMNESIS_DOCKER_PULL_ATTEMPTS: "2",
    });
    expect(run.status).not.toBe(0);
    expect(run.docker.filter((call) => call.includes("--profile update pull"))).toHaveLength(2);
    expect(run.output).toContain("after 2 attempts");
    expect(run.output).toContain("network connection to the registry");
    expect(run.output).not.toContain("Check the tag");
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(false);
  });

  test("a pull refused on credentials or a missing tag is not tried again", () => {
    for (const [name, error] of [
      ["pull-auth-once", "unauthorized: authentication required"],
      ["pull-missing-once", "manifest unknown: manifest unknown"],
    ]) {
      const run = runInstaller(name, QUIET, {
        OMNESIS_TEST_MANIFEST_MODE: "unsupported",
        OMNESIS_TEST_PULL_FAIL: "1",
        OMNESIS_TEST_PULL_ERROR: error,
      });
      expect(run.status).not.toBe(0);
      expect(run.docker.filter((call) => call.includes("--profile update pull"))).toHaveLength(1);
      expect(run.output).not.toContain("attempt 1 of");
    }
  });

  test.each(["0", "two", "03"])("OMNESIS_DOCKER_PULL_ATTEMPTS=%s is refused", (attempts) => {
    const run = runInstaller(`pull-attempts-${attempts}`, QUIET, {
      OMNESIS_DOCKER_PULL_ATTEMPTS: attempts,
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("OMNESIS_DOCKER_PULL_ATTEMPTS must be a whole number");
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });

  test("a pull authentication failure is actionable when manifest inspection is unavailable", () => {
    const run = runInstaller("pull-auth", QUIET, {
      OMNESIS_TEST_MANIFEST_MODE: "unsupported",
      OMNESIS_TEST_PULL_FAIL: "1",
      OMNESIS_TEST_PULL_ERROR: "unauthorized: authentication required",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("docker login ghcr.io");
    expect(run.output).toContain("re-run the same installer command");
    expect(run.output).not.toContain("--version X.Y.Z");
    expect(run.output).not.toContain("fixture-token");
    expect(run.docker.some((call) => call.startsWith("docker login"))).toBe(false);
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(false);
  });

  test("a pull missing-image failure does not blame whichever image was inspected last", () => {
    const run = runInstaller("pull-missing", QUIET, {
      OMNESIS_TEST_MANIFEST_MODE: "unsupported",
      OMNESIS_TEST_PULL_FAIL: "1",
      OMNESIS_TEST_PULL_ERROR: "manifest unknown: manifest unknown",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("the required ghcr.io/omnesis-dev images at tag 9.9.0");
    expect(run.output).not.toContain("omnesis-updater:9.9.0");
    expect(run.output).not.toContain("docker login");
  });

  test("--build builds the images from the checkout instead of pulling", () => {
    const run = runInstaller("build", [...BUILD]);
    expect(run.status).toBe(0);
    expect(run.docker.some((call) => call.includes("--profile update build"))).toBe(true);
    expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(false);
    expect(composeAt(run)).toContain("target: gateway-runtime");
    expect(composeAt(run)).toContain("target: collector-runtime");
    expect(composeAt(run)).toContain("target: updater");
  });

  // A build is not a published release: its tag is the checkout's version,
  // marked local, and no registry is asked what the newest release is.
  test("--build tags the images with the checkout's version, marked as a local build", () => {
    const run = runInstaller("build-tag", BUILD);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(
      `Delivery:  containers built from ${repoRoot} (version ${CHECKOUT_VERSION}, image tag ${CHECKOUT_VERSION}-local)`,
    );
    expect(run.output).toContain(`Image tag: ${CHECKOUT_VERSION}-local`);
    expect(run.output).not.toContain("Resolving the newest published release");
    expect(readFileSync(join(run.configDir, ".env"), "utf8")).toContain(
      `OMNESIS_IMAGE_TAG=${CHECKOUT_VERSION}-local`,
    );
    expect(run.output).toContain(`(image tag: ${CHECKOUT_VERSION}-local)`);
  });

  test("--build with the checkout's own --version builds it; another release is refused", () => {
    const same = runInstaller("build-same-version", [...BUILD, "--version", CHECKOUT_VERSION]);
    expect(same.status, same.output).toBe(0);
    expect(same.output).toContain(`Image tag: ${CHECKOUT_VERSION}-local`);
    const other = runInstaller("build-other-version", [...BUILD, "--version", "9.9.0"]);
    expect(other.status).not.toBe(0);
    expect(other.output).toContain(
      `--version 9.9.0 names a published release, and --build builds the checkout`,
    );
    expect(other.docker.some((call) => call.includes(" build"))).toBe(false);
  });

  test("--build is refused before any build when Docker's storage is short of space", () => {
    // The requirement is stated rather than the disk faked: the real df reads
    // this run's own directory, which can hold 1 GB and cannot hold a petabyte.
    const short = runInstaller("build-disk-short", [...BUILD], {
      OMNESIS_TEST_DOCKER_ROOT: repoRoot,
      OMNESIS_DOCKER_BUILD_DISK_GB: "1000000",
    });
    expect(short.status).not.toBe(0);
    expect(short.output).toContain(
      `Building the images needs about 1000000 GB free where Docker stores them (${repoRoot})`,
    );
    expect(short.output).toContain("Nothing was built.");
    expect(short.docker.some((call) => call.includes("--profile update build"))).toBe(false);
    const roomy = runInstaller("build-disk-roomy", [...BUILD], {
      OMNESIS_TEST_DOCKER_ROOT: repoRoot,
      OMNESIS_DOCKER_BUILD_DISK_GB: "1",
    });
    expect(roomy.status).toBe(0);
    expect(roomy.docker.some((call) => call.includes("--profile update build"))).toBe(true);
  });

  test("a pull is refused before anything is written when Docker's storage is short of space", () => {
    // As for --build, the requirement is stated rather than the disk faked.
    const short = runInstaller("pull-disk-short", QUIET, {
      OMNESIS_TEST_DOCKER_ROOT: repoRoot,
      OMNESIS_TEST_IMAGES_ABSENT: "1",
      OMNESIS_DOCKER_PULL_DISK_GB: "1000000",
    });
    expect(short.status).toBe(1);
    expect(short.output).toContain(
      `Pulling the 9.9.0 images needs about 1000000 GB free where Docker stores them (${repoRoot})`,
    );
    expect(short.output).toContain("Nothing was changed.");
    expect(short.docker.some((call) => call.includes("--profile update pull"))).toBe(false);
    expect(existsSync(join(short.configDir, "docker-compose.yml"))).toBe(false);
    expect(existsSync(short.wrapper)).toBe(false);
    // A host that already holds every image pulls nothing, so it is not asked for room.
    const present = runInstaller("pull-disk-present", QUIET, {
      OMNESIS_TEST_DOCKER_ROOT: repoRoot,
      OMNESIS_DOCKER_PULL_DISK_GB: "1000000",
    });
    expect(present.status, present.output).toBe(0);
  });

  test("a pull that runs out of disk says so at once, not the network", () => {
    const run = runInstaller("pull-enospc", QUIET, {
      OMNESIS_TEST_DOCKER_ROOT: repoRoot,
      OMNESIS_TEST_PULL_FAIL: "1",
      OMNESIS_TEST_PULL_ERROR:
        "failed to extract layer (application/vnd.docker.image.rootfs.diff.tar.gzip sha256:b6c6) to overlayfs: " +
        "write /var/lib/containerd/tmpmounts/containerd-mount1/usr/lib/x.pl: no space left on device",
    });
    expect(run.status).toBe(1);
    expect(run.output).toContain(
      `Pulling the 9.9.0 images ran out of disk space where Docker stores them (${repoRoot}`,
    );
    expect(run.output).toContain("docker system prune");
    expect(run.output).not.toContain("network connection");
    expect(run.output).not.toContain("attempt 1 of");
    expect(run.docker.filter((call) => call.includes("--profile update pull"))).toHaveLength(1);
  });

  test("--dry-run --build names the checkout and performs no Docker work", () => {
    const run = runInstaller("dry-build", [...BUILD, "--dry-run"]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(`Delivery:  containers built from ${repoRoot}`);
    expect(run.docker).toEqual([]);
    expect(existsSync(run.configDir)).toBe(false);
  });

  test("--dry-run reports a Docker collector without resolving images", () => {
    const run = runInstaller("dry-collector", [
      ...QUIET,
      "--collector",
      "--gateway-url",
      GATEWAY_URL,
      "--code",
      PAIRING_CODE,
      "--dry-run",
    ]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Role:      Docker collector");
    expect(run.output).toContain("published containers; release 9.9.0");
    expect(run.docker).toEqual([]);
  });

  test("a piped --dry-run --build refuses the missing checkout", () => {
    const home = prepareHome("dry-build-piped");
    const proc = spawnSync(
      "sh",
      ["-s", "--", "--docker", "--build", "--dry-run", "--no-model", "--no-keyring"],
      {
        input: readFileSync(installer),
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: home,
          PATH: `${fixturePath("fake-bin")}:${process.env.PATH}`,
          OMNESIS_DOCKER_BUILD_CONTEXT: "",
        },
      },
    );
    const output = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
    expect(proc.status).toBe(1);
    expect(output).toContain("--build needs the checkout this script came from");
  });

  test("the compose project derives from the config directory it lives in", () => {
    // Compose commands act on a project, not on a file. The default directory
    // keeps the plain name an operator expects to see in `docker ps`; a second
    // install anywhere else gets its own, so neither can tear the other down.
    const home = runInstaller("project-default", QUIET);
    expect(home.status).toBe(0);
    expect(composeAt(home)).toContain("name: omnesis\n");

    const elsewhere = join(fixturePath(), "second-instance");
    const other = runInstaller("project-elsewhere", QUIET, {
      OMNESIS_CONFIG_DIR: elsewhere,
    });
    expect(other.status).toBe(0);
    expect(readFileSync(join(elsewhere, "docker-compose.yml"), "utf8")).toMatch(
      /^name: omnesis-[0-9]+$/mu,
    );
  });

  test("the OAuth callback ports can be published on ports the kernel picks", () => {
    const run = runInstaller("ephemeral-oauth", QUIET, {
      OMNESIS_OAUTH_HOST_PORTS: "ephemeral",
    });
    expect(run.status).toBe(0);
    const compose = composeAt(run);
    for (const port of [3000, 3001, 3002, 3003]) {
      expect(compose).toContain(`- "127.0.0.1:0:${port}"`);
      expect(compose).not.toContain(`- "${port}:${port}"`);
    }
  });

  test("a pull-based install carries no build section", () => {
    // One left in the compose file would let a later `docker compose up`
    // silently compile the daemons from whatever is in that checkout by then.
    const run = runInstaller("no-build-section", QUIET);
    expect(run.status).toBe(0);
    expect(composeAt(run)).not.toContain("build:");
  });

  test("the banner names what a container cannot do", () => {
    const run = runInstaller("banner", QUIET);
    expect(run.output).toContain("Omnesis is running in Docker.");
    expect(run.output).toContain("Pair a phone (optional)");
    expect(run.output).toContain("Connect your browser (optional)");
    // Without tailscale on this host: a prominent warning, and the one fix — this
    // installer again, once Tailscale is up — since the container's CLI cannot
    // provision a certificate.
    expect(run.output).toContain("WARNING: no trusted HTTPS certificate");
    expect(run.output).toContain("install Tailscale on this host (the one running Docker)");
    expect(run.output).toContain("curl -fsSL https://omnesis.dev/install.sh | sh -s -- --docker\n");
    expect(run.output).not.toContain("omnesis tls provision");
    // The extension's pairing steps come after the caveat, not as if they work.
    expect(run.output).toContain(
      "Connect your browser (optional) — not yet: it needs a trusted certificate first.",
    );
    expect(
      run.output.indexOf("cannot connect to this gateway while it serves a self-signed"),
    ).toBeLessThan(run.output.indexOf("omnesis devices pair --kind browser"));
    // The CLI is the host's own command, not something to run in a container.
    expect(run.output).toContain("Add your first source — in this terminal, as usual:");
    // Not a terminal, so plain text: a log or an agent reads no escape codes.
    expect(run.output).not.toContain("\u001b[");
    expect(run.output).toContain("there is no container to open or enter");
    expect(run.output).not.toContain("The CLI runs in the containers");
    // No terminal: no login code is minted, and the hint says where to run it.
    expect(run.calls).not.toContain("devices pair --kind portal");
    expect(run.output).toContain("run 'omnesis devices pair --kind portal' in this terminal");
    expect(run.output).not.toContain("?token=");
    expect(run.output).toContain(
      "Connecting AI agents — this gateway has no Tailscale certificate",
    );
    expect(run.output).toContain("https://omnesis.dev/docs/install#docker-tls");
    expect(run.output).toContain("read macOS databases");
    // A Linux tip: see "the bridge multicast tip on a … host".
    expect(run.output.includes("Multicast does not cross the Docker bridge")).toBe(
      process.platform === "linux",
    );
    expect(run.output).toContain("no OS keyring");
  });
});

describe("install.sh --docker: another machine joins a gateway on its own certificate", () => {
  const HOST_NAMES = "studio-northstar,studio-northstar.local,192.0.2.47,2001:db8::47";

  /**
   * This host as the installer sees it: a hostname, and the same interfaces
   * through Linux's `ip` and through `ifconfig`, whichever the platform reads —
   * a loopback, a link-local, a temporary and a container-bridge address among
   * them, none of which another machine can use.
   */
  function installHostNames() {
    writeExecutable(
      fixturePath("fake-bin", "hostname"),
      '#!/bin/sh\nif [ "${1:-}" = -s ]; then echo Studio-Northstar; else echo Studio-Northstar.example.com; fi\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "ip"),
      `#!/bin/sh
cat <<'EOF'
2: eth0    inet 192.0.2.47/24 brd 192.0.2.255 scope global dynamic eth0\\       valid_lft 86000sec preferred_lft 86000sec
2: eth0    inet6 2001:db8::47/64 scope global dynamic mngtmpaddr \\       valid_lft 86000sec preferred_lft 14000sec
2: eth0    inet6 2001:db8::9f/64 scope global temporary dynamic \\       valid_lft 86000sec preferred_lft 14000sec
3: docker0    inet 198.51.100.1/24 brd 198.51.100.255 scope global docker0\\       valid_lft forever preferred_lft forever
EOF
`,
    );
    writeExecutable(
      fixturePath("fake-bin", "ifconfig"),
      `#!/bin/sh
cat <<'EOF'
lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
	inet 127.0.0.1 netmask 0xff000000
	inet6 ::1 prefixlen 128
	inet6 fe80::1%lo0 prefixlen 64 scopeid 0x1
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet6 fe80::1c2b:3aff:fe4d:5e6f%en0 prefixlen 64 secured scopeid 0x4
	inet 192.0.2.47 netmask 0xffffff00 broadcast 192.0.2.255
	inet6 2001:db8::47 prefixlen 64 autoconf secured
	inet6 2001:db8::9f prefixlen 64 autoconf temporary
bridge100: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet 203.0.113.1 netmask 0xffffff00 broadcast 203.0.113.255
EOF
`,
    );
  }

  const services = (run) => parseYaml(composeAt(run)).services;

  test("the gateway is told this host's names, and the banner joins by one its certificate covers", () => {
    installHostNames();
    // Where the booted gateway writes the certificate it minted with those names.
    const fingerprint = plantGatewayCert(
      "self-signed-join",
      "DNS:localhost, DNS:gateway, DNS:studio-northstar.local, IP:192.0.2.47",
    );
    const run = runInstaller("self-signed-join", QUIET);
    expect(run.status, run.output).toBe(0);

    const { gateway, collector, updater } = services(run);
    expect(gateway.environment).toContain(`OMNESIS_TLS_EXTRA_NAMES=${HOST_NAMES}`);
    for (const service of [collector, updater]) {
      expect(service.environment.some((line) => line.startsWith("OMNESIS_TLS_EXTRA_NAMES="))).toBe(
        false,
      );
    }
    // The collector beside the gateway still dials the service name.
    expect(collector.environment).toContain("OMNESIS_GATEWAY_URL=https://gateway:7600");

    expect(run.output).toContain(
      "--collector \\\n" +
        "        --gateway-url https://studio-northstar.local:7600 \\\n" +
        `        --trust-fingerprint sha256:${fingerprint}\n`,
    );
    expect(run.output).not.toContain("Studio-Northstar.example.com");
    expect(run.output).not.toContain("does not cover");
  });

  test("a certificate minted before the gateway knew this host's names is kept, and the banner says so", () => {
    installHostNames();
    const fingerprint = plantGatewayCert("stale-self-signed");
    const run = runInstaller("stale-self-signed", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(`--trust-fingerprint sha256:${fingerprint}`);
    expect(run.output).toContain("does not cover studio-northstar.local");
    expect(run.output).toContain("omnesis tls renew --force");
    expect(run.output).toContain("re-pair every");
  });

  // A stock Linux server resolves no `.local` name, and advertises none either.
  test.skipIf(process.platform !== "linux")(
    "a host that does not resolve .local names is joined by its LAN address",
    () => {
      installHostNames();
      installUnresolvableLocalNames();
      const fingerprint = plantGatewayCert(
        "self-signed-join-ip",
        "DNS:localhost, DNS:studio-northstar.local, IP:192.0.2.47",
      );
      const run = runInstaller("self-signed-join-ip", QUIET);
      expect(run.status, run.output).toBe(0);
      expect(run.output).toContain(
        "        --gateway-url https://192.0.2.47:7600 \\\n" +
          `        --trust-fingerprint sha256:${fingerprint}\n`,
      );
      expect(run.output).not.toContain("does not cover");
    },
  );
});

describe("install.sh --docker: the host's network, for pairing phones", () => {
  /**
   * This host's interfaces, the same through Linux's `ip` and `ifconfig`: a
   * loopback, a LAN address, a container bridge and a Tailscale address. The
   * gateway, not the launcher, decides which of them a phone can use.
   */
  function installInterfaces(lan) {
    writeExecutable(
      fixturePath("fake-bin", "ip"),
      `#!/bin/sh
cat <<'EOF'
1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever preferred_lft forever
2: en0    inet ${lan}/24 brd 192.0.2.255 scope global dynamic en0\\       valid_lft 86000sec preferred_lft 86000sec
3: docker0    inet 198.51.100.1/24 brd 198.51.100.255 scope global docker0\\       valid_lft forever preferred_lft forever
4: utun4    inet 100.64.0.7/32 scope global utun4\\       valid_lft forever preferred_lft forever
EOF
`,
    );
    writeExecutable(
      fixturePath("fake-bin", "ifconfig"),
      `#!/bin/sh
cat <<'EOF'
lo: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
	inet 127.0.0.1 netmask 0xff000000
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet6 fe80::1c2b:3aff:fe4d:5e6f%en0 prefixlen 64 secured scopeid 0x4
	inet ${lan} netmask 0xffffff00 broadcast 192.0.2.255
docker0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet 198.51.100.1 netmask 0xffffff00 broadcast 198.51.100.255
utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1280
	inet 100.64.0.7 --> 100.64.0.7 netmask 0xffffffff
EOF
`,
    );
  }

  /** A host named Studio-Northstar; it answers mDNS through scutil on macOS, avahi on Linux. */
  function installMdnsName(answers = true) {
    writeExecutable(
      fixturePath("fake-bin", "hostname"),
      '#!/bin/sh\nif [ "${1:-}" = -s ]; then echo Studio-Northstar; else echo Studio-Northstar.example.com; fi\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "scutil"),
      '#!/bin/sh\n[ "$*" = "--get LocalHostName" ] && echo Studio-Northstar\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "avahi-daemon"),
      `#!/bin/sh\n[ "\${1:-}" = --check ] && exit ${answers ? 0 : 1}\nexit 2\n`,
    );
  }

  const facts = (run) =>
    readFileSync(join(run.configDir, "host-network"), "utf8")
      .split("\n")
      .filter((line) => line && !line.startsWith("#"));

  function runWrapper(run, args) {
    return spawnSync(run.wrapper, args, {
      env: {
        PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
        HOME: run.home,
        OMNESIS_TEST_DOCKER: dockerLog(run.home),
      },
      input: "",
      encoding: "utf8",
    });
  }

  test("the launcher records the published port, this host's interfaces and its .local name", () => {
    installInterfaces("192.0.2.47");
    installMdnsName();
    const run = runInstaller("host-network", [...QUIET, "--port", "8443"]);
    expect(run.status, run.output).toBe(0);
    expect(parseYaml(composeAt(run)).services.gateway.ports).toContain("8443:7600");
    expect(facts(run)).toEqual([
      "port 8443",
      "local-name studio-northstar.local",
      "interface lo 127.0.0.1",
      "interface en0 192.0.2.47",
      "interface docker0 198.51.100.1",
      "interface utun4 100.64.0.7",
    ]);
    // Owner-only like the rest of the config directory, so the doctor's
    // permission check passes; the gateway's container runs as its owner.
    expect(statSync(join(run.configDir, "host-network")).mode & 0o777).toBe(0o600);
  });

  test("a second install on the same Docker daemon is refused before it writes anything", () => {
    // Another account's install (or a sudo run's) already answers to `omnesis`.
    const other = "/home/someone-else/.config/omnesis/docker-compose.yml";
    const run = runInstaller("project-taken", QUIET, { OMNESIS_TEST_DOCKER_PS_OWNERS: other });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain(
      `already runs on this Docker daemon as the compose project omnesis, from ${other}`,
    );
    expect(run.output).toContain("docker compose -p omnesis down");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    const calls = existsSync(dockerLog(run.home)) ? readFileSync(dockerLog(run.home), "utf8") : "";
    expect(calls).not.toMatch(/^docker compose .* up\b/mu);
  });

  test("an install keeps the plain project name its own containers carry", () => {
    const run = runInstaller("project-own", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(parseYaml(composeAt(run)).name).toBe("omnesis");
    const rerun = runInstaller("project-own", QUIET, {
      OMNESIS_TEST_DOCKER_PS_OWNERS: join(run.configDir, "docker-compose.yml"),
    });
    expect(rerun.status, rerun.output).toBe(0);
    expect(parseYaml(composeAt(rerun)).name).toBe("omnesis");
  });

  test("under a group-writable umask, the config directory is still owner-only", () => {
    // Ubuntu's default umask is 002; the doctor's permission check wants 0600.
    const previous = process.umask(0o002);
    let run;
    try {
      run = runInstaller("umask-002", QUIET);
    } finally {
      process.umask(previous);
    }
    expect(run.status, run.output).toBe(0);
    for (const name of ["docker-compose.yml", "install-method", ".env", "host-network"]) {
      expect(statSync(join(run.configDir, name)).mode & 0o777, name).toBe(0o600);
    }
  });

  test("a re-run tightens a compose file and install record an older install left group-writable", () => {
    const first = runInstaller("umask-legacy", QUIET);
    expect(first.status, first.output).toBe(0);
    chmodSync(join(first.configDir, "docker-compose.yml"), 0o664);
    chmodSync(join(first.configDir, "install-method"), 0o664);
    const rerun = runInstaller("umask-legacy", QUIET);
    expect(rerun.status, rerun.output).toBe(0);
    for (const name of ["docker-compose.yml", "install-method"]) {
      expect(statSync(join(rerun.configDir, name)).mode & 0o777, name).toBe(0o600);
    }
  });

  test("the launcher records this host's disk encryption for the doctor in the container", () => {
    writeExecutable(
      fixturePath("fake-bin", "fdesetup"),
      '#!/bin/sh\n[ "$*" = status ] && echo "FileVault is On."\n',
    );
    writeExecutable(
      fixturePath("fake-bin", "findmnt"),
      "#!/bin/sh\necho '/dev/mapper/cryptdata ext4 rw,relatime'\n",
    );
    const run = runInstaller("host-disk", QUIET);
    expect(run.status, run.output).toBe(0);
    const record = join(run.configDir, "host-disk-encryption");
    const lines = readFileSync(record, "utf8")
      .split("\n")
      .filter((line) => line && !line.startsWith("#"));
    expect(lines).toEqual(
      process.platform === "darwin"
        ? ["platform darwin", "FileVault is On."]
        : ["platform linux", "/dev/mapper/cryptdata ext4 rw,relatime"],
    );
    expect(statSync(record).mode & 0o777).toBe(0o600);
  });

  test("a new address from the router is recorded by the next command", () => {
    installInterfaces("192.0.2.47");
    installMdnsName();
    const run = runInstaller("host-network-dhcp", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(facts(run)).toContain("interface en0 192.0.2.47");
    installInterfaces("192.0.2.61");
    const proc = runWrapper(run, ["status"]);
    expect(proc.status, proc.stderr).toBe(0);
    expect(facts(run)).toContain("interface en0 192.0.2.61");
    expect(facts(run)).not.toContain("interface en0 192.0.2.47");
  });

  test.skipIf(process.platform === "darwin")(
    "a Linux host without avahi records no .local name",
    () => {
      installInterfaces("192.0.2.47");
      installMdnsName(false);
      const run = runInstaller("host-network-no-mdns", QUIET);
      expect(run.status, run.output).toBe(0);
      expect(facts(run).some((line) => line.startsWith("local-name"))).toBe(false);
    },
  );

  test("host networking keeps no record, and drops one an earlier bridge install left", () => {
    installInterfaces("192.0.2.47");
    installMdnsName();
    const home = prepareHome("host-network-host-mode");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "host-network"), "port 7600\ninterface en0 192.0.2.10\n");
    const run = runInstaller("host-network-host-mode", [...QUIET, "--docker-network", "host"]);
    expect(run.status, run.output).toBe(0);
    expect(existsSync(join(run.configDir, "host-network"))).toBe(false);
  });
});

describe("install.sh --docker: the wrapper it leaves behind", () => {
  /**
   * A `docker` that writes one argument per line, so a test can see what the
   * wrapper actually passed rather than what a joined string suggests.
   */
  const ARGV_SHIM = `#!/bin/sh
for ARG in "$@"; do printf '%s\\n' "$ARG" >> "$OMNESIS_TEST_DOCKER"; done
printf -- '--\\n' >> "$OMNESIS_TEST_DOCKER"
exit 0
`;

  test("an argument keeps its whitespace, and a hostile one stays one argument", () => {
    const run = runInstaller("wrapper-argv", QUIET);
    expect(run.status).toBe(0);
    writeExecutable(fixturePath("fake-bin", "docker"), ARGV_SHIM);

    const log = join(run.home, "wrapper-argv.log");
    writeFileSync(log, "");
    const hostile = "b'; touch " + join(run.home, "pwned") + "; #";
    const proc = spawnSync(run.wrapper, ["search", "foo  bar", "line1\nline2", "", hostile], {
      env: {
        PATH: `${fixturePath("fake-bin")}:${process.env.PATH ?? ""}`,
        HOME: run.home,
        OMNESIS_TEST_DOCKER: log,
        // Forwarded into the container; the container's own config dir is
        // deliberately not, because a host path is not mounted there.
        OMNESIS_LOG_LEVEL: "debug",
        OMNESIS_CONFIG_DIR: "/nowhere",
        OMNESIS_GATEWAY_URL: "https://localhost:7600",
        OMNESIS_ACCESS_CLIENT_SECRET: "test-access-secret",
        OMNESIS_ACCESS_CLIENT_SECRET_FILE: "/nowhere/access-secret",
      },
      encoding: "utf8",
    });
    expect(proc.status).toBe(0);
    const args = readFileSync(log, "utf8").split("\n");
    // Every argument survives as itself: the interior double space, the
    // newline, the empty string, and the quote-and-semicolon.
    expect(args).toContain("foo  bar");
    expect(args).toContain("line1");
    expect(args).toContain("line2");
    expect(args).toContain(hostile);
    expect(args).toContain("OMNESIS_LOG_LEVEL=debug");
    // The container's own paths and URL are the compose file's; a host value
    // for one of them names nothing inside the container.
    for (const shadowed of ["OMNESIS_CONFIG_DIR=", "OMNESIS_GATEWAY_URL="]) {
      expect(args.some((a) => a.startsWith(shadowed))).toBe(false);
    }
    // A service-token secret never reaches the docker command line, where any local
    // user could read it.
    expect(args.some((a) => a.startsWith("OMNESIS_ACCESS_CLIENT_SECRET"))).toBe(false);
    expect(args.some((a) => a.includes("test-access-secret"))).toBe(false);
    // Order, not just membership: the flags belong before the service name and
    // the caller's own arguments after the command.
    const service = args.indexOf("gateway");
    expect(service).toBeGreaterThan(args.indexOf("--env"));
    expect(args.indexOf("omnesis")).toBe(service + 1);
    expect(args.indexOf("search")).toBe(service + 2);
    expect(existsSync(join(run.home, "pwned"))).toBe(false);
  });
});

describe("install.sh --docker --collector", () => {
  const CODED = [
    "--docker",
    "--collector",
    "--no-keyring",
    "--gateway-url",
    GATEWAY_URL,
    "--code",
    PAIRING_CODE,
    "--version",
    "9.9.0",
  ];

  test.skipIf(!HAS_PTY)("--no-prompt isolates the container CLI from terminal input", () => {
    const run = runInstallerOnTty("collector-no-prompt-stdin", [...CODED, "--no-prompt"], []);
    expect(run.status, run.output).toBe(0);
    expect(run.calls).not.toContain("pair stdin is a tty");
  });

  test("unpinned collector-only installs resolve collector and updater tags over local HTTP", () => {
    writeExecutable(fixturePath("fake-bin", "curl"), REGISTRY_CURL_SHIM);
    const log = fixturePath("collector-registry-curl.log");
    writeFileSync(log, "");
    const run = runInstaller(
      "collector-registry",
      [
        "--docker",
        "--collector",
        "--no-keyring",
        "--gateway-url",
        GATEWAY_URL,
        "--code",
        PAIRING_CODE,
      ],
      {
        OMNESIS_IMAGE_REPO: "localhost:5000",
        OMNESIS_TEST_CURL_LOG: log,
        OMNESIS_TEST_REGISTRY_MODE: "direct",
        OMNESIS_TEST_REGISTRY_TAGS: '{"tags":["5.0.0"]}',
      },
    );
    expect(run.status).toBe(0);
    expect(run.output).not.toContain("Pair a phone");
    expect(run.output).not.toContain("Connect your browser");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("http://localhost:5000/v2/omnesis-collector/tags/list?n=1000");
    expect(calls).toContain("http://localhost:5000/v2/omnesis-updater/tags/list?n=1000");
    expect(calls).not.toContain("omnesis-gateway/tags/list");
    expect(run.envFile()).toContain("OMNESIS_IMAGE_TAG=5.0.0");
  });

  test("runs a collector container against a gateway elsewhere, and no gateway of its own", () => {
    const run = runInstaller("collector", [
      ...CODED,
      "--trust-fingerprint",
      `sha256:${GATEWAY_FP}`,
    ]);
    expect(run.status).toBe(0);

    const compose = composeAt(run);
    expect(compose).not.toContain("  gateway:");
    expect(compose).toContain(
      'image: "ghcr.io/omnesis-dev/omnesis-collector:${OMNESIS_IMAGE_TAG}"',
    );
    // With no gateway beside it, this collector keeps a directory of its own —
    // mounted through the parent so the keyring passphrase is reachable.
    expect(compose).toContain(`- OMNESIS_CONFIG_DIR=${run.configDir}/collector`);
    expect(compose).toContain(`- ${run.configDir}:${run.configDir}`);
    expect(compose).toContain(`- OMNESIS_GATEWAY_URL=${GATEWAY_URL}`);
    expect(compose).toContain(`- OMNESIS_TRUST_FINGERPRINT=sha256:${GATEWAY_FP}`);

    // The token lands in the collector's own config directory — the one its
    // daemon reads — and the wrapper runs the CLI in the collector container.
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--trust-fingerprint sha256:${GATEWAY_FP} ` +
        `--save ${join(run.configDir, "collector", "collector-token")}`,
    );
    expect(readFileSync(run.wrapper, "utf8")).toContain("SERVICE='collector'");
    expect(run.docker.some((call) => call.includes("up -d collector"))).toBe(true);
    expect(run.docker.some((call) => call.includes("up -d gateway"))).toBe(false);
  });

  test("hands the container's CLI the code through an owner-only file it removes afterwards", () => {
    const run = runInstaller("pair-code-file", CODED);
    expect(run.status, run.output).toBe(0);
    expect(run.pairCodeFiles).toEqual([{ mode: "-rw-------", code: PAIRING_CODE }]);
    const pair = callStartingWith(run.rawCalls, "pair ");
    expect(pair).not.toContain(PAIRING_CODE);
    const copy = /--code-file (\S+)/.exec(pair)?.[1] ?? "";
    expect(copy.startsWith(join(run.configDir, "collector", ".pairing-code."))).toBe(true);
    expect(existsSync(copy)).toBe(false);
  });

  test("with an image from before `pair --code-file`, hands it the code as before", () => {
    const run = runInstaller("pair-older-image", CODED, { OMNESIS_TEST_PAIR_NO_CODE_FILE: "1" });
    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair ${PAIRING_CODE} --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector", "collector-token")}`,
    );
    expect(run.pairCodeFiles).toEqual([]);
  });

  test("a failed pairing starts nothing, and a first install leaves nothing it wrote", () => {
    const run = runInstaller("pair-fails", CODED, { OMNESIS_TEST_PAIR_FAIL: "1" });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("Pairing failed");
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(false);
    // Nothing that says Docker runs Omnesis here, so the re-run with a fresh
    // code (or a native install) starts clean.
    expect(run.output).toContain(
      "This first install did not finish, so what it wrote is removed again",
    );
    for (const path of ["docker-compose.yml", "install-method", ".env", "collector/.env"]) {
      expect(existsSync(join(run.configDir, path)), path).toBe(false);
    }
    expect(existsSync(run.wrapper)).toBe(false);
    const again = runInstaller("pair-fails", CODED);
    expect(again.status, again.output).toBe(0);
    expect(existsSync(join(again.configDir, "docker-compose.yml"))).toBe(true);
  });

  test("a failed pairing that armed a keyring keeps the keyring's wiring", () => {
    const home = prepareHome("pair-fails-keyring");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const passphrase = join(configDir, "keyring.pass");
    writeFileSync(passphrase, "fictional-passphrase-for-a-test\n", { mode: 0o600 });
    const run = runInstaller(
      "pair-fails-keyring",
      [...CODED.filter((flag) => flag !== "--no-keyring"), "--keyring-passphrase-file", passphrase],
      { OMNESIS_TEST_PAIR_FAIL: "1" },
    );
    expect(run.status).not.toBe(0);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(existsSync(run.wrapper)).toBe(false);
    expect(readFileSync(join(run.configDir, ".env"), "utf8")).toContain(
      "OMNESIS_SECRET_STORE=passphrase",
    );
    expect(existsSync(passphrase)).toBe(true);
  });

  test("an unreachable gateway is not blamed on the pairing code", () => {
    const run = runInstaller("pair-gateway-down", CODED, { OMNESIS_TEST_PAIR_FAIL: "64" });
    expect(run.status).not.toBe(0);
    // The redeem never reached the gateway, so the code was not consumed.
    // Advising a fresh one sends the operator round in a circle, re-minting
    // codes while the port stays shut.
    expect(run.output).toContain("could not be reached");
    expect(run.output).toContain("your code was not used");
    expect(run.output).not.toContain("single-use and short-lived");
    expect(run.docker.some((call) => call.includes("up -d"))).toBe(false);
  });

  // The collector's token is this machine's device on the gateway: a re-run
  // that redeemed a new code would make it a second device.
  test("a re-run of a paired collector needs no code and keeps its device", () => {
    expect(runInstaller("collector-rerun", CODED).status).toBe(0);
    const collectorDir = join(prepareHome("collector-rerun"), ".config", "omnesis", "collector");
    writeFileSync(join(collectorDir, "collector-token"), "fictional-device-token\n", {
      mode: 0o600,
    });
    writeFileSync(
      join(collectorDir, "collector-pairing-state.json"),
      `${JSON.stringify({ state: "paired", deviceName: "studio-northstar", gatewayUrl: GATEWAY_URL, lastAuthenticatedAt: "2026-11-02T10:00:00.000Z" }, null, 2)}\n`,
    );
    const uncoded = CODED.filter(
      (flag, index) => flag !== "--code" && CODED[index - 1] !== "--code",
    );
    const run = runInstaller("collector-rerun", uncoded);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("This collector is paired already");
    expect(run.output).toContain("so it keeps that device (studio-northstar)");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
    expect(readFileSync(join(collectorDir, "collector-token"), "utf8")).toBe(
      "fictional-device-token\n",
    );
    expect(run.docker.some((call) => call.includes("up -d collector"))).toBe(true);

    // Another gateway is another pairing: the code is asked for again.
    const elsewhere = runInstaller(
      "collector-rerun",
      uncoded.map((flag) =>
        flag === GATEWAY_URL ? "https://other-gateway.example.com:7600" : flag,
      ),
    );
    expect(elsewhere.status).toBe(1);
    expect(elsewhere.output).toContain("--code <code>");

    // A code given anyway pairs again.
    const again = runInstaller("collector-rerun", CODED);
    expect(again.status, again.output).toBe(0);
    expect(again.calls.some((call) => call.startsWith("pair "))).toBe(true);
  });

  test("refuses to pair without a code rather than sending an empty one", () => {
    const run = runInstaller("no-code", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
      "--version",
      "9.9.0",
    ]);
    expect(run.status).not.toBe(0);
    // Refused before the pull, with the flag that supplies one.
    expect(run.output).toContain("No terminal to ask for this collector's pairing code");
    expect(run.output).toContain("--code <code>");
    expect(run.calls.some((call) => call.startsWith("pair"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });

  test("refuses to browse a LAN the container cannot see", () => {
    const run = runInstaller("no-url", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--code",
      PAIRING_CODE,
    ]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--docker --collector needs --gateway-url");
    expect(run.output).toContain("multicast does not cross the Docker bridge");
  });
});

describe("install.sh --docker: a certificate the operator supplies", () => {
  const NAME = "gateway.example-tailnet.ts.net";

  /**
   * A pair minted into the run's config directory — the one path the
   * containers see. The self-signed fixture is its own CA: handed over with
   * `--tls-ca` it is a private CA; trusted through `SSL_CERT_FILE` it stands
   * in for a publicly chained certificate.
   */
  function supplyCertificate(name, subjectAltName = `DNS:localhost, DNS:${NAME}`) {
    const home = prepareHome(name);
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(join(configDir, "tls"), { recursive: true });
    const minted = mintCert(`${name}-tls`, subjectAltName);
    const certPath = join(configDir, "tls", "gateway.crt");
    const keyPath = join(configDir, "tls", "gateway.key");
    const caPath = join(configDir, "tls", "rootCA.pem");
    writeFileSync(certPath, minted.pem);
    copyFileSync(fixturePath(`${name}-tls.key`), keyPath);
    writeFileSync(caPath, minted.pem);
    return { certPath, keyPath, caPath, fingerprint: minted.fingerprint, configDir };
  }

  const services = (run) => parseYaml(composeAt(run)).services;
  const pair = (tls) => ["--tls-cert", tls.certPath, "--tls-key", tls.keyPath];
  const publicChain = (tls) => ({ SSL_CERT_FILE: tls.certPath });
  const COLLECTOR_ARGS = [
    "--docker",
    "--collector",
    "--no-keyring",
    "--gateway-url",
    GATEWAY_URL,
    "--code",
    PAIRING_CODE,
    "--version",
    "9.9.0",
  ];

  test.skipIf(!HAS_REAL_OPENSSL)(
    "the gateway container serves it, and the collector dials the name it carries",
    () => {
      // `openssl verify` has to honour SSL_CERT_FILE for a fixture certificate to
      // stand in for a public chain; the system LibreSSL on macOS ignores it.
      const tls = supplyCertificate("supplied");
      const run = runInstaller(
        "supplied",
        [...QUIET, "--port", "7601", ...pair(tls)],
        publicChain(tls),
      );
      expect(run.status, run.output).toBe(0);
      // A publicly chained certificate: the browser step has no provisioning detour.
      expect(run.output).toContain("Connect your browser (optional)");
      expect(run.output).not.toContain("serves a self-signed");
      expect(run.output).not.toContain("issuing CA is installed");

      const { gateway, collector, updater } = services(run);
      // The certificate covers the operator's name, not the service name, so
      // the gateway answers to that name on the compose network and every
      // container dials it — verifying the name as any client would.
      expect(gateway.networks.default.aliases).toEqual([NAME]);
      expect(collector.environment).toContain(`OMNESIS_GATEWAY_URL=https://${NAME}:7600`);
      expect(updater.environment).toContain(`OMNESIS_GATEWAY_URL=https://${NAME}:7600`);
      for (const service of [gateway, collector, updater]) {
        expect(service.environment.some((line) => line.startsWith("NODE_EXTRA_CA_CERTS="))).toBe(
          false,
        );
      }
      // The gateway reads the pair from the config directory's .env, as a
      // native gateway would. Inside the containers the gateway is port 7600;
      // the pairing origin phones verify is the published port.
      const env = run.envFile();
      expect(env).toContain(`OMNESIS_TLS_CERT=${tls.certPath}\n`);
      expect(env).toContain(`OMNESIS_TLS_KEY=${tls.keyPath}\n`);
      expect(env).toContain(`OMNESIS_GATEWAY_URL=https://${NAME}:7600\n`);
      expect(env).toContain(`OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN=https://${NAME}:7601\n`);
      expect(env).not.toContain("OMNESIS_TLS_CA=");
      expect(run.output).toContain(`sha256:${tls.fingerprint}`);
      expect(run.output).toContain(`https://${NAME}:7601/portal/`);
      expect(run.output).toContain("omnesis tls reload");
    },
  );

  test.skipIf(!HAS_REAL_OPENSSL)(
    "on the default HTTPS port the pairing origin carries no port",
    () => {
      // `openssl verify` has to honour SSL_CERT_FILE for a fixture certificate to
      // stand in for a public chain; the system LibreSSL on macOS ignores it.
      const tls = supplyCertificate("port-443");
      const run = runInstaller(
        "port-443",
        [...QUIET, "--port", "443", ...pair(tls)],
        publicChain(tls),
      );
      expect(run.status, run.output).toBe(0);
      expect(run.envFile()).toContain(`OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN=https://${NAME}\n`);
    },
  );

  test("a private CA is handed to every container, and earns no system-trust origin", () => {
    const tls = supplyCertificate("private-ca");
    const run = runInstaller("private-ca", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(run.status, run.output).toBe(0);
    const { gateway, collector, updater } = services(run);
    for (const service of [gateway, collector, updater]) {
      expect(service.environment).toContain(`NODE_EXTRA_CA_CERTS=${tls.caPath}`);
    }
    const env = run.envFile();
    expect(env).toContain(`OMNESIS_TLS_CA=${tls.caPath}\n`);
    expect(env).not.toContain("OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN=");
    // A private CA: the browser trusts the certificate once the CA is installed in it.
    expect(run.output).toContain(`issuing CA is installed in it: ${tls.caPath}`);
    expect(run.output).not.toContain("serves a self-signed");
    // Another machine joins by the certificate's own name; the host names a
    // self-signed certificate would need are neither passed nor printed.
    expect(gateway.environment.some((line) => line.startsWith("OMNESIS_TLS_EXTRA_NAMES="))).toBe(
      false,
    );
    expect(run.output).toContain(`--collector \\\n        --gateway-url https://${NAME}:7600\n`);
    expect(run.output).not.toContain("does not cover");
  });

  test("a certificate nobody on this host trusts is refused unless its CA is named", () => {
    const tls = supplyCertificate("untrusted");
    const run = runInstaller("untrusted", [...QUIET, ...pair(tls)]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("chains to no root this host trusts");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);

    // A CA that did not issue it is refused the same way.
    writeFileSync(tls.caPath, mintCert("untrusted-other-ca").pem);
    const wrong = runInstaller("untrusted", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(wrong.status).not.toBe(0);
    expect(wrong.output).toContain(`did not issue ${tls.certPath}`);
  });

  test("a re-run without the flags keeps the recorded certificate, even without Node", () => {
    const tls = supplyCertificate("kept");
    const first = runInstaller("kept", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(first.status, first.output).toBe(0);
    // A Docker host has no Node; the record is read all the same.
    writeExecutable(fixturePath("fake-bin", "node"), "#!/bin/sh\nexit 127\n");
    const again = runInstaller("kept", QUIET);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain(`Keeping the certificate at ${tls.certPath}`);
    const { gateway, collector } = services(again);
    expect(gateway.networks.default.aliases).toEqual([NAME]);
    expect(collector.environment).toContain(`NODE_EXTRA_CA_CERTS=${tls.caPath}`);
    expect(again.envFile()).toContain(`OMNESIS_TLS_CERT=${tls.certPath}\n`);
  });

  test("a flagged re-run that drops the CA is refused rather than passed off as public", () => {
    const tls = supplyCertificate("dropped-ca");
    expect(
      runInstaller("dropped-ca", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]).status,
    ).toBe(0);
    const again = runInstaller("dropped-ca", [...QUIET, ...pair(tls)]);
    expect(again.status).not.toBe(0);
    expect(again.output).toContain("chains to no root this host trusts");
  });

  test("a record whose files vanished stops the re-run; one removed from .env clears what went with it", () => {
    const tls = supplyCertificate("vanished");
    {
      const first = runInstaller("vanished", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
      expect(first.status, first.output).toBe(0);
    }
    rmSync(tls.certPath);
    const gone = runInstaller("vanished", QUIET);
    expect(gone.status).not.toBe(0);
    expect(gone.output).toContain(
      `names a certificate at ${tls.certPath} that is no longer readable`,
    );

    // Following the remedy: the pair's lines go, and the next run clears the
    // gateway URL, CA and pairing origin that only made sense beside them.
    const envPath = join(tls.configDir, ".env");
    writeFileSync(
      envPath,
      readFileSync(envPath, "utf8")
        .split("\n")
        .filter((line) => !/^OMNESIS_TLS_(CERT|KEY)=/.test(line))
        .join("\n"),
    );
    const back = runInstaller("vanished", QUIET);
    expect(back.status, back.output).toBe(0);
    const env = back.envFile();
    for (const key of [
      "OMNESIS_TLS_CA",
      "OMNESIS_GATEWAY_URL",
      "OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN",
    ]) {
      expect(env).not.toContain(`${key}=`);
    }
    expect(services(back).gateway.networks).toBeUndefined();
    expect(services(back).collector.environment).toContain(
      "OMNESIS_GATEWAY_URL=https://gateway:7600",
    );
  });

  test("without openssl the gateway image's own runtime reads the pair, as this user", () => {
    const tls = supplyCertificate("no-openssl");
    writeExecutable(fixturePath("fake-bin", "openssl"), "#!/bin/sh\nexit 127\n");
    const noCa = runInstaller("no-openssl", [...QUIET, ...pair(tls)]);
    expect(noCa.status).not.toBe(0);
    expect(noCa.output).toContain("needs openssl on this host to check what it chains to");

    const run = runInstaller("no-openssl", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(run.status, run.output).toBe(0);
    expect(services(run).gateway.networks.default.aliases).toEqual([NAME]);
    expect(run.output).toContain(`sha256:${tls.fingerprint}`);
    const read = run.docker.find((call) => call.startsWith("docker run "));
    expect(read).toContain(`--user ${process.getuid()}:${process.getgid()}`);
    expect(read).toContain(`-v ${tls.configDir}:${tls.configDir}:ro`);

    writeFileSync(tls.caPath, mintCert("no-openssl-other-ca").pem);
    const wrong = runInstaller("no-openssl", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(wrong.status).not.toBe(0);
    expect(wrong.output).toContain(`did not issue ${tls.certPath}`);
  });

  test("a host that only collects takes the CA alone, and keeps it on a re-run", () => {
    const home = prepareHome("collector-ca");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(join(configDir, "tls"), { recursive: true });
    const caPath = join(configDir, "tls", "rootCA.pem");
    writeFileSync(caPath, mintCert("collector-ca-tls").pem);
    const run = runInstaller("collector-ca", [...COLLECTOR_ARGS, "--tls-ca", caPath]);
    expect(run.status, run.output).toBe(0);
    expect(services(run).collector.environment).toContain(`NODE_EXTRA_CA_CERTS=${caPath}`);
    expect(services(run).collector.environment).toContain(`OMNESIS_GATEWAY_URL=${GATEWAY_URL}`);
    expect(run.envFile()).toContain(`OMNESIS_TLS_CA=${caPath}\n`);

    const again = runInstaller("collector-ca", COLLECTOR_ARGS);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain(`Keeping the CA at ${caPath}`);
    expect(services(again).collector.environment).toContain(`NODE_EXTRA_CA_CERTS=${caPath}`);
  });

  test("what it refuses, before anything is written", () => {
    const tls = supplyCertificate("refusals");
    const outside = fixturePath("refusals-tls-cert.pem");
    const linked = join(tls.configDir, "tls", "linked.crt");
    symlinkSync(outside, linked);
    writeFileSync(join(tls.configDir, "tls", "cert.pem"), readFileSync(tls.certPath));
    copyFileSync(tls.keyPath, join(tls.configDir, "tls", "key.pem"));
    const cases = [
      [["--tls-cert", tls.certPath], "--tls-cert and --tls-key go together"],
      [["--tls-ca", tls.caPath], "nothing for it to vouch for"],
      [["--tls-cert", outside, "--tls-key", tls.keyPath], `is outside ${tls.configDir}`],
      [["--tls-cert", "tls/gateway.crt", "--tls-key", tls.keyPath], "not an absolute path"],
      [["--tls-cert", linked, "--tls-key", tls.keyPath], "is a symbolic link"],
      [
        ["--tls-cert", `${tls.configDir}/tls/../tls/gateway.crt`, "--tls-key", tls.keyPath],
        "steps out of its directory",
      ],
      [
        ["--tls-cert", join(tls.configDir, "tls", "missing.crt"), "--tls-key", tls.keyPath],
        "does not exist or cannot be read",
      ],
      [
        [
          "--tls-cert",
          join(tls.configDir, "tls", "cert.pem"),
          "--tls-key",
          join(tls.configDir, "tls", "key.pem"),
        ],
        "the gateway's own self-signed pair",
      ],
    ];
    for (const [flags, message] of cases) {
      const run = runInstaller("refusals", [...QUIET, ...flags]);
      expect(run.status, flags.join(" ")).not.toBe(0);
      expect(run.output, flags.join(" ")).toContain(message);
      expect(existsSync(join(run.configDir, "docker-compose.yml")), flags.join(" ")).toBe(false);
    }
  });

  test("a certificate that covers no name the collector could dial is refused", () => {
    const tls = supplyCertificate("localhost-only", "DNS:localhost, IP:127.0.0.1");
    const run = runInstaller("localhost-only", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("covers no DNS name other than localhost");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);

    const wildcard = supplyCertificate("wildcard-only", "DNS:*.example-tailnet.ts.net");
    const star = runInstaller("wildcard-only", [
      ...QUIET,
      ...pair(wildcard),
      "--tls-ca",
      wildcard.caPath,
    ]);
    expect(star.status).not.toBe(0);
    expect(star.output).toContain("covers only a wildcard name");
  });

  test("a key that does not belong to the certificate is refused", () => {
    const tls = supplyCertificate("mismatch");
    mintCert("mismatch-other");
    copyFileSync(fixturePath("mismatch-other.key"), tls.keyPath);
    const run = runInstaller("mismatch", [...QUIET, ...pair(tls), "--tls-ca", tls.caPath]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("the pair does not belong together");
  });

  test("invalid TLS preserves the running split topology during a combined transition", () => {
    const tls = supplyCertificate("transition-invalid-tls");
    mintCert("transition-other-key");
    copyFileSync(fixturePath("transition-other-key.key"), tls.keyPath);
    const previous = "services:\n  gateway: {}\n  collector: {}\n";
    writeFileSync(join(tls.configDir, "docker-compose.yml"), previous);
    writeFileSync(join(tls.configDir, ".env"), "OMNESIS_IMAGE_TAG=9.9.0\n");
    const run = runInstaller("transition-invalid-tls", [...QUIET, "--combined", ...pair(tls)], {
      OMNESIS_TEST_OLD_SERVICES: "gateway\ncollector",
    });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("the pair does not belong together");
    expect(composeAt(run)).toBe(previous);
    expect(run.docker.some((call) => / (stop|rm) /.test(call))).toBe(false);
  });

  test("a native install is told where its own certificate goes instead", () => {
    const run = runInstallerRaw("native-tls", ["--tls-cert", "/x.crt", "--tls-key", "/x.key"]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("OMNESIS_TLS_CERT and OMNESIS_TLS_KEY in");
  });

  test("a collector host is told the certificate is the gateway's to serve", () => {
    const run = runInstaller("collector-cert", [
      ...COLLECTOR_ARGS,
      "--tls-cert",
      "/tmp/x.crt",
      "--tls-key",
      "/tmp/x.key",
    ]);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("this host only collects");
  });
});

describe("install.sh --docker: the flags it refuses", () => {
  const cases = [
    [["--combined"], "only meaningful with --docker"],
    [["--gateway-only", "--client-only"], "cannot be combined with another role"],
    [["--docker-network", "bridge"], "only meaningful with --docker"],
    [["--docker", "--combined", "--collector"], "--combined cannot"],
    [["--docker", "--combined", "--gateway-only"], "--combined cannot"],
    [["--docker", "--gateway-only", "--collector"], "--gateway-only cannot"],
    [["--docker", "--docker-network", "invalid"], "must be host or bridge"],
    [["--docker", "--client-only"], "One role per invocation"],
    [["--docker", "--method", "package"], "--method selects how the CLI is installed"],
    [["--docker", "--source-dir", "/tmp/x"], "--source-dir is where a source install"],
    [["--docker", "--channel", "beta"], "--channel selects an npm dist-tag"],
    [
      ["--docker", "--registry", "https://registry.example.com"],
      "--registry selects the npm registry",
    ],
    [["--docker", "--force"], "Downgrades are not supported"],
    [["--docker", "--mkcert"], "re-run with --tls-cert, --tls-key and --tls-ca"],
    [["--docker", "--no-service"], "the containers restart themselves"],
    [["--build"], "only meaningful with --docker"],
    // A harness plugin runs inside the harness process, so no container of
    // ours can hold it.
    [["--docker", "--openclaw"], "there is no container for it"],
    [["--docker", "--hermes"], "there is no container for it"],
  ];
  for (const [args, message] of cases) {
    test(`${args.join(" ")}`, () => {
      const run = runInstaller(`refuse-${args.join("-").replaceAll(/[^a-z]+/g, "-")}`, args);
      expect(run.status).not.toBe(0);
      expect(run.output).toContain(message);
    });
  }
});

describe("install.sh: the recorded install method", () => {
  test.each([
    ["omnesis.db", "already holds a native gateway"],
    ["headless-setup.json", "belongs to an installed CLI"],
    ["managed-installation.json", "managed by another application"],
    ["desktop-install.json", "managed by another application"],
  ])("Docker leaves a profile with %s untouched", (file, reason) => {
    const name = "keep-native-" + file;
    const profile = join(prepareHome(name), ".config", "omnesis");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, file), "preserve");
    const run = runInstaller(name, QUIET);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain(reason);
    expect(readFileSync(join(profile, file), "utf8")).toBe("preserve");
    expect(existsSync(join(profile, "docker-compose.yml"))).toBe(false);
  });

  test("a native install clears a marker an earlier Docker install left here", () => {
    const home = prepareHome("native-clears");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "install-method"), "docker\n");

    const run = runInstallerRaw("native-clears", [
      "--client-only",
      "--no-keyring",
      "--method",
      "source",
    ]);
    expect(run.status).toBe(0);
    expect(existsSync(join(run.configDir, "install-method"))).toBe(false);
  });
});

describe.skipIf(!HAS_PTY)("install.sh --docker: the questions it asks", () => {
  test("the model question is answered from the catalog in the image", () => {
    const run = runInstallerOnTty(
      "model-question",
      ["--docker", "--no-keyring", "--version", "9.9.0"],
      ["2"],
    );
    expect(run.status).toBe(0);
    expect(run.output).toContain("Which embedding model should power semantic search?");
    expect(callStartingWith(run.calls, "model install")).toBe("model install wide-embed");
  });

  // A container has no OS keyring and none on this host could reach one, so
  // the question is only whether to encrypt — and encrypting is the default.
  test("pressing Enter encrypts at rest with a generated passphrase file", () => {
    const run = runInstallerOnTty(
      "keyring-question",
      ["--docker", "--no-model", "--version", "9.9.0"],
      [""],
    );
    expect(run.status, run.output).toBe(0);
    // Said once before the choice, by the question itself, not again by a
    // line printed above it.
    const beforeChoice = run.output.slice(0, run.output.indexOf("Choice [2]: "));
    expect(beforeChoice.split("no OS keyring").length - 1).toBe(1);
    expect(run.output).toContain("A container has no OS keyring");
    expect(run.output).not.toContain("Checking OS keyring");
    expect(run.output).toContain("Encrypt at rest with a generated passphrase file (recommended)");
    expect(run.output).toContain(`${run.configDir}/keyring.pass, readable only by you`);
    expect(run.output).toContain("Choice [2]: ");
    // Unlocking a keyring on this host can never help a container.
    expect(run.output).not.toContain("unlock");
    expect(run.output).not.toContain("3)");
    expect(statSync(join(run.configDir, "keyring.pass")).mode & 0o777).toBe(0o600);
    expect(callStartingWith(run.calls, "keyring init")).toBe("keyring init --backend passphrase");
    expect(callStartingWith(run.calls, "keyring export-recovery")).toBe(
      "keyring export-recovery --backend passphrase",
    );
    expect(run.envFile()).toContain("OMNESIS_SECRET_STORE=passphrase");
    expect(run.envFile()).toContain(
      `OMNESIS_KEYRING_PASSPHRASE_FILE=${run.configDir}/keyring.pass`,
    );
  });

  test("1 still installs without encryption at rest, and says how to arm it later", () => {
    const run = runInstallerOnTty(
      "keyring-question-decline",
      ["--docker", "--no-model", "--version", "9.9.0"],
      ["1"],
    );
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Continuing without encryption at rest");
    expect(run.output).toContain("Arm it later with: omnesis secure");
    expect(existsSync(join(run.configDir, "keyring.pass"))).toBe(false);
    expect(run.calls.some((call) => call.startsWith("keyring init"))).toBe(false);
    expect(run.envFile()).not.toContain("OMNESIS_SECRET_STORE");
  });

  test("an answer that is neither choice is asked again", () => {
    const run = runInstallerOnTty(
      "keyring-question-retry",
      ["--docker", "--no-model", "--version", "9.9.0"],
      ["3", "2"],
    );
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Enter 1 or 2.");
    expect(existsSync(join(run.configDir, "keyring.pass"))).toBe(true);
  });

  test("a re-run reads the passphrase file the install records instead of asking again", () => {
    const first = runInstallerOnTty(
      "keyring-rerun",
      ["--docker", "--no-model", "--version", "9.9.0"],
      [""],
    );
    expect(first.status, first.output).toBe(0);
    const passphrase = readFileSync(join(first.configDir, "keyring.pass"), "utf8");

    // No terminal and no keyring flag: the record is the answer.
    const again = runInstaller("keyring-rerun", ["--docker", "--no-model", "--version", "9.9.0"]);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain(
      `Using the keyring passphrase file this install records: ${again.configDir}/keyring.pass`,
    );
    expect(again.output).not.toContain("already exists");
    expect(again.output).not.toContain("already set in");
    expect(readFileSync(join(again.configDir, "keyring.pass"), "utf8")).toBe(passphrase);
    expect(callStartingWith(again.calls, "keyring init")).toBe("keyring init --backend passphrase");
    expect(again.envFile().match(/OMNESIS_SECRET_STORE=/g)).toHaveLength(1);
  });
});

describe("install.sh --docker: the launcher an update renders", () => {
  /** The installer's own rendering, as the updater image runs it. */
  function printed(composeFile, service) {
    const proc = spawnSync("sh", [installer, "--print-docker-launcher", composeFile, service], {
      encoding: "utf8",
    });
    expect(proc.status, proc.stderr).toBe(0);
    return proc.stdout;
  }

  test("is byte for byte the launcher an install writes", () => {
    const run = runInstaller("launcher-render", QUIET);
    expect(run.status).toBe(0);
    expect(printed(join(run.configDir, "docker-compose.yml"), "gateway")).toBe(
      readFileSync(run.wrapper, "utf8"),
    );
  });

  test("and a collector-only host's", () => {
    const run = runInstaller("launcher-render-collector", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
      "--code",
      PAIRING_CODE,
      "--version",
      "9.9.0",
    ]);
    expect(run.status, run.output).toBe(0);
    expect(printed(join(run.configDir, "docker-compose.yml"), "collector")).toBe(
      readFileSync(run.wrapper, "utf8"),
    );
  });

  test("the updater is told where the launcher is", () => {
    const run = runInstaller("launcher-record", QUIET);
    expect(parseYaml(composeAt(run)).services.updater.environment).toContain(
      `OMNESIS_DOCKER_LAUNCHER=${run.wrapper}`,
    );
  });

  test("refuses what it could not render faithfully", () => {
    for (const args of [
      ["relative/docker-compose.yml", "gateway"],
      ["/srv/it's/docker-compose.yml", "gateway"],
      ["/srv/omnesis/docker-compose.yml", "updater"],
      ["/srv/omnesis/docker-compose.yml"],
    ]) {
      const proc = spawnSync("sh", [installer, "--print-docker-launcher", ...args], {
        encoding: "utf8",
      });
      expect(proc.status, args.join(" ")).not.toBe(0);
      expect(proc.stdout).toBe("");
    }
  });
});

describe("the wrapper's secure, on the host", () => {
  /**
   * A `docker` that plays the containers' side of `omnesis secure`: the
   * in-container command leaves a restart request (the lines in
   * SHIM_SECURE_REQUEST) beside the compose file and exits with
   * SHIM_SECURE_STATUS; `restart` exits with SHIM_RESTART_STATUS.
   * Every call is logged one per line. Its settings are not OMNESIS_*, which
   * the wrapper would carry into the container's command line.
   */
  const SECURE_SHIM = `#!/bin/sh
printf '%s\n' "$*" >> "$SHIM_LOG"
COMPOSE_DIR="$(dirname "$3")"
case " $* " in
  *" ps --status running --services "*)
    [ -z "\${SHIM_RUNNING:-}" ] || printf '%s\n' gateway collector
    exit 0 ;;
  *" restart "*) exit "\${SHIM_RESTART_STATUS:-0}" ;;
  *" omnesis secure --verify"*) echo "verified"; exit "\${SHIM_VERIFY_STATUS:-0}" ;;
  *" omnesis secure"*)
    case " $* " in
      *" --dry-run "*) ;;
      *) [ -z "\${SHIM_SECURE_REQUEST:-}" ] || printf '%b' "$SHIM_SECURE_REQUEST" > "$COMPOSE_DIR/secure-restart" ;;
    esac
    exit "\${SHIM_SECURE_STATUS:-0}" ;;
esac
exit 0
`;

  function installed(name, args = QUIET) {
    const run = runInstaller(name, args);
    expect(run.status, run.output).toBe(0);
    writeExecutable(fixturePath("fake-bin", "docker"), SECURE_SHIM);
    writeFileSync(dockerLog(run.home), "");
    return run;
  }

  function secure(run, args, extraEnv = {}) {
    const proc = spawnSync(run.wrapper, ["secure", ...args], {
      env: {
        PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
        HOME: run.home,
        SHIM_LOG: dockerLog(run.home),
        SHIM_RUNNING: "1",
        SHIM_SECURE_REQUEST: "gateway\ncollector\n",
        ...extraEnv,
      },
      input: "",
      encoding: "utf8",
    });
    return { ...proc, docker: readDockerCalls(run.home) };
  }

  test("runs secure in the container, restarts what it asks for from the host, then verifies", () => {
    const run = installed("secure-flow");
    const compose = join(run.configDir, "docker-compose.yml");

    const proc = secure(run, []);

    expect(proc.status, proc.stderr).toBe(0);
    const work = proc.docker.filter((call) => !call.includes(" ps --status running"));
    expect(work).toEqual([
      `compose -f ${compose} exec -T --env OMNESIS_DOCKER_HOST_RESTART=1 gateway omnesis secure`,
      `compose -f ${compose} restart gateway collector`,
      `compose -f ${compose} exec -T gateway omnesis secure --verify`,
    ]);
    expect(proc.stderr).toContain("Restarting gateway collector from this machine");
    expect(proc.stdout).toContain("verified");
    // The request is consumed, so a later run cannot replay it.
    expect(existsSync(join(run.configDir, "secure-restart"))).toBe(false);
  });

  test("a stopped stack is secured from a throwaway container, and verified the same way", () => {
    const run = installed("secure-stopped");
    const compose = join(run.configDir, "docker-compose.yml");
    const proc = secure(run, [], { SHIM_RUNNING: "" });
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.docker).toContain(
      `compose -f ${compose} --progress quiet run --rm --no-deps -T --env OMNESIS_DOCKER_HOST_RESTART=1 gateway omnesis secure`,
    );
    expect(proc.docker).toContain(`compose -f ${compose} restart gateway collector`);
    expect(proc.docker.at(-1)).toBe(
      `compose -f ${compose} --progress quiet run --rm --no-deps -T gateway omnesis secure --verify`,
    );
  });

  test("a failed or dry run restarts nothing and keeps its exit status", () => {
    const run = installed("secure-failed");
    // A request an earlier, interrupted run left is not acted on.
    writeFileSync(join(run.configDir, "secure-restart"), "gateway\n");
    const failed = secure(run, [], { SHIM_SECURE_STATUS: "3" });
    expect(failed.status).toBe(3);
    expect(failed.docker.some((call) => call.includes(" restart "))).toBe(false);
    expect(existsSync(join(run.configDir, "secure-restart"))).toBe(false);

    const dry = secure(run, ["--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.docker.some((call) => call.includes(" restart "))).toBe(false);
    // The plan it prints is the host-restart one.
    expect(dry.docker.some((call) => call.includes("OMNESIS_DOCKER_HOST_RESTART=1"))).toBe(true);
  });

  test("output meant for a program passes straight through", () => {
    const run = installed("secure-json");
    const proc = secure(run, ["--json"]);
    expect(proc.status).toBe(0);
    expect(proc.docker.some((call) => call.includes("OMNESIS_DOCKER_HOST_RESTART"))).toBe(false);
    expect(proc.docker.some((call) => call.includes(" restart "))).toBe(false);
  });

  test("only service names in the request become arguments", () => {
    const run = installed("secure-hostile");
    const pwned = join(run.home, "pwned");
    const proc = secure(run, [], {
      SHIM_SECURE_REQUEST: `gateway\ncollector; touch ${pwned}\n--force-recreate\n`,
    });
    expect(proc.status).toBe(0);
    expect(proc.docker).toContain(
      `compose -f ${join(run.configDir, "docker-compose.yml")} restart gateway`,
    );
    expect(existsSync(pwned)).toBe(false);
  });

  test("a failed restart names the host command and the check", () => {
    const run = installed("secure-restart-fails");
    const compose = join(run.configDir, "docker-compose.yml");
    const proc = secure(run, [], { SHIM_RESTART_STATUS: "1" });
    expect(proc.status).toBe(1);
    expect(proc.stderr).toContain(`docker compose -f ${compose} restart gateway collector`);
    expect(proc.stderr).toContain("omnesis secure --verify");
    expect(proc.docker.some((call) => call.includes("--verify"))).toBe(false);
  });

  test("a failed verification is the command's exit status", () => {
    const run = installed("secure-unverified");
    expect(secure(run, [], { SHIM_VERIFY_STATUS: "1" }).status).toBe(1);
  });

  test("a host that only collects restarts its collector container", () => {
    const run = installed("secure-collector", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
      "--code",
      PAIRING_CODE,
      "--version",
      "9.9.0",
    ]);
    const compose = join(run.configDir, "docker-compose.yml");
    const proc = secure(run, [], { SHIM_SECURE_REQUEST: "collector\n" });
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.docker).toContain(`compose -f ${compose} restart collector`);
    expect(proc.docker.at(-1)).toBe(
      `compose -f ${compose} exec -T collector omnesis secure --verify`,
    );
  });
});

describe("the wrapper's uninstall, on the host", () => {
  /** Run the installed wrapper with the fake docker, as the operator would. */
  function runWrapper(run, args, extraEnv = {}) {
    return spawnSync(run.wrapper, args, {
      env: {
        PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
        HOME: run.home,
        OMNESIS_TEST_DOCKER: dockerLog(run.home),
        ...extraEnv,
      },
      input: "",
      encoding: "utf8",
    });
  }

  function profileWithPathLine(run) {
    const profile = join(run.home, ".zshrc");
    writeFileSync(
      profile,
      `export EDITOR=vim\n\n# Added by the Omnesis installer\nexport PATH="${run.home}/.local/bin:$PATH"\n`,
    );
    return profile;
  }

  test("takes the containers and images down and removes the launcher, keeping the data", () => {
    const run = runInstaller("uninstall-keep", QUIET);
    expect(run.status).toBe(0);
    const profile = profileWithPathLine(run);
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const composeFile = join(run.configDir, "docker-compose.yml");

    const proc = runWrapper(run, ["uninstall", "--yes"]);

    expect(proc.status, proc.stderr).toBe(0);
    expect(readDockerCalls(run.home)).toContain(
      `docker compose -f ${composeFile} --profile update down --rmi all --remove-orphans`,
    );
    expect(existsSync(composeFile)).toBe(false);
    expect(existsSync(join(run.configDir, "install-method"))).toBe(false);
    expect(existsSync(run.wrapper)).toBe(false);
    expect(readFileSync(join(run.configDir, "omnesis.db"), "utf8")).toBe("fictional corpus");
    expect(readFileSync(profile, "utf8")).toBe("export EDITOR=vim\n");
    expect(proc.stdout).toContain("Your data stays in");
  });

  test("--purge deletes the config directory too", () => {
    const run = runInstaller("uninstall-purge", QUIET);
    const proc = runWrapper(run, ["uninstall", "--yes", "--purge"]);
    expect(proc.status, proc.stderr).toBe(0);
    expect(existsSync(run.configDir)).toBe(false);
    expect(existsSync(run.wrapper)).toBe(false);
  });

  test("--dry-run and a refused confirmation change nothing", () => {
    const run = runInstaller("uninstall-dry", QUIET);
    const before = readDockerCalls(run.home).length;
    const dry = runWrapper(run, ["uninstall", "--dry-run", "--purge"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("Dry run: nothing was changed.");
    const unconfirmed = runWrapper(run, ["uninstall"]);
    expect(unconfirmed.status).toBe(2);
    expect(unconfirmed.stderr).toContain("--yes");
    expect(readDockerCalls(run.home)).toHaveLength(before);
    expect(existsSync(run.wrapper)).toBe(true);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(true);
  });

  test("refuses to remove one part of the stack", () => {
    const run = runInstaller("uninstall-part", QUIET);
    const proc = runWrapper(run, ["uninstall", "collector", "--yes"]);
    expect(proc.status).toBe(2);
    expect(proc.stderr).toContain("removed as a whole");
    expect(existsSync(run.wrapper)).toBe(true);
  });

  test("a failed compose down removes nothing else", () => {
    const run = runInstaller("uninstall-fail", QUIET);
    writeExecutable(
      fixturePath("fake-bin", "docker"),
      "#!/bin/sh\necho 'daemon unreachable' >&2\nexit 1\n",
    );
    const proc = runWrapper(run, ["uninstall", "--yes"]);
    expect(proc.status).toBe(1);
    expect(existsSync(run.wrapper)).toBe(true);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(true);
  });

  test("the PATH line stays when other programs share ~/.local/bin", () => {
    const run = runInstaller("uninstall-shared-bin", QUIET);
    const profile = profileWithPathLine(run);
    writeExecutable(join(run.home, ".local", "bin", "uv"), "#!/bin/sh\n");
    const proc = runWrapper(run, ["uninstall", "--yes"]);
    expect(proc.status).toBe(0);
    expect(readFileSync(profile, "utf8")).toContain("# Added by the Omnesis installer");
    // Said, as a native uninstall says it, rather than left for the operator to find.
    expect(proc.stdout).toContain(
      `The installer's PATH line for ${run.home}/.local/bin stays in ${profile}: other programs live there.`,
    );
  });

  test("the plan names the PATH line it removes", () => {
    const run = runInstaller("uninstall-plan-path", QUIET);
    const profile = profileWithPathLine(run);
    const dry = runWrapper(run, ["uninstall", "--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain(`Remove the installer's PATH line from ${profile}`);
    expect(readFileSync(profile, "utf8")).toContain("# Added by the Omnesis installer");
  });

  test("a profile that had no newline at its end gets none back", () => {
    const run = runInstaller("uninstall-bare-profile", QUIET);
    const profile = join(run.home, ".bash_profile");
    // What the installer's append leaves in a profile whose last line had no newline.
    writeFileSync(
      profile,
      `export EDITOR=vim\n# Added by the Omnesis installer\nexport PATH="${run.home}/.local/bin:$PATH"\n`,
    );
    expect(runWrapper(run, ["uninstall", "--yes"]).status).toBe(0);
    expect(readFileSync(profile, "utf8")).toBe("export EDITOR=vim");
  });

  test("a reinstall after an uninstall that kept the data says whose data it is", () => {
    const run = runInstaller("reinstall-kept", QUIET);
    expect(runWrapper(run, ["uninstall", "--yes"]).status).toBe(0);
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const again = runInstaller("reinstall-kept", QUIET);
    expect(again.status, again.output).toBe(0);
    expect(again.output).toContain(
      `Using the data an earlier Docker install left in ${run.configDir}.`,
    );
    expect(again.output).not.toContain("native gateway's corpus");
  });

  test("uninstalls after the compose file is already gone", () => {
    const run = runInstaller("uninstall-orphan", QUIET);
    rmSync(join(run.configDir, "docker-compose.yml"));
    const proc = runWrapper(run, ["uninstall", "--yes"]);
    expect(proc.status, proc.stderr).toBe(0);
    expect(existsSync(run.wrapper)).toBe(false);
  });
});

/**
 * A Docker host as it usually is: no Node of its own. The fake `node` fails,
 * as a missing one would, and the fake `docker run` reaches the real one to
 * stand in for the Node inside the image.
 */
function hideHostNode() {
  writeExecutable(fixturePath("fake-bin", "node"), "#!/bin/sh\nexit 127\n");
  return { OMNESIS_TEST_REAL_NODE: process.execPath };
}

describe("install.sh --docker: a compose plugin too old for the project", () => {
  test("an older Compose is refused before anything is written", () => {
    const run = runInstaller("compose-old", QUIET, { OMNESIS_TEST_COMPOSE_VERSION: "v2.23.3" });
    expect(run.status).toBe(1);
    expect(run.output).toContain("Compose v2.24.0 or later");
    expect(run.output).toContain("this host has v2.23.3");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });

  test.each(["2.24.0", "v2.29.7", "2.40.3-desktop.1", "dev-build"])(
    "Compose %s is accepted",
    (version) => {
      const run = runInstaller(`compose-${version.replaceAll(/[^a-z0-9]+/g, "-")}`, QUIET, {
        OMNESIS_TEST_COMPOSE_VERSION: version,
      });
      expect(run.status, run.output).toBe(0);
    },
  );
});

/**
 * A PATH on which no `docker` resolves, real or fake: every other command the
 * installer runs, linked into one directory from wherever this host keeps it.
 */
function pathWithoutDocker(
  dirs = [
    fixturePath("fake-bin"),
    dirname(process.execPath),
    ...(process.env.PATH ?? "").split(delimiter),
  ],
) {
  const tools = fixturePath("tools-without-docker");
  mkdirSync(tools, { recursive: true });
  for (const dir of dirs) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const source = resolve(dir, name);
      // A shell skips dangling PATH entries and can find a later working command.
      if (name === "docker" || existsSync(join(tools, name)) || !existsSync(source)) continue;
      symlinkSync(source, join(tools, name));
    }
  }
  return tools;
}

describe("install.sh --docker: a docker CLI off this terminal's PATH", () => {
  test("the isolated PATH skips dangling tools and preserves the first working command", () => {
    const first = fixturePath("path-first");
    const later = fixturePath("path-later");
    mkdirSync(first);
    mkdirSync(later);
    symlinkSync(join(first, "missing"), join(first, "unavailable"));
    symlinkSync(join(first, "missing"), join(first, "available"));
    writeExecutable(join(later, "available"), "#!/bin/sh\necho available\n");
    writeExecutable(join(first, "preferred"), "#!/bin/sh\necho first\n");
    writeExecutable(join(later, "preferred"), "#!/bin/sh\necho later\n");
    writeExecutable(join(later, "docker"), DOCKER_SHIM);
    const bare = pathWithoutDocker([first, first, later]);
    expect(readdirSync(bare).sort()).toEqual(["available", "preferred"]);
    const proc = spawnSync("/bin/sh", ["-c", "available; preferred"], {
      env: { PATH: bare },
      encoding: "utf8",
    });
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.stdout).toBe("available\nfirst\n");
  });

  test("a CLI in ~/.docker/bin is used, and only docker typed by hand needs PATH", () => {
    const home = prepareHome("docker-off-path");
    const dockerDir = join(home, ".docker", "bin");
    mkdirSync(dockerDir, { recursive: true });
    copyFileSync(fixturePath("fake-bin", "docker"), join(dockerDir, "docker"));
    const tools = pathWithoutDocker();
    const run = runInstaller("docker-off-path", QUIET, { PATH: tools });
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(`CLI at ${join(dockerDir, "docker")}, which this shell`);
    // The omnesis command finds it on its own, so it is not told to wait for a new terminal.
    expect(run.output).toContain("The omnesis command finds it there");
    expect(run.output).not.toContain("before running omnesis commands");
    expect(run.docker.some((call) => call.includes("--profile update pull"))).toBe(true);
  });

  test("with no CLI there either, Docker is reported missing before anything is written", () => {
    const run = runInstaller("docker-missing", QUIET, { PATH: pathWithoutDocker() });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("--docker needs Docker, which is not installed");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(run.docker).toEqual([]);
  });
});

describe("install.sh --docker: without a terminal", () => {
  test("every question with a default takes it, as Enter would, and says so", () => {
    const run = runInstaller("unattended-defaults", ["--docker", "--version", "9.9.0"]);
    expect(run.status, run.output).toBe(0);
    // The model: the catalog's default, with the flags that choose otherwise.
    expect(run.output).toMatch(/Embedding model: \S+, the default \(no terminal to ask/u);
    expect(run.output).toContain("--embedder <id> names another, --no-model installs none");
    // Encryption at rest, the answer the question recommends, from a generated file.
    expect(run.output).toContain(
      "Encrypting at rest with a generated passphrase file (no terminal to ask",
    );
    expect(run.output).toContain("--no-keyring installs without");
    expect(existsSync(join(run.configDir, "keyring.pass"))).toBe(true);
    expect(readFileSync(join(run.configDir, ".env"), "utf8")).toContain(
      "OMNESIS_SECRET_STORE=passphrase",
    );
    expect(run.output).not.toContain("No terminal to ask what this install needs to know");
    // The recovery code is said in words, as on a terminal, not as the CLI's JSON.
    expect(run.output).toContain("Omnesis recovery code");
    expect(run.output).toContain("    RCVR-FIXT-CODE-0001");
    expect(run.output).toContain("it is shown only once");
    expect(run.output).not.toContain('"recoveryCode"');
  });

  test("a collector-only host is also asked for its pairing code up front", () => {
    const run = runInstaller("unattended-collector", [
      "--docker",
      "--collector",
      "--gateway-url",
      GATEWAY_URL,
      "--version",
      "9.9.0",
    ]);
    expect(run.status).toBe(1);
    // The pairing code is the one answer with no default.
    expect(run.output).toContain("No terminal to ask for this collector's pairing code");
    expect(run.output).toContain("--code <code>");
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });

  test("the flags answer every question, with no Node on the host", () => {
    const home = prepareHome("unattended-answered");
    const configDir = join(home, ".config", "omnesis");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const passphrase = join(configDir, "keyring.pass");
    writeFileSync(passphrase, "fictional-passphrase-for-a-test\n", { mode: 0o600 });
    const run = runInstaller(
      "unattended-answered",
      [
        "--docker",
        "--embedder",
        "wide-embed",
        "--keyring-passphrase-file",
        passphrase,
        "--version",
        "9.9.0",
      ],
      hideHostNode(),
    );
    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "keyring init")).toBe("keyring init --backend passphrase");
    expect(callStartingWith(run.calls, "model install")).toBe("model install wide-embed");
  });

  test("a re-run keeps the catalog model this machine already downloaded", () => {
    expect(runInstaller("unattended-kept-model", QUIET).status).toBe(0);
    const models = join(prepareHome("unattended-kept-model"), ".config", "omnesis", "models");
    mkdirSync(models, { recursive: true });
    writeFileSync(
      join(models, "manifest.json"),
      JSON.stringify(
        { version: 1, models: [{ id: "wide-embed", filename: "wide.gguf" }] },
        null,
        2,
      ),
    );
    const run = runInstaller("unattended-kept-model", [
      "--docker",
      "--no-keyring",
      "--version",
      "9.9.0",
    ]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Embedding model: wide-embed, already installed here");
    expect(run.output).not.toContain("Model download failed");
    expect(run.calls.some((call) => call.startsWith("model install"))).toBe(false);
  });

  test("an --embedder already downloaded is not fetched again", () => {
    expect(runInstaller("unattended-named-model", QUIET).status).toBe(0);
    const models = join(prepareHome("unattended-named-model"), ".config", "omnesis", "models");
    mkdirSync(models, { recursive: true });
    writeFileSync(
      join(models, "manifest.json"),
      JSON.stringify(
        { version: 1, models: [{ id: "wide-embed", filename: "wide.gguf" }] },
        null,
        2,
      ),
    );
    const run = runInstaller("unattended-named-model", [
      "--docker",
      "--no-keyring",
      "--embedder",
      "wide-embed",
      "--version",
      "9.9.0",
    ]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Embedding model wide-embed is already installed.");
    expect(run.calls.some((call) => call.startsWith("model install"))).toBe(false);
  });

  test("a re-run whose model is served from elsewhere has nothing to ask", () => {
    expect(runInstaller("unattended-rerun", QUIET).status).toBe(0);
    const run = runInstaller(
      "unattended-rerun",
      ["--docker", "--no-keyring", "--version", "9.9.0"],
      {
        OMNESIS_TEST_ASSIGNED_EMBEDDER: "local-http/embed-large",
      },
    );
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("local-http/embed-large is already assigned");
    expect(run.calls.some((call) => call.startsWith("model install"))).toBe(false);
  });
});

describe("install.sh --docker: a daemon it cannot use", () => {
  // An account outside the docker group reaches a running daemon and is
  // refused on the socket: the fix is the group, not starting Docker.
  test("a socket that refuses this account names the docker group", () => {
    const run = runInstaller("daemon-denied", QUIET, {
      OMNESIS_TEST_DOCKER_INFO_ERROR:
        "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: " +
        'Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/info": dial unix /var/run/docker.sock: connect: permission denied',
    });
    expect(run.status).toBe(1);
    expect(run.output).toContain("may not use the Docker daemon");
    expect(run.output).toContain("sudo usermod -aG docker");
    expect(run.output).toContain("newgrp docker");
    expect(run.output).not.toMatch(/start docker and re-run/i);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });

  test("a daemon that is not running is told to start", () => {
    const run = runInstaller("daemon-down", QUIET, {
      OMNESIS_TEST_DOCKER_INFO_ERROR:
        "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    });
    expect(run.status).toBe(1);
    expect(run.output).toMatch(/docker daemon is not reachable\. start docker and re-run\./i);
    expect(run.output).not.toContain("docker group");
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
  });
});

// Root writes everywhere, so these only mean something run as a login account.
describe.skipIf(process.getuid?.() === 0)("install.sh --docker: a home it cannot write", () => {
  test("a config directory it cannot create is named before anything is written", () => {
    const home = prepareHome("unwritable-config");
    mkdirSync(join(home, ".config"), { mode: 0o555 });
    const run = runInstaller("unwritable-config", QUIET);
    chmodSync(join(home, ".config"), 0o755);
    expect(run.status).toBe(1);
    expect(run.output).toContain(
      `This install writes to ${run.configDir}, but ${run.configDir} does not exist, and ${join(home, ".config")}, where it would be created, is not writable by`,
    );
    expect(run.output).toContain("sudo chown -R");
    expect(run.output).toContain("Nothing was changed.");
    expect(run.output).not.toMatch(/^mkdir: /m);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
    expect(existsSync(run.wrapper)).toBe(false);
  });

  test("a directory for the omnesis command it cannot create stops it before the compose file", () => {
    const home = prepareHome("unwritable-bin");
    mkdirSync(join(home, ".local"), { mode: 0o555 });
    const run = runInstaller("unwritable-bin", QUIET);
    chmodSync(join(home, ".local"), 0o755);
    expect(run.status).toBe(1);
    expect(run.output).toContain(`This install writes to ${join(home, ".local", "bin")}`);
    expect(existsSync(join(run.configDir, "docker-compose.yml"))).toBe(false);
    expect(run.docker.some((call) => call.includes(" pull"))).toBe(false);
  });
});

describe("install.sh --docker: what the compose file names", () => {
  function plantHostname() {
    writeExecutable(
      fixturePath("fake-bin", "hostname"),
      '#!/bin/sh\nif [ "${1:-}" = -s ]; then echo Studio_Northstar; else echo Studio_Northstar.example.com; fi\n',
    );
  }

  test("the collector container answers to this host's name, so its device keeps one", () => {
    plantHostname();
    const run = runInstaller("collector-hostname", QUIET);
    expect(run.status).toBe(0);
    const compose = parseYaml(composeAt(run));
    expect(compose.services.collector.hostname).toBe("studio-northstar");
    // The collector dials the gateway by the name its certificate covers.
    expect(compose.services.gateway.hostname).toBe("gateway");
  });

  test("host networking shares the host's own name, so none is set", () => {
    plantHostname();
    const run = runInstaller("collector-hostname-host", [...QUIET, "--docker-network", "host"]);
    expect(run.status).toBe(0);
    expect(parseYaml(composeAt(run)).services.collector.hostname).toBeUndefined();
  });

  // Its own name is `gateway`, the name its certificate carries; the
  // collector inside it registers under this host's, as a separate collector
  // container does.
  test("the combined container's collector is told this host's name", () => {
    plantHostname();
    const run = runInstaller("combined-hostname", [...QUIET, "--combined"]);
    expect(run.status).toBe(0);
    const { gateway } = parseYaml(composeAt(run)).services;
    expect(gateway.hostname).toBe("gateway");
    expect(gateway.environment).toContain("OMNESIS_COLLECTOR_HOSTNAME=studio-northstar");
  });

  test("the gateway container names the collector container's host, for the CLI in it", () => {
    plantHostname();
    const run = runInstaller("split-hostname", QUIET);
    expect(run.status).toBe(0);
    const { gateway, collector } = parseYaml(composeAt(run)).services;
    expect(collector.hostname).toBe("studio-northstar");
    expect(gateway.environment).toContain("OMNESIS_COLLECTOR_HOSTNAME=studio-northstar");
  });

  test("a gateway without a collector beside it names none", () => {
    plantHostname();
    const run = runInstaller("gateway-only-hostname", [...QUIET, "--gateway-only"]);
    expect(run.status).toBe(0);
    expect(
      parseYaml(composeAt(run)).services.gateway.environment.some((line) =>
        line.startsWith("OMNESIS_COLLECTOR_HOSTNAME="),
      ),
    ).toBe(false);
  });

  test("the combined container starts under its own tini, with no init in front of it", () => {
    const run = runInstaller("combined-init", [...QUIET, "--combined"]);
    expect(run.status).toBe(0);
    expect(parseYaml(composeAt(run)).services.gateway.init).toBeUndefined();
  });
});

describe("install.sh --docker --collector: the closing banner", () => {
  test("sends source and status commands to the gateway host, and names the real gateway", () => {
    const run = runInstaller("collector-banner", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
      "--trust-fingerprint",
      `sha256:${GATEWAY_FP}`,
      "--code",
      PAIRING_CODE,
      "--version",
      "9.9.0",
    ]);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Collector container is running.");
    // The name the gateway gave the device when the code was redeemed.
    expect(run.output).toContain("Device:   studio-northstar\n");
    expect(run.output).toContain(`on the gateway host, or in the portal at ${GATEWAY_URL}/portal/`);
    expect(run.output).toContain("omnesis sources add --device 'studio-northstar'");
    expect(run.output).not.toContain("    omnesis status");
    expect(run.output).not.toContain("omnesis sources add gmail");
    // A collector on a Mac joins the same gateway, not this host, which runs none.
    expect(run.output).toContain(`--gateway-url ${GATEWAY_URL}`);
    expect(run.output).toContain(`--trust-fingerprint sha256:${GATEWAY_FP}`);
    expect(run.output).not.toContain("<this-host>");
    expect(run.output).not.toContain("pair it with this gateway");
  });
});

describe.skipIf(!HAS_PTY)("install.sh --docker: questions on a host with no Node", () => {
  test("the model question is a numbered choice read with the image's Node", () => {
    const run = runInstallerOnTty(
      "model-question-no-node",
      ["--docker", "--no-keyring", "--version", "9.9.0"],
      ["2"],
      hideHostNode(),
    );
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Which embedding model should power semantic search?");
    expect(run.output).not.toContain("Could not read the model catalog");
    expect(callStartingWith(run.calls, "model install")).toBe("model install wide-embed");
    expect(
      run.docker.some((call) =>
        call.startsWith("docker run --rm -i --pull never --network none --entrypoint node"),
      ),
    ).toBe(true);
  });

  test("the generated passphrase is written without a broken pipe", () => {
    const run = runInstallerOnTty(
      "keyring-question-no-node",
      ["--docker", "--no-model", "--version", "9.9.0"],
      ["2"],
      hideHostNode(),
    );
    expect(run.status, run.output).toBe(0);
    expect(run.output).not.toContain("Broken pipe");
    expect(readFileSync(join(run.configDir, "keyring.pass"), "utf8")).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe("the wrapper's uninstall on a host that only collects", () => {
  function runWrapper(run, args) {
    return spawnSync(run.wrapper, args, {
      env: {
        PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
        HOME: run.home,
        OMNESIS_TEST_DOCKER: dockerLog(run.home),
      },
      input: "",
      encoding: "utf8",
    });
  }
  const COLLECTOR = [
    "--docker",
    "--collector",
    "--no-keyring",
    "--gateway-url",
    GATEWAY_URL,
    "--code",
    PAIRING_CODE,
    "--version",
    "9.9.0",
  ];
  const REMINDER = "omnesis devices revoke <device> --forget";

  test("leaves the same reminder a native collector's does, in the plan and after", () => {
    const run = runInstaller("uninstall-collector", COLLECTOR);
    expect(run.status, run.output).toBe(0);
    const dry = runWrapper(run, ["uninstall", "--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("Afterwards");
    expect(dry.stdout).toContain(REMINDER);
    const done = runWrapper(run, ["uninstall", "--yes"]);
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout).toContain(REMINDER);
  });

  test("a gateway host has no gateway elsewhere to clean up", () => {
    const run = runInstaller("uninstall-gateway-no-reminder", QUIET);
    const done = runWrapper(run, ["uninstall", "--yes"]);
    expect(done.status).toBe(0);
    expect(done.stdout).not.toContain(REMINDER);
  });
});

describe("install.sh --docker: a Tailscale certificate issued on this host", () => {
  const TS_NAME = "studio.tail-example.ts.net";
  let mints = 0;

  /**
   * A `tailscale` on this host, connected, whose `cert` writes a real pair —
   * a fresh one per call unless `same` — so the installer's key, expiry and
   * name checks run against something real. `certs` is what CertDomains says:
   * on, off (HTTPS certificates switched off for the tailnet) or absent.
   * Every `cert` call is recorded, with its arguments.
   */
  function installHostTailscale({ certs = "on", fail = "", failOnce = "", path } = {}) {
    mints += 1;
    const tag = `host-ts-${mints}`;
    const minted = mintCert(tag, `DNS:${TS_NAME}`);
    const certSource = fixturePath(`${tag}-source.crt`);
    writeFileSync(certSource, minted.pem);
    const keySource = fixturePath(`${tag}.key`);
    const certDomains =
      certs === "on"
        ? `,"CertDomains":["${TS_NAME}"]`
        : certs === "off"
          ? ',"CertDomains":null'
          : "";
    const target = path ?? fixturePath("fake-bin", "tailscale");
    mkdirSync(dirname(target), { recursive: true });
    writeExecutable(
      target,
      `#!/bin/sh
case "$1" in
  status)
    printf '{\\n  "BackendState": "Running",\\n  "Self": {\\n    "HostName": "studio",\\n    "DNSName": "${TS_NAME}."\\n  }${certDomains},\\n  "Peer": {"p1": {"DNSName": "peer.tail-example.ts.net."}}\\n}\\n'
    exit 0 ;;
  cert)
    printf 'tailscale %s bundled=%s\\n' "$*" "\${TAILSCALE_BE_CLI:-0}" >> "$OMNESIS_TEST_CALLS"
    ${fail ? `echo ${JSON.stringify(fail)} >&2; exit 1 ;;` : `${failOnce ? `if [ ! -e "${certSource}.failed" ]; then : > "${certSource}.failed"; echo ${JSON.stringify(failOnce)} >&2; exit 1; fi; ` : ""}cp "${certSource}" "$3"; cp "${keySource}" "$5"; exit 0 ;;`}
esac
exit 1
`,
    );
    return minted;
  }

  /** A `systemctl` with a user manager, recording what it is asked. */
  function installUserSystemd() {
    writeExecutable(
      fixturePath("fake-bin", "systemctl"),
      `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> "$OMNESIS_TEST_CALLS"
exit 0
`,
    );
    writeExecutable(fixturePath("fake-bin", "loginctl"), "#!/bin/sh\nexit 0\n");
  }

  /** This host as `uname` reports it, so the scheduler chosen never depends on the runner. */
  function installUname(os) {
    const machine = os === "Darwin" ? "arm64" : "x86_64";
    writeExecutable(
      fixturePath("fake-bin", "uname"),
      `#!/bin/sh\ncase "$1" in -m) echo ${machine} ;; *) echo ${os} ;; esac\n`,
    );
  }

  const services = (run) => parseYaml(composeAt(run)).services;
  const tierCert = (run) => join(run.configDir, "tls", "tailscale.crt");
  const tierKey = (run) => join(run.configDir, "tls", "tailscale.key");
  const renewScript = (run) => join(run.home, ".local", "share", "omnesis", "omnesis-tls-renew.sh");
  const userUnits = (run) => join(run.home, ".config", "systemd", "user");
  const tailscaleCerts = (run) => run.calls.filter((call) => call.startsWith("tailscale cert"));

  function runWrapper(run, args) {
    return spawnSync(run.wrapper, args, {
      env: {
        PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
        HOME: run.home,
        OMNESIS_TEST_DOCKER: dockerLog(run.home),
        OMNESIS_TEST_CALLS: join(run.home, "cli-calls.log"),
      },
      input: "",
      encoding: "utf8",
    });
  }

  beforeEach(() => {
    installUname("Linux");
    installUserSystemd();
  });

  test("unattended, it is issued on the host and wired like a supplied pair", () => {
    const minted = installHostTailscale();
    const run = runInstaller("ts-issued", [...QUIET, "--combined"]);
    expect(run.status, run.output).toBe(0);
    // Minted on this host, into the directory the containers mount.
    expect(tailscaleCerts(run)).toHaveLength(1);
    expect(tailscaleCerts(run)[0]).toMatch(
      new RegExp(
        `^tailscale cert --cert-file \\S+/tailscale\\.crt --key-file \\S+/tailscale\\.key ${TS_NAME.replaceAll(".", "\\.")} bundled=0$`,
        "u",
      ),
    );
    expect(readFileSync(tierCert(run), "utf8")).toBe(minted.pem);
    // Owner-only, as the doctor's permission check expects.
    expect(statSync(tierCert(run)).mode & 0o777).toBe(0o600);
    expect(statSync(tierKey(run)).mode & 0o777).toBe(0o600);
    expect(statSync(join(run.configDir, "tls")).mode & 0o777).toBe(0o700);
    // Staged outside the config directory, then moved in.
    expect(tailscaleCerts(run)[0]).not.toContain(`${run.configDir}/tls/`);
    const env = run.envFile();
    expect(env).toContain(`OMNESIS_TLS_CERT=${tierCert(run)}\n`);
    expect(env).toContain(`OMNESIS_TLS_KEY=${tierKey(run)}\n`);
    expect(env).toContain(`OMNESIS_GATEWAY_URL=https://${TS_NAME}:7600\n`);
    expect(env).toContain(`OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN=https://${TS_NAME}:7600\n`);
    expect(env).not.toContain("OMNESIS_TLS_CA=");
    const { gateway, updater } = services(run);
    expect(gateway.networks.default.aliases).toEqual([TS_NAME]);
    expect(gateway.environment).toContain(`OMNESIS_GATEWAY_URL=https://${TS_NAME}:7600`);
    expect(updater.environment).toContain(`OMNESIS_GATEWAY_URL=https://${TS_NAME}:7600`);
    // The banner and the join line name the Tailscale address; no warning.
    expect(run.output).toContain(`https://${TS_NAME}:7600/portal/`);
    expect(run.output).toContain(`--gateway-url https://${TS_NAME}:7600\n`);
    expect(run.output).toContain(`sha256:${minted.fingerprint}`);
    expect(run.output).not.toContain("WARNING: no trusted HTTPS certificate");
    expect(run.output).not.toContain("this gateway has no Tailscale certificate");
    expect(run.output).toContain("Connect your browser (optional):");
    expect(run.output).toContain("Issued by Tailscale on this host and renewed here daily");

    // The renewal job: a user timer running a script outside the config directory.
    const script = readFileSync(renewScript(run), "utf8");
    expect(script).toContain(`CONFIG_DIR='${run.configDir}'`);
    expect(script).toContain(`TS_NAME='${TS_NAME}'`);
    expect(readFileSync(join(userUnits(run), "omnesis-tls-renew.service"), "utf8")).toContain(
      `ExecStart=/bin/sh "${renewScript(run)}"`,
    );
    expect(readFileSync(join(userUnits(run), "omnesis-tls-renew.timer"), "utf8")).toContain(
      "OnCalendar=daily",
    );
    expect(run.calls).toContain("systemctl --user enable --now omnesis-tls-renew.timer");
  });

  // script(1) supplies the terminal on Linux only (see HAS_PTY).
  test.skipIf(!HAS_PTY)(
    "on a terminal it asks first, Yes by default, and logs the portal in with a one-time code",
    () => {
      installHostTailscale();
      const run = runInstallerOnTty("ts-ask-yes", QUIET, [""]);
      expect(run.status, run.output).toBe(0);
      expect(run.output).toContain(
        `Tailscale detected — set up a trusted HTTPS certificate for ${TS_NAME}? [Y/n]`,
      );
      expect(tailscaleCerts(run)).toHaveLength(1);
      expect(run.envFile()).toContain(`OMNESIS_TLS_CERT=${tierCert(run)}\n`);
      // The login link: a code minted for this terminal alone, by the Tailscale name.
      expect(run.calls).toContain("devices pair --kind portal");
      expect(run.output).toContain(`Portal:  https://${TS_NAME}:7600/portal/?token=3F9A0C21BE`);
      expect(run.output).toContain("signs you in once, within 10 minutes");
    },
  );

  // script(1) supplies the terminal on Linux only (see HAS_PTY).
  test.skipIf(!HAS_PTY)(
    "declined, nothing is issued and the banner warns, naming the re-run that fixes it",
    () => {
      installHostTailscale();
      const run = runInstallerOnTty("ts-ask-no", [...QUIET, "--gateway-only"], ["n"]);
      expect(run.status, run.output).toBe(0);
      expect(tailscaleCerts(run)).toEqual([]);
      expect(run.envFile()).not.toContain("OMNESIS_TLS_CERT=");
      expect(existsSync(renewScript(run))).toBe(false);
      expect(run.output).toContain("WARNING: no trusted HTTPS certificate");
      expect(run.output).toContain("You declined the Tailscale certificate");
      expect(run.output).toContain(
        "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --docker --gateway-only",
      );
      // The self-signed portal still gets its link, by localhost.
      expect(run.output).toContain("Portal:  https://localhost:7600/portal/?token=3F9A0C21BE");
    },
  );

  // script(1) supplies the terminal on Linux only (see HAS_PTY).
  test.skipIf(!HAS_PTY)(
    "HTTPS certificates switched off for the tailnet: said plainly, nothing attempted",
    () => {
      installHostTailscale({ certs: "off" });
      const run = runInstallerOnTty("ts-certs-off", QUIET, []);
      expect(run.status, run.output).toBe(0);
      expect(run.output).not.toContain("[Y/n]");
      expect(tailscaleCerts(run)).toEqual([]);
      expect(run.output).toContain("HTTPS certificates are switched off for this tailnet");
      expect(run.output).toContain("HTTPS certificates are off for your tailnet");
      expect(run.output).toContain("https://login.tailscale.com/admin/dns");
      expect(run.envFile()).not.toContain("OMNESIS_TLS_CERT=");
    },
  );

  test("a refused certificate falls back to the self-signed one with tailscaled's reason", () => {
    installHostTailscale({
      fail: "500 internal server error: HTTPS is not enabled on your tailnet",
    });
    const run = runInstaller("ts-cert-fails", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(
      "tailscale cert failed: 500 internal server error: HTTPS is not enabled on your tailnet",
    );
    expect(run.output).toContain("Tailscale could not issue a certificate");
    expect(run.output).toContain(
      "Then run: curl -fsSL https://omnesis.dev/install.sh | sh -s -- --docker",
    );
    expect(run.envFile()).not.toContain("OMNESIS_TLS_CERT=");
    expect(existsSync(renewScript(run))).toBe(false);
    expect(readdirSync(join(run.configDir, "tls"))).toEqual([]);
  });

  test("--no-tls never asks tailscale for one", () => {
    installHostTailscale();
    const run = runInstaller("ts-no-tls", [...QUIET, "--no-tls"]);
    expect(run.status, run.output).toBe(0);
    expect(tailscaleCerts(run)).toEqual([]);
    expect(run.output).toContain("--no-tls skipped the Tailscale certificate");
    expect(run.envFile()).not.toContain("OMNESIS_TLS_CERT=");

    const both = runInstaller("ts-no-tls-cert", [
      ...QUIET,
      "--no-tls",
      "--tls-cert",
      "/x.crt",
      "--tls-key",
      "/x.key",
    ]);
    expect(both.status).not.toBe(0);
    expect(both.output).toContain("pass one or the other");
  });

  test("re-runs keep the certificate and its job, without asking again; an outage keeps it too", () => {
    installHostTailscale();
    const first = runInstaller("ts-rerun", QUIET);
    expect(first.status, first.output).toBe(0);

    const minted = installHostTailscale();
    // On a terminal where one is available, so "without asking again" is tested.
    const again = HAS_PTY
      ? runInstallerOnTty("ts-rerun", QUIET, [])
      : runInstaller("ts-rerun", QUIET);
    expect(again.status, again.output).toBe(0);
    expect(again.output).not.toContain("[Y/n]");
    expect(tailscaleCerts(again)).toHaveLength(1);
    expect(readFileSync(tierCert(again), "utf8")).toBe(minted.pem);
    expect(again.envFile()).toContain(`OMNESIS_TLS_CERT=${tierCert(again)}\n`);
    expect(existsSync(renewScript(again))).toBe(true);

    // tailscaled down for this run: the recorded certificate is still served.
    writeExecutable(fixturePath("fake-bin", "tailscale"), "#!/bin/sh\nexit 1\n");
    const offline = runInstaller("ts-rerun", QUIET);
    expect(offline.status, offline.output).toBe(0);
    expect(offline.output).toContain(
      "Tailscale is unavailable on this host — keeping the existing Tailscale certificate",
    );
    expect(offline.output).toContain(`Keeping the certificate at ${tierCert(offline)}`);
    expect(readFileSync(tierCert(offline), "utf8")).toBe(minted.pem);
    expect(services(offline).gateway.networks.default.aliases).toEqual([TS_NAME]);
    expect(offline.output).not.toContain("WARNING: no trusted HTTPS certificate");
    expect(existsSync(renewScript(offline))).toBe(true);
  });

  test("a certificate order the server fails once is placed again and issued", () => {
    const minted = installHostTailscale({
      failOnce: "acme: order https://acme.example.invalid/order/1 status: invalid",
    });
    const run = runInstaller("ts-retry", QUIET, { OMNESIS_TAILSCALE_CERT_RETRY_SECONDS: "0 0" });
    expect(run.status, run.output).toBe(0);
    expect(tailscaleCerts(run)).toHaveLength(2);
    expect(run.output).toContain("trying again in 0s");
    expect(readFileSync(tierCert(run), "utf8")).toBe(minted.pem);
    expect(run.envFile()).toContain(`OMNESIS_TLS_CERT=${tierCert(run)}\n`);
  });

  test("a refusal the operator has to fix is not tried again", () => {
    installHostTailscale({ fail: "your Tailscale account does not support getting TLS certs" });
    const run = runInstaller("ts-refused", QUIET, { OMNESIS_TAILSCALE_CERT_RETRY_SECONDS: "0 0" });
    expect(run.status, run.output).toBe(0);
    expect(tailscaleCerts(run)).toHaveLength(1);
    expect(run.output).not.toContain("trying again");
  });

  test("the renewal script replaces the pair by rename and reloads the gateway", () => {
    installHostTailscale();
    const run = runInstaller("ts-renew", QUIET);
    expect(run.status, run.output).toBe(0);
    const renew = () =>
      spawnSync("sh", [renewScript(run)], {
        env: {
          PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
          HOME: run.home,
          OMNESIS_TEST_DOCKER: dockerLog(run.home),
          OMNESIS_TEST_CALLS: join(run.home, "cli-calls.log"),
        },
        encoding: "utf8",
      });

    // The same certificate again: nothing moves.
    const unchanged = renew();
    expect(unchanged.status, unchanged.stderr).toBe(0);
    expect(unchanged.stdout).toContain("is current; nothing to renew");

    // A renewed one, with a link planted where the certificate goes: the link
    // is replaced, and what it pointed at is untouched.
    const renewed = installHostTailscale();
    const bystander = fixturePath("bystander.txt");
    writeFileSync(bystander, "not a certificate\n");
    rmSync(tierCert(run));
    symlinkSync(bystander, tierCert(run));
    const done = renew();
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout).toContain(`Renewed the Tailscale certificate for ${TS_NAME}`);
    expect(readFileSync(tierCert(run), "utf8")).toBe(renewed.pem);
    expect(statSync(tierCert(run)).mode & 0o777).toBe(0o600);
    expect(statSync(join(run.configDir, "tls")).mode & 0o777).toBe(0o700);
    expect(readFileSync(bystander, "utf8")).toBe("not a certificate\n");
    expect(readFileSync(join(run.home, "cli-calls.log"), "utf8")).toContain("tls reload\n");

    // A linked tls/ is refused outright.
    const tlsDir = join(run.configDir, "tls");
    rmSync(tlsDir, { recursive: true });
    mkdirSync(fixturePath("elsewhere"));
    symlinkSync(fixturePath("elsewhere"), tlsDir);
    const refused = renew();
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("is not a plain directory");
    expect(readdirSync(fixturePath("elsewhere"))).toEqual([]);
  });

  test("omnesis uninstall removes the renewal job with the install", () => {
    installHostTailscale();
    const run = runInstaller("ts-uninstall", QUIET);
    expect(run.status, run.output).toBe(0);
    const dry = runWrapper(run, ["uninstall", "--dry-run"]);
    expect(dry.stdout).toContain("Remove the job that renews the Tailscale certificate");
    expect(existsSync(renewScript(run))).toBe(true);

    const done = runWrapper(run, ["uninstall", "--yes"]);
    expect(done.status, done.stderr).toBe(0);
    expect(existsSync(renewScript(run))).toBe(false);
    expect(existsSync(join(userUnits(run), "omnesis-tls-renew.service"))).toBe(false);
    expect(existsSync(join(userUnits(run), "omnesis-tls-renew.timer"))).toBe(false);
    expect(readFileSync(join(run.home, "cli-calls.log"), "utf8")).toContain(
      "systemctl --user disable --now omnesis-tls-renew.timer\n",
    );
  });

  test("an uninstall re-run after the compose file went still removes the renewal job", () => {
    installHostTailscale();
    const run = runInstaller("ts-uninstall-rerun", QUIET);
    expect(run.status, run.output).toBe(0);
    // A first uninstall that stopped after deleting the compose file.
    rmSync(join(run.configDir, "docker-compose.yml"));
    const dry = runWrapper(run, ["uninstall", "--dry-run"]);
    expect(dry.stdout).toContain(
      `Remove the job that renews the Tailscale certificate, and ${renewScript(run)}`,
    );

    const done = runWrapper(run, ["uninstall", "--yes"]);
    expect(done.status, done.stderr).toBe(0);
    expect(existsSync(renewScript(run))).toBe(false);
    expect(existsSync(join(userUnits(run), "omnesis-tls-renew.timer"))).toBe(false);
    expect(readFileSync(join(run.home, "cli-calls.log"), "utf8")).toContain(
      "systemctl --user disable --now omnesis-tls-renew.timer\n",
    );
  });

  test("handing over a certificate of the operator's own retires the job", () => {
    installHostTailscale();
    const run = runInstaller("ts-replaced", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(existsSync(renewScript(run))).toBe(true);
    const own = mintCert("ts-replaced-own", "DNS:gateway.example.com");
    writeFileSync(join(run.configDir, "tls", "gateway.crt"), own.pem);
    copyFileSync(fixturePath("ts-replaced-own.key"), join(run.configDir, "tls", "gateway.key"));
    writeFileSync(join(run.configDir, "tls", "rootCA.pem"), own.pem);
    const swapped = runInstaller("ts-replaced", [
      ...QUIET,
      "--tls-cert",
      join(run.configDir, "tls", "gateway.crt"),
      "--tls-key",
      join(run.configDir, "tls", "gateway.key"),
      "--tls-ca",
      join(run.configDir, "tls", "rootCA.pem"),
    ]);
    expect(swapped.status, swapped.output).toBe(0);
    expect(tailscaleCerts(swapped)).toEqual([]);
    expect(swapped.output).toContain("Removed the Tailscale renewal job of an earlier install");
    expect(existsSync(renewScript(swapped))).toBe(false);
    expect(existsSync(join(userUnits(swapped), "omnesis-tls-renew.timer"))).toBe(false);
  });

  test("on a Mac, the app's bundled CLI issues it and a launchd agent renews it", () => {
    installUname("Darwin");
    writeExecutable(
      fixturePath("fake-bin", "launchctl"),
      `#!/bin/sh\nprintf 'launchctl %s\\n' "$*" >> "$OMNESIS_TEST_CALLS"\nexit 0\n`,
    );
    // No CLI on PATH: only the app's, which answers as the CLI when told to.
    writeExecutable(fixturePath("fake-bin", "tailscale"), "#!/bin/sh\nexit 1\n");
    const home = prepareHome("ts-mac");
    installHostTailscale({
      path: join(
        home,
        "host-root",
        "Applications",
        "Tailscale.app",
        "Contents",
        "MacOS",
        "Tailscale",
      ),
    });
    const run = runInstaller("ts-mac", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(tailscaleCerts(run)).toHaveLength(1);
    expect(tailscaleCerts(run)[0]).toMatch(/ bundled=1$/u);
    const plist = join(run.home, "Library", "LaunchAgents", "dev.omnesis.tls-renew.plist");
    const body = readFileSync(plist, "utf8");
    expect(body).toContain("<string>dev.omnesis.tls-renew</string>");
    expect(body).toContain(`<string>${renewScript(run)}</string>`);
    expect(body).toContain("<key>StartCalendarInterval</key>");
    // Logs go under ~/Library/Logs, never into the directory a container writes.
    expect(body).not.toContain(run.configDir);
    expect(run.calls).toContain(`launchctl bootstrap gui/${process.getuid()} ${plist}`);
    expect(readFileSync(renewScript(run), "utf8")).toContain("TAILSCALE_CLI_BUNDLED='1'");

    const done = runWrapper(run, ["uninstall", "--yes"]);
    expect(done.status, done.stderr).toBe(0);
    expect(existsSync(plist)).toBe(false);
    expect(readFileSync(join(run.home, "cli-calls.log"), "utf8")).toContain(
      `launchctl bootout gui/${process.getuid()}/dev.omnesis.tls-renew\n`,
    );
  });

  test("without a scheduler it says how to renew by hand", () => {
    writeExecutable(fixturePath("fake-bin", "systemctl"), "#!/bin/sh\nexit 1\n");
    installHostTailscale();
    const run = runInstaller("ts-no-scheduler", QUIET);
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("no scheduler the installer can register a job with");
    expect(run.output).toContain(`Renew it before it expires by running`);
    expect(existsSync(renewScript(run))).toBe(true);
  });

  test("a root install renews through a system timer and hands the pair to the daemon account", () => {
    writeExecutable(
      fixturePath("fake-bin", "id"),
      '#!/bin/sh\ncase "$1" in -u|-g) echo 0 ;; *) echo root ;; esac\n',
    );
    writeExecutable(fixturePath("fake-bin", "chown"), "#!/bin/sh\nexit 0\n");
    const home = prepareHome("ts-root");
    mkdirSync(join(home, "host-root", "run", "systemd", "system"), { recursive: true });
    installHostTailscale();
    const run = runInstaller("ts-root", QUIET);
    expect(run.status, run.output).toBe(0);
    const units = join(run.home, "host-root", "etc", "systemd", "system");
    expect(existsSync(join(units, "omnesis-tls-renew.timer"))).toBe(true);
    expect(run.calls).toContain("systemctl enable --now omnesis-tls-renew.timer");
    expect(readFileSync(renewScript(run), "utf8")).toContain("OWNER='10001:10001'");
  });

  test("a root launcher hands its owner-only host records to the gateway's account", () => {
    writeExecutable(
      fixturePath("fake-bin", "id"),
      '#!/bin/sh\ncase "$1" in -u|-g) echo 0 ;; *) echo root ;; esac\n',
    );
    const chowns = fixturePath("chown.log");
    writeExecutable(
      fixturePath("fake-bin", "chown"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${chowns}'\n`,
    );
    const run = runInstaller("root-records", QUIET);
    expect(run.status, run.output).toBe(0);
    for (const name of ["host-network", "host-disk-encryption"]) {
      const record = join(run.configDir, name);
      if (!existsSync(record)) continue;
      expect(statSync(record).mode & 0o777, name).toBe(0o600);
      expect(readFileSync(chowns, "utf8"), name).toMatch(
        new RegExp(`^10001:10001 \\S*/${name}\\.\\d+$`, "mu"),
      );
    }
    expect(existsSync(join(run.configDir, "host-network"))).toBe(true);
  });
});

describe("install.sh --docker: the socket group the update container joins", () => {
  /** A socket this host's `stat` reads as owned by this test's own group. */
  function hostSocket(name) {
    const path = join(prepareHome(name), "docker.sock");
    writeFileSync(path, "");
    return { path, gid: String(statSync(path).gid) };
  }

  function installWithSocket(name, socket, inside) {
    return runInstaller(name, QUIET, {
      OMNESIS_TEST_DOCKER_ENDPOINT: `unix://${socket.path}`,
      ...(inside === undefined ? {} : { OMNESIS_TEST_SOCKET_GID: inside }),
    });
  }

  /**
   * The socket the update container mounts, as the daemon resolves it: on a
   * Mac the daemon runs in a Linux VM, whose own socket is the one it can
   * bind-mount; elsewhere it is the path this host's client dials.
   */
  const daemonSocket = (socket) =>
    process.platform === "darwin" ? "/var/run/docker.sock" : socket.path;

  test("the update container mounts the socket the daemon itself can bind-mount", () => {
    const socket = hostSocket("socket-mount");
    const run = installWithSocket("socket-mount", socket);
    expect(run.status, run.output).toBe(0);
    const updater = parseYaml(composeAt(run)).services.updater;
    expect(updater.volumes).toContain(`${daemonSocket(socket)}:/var/run/docker.sock`);
    if (process.platform === "darwin") {
      // A context of a Mac VM (colima, for one) dials a forwarded socket under the
      // home directory, which the VM's daemon cannot mount into a container.
      expect(updater.volumes).not.toContain(`${socket.path}:/var/run/docker.sock`);
    }
  });

  const probe = (run) =>
    `docker compose -f ${run.configDir}/docker-compose.yml --progress quiet --profile update ` +
    "run --rm --no-deps -T --entrypoint stat updater -c %g /var/run/docker.sock";

  // A daemon in a VM hands a container the VM's side of the socket, owned by
  // root there whatever owns the file on this host; a rootless daemon maps the
  // owner to the container's root. Either way the host's group is the wrong one.
  test("a socket a container sees under another group gets that group", () => {
    const socket = hostSocket("socket-vm");
    const inside = socket.gid === "0" ? "4242" : "0";
    const run = installWithSocket("socket-vm", socket, inside);
    expect(run.status, run.output).toBe(0);
    const updater = parseYaml(composeAt(run)).services.updater;
    expect(updater.group_add).toEqual([inside]);
    expect(updater.volumes).toContain(`${daemonSocket(socket)}:/var/run/docker.sock`);
    expect(run.output).toContain(
      `Containers see the Docker socket as group ${inside} (group ${socket.gid} on this host)`,
    );
    // Asked through the updater itself, once its image is on this host.
    const lastPull = run.docker.findLastIndex((call) => call.includes("--profile update pull"));
    expect(run.docker.indexOf(probe(run))).toBeGreaterThan(lastPull);
    // Only the group moved: the rest of the project is what it was.
    const rest = (text) => text.replace(/ {4}group_add:\n {6}- "\d+"\n/u, "");
    const engine = installWithSocket("socket-vm-engine", hostSocket("socket-vm-engine"));
    expect(rest(composeAt(run)).replaceAll(run.home, "~")).toBe(
      rest(composeAt(engine)).replaceAll(engine.home, "~"),
    );
  });

  test("a socket a container sees as this host does keeps the host's group, quietly", () => {
    const socket = hostSocket("socket-engine");
    const run = installWithSocket("socket-engine", socket, socket.gid);
    expect(run.status, run.output).toBe(0);
    expect(parseYaml(composeAt(run)).services.updater.group_add).toEqual([socket.gid]);
    expect(run.docker).toContain(probe(run));
    expect(run.output).not.toContain("Containers see the Docker socket");
  });

  test("a probe that cannot answer leaves the host's group", () => {
    const socket = hostSocket("socket-unanswered");
    const run = installWithSocket("socket-unanswered", socket);
    expect(run.status, run.output).toBe(0);
    expect(parseYaml(composeAt(run)).services.updater.group_add).toEqual([socket.gid]);
  });
});

describe("install.sh --docker: what an operator reads", () => {
  test("the images are pulled quietly, one line each", () => {
    const run = runInstaller("pull-quiet", QUIET);
    expect(run.status, run.output).toBe(0);
    const pull = (service) =>
      `docker compose -f ${run.configDir}/docker-compose.yml --profile update pull --quiet ${service}`;
    expect(run.docker.filter((call) => call.includes(" pull"))).toEqual([
      pull("gateway"),
      pull("collector"),
      pull("updater"),
    ]);
    expect(run.output).not.toMatch(/Extracting|Downloading/u);
    expect(run.output).toContain("Pulling the 9.9.0 images from ghcr.io/omnesis-dev...");
    for (const line of [
      "[1/3] omnesis-gateway:9.9.0",
      "[2/3] omnesis-collector:9.9.0",
      "[3/3] omnesis-updater:9.9.0",
    ]) {
      expect(run.output).toContain(line);
    }

    const combined = runInstaller("pull-quiet-combined", [...QUIET, "--combined"]);
    expect(combined.status, combined.output).toBe(0);
    expect(combined.output).toContain("[1/2] omnesis-combined:9.9.0");
    expect(combined.output).toContain("[2/2] omnesis-updater:9.9.0");
  });

  test("a retry pulls only what the failed attempt did not", () => {
    const run = runInstaller("pull-retry-rest", QUIET, {
      OMNESIS_TEST_PULL_FAIL_SERVICE: "updater",
      OMNESIS_TEST_PULL_FAIL_TIMES: "1",
    });
    expect(run.status, run.output).toBe(0);
    expect(
      run.docker.filter((call) => call.includes(" pull")).map((call) => call.split(" ").at(-1)),
    ).toEqual(["gateway", "collector", "updater", "updater"]);
    // Its error is shown, once, beside the retry it caused.
    expect(run.output.split("connection refused")).toHaveLength(2);
    expect(run.output).toContain("attempt 1 of 3");
  });

  test.each([
    ["Darwin", false],
    ["Linux", true],
  ])("the bridge multicast tip on a %s host: %s", (os, shown) => {
    writeExecutable(
      fixturePath("fake-bin", "uname"),
      `#!/bin/sh\ncase "$1" in -m) echo ${os === "Darwin" ? "arm64" : "x86_64"} ;; *) echo ${os} ;; esac\n`,
    );
    const run = runInstaller(`multicast-${os}`, QUIET);
    expect(run.status, run.output).toBe(0);
    expect(run.output.includes("Multicast does not cross the Docker bridge")).toBe(shown);
  });

  test("a profile that already puts ~/.local/bin on PATH is left as it is", () => {
    for (const line of [
      'export PATH="$HOME/.local/bin:$PATH"',
      "path=(~/.local/bin $path)",
      'export PATH="${HOME}/.local/bin/:$PATH"',
    ]) {
      const name = `path-own-${line.length}`;
      const profile = join(prepareHome(name), ".zshrc");
      writeFileSync(profile, `export EDITOR=vim\n${line}\n`);
      const run = runInstaller(name, QUIET);
      expect(run.status, run.output).toBe(0);
      expect(readFileSync(profile, "utf8")).toBe(`export EDITOR=vim\n${line}\n`);
      expect(run.output).toContain(`is on PATH through ${profile}`);
    }
  });

  test("a profile naming only another directory under it still gets the line, once", () => {
    const name = "path-other-dir";
    const profile = join(prepareHome(name), ".zshrc");
    writeFileSync(profile, 'export PATH="$HOME/.local/bin/tools:$PATH"\n# ~/.local/bin\n');
    expect(runInstaller(name, QUIET).status).toBe(0);
    expect(runInstaller(name, QUIET).status).toBe(0);
    expect(readFileSync(profile, "utf8").split("# Added by the Omnesis installer")).toHaveLength(2);
  });
});

describe.skipIf(!HAS_PTY)("install.sh --docker: the keyring steps on a terminal", () => {
  const RECOVERY_CODE = "RCVR-FIXT-CODE-0001";
  const ENCRYPT = ["--docker", "--no-model", "--version", "9.9.0"];

  /** On a terminal, its input the pipe `curl … | sh` gives it. */
  function oneLiner(name, extra = {}) {
    const home = prepareHome(name);
    const run = runInstallerOnTtyRaw(name, ENCRYPT, [""], withDockerEnv(home), {
      pipedStdin: true,
      ...extra,
    });
    return { ...run, docker: readDockerCalls(run.home) };
  }

  test("each step speaks to the person, and the recovery code is shown once", () => {
    const run = oneLiner("keyring-human");
    expect(run.status, run.output).toBe(0);
    expect(run.output.split(RECOVERY_CODE)).toHaveLength(2);
    expect(run.output).toContain("Write this down and keep it offline");
    expect(run.output).toContain("Install root key ready (passphrase).");
    expect(run.output).toContain("Migrated 2 secret files.");
    for (const json of ['"recoveryCode"', '"keyName"', '"candidates"']) {
      expect(run.output).not.toContain(json);
    }
    // The containers were given the terminal: none of these ran with -T.
    const keyringCalls = run.docker.filter((call) => call.includes(" omnesis keyring "));
    expect(keyringCalls.length).toBeGreaterThanOrEqual(3);
    for (const call of keyringCalls) expect(call).not.toContain(" -T ");
    expect(run.output).toContain(
      "The recovery code shown above recovers your data if that file is lost.",
    );
  });

  test("captured into a log, the run keeps the recovery code on the terminal", () => {
    const name = "keyring-logged";
    const log = join(prepareHome(name), "install.log");
    const run = oneLiner(name, { stdoutFile: log });
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain(RECOVERY_CODE);
    expect(readFileSync(log, "utf8")).not.toContain(RECOVERY_CODE);
  });
});

describe("install.sh --docker: the keyring steps without a terminal", () => {
  test("arming from a passphrase file prints the installer's lines, not the CLI's JSON", () => {
    const name = "keyring-headless";
    const configDir = join(prepareHome(name), ".config", "omnesis");
    mkdirSync(configDir, { recursive: true });
    const pass = join(configDir, "keyring.pass");
    writeFileSync(pass, "fictional-passphrase-for-tests\n", { mode: 0o600 });
    const run = runInstaller(name, [
      "--docker",
      "--no-model",
      "--version",
      "9.9.0",
      "--keyring-passphrase-file",
      pass,
    ]);
    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "keyring init")).toBe("keyring init --backend passphrase");
    expect(run.output).toContain("Passphrase keyring armed — encryption at rest is on.");
    expect(run.output).toContain("Secret files are keyring-wrapped from here on.");
    for (const leak of ['"keyName"', '"candidates"', "RCVR-FIXT-CODE-0001"]) {
      expect(run.output).not.toContain(leak);
    }
  });
});

describe("the wrapper's restore and service, on the host", () => {
  /**
   * A `docker` that plays the host's side of a restore: `stop` and `up -d`
   * exit with SHIM_STOP_STATUS / SHIM_UP_STATUS, the CLI's restore in the
   * one-off container with SHIM_RESTORE_STATUS, and the gateway's health is
   * read from SHIM_HEALTH — a space-separated sequence, one value per check,
   * the last repeating. Every call is logged one per line, with whether the
   * restore's stdin was a terminal.
   */
  const RESTORE_SHIM = `#!/bin/sh
printf '%s\\n' "$*" >> "$SHIM_LOG"
case " $* " in
  *" omnesis restore "*)
    if [ -t 0 ]; then printf 'restore stdin is a terminal\\n' >> "$SHIM_LOG"; fi
    exit "\${SHIM_RESTORE_STATUS:-0}" ;;
  *" ps -q gateway "*) printf 'c0ffee\\n'; exit 0 ;;
  *" stop "*) exit "\${SHIM_STOP_STATUS:-0}" ;;
  *" up -d "*) exit "\${SHIM_UP_STATUS:-0}" ;;
esac
if [ "$1" = inspect ]; then
  COUNT_FILE="$SHIM_LOG.health"
  N=$(( $(cat "$COUNT_FILE" 2>/dev/null || echo 0) + 1 ))
  printf '%s' "$N" > "$COUNT_FILE"
  set -- \${SHIM_HEALTH:-healthy}
  while [ "$N" -gt 1 ] && [ "$#" -gt 1 ]; do shift; N=$((N - 1)); done
  printf '%s\\n' "$1"
fi
exit 0
`;

  function installed(name, args = QUIET) {
    const run = runInstaller(name, args);
    expect(run.status, run.output).toBe(0);
    writeExecutable(fixturePath("fake-bin", "docker"), RESTORE_SHIM);
    writeFileSync(dockerLog(run.home), "");
    return run;
  }

  function shimEnv(run, extraEnv) {
    return {
      PATH: `${fixturePath("fake-bin")}:/usr/bin:/bin`,
      HOME: run.home,
      SHIM_LOG: dockerLog(run.home),
      OMNESIS_RESTORE_HEALTH_POLL: "0",
      ...extraEnv,
    };
  }

  /** The wrapper run as automation runs it: no terminal anywhere. */
  function wrapper(run, args, extraEnv = {}) {
    const proc = spawnSync(run.wrapper, args, {
      cwd: run.home,
      env: shimEnv(run, extraEnv),
      input: "",
      encoding: "utf8",
    });
    return { ...proc, docker: readDockerCalls(run.home) };
  }

  /** The wrapper run by a person at a terminal, answering its prompts. */
  function wrapperOnTty(run, args, answers, extraEnv = {}) {
    const quote = (word) => `'${word.replaceAll("'", `'\\''`)}'`;
    const proc = spawnSync(
      "script",
      ["-qec", [run.wrapper, ...args].map(quote).join(" "), "/dev/null"],
      {
        cwd: run.home,
        env: { ...shimEnv(run, extraEnv), SHELL: "/bin/sh" },
        input: answers.map((a) => `${a}\n`).join(""),
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    return { ...proc, docker: readDockerCalls(run.home) };
  }

  /** A backup directory where `omnesis backup --list` puts one. */
  function backupIn(run, name = "2026-03-04T05-06-07") {
    const dir = join(run.configDir, "backups", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "backup-manifest.json"), "{}");
    return dir;
  }

  test("without a terminal: stops the services, restores in a one-off container, starts them and waits for health", () => {
    const run = installed("restore-flow");
    const compose = join(run.configDir, "docker-compose.yml");
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const backup = backupIn(run);

    const proc = wrapper(run, ["restore", backup, "--force", "--json"], {
      SHIM_HEALTH: "starting starting healthy",
    });

    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.docker.filter((call) => !call.startsWith("inspect"))).toEqual([
      `compose -f ${compose} stop gateway collector`,
      `compose -f ${compose} --progress quiet run --rm --no-deps -T --env OMNESIS_DOCKER_HOST_RESTART=1 gateway omnesis restore ${backup} --json --force`,
      `compose -f ${compose} up -d gateway collector`,
      `compose -f ${compose} ps -q gateway`,
      `compose -f ${compose} ps -q gateway`,
      `compose -f ${compose} ps -q gateway`,
    ]);
    expect(proc.docker.filter((call) => call.startsWith("inspect"))).toHaveLength(3);
    // Progress is stderr's; stdout carries the CLI's own result alone.
    expect(proc.stdout).toBe("");
    expect(proc.stderr).toContain("the gateway is up and healthy");
  });

  test("without a terminal and without --force, a corpus is never replaced and nothing stops", () => {
    const run = installed("restore-unconfirmed");
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const proc = wrapper(run, ["restore", backupIn(run)]);
    expect(proc.status).toBe(2);
    expect(proc.stderr).toContain("Re-run with --force");
    expect(proc.docker).toEqual([]);
  });

  test("a config dir with no corpus yet needs no confirmation", () => {
    const run = installed("restore-fresh");
    const proc = wrapper(run, ["restore", backupIn(run), "--code", "RCVR-FIXT-CODE-0001"]);
    expect(proc.status, proc.stderr).toBe(0);
    expect(
      proc.docker.some((call) =>
        call.endsWith(
          `omnesis restore ${join(run.configDir, "backups", "2026-03-04T05-06-07")} --code RCVR-FIXT-CODE-0001 --force`,
        ),
      ),
    ).toBe(true);
  });

  test.runIf(HAS_PTY)("at a terminal it asks first, and a no stops nothing", () => {
    const run = installed("restore-ask-no");
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const proc = wrapperOnTty(run, ["restore", backupIn(run)], ["n"]);
    expect(proc.status).toBe(130);
    expect(proc.stdout).toContain("Replace the corpus? [y/N]");
    expect(proc.stdout).toContain(
      "other backups, models, exports, logs and this install's own files stay",
    );
    expect(proc.docker).toEqual([]);
  });

  test.runIf(HAS_PTY)("at a terminal a yes restores with a terminal in the container", () => {
    const run = installed("restore-ask-yes");
    const compose = join(run.configDir, "docker-compose.yml");
    writeFileSync(join(run.configDir, "omnesis.db"), "fictional corpus");
    const backup = backupIn(run);
    const proc = wrapperOnTty(run, ["restore", backup], ["y"]);
    expect(proc.status, proc.stdout).toBe(0);
    expect(proc.docker).toContain(
      `compose -f ${compose} --progress quiet run --rm --no-deps --env OMNESIS_DOCKER_HOST_RESTART=1 gateway omnesis restore ${backup} --force`,
    );
    expect(proc.docker).toContain("restore stdin is a terminal");
    expect(proc.docker).toContain(`compose -f ${compose} up -d gateway collector`);
  });

  test("a relative path and a backup copied from elsewhere are mounted read-only at the same path", () => {
    const run = installed("restore-elsewhere");
    mkdirSync(join(run.home, "Downloads", "old-machine-backup"), { recursive: true });
    writeFileSync(join(run.home, "Downloads", "old-machine-backup", "backup-manifest.json"), "{}");
    writeFileSync(join(run.home, "Downloads", "recovery-envelope.json"), "{}");
    // A relative path is read from the working directory, which the shell
    // names by its physical path: on macOS the temp dir is under /private.
    const copied = join(realpathSync(run.home), "Downloads", "old-machine-backup");
    const envelope = join(realpathSync(run.home), "Downloads", "recovery-envelope.json");

    const proc = wrapper(run, [
      "restore",
      "Downloads/old-machine-backup/",
      "--envelope=Downloads/recovery-envelope.json",
      "--code",
      "RCVR-FIXT-CODE-0001",
    ]);

    expect(proc.status, proc.stderr).toBe(0);
    const restoreCall = proc.docker.find((call) => call.includes(" omnesis restore "));
    expect(restoreCall).toContain(
      `--volume ${copied}:${copied}:ro --volume ${envelope}:${envelope}:ro gateway`,
    );
    expect(
      restoreCall?.endsWith(
        `omnesis restore ${copied} --code RCVR-FIXT-CODE-0001 --envelope ${envelope} --force`,
      ),
    ).toBe(true);
  });

  test("a failed restore starts the services again and keeps its exit status", () => {
    const run = installed("restore-fails");
    const compose = join(run.configDir, "docker-compose.yml");
    const proc = wrapper(run, ["restore", backupIn(run), "--force"], { SHIM_RESTORE_STATUS: "2" });
    expect(proc.status).toBe(2);
    expect(proc.stderr).toContain("is as it was");
    expect(proc.docker).toContain(`compose -f ${compose} up -d gateway collector`);
    expect(proc.docker.some((call) => call.startsWith("inspect"))).toBe(false);
  });

  test("services that do not stop are started again and nothing is restored", () => {
    const run = installed("restore-stop-fails");
    const proc = wrapper(run, ["restore", backupIn(run), "--force"], { SHIM_STOP_STATUS: "1" });
    expect(proc.status).toBe(1);
    expect(proc.docker.some((call) => call.includes(" omnesis restore "))).toBe(false);
    expect(proc.docker.some((call) => call.includes(" up -d "))).toBe(true);
  });

  test("a gateway that does not come back healthy is a failure that names its log", () => {
    const run = installed("restore-unhealthy");
    const proc = wrapper(run, ["restore", backupIn(run), "--force"], {
      SHIM_HEALTH: "starting unhealthy",
    });
    expect(proc.status).toBe(1);
    expect(proc.stderr).toContain("the gateway is unhealthy");
    expect(proc.stderr).toContain("omnesis service logs gateway");

    const late = wrapper(run, ["restore", backupIn(run), "--force"], {
      SHIM_HEALTH: "starting",
      OMNESIS_RESTORE_HEALTH_TIMEOUT: "0",
    });
    expect(late.status).toBe(1);
    expect(late.stderr).toContain("did not report healthy within 0s");
  });

  test("refuses what a Docker restore cannot do before touching anything", () => {
    const run = installed("restore-refusals");
    const backup = backupIn(run);
    for (const [args, message] of [
      [["restore"], "name the backup directory"],
      [["restore", join(run.home, "nowhere")], "is not an Omnesis backup"],
      [["restore", backup, "--target", "/srv/example"], "--target does not apply"],
      [["restore", backup, "--instance", "two"], "unknown option --instance"],
    ]) {
      const proc = wrapper(run, args);
      expect(proc.status, args.join(" ")).toBe(2);
      expect(proc.stderr).toContain(message);
    }
    expect(readDockerCalls(run.home)).toEqual([]);
  });

  test("a host that only collects has no corpus to restore", () => {
    const run = installed("restore-collector", [
      "--docker",
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
      "--code",
      PAIRING_CODE,
      "--version",
      "9.9.0",
    ]);
    const backup = join(run.configDir, "backups", "b");
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "backup-manifest.json"), "{}");
    const proc = wrapper(run, ["restore", backup, "--force"]);
    expect(proc.status).toBe(2);
    expect(proc.stderr).toContain("A backup is restored on the gateway's host");
    expect(proc.docker).toEqual([]);
  });

  test("service verbs run their compose equivalents", () => {
    const run = installed("service-map");
    const compose = join(run.configDir, "docker-compose.yml");
    const cases = [
      [["service", "stop", "collector"], `compose -f ${compose} stop collector`],
      [["service", "stop"], `compose -f ${compose} stop gateway collector`],
      [["service", "start", "gateway"], `compose -f ${compose} up -d --no-deps gateway`],
      [["service", "restart", "all"], `compose -f ${compose} restart gateway collector`],
      [["service", "status"], `compose -f ${compose} ps --all gateway collector`],
      [["service"], `compose -f ${compose} ps --all gateway collector`],
      [
        ["service", "status", "--json"],
        `compose -f ${compose} ps --all --format json gateway collector`,
      ],
      [["service", "logs", "gateway", "-n", "20"], `compose -f ${compose} logs --tail 20 gateway`],
      [
        ["service", "logs", "--follow", "--lines=5"],
        `compose -f ${compose} logs --follow --tail 5 gateway collector`,
      ],
    ];
    for (const [args, call] of cases) {
      writeFileSync(dockerLog(run.home), "");
      const proc = wrapper(run, args);
      expect(proc.status, `${args.join(" ")}: ${proc.stderr}`).toBe(0);
      expect(proc.docker).toEqual([call]);
    }
    expect(wrapper(run, ["service", "stop", "collector"]).stdout).toBe("Stopped collector\n");
  });

  test("service refuses what a Docker install has no equivalent for, without a stack trace", () => {
    const run = installed("service-refusals");
    for (const [args, message] of [
      [["service", "install"], "re-run the installer"],
      [["service", "uninstall", "gateway"], "omnesis uninstall"],
      [["service", "stop", "--instance", "two"], "does not apply to a Docker install"],
      [["service", "reload"], "unknown command reload"],
      [["service", "logs", "-n", "lots"], "--lines takes a whole number"],
    ]) {
      const proc = wrapper(run, args);
      expect(proc.status, args.join(" ")).toBe(2);
      expect(proc.stderr).toContain(message);
      expect(proc.stderr).not.toMatch(/\bat \S+ \(/);
    }
    expect(readDockerCalls(run.home)).toEqual([]);
  });

  test("a failing compose command is the service command's failure", () => {
    const run = installed("service-fails");
    const proc = wrapper(run, ["service", "stop", "gateway"], { SHIM_STOP_STATUS: "1" });
    expect(proc.status).toBe(1);
    expect(proc.stderr).toContain("stop gateway failed");
  });

  test("a combined install reads the collector in the gateway's container but will not stop it alone", () => {
    const run = installed("service-combined", [...QUIET, "--combined"]);
    const compose = join(run.configDir, "docker-compose.yml");
    const logs = wrapper(run, ["service", "logs", "collector"]);
    expect(logs.status, logs.stderr).toBe(0);
    expect(logs.docker).toEqual([`compose -f ${compose} logs --tail 100 gateway`]);
    expect(logs.stderr).toContain("runs in the gateway's container");
    const stop = wrapper(run, ["service", "stop", "collector"]);
    expect(stop.status).toBe(2);
    expect(stop.stderr).toContain("omnesis service stop");
    const restore = wrapper(run, ["restore", backupIn(run), "--force"]);
    expect(restore.status, restore.stderr).toBe(0);
    expect(restore.docker[1]).toBe(`compose -f ${compose} stop gateway`);
  });

  test("a launcher an update renders carries the restore and service handling", () => {
    const run = installed("restore-rendered");
    const compose = join(run.configDir, "docker-compose.yml");
    const proc = spawnSync("sh", [installer, "--print-docker-launcher", compose, "gateway"], {
      encoding: "utf8",
    });
    expect(proc.status).toBe(0);
    expect(proc.stdout).toBe(readFileSync(run.wrapper, "utf8"));
    expect(proc.stdout).toContain('if [ "${1:-}" = restore ]; then');
    expect(proc.stdout).toContain('if [ "${1:-}" = service ]; then');
  });
});
