// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const work = mkdtempSync(join(tmpdir(), "tailnet-sh-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

// Source lib.sh and tailnet.sh and run one snippet under bash.
function sh(snippet) {
  return execFileSync(
    "bash",
    ["-c", `set -euo pipefail; . "$1/lib.sh"; . "$1/tailnet.sh"; ${snippet}`, "sh", here],
    { encoding: "utf8", env: { ...process.env, E2E_WORK: work } },
  );
}

describe("saved_dns_values", () => {
  it("keeps the addresses networksetup listed", () => {
    const file = join(work, "servers");
    writeFileSync(file, "192.0.2.53\n2001:db8::53\n");
    expect(sh(`saved_dns_values "${file}" '^[0-9A-Fa-f:.]+$'`)).toBe("192.0.2.53 2001:db8::53 ");
  });

  it("is empty when none were set, or nothing was saved", () => {
    const file = join(work, "none");
    writeFileSync(file, "There aren't any DNS Servers set on Ethernet.\n");
    expect(sh(`saved_dns_values "${file}" '^[0-9A-Fa-f:.]+$'`)).toBe("");
    expect(sh(`saved_dns_values "${file}" '^[A-Za-z0-9.-]+$'`)).toBe("");
    expect(sh(`saved_dns_values "${join(work, "missing")}" '^[A-Za-z0-9.-]+$'`)).toBe("");
  });
});

// On a Mac, the tailscale/github-action step points the system resolver at
// MagicDNS, which stops forwarding public names on the tailnet's next
// network-map change (see ts_restore_system_dns). These pin the collector
// job's defence.
describe("tailnet collector DNS", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/install-e2e.yml"), "utf8"));
  const collector = workflow.jobs["tailnet-collector"];
  const steps = collector.steps;
  const tailscale = steps.findIndex((s) =>
    String(s.uses ?? "").startsWith("tailscale/github-action@"),
  );
  const index = (name) => steps.findIndex((s) => s.name === name);

  it("saves the Mac's DNS settings before the action repoints them", () => {
    const save = index("Remember the Mac's DNS settings");
    expect(save).toBeGreaterThanOrEqual(0);
    expect(save).toBeLessThan(tailscale);
    expect(steps[save].run).toContain('"$RUNNER_TEMP/install-e2e/dns-servers"');
  });

  it("joins without taking the tailnet's DNS, and bounds the lane step", () => {
    expect(steps[tailscale].with.args).toBe("--accept-dns=false");
    expect(steps[tailscale].with["log-mode"]).toBe("quiet");
    const lane = steps[index("Collector")];
    expect(lane["timeout-minutes"]).toBeLessThanOrEqual(60);
    expect(
      workflow.jobs["tailnet-gateway"].steps.find((s) => s.name === "Gateway")["timeout-minutes"],
    ).toBeLessThanOrEqual(60);
  });

  it("restores DNS, checks the way out and pins the gateway before using it", () => {
    const script = readFileSync(join(here, "tailnet-collector.sh"), "utf8");
    const at = (needle) => {
      const i = script.indexOf(needle);
      expect(i, needle).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at("\nts_restore_system_dns\n")).toBeLessThan(at("\nts_check_internet\n"));
    expect(at("\nts_check_internet\n")).toBeLessThan(at('ts_pin_host "$GATEWAY_HOST"'));
    expect(at('ts_pin_host "$GATEWAY_HOST"')).toBeLessThan(at('ts_wait_resolves "$GATEWAY_FQDN"'));
    // Checked again right before the install fetches from npm.
    expect(script.lastIndexOf("ts_check_internet")).toBeGreaterThan(
      at("Run the printed --collector line"),
    );
    expect(script.lastIndexOf("ts_check_internet")).toBeLessThan(at('sh "$INSTALL_SH"'));
  });
});

// A stand-in `tailscale` CLI for ts_wait_peer. The scenario names how the
// peer looks from this node, and `appearAfter` how many pings it takes for
// the peer to enter the network map. `ping` follows the real CLI: by default
// it stops on a direct path only, and fails with "direct connection not
// established" when its last pong came through a DERP relay.
const fakeBin = join(work, "bin");
mkdirSync(fakeBin);
writeFileSync(
  join(fakeBin, "tailscale"),
  `#!/usr/bin/env bash
set -u
pings="$(cat "$FAKE_TS/pings" 2>/dev/null || echo 0)"
present() { [ "$FAKE_TS_SCENARIO" != absent ] && [ "$pings" -ge "\${FAKE_TS_APPEAR_AFTER:-0}" ]; }
case "$1" in
  status)
    if present; then
      online=true; addr=""; relay=fra
      [ "$FAKE_TS_SCENARIO" = offline ] && online=false
      [ "$FAKE_TS_SCENARIO" = direct ] && addr="203.0.113.7:41641"
      printf '{"MagicDNSSuffix":"example-tailnet.ts.net","Peer":{"nodekey:1":{"HostName":"other","DNSName":"other.example-tailnet.ts.net.","Online":true,"CurAddr":"","Relay":"fra"},"nodekey:2":{"HostName":"gw","DNSName":"%s.example-tailnet.ts.net.","Online":%s,"CurAddr":"%s","Relay":"%s"}}}\\n' "$FAKE_TS_PEER" "$online" "$addr" "$relay"
    else
      printf '{"MagicDNSSuffix":"example-tailnet.ts.net","Peer":{"nodekey:1":{"HostName":"other","DNSName":"other.example-tailnet.ts.net.","Online":true}}}\\n'
    fi
    ;;
  ping)
    echo $((pings + 1)) >"$FAKE_TS/pings"
    until_direct=true
    for a in "$@"; do [ "$a" = --until-direct=false ] && until_direct=false; done
    host="\${!#}"
    if ! present; then
      echo "error looking up IP of \\"$host\\": lookup $host: no such host" >&2
      exit 1
    fi
    case "$FAKE_TS_SCENARIO" in
      offline)
        echo "ping \\"192.0.2.2\\" timed out"
        echo "no reply" >&2
        exit 1
        ;;
      direct)
        echo "pong from $host (192.0.2.2) via 203.0.113.7:41641 in 3ms"
        ;;
      *)
        echo "pong from $host (192.0.2.2) via DERP(fra) in 31ms"
        if [ "$until_direct" = true ]; then
          echo "direct connection not established" >&2
          exit 1
        fi
        ;;
    esac
    ;;
  cert)
    # Fails FAKE_TS_CERT_FAILS orders the way FAKE_TS_CERT_ERROR names, then
    # writes the pair like the real CLI.
    certs="$(cat "$FAKE_TS/certs" 2>/dev/null || echo 0)"
    echo $((certs + 1)) >"$FAKE_TS/certs"
    if [ "$certs" -lt "\${FAKE_TS_CERT_FAILS:-0}" ]; then
      case "$FAKE_TS_CERT_ERROR" in
        refused) echo "500 Internal Server Error: CreateOrder: 403 urn:ietf:params:acme:error:unauthorized: Error finalizing order :: authorizations for these identifiers not valid: \${!#}" >&2; exit 1 ;;
        hung) exit 124 ;;
        denied) echo "Access denied: cert access denied" >&2; exit 1 ;;
        limited) echo "500 Internal Server Error: CreateOrder: 429 urn:ietf:params:acme:error:rateLimited: too many certificates already issued" >&2; exit 1 ;;
      esac
    fi
    shift
    while [ "$#" -gt 1 ]; do
      case "$1" in
        --cert-file) echo cert >"$2"; echo "Wrote public cert to $2"; shift 2 ;;
        --key-file) echo key >"$2"; echo "Wrote private key to $2"; shift 2 ;;
        *) shift ;;
      esac
    done
    ;;
  *) exit 2 ;;
esac
`,
);
chmodSync(join(fakeBin, "tailscale"), 0o755);

const PEER = "omnesis-ci-gw-t1-1234-1";

function waitPeer(scenario, { seconds = 30, appearAfter = 0 } = {}) {
  const state = mkdtempSync(join(work, "ts-"));
  const r = spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail; . "$1/lib.sh"; . "$1/tailnet.sh"; ts_wait_peer "${PEER}" ${seconds}`,
      "sh",
      here,
    ],
    {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        E2E_WORK: work,
        E2E_TS_POLL_SECONDS: "0",
        FAKE_TS: state,
        FAKE_TS_SCENARIO: scenario,
        FAKE_TS_PEER: PEER,
        FAKE_TS_APPEAR_AFTER: String(appearAfter),
      },
    },
  );
  return { ...r, pings: Number(readFileSync(join(state, "pings"), "utf8")) };
}

describe("ts_wait_peer", () => {
  it("accepts a peer reachable only through a DERP relay", () => {
    const r = waitPeer("relayed");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`peer ${PEER} answers on the tailnet (relayed through DERP)`);
    expect(r.pings).toBe(1);
  });

  it("keeps pinging until a late peer enters the network map", () => {
    const r = waitPeer("relayed", { appearAfter: 3 });
    expect(r.status, r.stderr).toBe(0);
    expect(r.pings).toBe(4);
  });

  it("names a direct path", () => {
    const r = waitPeer("direct");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`peer ${PEER} answers on the tailnet (direct)`);
  });

  it("says the peer never entered the network map, without addresses", () => {
    const r = waitPeer("absent", { seconds: 0 });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain(`peer ${PEER} is not in the local network map`);
    expect(r.stderr).toContain(`::error::peer ${PEER} never answered tailscale ping`);
    expect(r.stdout + r.stderr).toContain("no such host");
  });

  it("describes a peer in the network map that never answered, without addresses", () => {
    const r = waitPeer("offline", { seconds: 0 });
    expect(r.status).toBe(1);
    const out = r.stdout + r.stderr;
    expect(out).toContain(
      `peer ${PEER} is in the local network map: offline, no direct path, DERP home fra`,
    );
    expect(out).toContain("last ping: no reply");
    expect(out).not.toMatch(/192\.0\.2|203\.0\.113|example-tailnet/);
  });
});

// ts_cert under stand-ins: `sudo` runs its command, and `timeout` runs its
// command without a bound (a hung attempt is the fake's exit 124).
const certBin = join(work, "cert-bin");
mkdirSync(certBin);
writeFileSync(join(certBin, "sudo"), '#!/usr/bin/env bash\nexec "$@"\n');
writeFileSync(join(certBin, "timeout"), '#!/usr/bin/env bash\nshift\nexec "$@"\n');
chmodSync(join(certBin, "sudo"), 0o755);
chmodSync(join(certBin, "timeout"), 0o755);

const FQDN = "omnesis-ci-gw-t3-1234-1.example-tailnet.ts.net";

function cert(error, fails, call = 'ts_cert "$D/cert.pem" "$D/key.pem"') {
  const state = mkdtempSync(join(work, "cert-"));
  const r = spawnSync(
    "bash",
    [
      "-c",
      `set -euo pipefail; . "$1/lib.sh"; . "$1/tailnet.sh"; D="$2"; ${call} "${FQDN}"`,
      "sh",
      here,
      state,
    ],
    {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${certBin}:${fakeBin}:${process.env.PATH}`,
        E2E_WORK: work,
        E2E_TS_CERT_RETRY_SECONDS: "0 0",
        FAKE_TS: state,
        FAKE_TS_CERT_ERROR: error,
        FAKE_TS_CERT_FAILS: String(fails),
      },
    },
  );
  const read = (name) => {
    try {
      return readFileSync(join(state, name), "utf8");
    } catch {
      return null;
    }
  };
  return { ...r, orders: Number(read("certs") ?? 0), written: read("cert.pem") !== null };
}

describe("ts_cert", () => {
  it("orders once when the first order succeeds", () => {
    const r = cert("refused", 0);
    expect(r.status, r.stderr).toBe(0);
    expect(r.orders).toBe(1);
    expect(r.written).toBe(true);
  });

  it("orders again when the certificate authority refuses an order", () => {
    const r = cert("refused", 2);
    expect(r.status, r.stderr).toBe(0);
    expect(r.orders).toBe(3);
    expect(r.written).toBe(true);
    expect(r.stdout).toContain("tailscale cert failed on attempt 1");
    expect(r.stdout).toContain("tailscale cert succeeded on attempt 3");
    expect(r.stdout).toContain("acme:error:unauthorized");
  });

  it("orders again after an attempt hangs to its bound", () => {
    const r = cert("hung", 1);
    expect(r.status, r.stderr).toBe(0);
    expect(r.orders).toBe(2);
    expect(r.stdout).toContain("tailscale cert timed out after 120s");
  });

  it("stops after the bounded attempts with the last error", () => {
    const r = cert("refused", 99);
    expect(r.status).toBe(1);
    expect(r.orders).toBe(3);
    expect(r.written).toBe(false);
    expect(r.stderr).toMatch(/::error::tailscale cert failed 3 times \(.*acme:error:unauthorized/);
  });

  it.each(["denied", "limited"])("does not retry a %s order", (error) => {
    const r = cert(error, 99);
    expect(r.status).toBe(1);
    expect(r.orders).toBe(1);
    expect(r.stderr).toContain("::error::tailscale cert failed with an error a retry does not fix");
  });

  it("is how the Docker tailnet gateway orders its certificate", () => {
    const script = readFileSync(join(here, "docker-tailnet-gateway.sh"), "utf8");
    expect(script).toContain('ts_cert "$E2E_WORK/tls/cert.pem" "$E2E_WORK/tls/key.pem" "$FQDN"');
    expect(script).not.toMatch(/sudo tailscale cert/);
  });
});

// tailnet-gateway.sh itself, from the install to its first wait on the
// collector, which the stand-in mailbox never answers: a lane that gets there
// ends with "the collector never came up". The network, the mailbox and the
// probe are stand-ins; the installed release is a script that prints what the
// real installer does and leaves a stand-in `omnesis` in charge.
const laneBin = join(work, "lane-bin");
mkdirSync(laneBin);
const executable = (file, body) => {
  writeFileSync(file, `#!/usr/bin/env bash\n${body}`);
  chmodSync(file, 0o755);
};
const GATEWAY_FQDN = "omnesis-ci-gw-t2-1234-1.example-tailnet.ts.net";
const GATEWAY_URL = `https://${GATEWAY_FQDN}:7600`;
const SELF_SIGNED = "a".repeat(64);
const ISSUED = "b".repeat(64);
executable(
  join(laneBin, "node"),
  `case "$1 \${2:-}" in
  *mailbox.mjs" wait") exit 3 ;;
  *mailbox.mjs*) exit 0 ;;
  *probe.mjs*) echo '{}'; exit 0 ;;
  *node:dns*) exit 0 ;;
esac
exec "${process.execPath}" "$@"
`,
);
executable(
  join(laneBin, "tailscale"),
  `case "$1" in
  status) echo '{"MagicDNSSuffix":"example-tailnet.ts.net","Self":{"DNSName":"${GATEWAY_FQDN}."}}' ;;
  ip) echo 192.0.2.10 ;;
  *) exit 2 ;;
esac
`,
);
// Verifies the gateway's certificate only once one was issued.
executable(join(laneBin, "curl"), `case "\${!#}" in */health) [ -f "$FAKE/issued" ] ;; esac\n`);

const REFUSED =
  "500 Internal Server Error: CreateOrder: 404 urn:ietf:params:acme:error:malformed: Certificate not found";
const LIMITED =
  "500 Internal Server Error: CreateOrder: 429 urn:ietf:params:acme:error:rateLimited: too many certificates already issued";
const RETRIED = [
  `[omnesis] tailscale cert failed: ${REFUSED} — trying again in 10s...`,
  `[omnesis] tailscale cert failed: ${REFUSED} — trying again in 30s...`,
];
const gaveUp = (reason) =>
  `[omnesis] tailscale cert failed: ${reason}. Continuing with the self-signed cert.`;
const joinLines = (url, fingerprint) => [
  "    curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector \\",
  `      --gateway-url ${url} \\`,
  `      --trust-fingerprint sha256:${fingerprint}`,
];

// Run the lane after an installer that printed `output`. The first
// `provisionFails` runs of `omnesis tls provision` fail with `error`.
function lane({ output = [], issued = false, provisionFails = 0, error = REFUSED }) {
  const state = mkdtempSync(join(work, "lane-"));
  const fixture = join(state, "fixture");
  const bin = join(state, "home", ".local", "bin");
  mkdirSync(fixture);
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(fixture, "fixture.json"),
    JSON.stringify({ startRelease: "v0.1.0", next: { version: "0.1.1" } }),
  );
  if (issued) writeFileSync(join(state, "issued"), "");
  writeFileSync(
    join(state, "installer-output"),
    [
      ...output,
      ...joinLines(
        ...(issued ? [GATEWAY_URL, ISSUED] : ["https://omnesis.local:7600", SELF_SIGNED]),
      ),
      "",
    ].join("\n"),
  );
  writeFileSync(join(fixture, "release-install.sh"), 'cat "$FAKE/installer-output"\n');
  writeFileSync(
    join(state, "error"),
    `tailscale cert failed: Command failed: tailscale cert\n${error}\n`,
  );
  executable(
    join(bin, "omnesis"),
    `echo "$*" >>"$FAKE/omnesis-calls"
case "$1 $2" in
  "tls provision")
    if [ "$(grep -c '^tls provision' "$FAKE/omnesis-calls")" -le ${provisionFails} ]; then
      cat "$FAKE/error"; exit 1
    fi
    touch "$FAKE/issued" ;;
  "tls status") echo '{"ownership":"tailscale","served":{"fingerprintSha256":"${ISSUED}"}}' ;;
  "devices pair")
    echo "Pairing code: 0123456789"
    echo "  omnesis pair 0123456789 --gateway-url ${GATEWAY_URL} --save ~/.config/omnesis/collector-token" ;;
  "whoami --json") echo '{"deviceId":"device-1"}' ;;
  "tokens create") echo "Token: stand-in-token" ;;
  *) exit 2 ;;
esac
`,
  );
  const env = { ...process.env };
  delete env.OMNESIS_CONFIG_DIR;
  const r = spawnSync("bash", [join(here, "tailnet-gateway.sh")], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...env,
      CI: "true",
      HOME: join(state, "home"),
      PATH: `${laneBin}:${certBin}:${process.env.PATH}`,
      FAKE: state,
      E2E_WORK: join(state, "work"),
      E2E_MODE: "upgrade",
      E2E_FIXTURE_DIR: fixture,
      E2E_TS_PROVISION_WAIT_SECONDS: "0 0 0",
    },
  });
  let calls = "";
  try {
    calls = readFileSync(join(state, "omnesis-calls"), "utf8");
  } catch {
    // The lane ended before it ran the CLI.
  }
  return { ...r, provisions: calls.match(/^tls provision$/gm)?.length ?? 0, calls };
}

describe("the tailnet gateway's certificate", () => {
  const ARRIVED = "::error::the collector never came up";

  it("runs no recovery after an install that got its certificate", () => {
    const r = lane({ issued: true });
    expect(r.stderr).toContain(ARRIVED);
    expect(r.calls).not.toMatch(/^(tls|devices)/m);
    expect(r.stdout).toContain(`--trust-fingerprint sha256:${ISSUED}`);
  });

  it("runs no recovery when the installer's own retry got the certificate", () => {
    const r = lane({ issued: true, output: RETRIED.slice(0, 1) });
    expect(r.stderr).toContain(ARRIVED);
    expect(r.provisions).toBe(0);
  });

  it("recovers the way the installer says when every order was refused", () => {
    const r = lane({ output: [...RETRIED, gaveUp(REFUSED)], provisionFails: 2 });
    expect(r.stderr).toContain(ARRIVED);
    expect(r.provisions).toBe(3);
    expect(r.stdout).toContain("no Tailscale certificate yet (500 Internal Server Error");
    expect(r.stdout).toContain("omnesis tls provision succeeded on attempt 3");
    // The join line comes from the CLI, not from the installer's output,
    // which named the self-signed address.
    expect(r.stdout).toMatch(
      new RegExp(`join line: --gateway-url https://\\S+:7600 --trust-fingerprint sha256:${ISSUED}`),
    );
    expect(r.stdout).not.toContain("0123456789");
  });

  it("fails within its bound, with the reason, when the orders stay refused", () => {
    const r = lane({ output: [...RETRIED, gaveUp(REFUSED)], provisionFails: 99 });
    expect(r.status).toBe(1);
    expect(r.provisions).toBe(3);
    expect(r.stderr).toMatch(
      /::error::the gateway got no Tailscale certificate: .*failed 3 times \(500 Internal Server Error: .*Certificate not found\)/,
    );
  });

  it("does not retry an error a retry does not fix", () => {
    const r = lane({ output: [...RETRIED, gaveUp(LIMITED)] });
    expect(r.status).toBe(1);
    expect(r.provisions).toBe(0);
    expect(r.stderr).toMatch(/for a reason a retry does not fix \(.*rateLimited/);
  });

  it("stops recovering once the error becomes one a retry does not fix", () => {
    const r = lane({ output: [...RETRIED, gaveUp(REFUSED)], provisionFails: 99, error: LIMITED });
    expect(r.status).toBe(1);
    expect(r.provisions).toBe(1);
    expect(r.stderr).toMatch(/a retry does not fix \(.*rateLimited/);
  });

  it("fails an installer that gave up on a transient error without trying again", () => {
    const r = lane({ output: [gaveUp(REFUSED)] });
    expect(r.status).toBe(1);
    expect(r.provisions).toBe(0);
    expect(r.stderr).toContain("without trying again");
  });

  it("fails an installer that never tried Tailscale", () => {
    const r = lane({ output: ["[omnesis] No Tailscale detected"] });
    expect(r.status).toBe(1);
    expect(r.provisions).toBe(0);
    expect(r.stderr).toContain("the gateway does not serve a trusted certificate");
  });

  it("reads the messages the installer prints", () => {
    const installer = readFileSync(join(root, "scripts/install.sh"), "utf8");
    expect(installer).toContain(
      'warn "tailscale cert failed: $(tailscale_cert_reason). Continuing with the self-signed cert."',
    );
    expect(installer).toContain(
      'info "tailscale cert failed: $(tailscale_cert_reason) — trying again in ${TS_CERT_WAIT}s..."',
    );
  });
});
