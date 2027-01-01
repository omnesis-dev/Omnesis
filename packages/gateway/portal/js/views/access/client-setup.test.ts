// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  agentIconForApp,
  AGENT_ICONS,
  // @ts-expect-error — the portal is plain JS.
} from "./agent-brand.js";

import {
  agentSetups as untypedAgentSetups,
  harnessAddresses as untypedHarnessAddresses,
  homeTrustStep,
  isPrivateAddress as untypedIsPrivateAddress,
  usesNonStandardPort as untypedUsesNonStandardPort,
  // @ts-expect-error — the portal is plain JS, no .d.ts ships alongside.
} from "./client-setup.js";

interface OAuth {
  resource: string;
  resources?: Array<{ resource: string; publiclyTrusted?: boolean; servedByGateway: boolean; direct: boolean; namesAddress?: boolean; pairsOnTailnetOnly?: boolean }>;
  tlsFingerprintSha256?: string | null;
  certificate?: { kind: string; trustFile: string | null } | null;
}
interface Address {
  gatewayUrl: string;
  servedByGateway: boolean;
  direct: boolean;
}
type NotePart = string | { code: string } | { href: string; text: string };
interface AgentSetup {
  id: string;
  name: string;
  icon: { src?: string; providerId?: string };
  commands: Array<{ label: string; value: string }>;
  note: NotePart[];
  headless?: { note: NotePart[]; command?: string };
  docs: string;
  needsPublicAddress?: string;
  needsTrustedCertificate?: string;
  standardPortOnly?: string;
  pairs?: boolean;
  alternatives?: boolean;
  blocked?: boolean;
  trustStep?: { label: string; value: string; variable: string; file: string };
}
const agentSetups = (
  oauth: OAuth,
  pairing?: { harnessAddress?: Address; pairingCode?: string },
): AgentSetup[] => untypedAgentSetups(oauth, pairing);
const harnessAddresses = (oauth: OAuth): Address[] => untypedHarnessAddresses(oauth);
const isPrivateAddress = (resource: string): boolean => untypedIsPrivateAddress(resource);
const usesNonStandardPort = (resource: string): boolean => untypedUsesNonStandardPort(resource);
const noteText = (parts: NotePart[]) =>
  parts.map((part) => (typeof part === "string" ? part : "code" in part ? part.code : part.text)).join("");

const RESOURCE = "https://gateway.example.org/mcp";
const FINGERPRINT = "ab".repeat(32);
const portalRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function agent(id: string, oauth: OAuth = { resource: RESOURCE }, pairing = {}) {
  const entry = agentSetups(oauth, pairing).find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`no setup for ${id}`);
  return entry;
}
const commands = (id: string, oauth: OAuth = { resource: RESOURCE }, pairing = {}) =>
  agent(id, oauth, pairing).commands.map((command) => command.value);

describe("agentSetups", () => {
  test("lists the general agents in grid order, each with a docs section", () => {
    const agents = agentSetups({ resource: RESOURCE });
    expect(agents.map((entry) => entry.id)).toEqual([
      "claude-code",
      "codex",
      "chatgpt",
      "claude-apps",
      "grok-bot",
      "muse",
      "antigravity",
      "openclaw",
      "hermes",
    ]);
    for (const entry of agents) {
      expect(entry.docs).toMatch(/^https:\/\/omnesis\.dev\/docs\/connect#[a-z-]+$/u);
    }
  });

  test("gives every agent an icon the portal can show", () => {
    for (const entry of agentSetups({ resource: RESOURCE })) {
      if (entry.icon.providerId) continue;
      expect(entry.icon.src).toMatch(/^\/portal\/img\/agents\/[a-z-]+\.(?:svg|png)$/u);
      expect(existsSync(join(portalRoot, entry.icon.src!.replace(/^\/portal\//u, "")))).toBe(true);
    }
  });

  test.each([RESOURCE, "https://gateway.example.org:17600/mcp"])(
    "gives Grok bot a prompt with the exact MCP address %s and OAuth",
    (resource) => {
      const setup = agent("grok-bot", { resource });
      expect(setup.name).toBe("Grok bot");
      expect(setup.commands).toEqual([{
        label: "Paste this into Grok bot",
        value: `Please connect to Omnesis using my MCP server at ${resource} and authenticate with OAuth.`,
      }]);
      expect(setup.pairs).toBeUndefined();
    },
  );

  test.each([RESOURCE, "https://gateway.example.org:17600/mcp"])(
    "gives Muse a prompt to install the MCP server at %s with OAuth",
    (resource) => {
      const setup = agent("muse", { resource });
      expect(setup.name).toBe("Muse");
      expect(setup.commands).toEqual([{
        label: "Paste this into Muse",
        value: `Please install this MCP server in Muse: ${resource} (Omnesis). Authenticate with OAuth.`,
      }]);
      expect(setup.pairs).toBeUndefined();
    },
  );

  test("builds the terminal commands each CLI documents", () => {
    expect(commands("claude-code")).toEqual([
      "claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude" +
        ` && claude plugin install omnesis@omnesis --config omnesis_mcp_url=${RESOURCE}`,
      `claude mcp add --transport http --scope user omnesis ${RESOURCE}`,
    ]);
    expect(agent("claude-code").commands.map((command) => command.label)).toEqual([
      "Install the plugin (recommended)",
      "Only add the server",
    ]);
    expect(commands("codex")).toEqual([
      `codex mcp add omnesis --url ${RESOURCE} --oauth-resource ${RESOURCE}`,
      "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis" +
        " && codex plugin add omnesis@omnesis",
    ]);
    expect(agent("codex").alternatives).toBeUndefined();
    expect(commands("antigravity")).toEqual([`agy mcp add omnesis ${RESOURCE}`]);
  });

  test("marks the agents that need a public address", () => {
    const needsPublic = agentSetups({ resource: RESOURCE })
      .filter((entry) => entry.needsPublicAddress)
      .map((entry) => entry.id);
    expect(needsPublic).toEqual(["chatgpt", "claude-apps", "grok-bot", "muse"]);
    expect(agent("chatgpt").commands).toEqual([]);
    expect(agent("claude-apps").commands).toEqual([]);
  });

  test("gives the integrations an installer line and a CLI line against the gateway", () => {
    expect(commands("openclaw")).toEqual([
      "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --openclaw --gateway-url https://gateway.example.org",
      "omnesis connect openclaw --gateway-url https://gateway.example.org",
    ]);
    expect(commands("hermes")[1]).toBe("omnesis connect hermes --gateway-url https://gateway.example.org");
    expect(commands("openclaw", { resource: "https://gateway.example.org/omnesis/mcp" })[1]).toBe(
      "omnesis connect openclaw --gateway-url https://gateway.example.org/omnesis",
    );
  });

  test("pins the certificate only where the gateway serves the address itself", () => {
    const oauth = {
      resource: RESOURCE,
      resources: [
        { resource: RESOURCE, servedByGateway: false, direct: false },
        { resource: "https://gateway.example.org:7600/mcp", servedByGateway: true, direct: true },
      ],
      tlsFingerprintSha256: FINGERPRINT,
    };
    expect(commands("openclaw", oauth, { pairingCode: "K7Q2-M9XD" })[0]).toBe(
      "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --openclaw --gateway-url https://gateway.example.org:7600" +
        ` --code K7Q2-M9XD --trust-fingerprint sha256:${FINGERPRINT}`,
    );
    const proxied = harnessAddresses(oauth)[1];
    expect(commands("openclaw", oauth, { harnessAddress: proxied })[1]).toBe(
      "omnesis connect openclaw --gateway-url https://gateway.example.org",
    );
    // A proxy that presents the gateway's own certificate is still pinnable.
    const sameCertificate = { gatewayUrl: "https://gateway.example.org", servedByGateway: true, direct: false };
    expect(commands("openclaw", oauth, { harnessAddress: sameCertificate })[1]).toBe(
      `omnesis connect openclaw --gateway-url https://gateway.example.org --trust-fingerprint sha256:${FINGERPRINT}`,
    );
  });

  test("offers nothing that could fail when a public-address agent meets a private address", () => {
    const privateOauth = { resource: "https://192.168.1.20:7600/mcp" };
    for (const id of ["chatgpt", "claude-apps"]) {
      expect(agent(id, privateOauth)).toMatchObject({ blocked: true, commands: [], note: [] });
      expect(agent(id).blocked).toBeUndefined();
    }
    for (const id of ["claude-code", "codex", "antigravity", "openclaw", "hermes"]) {
      expect(agent(id, privateOauth).blocked).toBeUndefined();
      expect(agent(id, privateOauth).commands.length).toBeGreaterThan(0);
    }
  });

  test("blocks the agents that need a publicly trusted certificate on a self-signed gateway", () => {
    const selfSigned = {
      resource: RESOURCE,
      resources: [{ resource: RESOURCE, servedByGateway: true, direct: true, publiclyTrusted: false }],
    };
    for (const id of ["claude-code", "codex", "antigravity"]) {
      expect(agent(id, selfSigned)).toMatchObject({ blocked: true, commands: [], note: [] });
      expect(agent(id, selfSigned).needsTrustedCertificate).toMatch(/authority it trusts/u);
    }
    // Pinning the fingerprint is how the managed integrations trust it.
    for (const id of ["openclaw", "hermes"]) {
      expect(agent(id, selfSigned).blocked).toBeUndefined();
    }
    const trusted = {
      ...selfSigned,
      resources: [{ ...selfSigned.resources[0]!, publiclyTrusted: true }],
    };
    expect(agent("claude-code", trusted).blocked).toBeUndefined();
    // A gateway that does not report trust leaves the setup in place.
    expect(agent("claude-code", { resource: RESOURCE }).blocked).toBeUndefined();
  });

  describe("the certificate trust step", () => {
    const untrusted = (certificate: OAuth["certificate"]): OAuth => ({
      resource: RESOURCE,
      resources: [{ resource: RESOURCE, servedByGateway: true, direct: true, publiclyTrusted: false }],
      certificate,
    });
    const MKCERT_ROOT = "/home/maya/.local/share/mkcert/rootCA.pem";
    const OWN_CERT = "/home/maya/.config/omnesis/tls/cert.pem";

    test("an mkcert gateway unblocks both terminal agents with the root to trust", () => {
      const oauth = untrusted({ kind: "mkcert", trustFile: MKCERT_ROOT });
      expect(agent("claude-code", oauth)).toMatchObject({
        trustStep: {
          label: "Trust this gateway's certificate first",
          value: `export NODE_EXTRA_CA_CERTS=${MKCERT_ROOT}`,
          variable: "NODE_EXTRA_CA_CERTS",
          file: MKCERT_ROOT,
        },
      });
      expect(agent("codex", oauth).trustStep?.value).toBe(`export SSL_CERT_FILE=${MKCERT_ROOT}`);
      for (const id of ["claude-code", "codex"]) {
        expect(agent(id, oauth).blocked).toBeUndefined();
        expect(agent(id, oauth).commands.length).toBeGreaterThan(0);
      }
    });

    test("a self-signed gateway unblocks Codex only", () => {
      const oauth = untrusted({ kind: "self-signed", trustFile: OWN_CERT });
      expect(agent("codex", oauth).trustStep?.value).toBe(`export SSL_CERT_FILE=${OWN_CERT}`);
      expect(agent("codex", oauth).blocked).toBeUndefined();
      expect(agent("claude-code", oauth)).toMatchObject({ blocked: true, commands: [] });
      expect(agent("claude-code", oauth).trustStep).toBeUndefined();
    });

    test("keeps both blocked without a file to trust or for an operator's own certificate", () => {
      for (const certificate of [
        null,
        { kind: "mkcert", trustFile: null },
        { kind: "self-signed", trustFile: null },
        { kind: "external", trustFile: "/srv/tls/ca.pem" },
      ]) {
        for (const id of ["claude-code", "codex"]) {
          expect(agent(id, untrusted(certificate))).toMatchObject({ blocked: true, commands: [] });
        }
      }
    });

    test("offers no step, for either agent, where the certificate does not name the address", () => {
      for (const kind of ["mkcert", "self-signed"]) {
        const oauth = untrusted({ kind, trustFile: OWN_CERT });
        const unnamed = { ...oauth, resources: [{ ...oauth.resources![0]!, namesAddress: false }] };
        for (const id of ["claude-code", "codex"]) {
          expect(agent(id, unnamed), `${id} ${kind}`).toMatchObject({ blocked: true, commands: [] });
          expect(agent(id, unnamed).trustStep).toBeUndefined();
        }
      }
    });

    test("offers no step where the certificate is publicly trusted", () => {
      const oauth = {
        ...untrusted({ kind: "tailscale", trustFile: null }),
        resources: [{ resource: RESOURCE, servedByGateway: true, direct: true, publiclyTrusted: true }],
      };
      for (const id of ["claude-code", "codex"]) {
        expect(agent(id, oauth).trustStep).toBeUndefined();
        expect(agent(id, oauth).blocked).toBeUndefined();
      }
      // An mkcert file is never offered where the address is trusted anyway.
      const trustedMkcert = { ...oauth, certificate: { kind: "mkcert", trustFile: MKCERT_ROOT } };
      expect(agent("claude-code", trustedMkcert).trustStep).toBeUndefined();
    });

    test("quotes a path a shell would split", () => {
      const path = "/Users/maya/Library/mkcert data/rootCA.pem";
      const oauth = untrusted({ kind: "mkcert", trustFile: path });
      expect(agent("claude-code", oauth).trustStep?.value).toBe(`export NODE_EXTRA_CA_CERTS='${path}'`);
      expect(agent("codex", oauth).trustStep?.value).toBe(`export SSL_CERT_FILE='${path}'`);
    });

    test("offers no file where the main address is a proxy with a certificate of its own", () => {
      for (const certificate of [
        { kind: "mkcert", trustFile: MKCERT_ROOT },
        { kind: "self-signed", trustFile: OWN_CERT },
      ]) {
        const oauth = {
          ...untrusted(certificate),
          resources: [
            { resource: RESOURCE, servedByGateway: false, direct: false, publiclyTrusted: false },
            { resource: "https://gateway.example.org:7600/mcp", servedByGateway: true, direct: true, publiclyTrusted: false },
          ],
        };
        for (const id of ["claude-code", "codex"]) {
          expect(agent(id, oauth)).toMatchObject({ blocked: true, commands: [] });
          expect(agent(id, oauth).trustStep).toBeUndefined();
        }
      }
    });
  });

  test("blocks the integrations where the certificate does not name the address they pair at", () => {
    const unnamed = {
      resource: RESOURCE,
      resources: [
        { resource: RESOURCE, servedByGateway: true, direct: true, publiclyTrusted: false, namesAddress: false },
      ],
    };
    for (const id of ["openclaw", "hermes"]) {
      expect(agent(id, unnamed)).toMatchObject({
        blocked: true,
        commands: [],
        unnamedHost: new URL(RESOURCE).hostname,
      });
    }
    for (const namesAddress of [true, undefined])
      expect(
        agent("openclaw", { ...unnamed, resources: [{ ...unnamed.resources[0]!, namesAddress }] }).blocked,
      ).toBeUndefined();
  });

  test("blocks ChatGPT on an address off port 443, which it never dials", () => {
    const funnelPort = { resource: "https://gateway.example.org:10000/mcp" };
    expect(agent("chatgpt", funnelPort)).toMatchObject({ blocked: true, commands: [], note: [] });
    expect(agent("claude-apps", funnelPort).blocked).toBeUndefined();
    expect(agent("chatgpt", { resource: "https://gateway.example.org:443/mcp" }).blocked).toBeUndefined();
  });

  test("names the Codex version that completes the sign-in", () => {
    expect(noteText(agent("codex").note)).toMatch(/Codex 0\.147 or later/u);
  });

  test("links developer mode from the ChatGPT note", () => {
    expect(agent("chatgpt").note).toContainEqual({
      href: "https://developers.openai.com/api/docs/guides/developer-mode",
      text: "developer mode",
    });
  });

  test("tells the terminal agents how to sign in without a browser", () => {
    expect(noteText(agent("claude-code").headless!.note)).toMatch(/paste the address/u);
    expect(agent("codex").headless).toMatchObject({ command: "codex mcp login omnesis --no-browser" });
    expect(noteText(agent("antigravity").note)).toMatch(/Antigravity page with an authorization code/u);
    expect(agent("chatgpt").headless).toBeUndefined();
  });

  test("quotes a value that a shell would otherwise split or expand", () => {
    const odd = "https://gateway.example.org/mcp?x=1&y=$HOME it's";
    expect(commands("claude-code", { resource: odd })[1]).toBe(
      `claude mcp add --transport http --scope user omnesis 'https://gateway.example.org/mcp?x=1&y=$HOME it'\\''s'`,
    );
  });

  test("carries no credential", () => {
    for (const entry of agentSetups({ resource: RESOURCE })) {
      for (const command of entry.commands) {
        expect(command.value).not.toMatch(/token|bearer|authorization:/iu);
      }
    }
  });
});

describe("harnessAddresses", () => {
  test("lists addresses the gateway serves itself first, without /mcp", () => {
    expect(
      harnessAddresses({
        resource: RESOURCE,
        resources: [
          { resource: RESOURCE, servedByGateway: false, direct: false },
          { resource: "https://gateway.example.org:7600/mcp", servedByGateway: true, direct: true },
        ],
      }),
    ).toEqual([
      { gatewayUrl: "https://gateway.example.org:7600", servedByGateway: true, direct: true },
      { gatewayUrl: "https://gateway.example.org", servedByGateway: false, direct: false },
    ]);
  });

  test("puts the gateway's own listener before a proxy that serves its certificate", () => {
    // A tailnet funnel on 443 presents the same certificate as a gateway on
    // its Tailscale certificate: pinnable, but not the direct address.
    expect(
      harnessAddresses({
        resource: RESOURCE,
        resources: [
          { resource: RESOURCE, servedByGateway: true, direct: false },
          { resource: "https://other.example.org/mcp", servedByGateway: false, direct: false },
          { resource: "https://gateway.example.org:7600/mcp", servedByGateway: true, direct: true },
        ],
      }),
    ).toEqual([
      { gatewayUrl: "https://gateway.example.org:7600", servedByGateway: true, direct: true },
      { gatewayUrl: "https://gateway.example.org", servedByGateway: true, direct: false },
      { gatewayUrl: "https://other.example.org", servedByGateway: false, direct: false },
    ]);
  });

  test("puts an address its certificate does not name last, and carries what matters to pairing", () => {
    const entry = { servedByGateway: true, direct: true, publiclyTrusted: false };
    expect(
      harnessAddresses({
        resource: RESOURCE,
        resources: [
          { ...entry, resource: "https://192.168.1.20:7600/mcp", namesAddress: false },
          { ...entry, resource: RESOURCE, direct: false, namesAddress: true, pairsOnTailnetOnly: true },
        ],
      }),
    ).toEqual([
      { gatewayUrl: RESOURCE.replace("/mcp", ""), servedByGateway: true, direct: false, pairsOnTailnetOnly: true },
      { gatewayUrl: "https://192.168.1.20:7600", servedByGateway: true, direct: true, namesAddress: false },
    ]);
  });

  test("falls back to the main resource when the gateway lists none", () => {
    expect(harnessAddresses({ resource: RESOURCE })).toEqual([
      { gatewayUrl: "https://gateway.example.org", servedByGateway: false, direct: false },
    ]);
  });
});

describe("on this computer, at an address standing in for its own", () => {
  const needsTailscale = (id: string, resource: string, pairsOnTailnetOnly: boolean) =>
    (
      agent(id, { resource }, {
        location: "machine",
        harnessAddress: { gatewayUrl: "https://study.tail-example.ts.net", servedByGateway: true, direct: true, pairsOnTailnetOnly },
      }) as { addressNotice?: unknown }
    ).addressNotice !== undefined;
  const STAND_IN = "https://study.tail-example.ts.net/mcp";
  const PLAIN = "http://localhost:7601/mcp";

  test("only an agent that connects there is told to connect Tailscale", () => {
    expect(needsTailscale("codex", STAND_IN, true)).toBe(true);
    expect(needsTailscale("codex", PLAIN, true)).toBe(false);
    // One that pairs dials the stand-in whichever address MCP is given at.
    expect(needsTailscale("openclaw", PLAIN, true)).toBe(true);
    expect(needsTailscale("openclaw", STAND_IN, false)).toBe(false);
  });
});

describe("usesNonStandardPort", () => {
  test.each([
    ["https://gateway.example.org/mcp", false],
    ["https://gateway.example.org:443/mcp", false],
    ["https://gateway.example.org:10000/mcp", true],
    ["https://gateway.example.org:8443/mcp", true],
    ["not a url", false],
  ])("%s → %s", (resource, expected) => {
    expect(usesNonStandardPort(resource)).toBe(expected);
  });
});

describe("isPrivateAddress", () => {
  test.each([
    "https://localhost:7600/mcp",
    "https://127.0.0.1:7600/mcp",
    "https://10.0.0.5/mcp",
    "https://172.20.0.5/mcp",
    "https://192.168.1.20:7600/mcp",
    "https://100.101.102.103:7600/mcp",
    "https://169.254.10.1/mcp",
    "https://omnesis.local:7600/mcp",
    "https://gateway.internal/mcp",
    "https://gateway.home.arpa/mcp",
    "https://[::1]:7600/mcp",
    "https://[fd12:3456::1]/mcp",
  ])("treats %s as private", (resource) => {
    expect(isPrivateAddress(resource)).toBe(true);
  });

  test.each([
    "https://gateway.example.org/mcp",
    "https://studio.tail-example.ts.net/mcp",
    "https://172.32.0.1/mcp",
    "https://100.128.0.1/mcp",
    "https://8.8.8.8/mcp",
  ])("cannot tell that %s is private", (resource) => {
    expect(isPrivateAddress(resource)).toBe(false);
  });
});


describe("connection app logos", () => {
  test.each([
    ["ChatGPT", "chatgpt"], ["  CHATGPT Desktop  ", "chatgpt"],
    ["OpenAI", "chatgpt"], ["OpenAI Codex", "chatgpt"],
    ["Codex CLI", "codex"], ["codex_cli_rs", "codex"],
    ["Claude", "claude-apps"], ["claude desktop", "claude-apps"],
    ["claude code", "claude-code"], ["claude-cli", "claude-code"],
    ["anthropic claude", "claude-apps"], ["claude code 2.0", "claude-apps"],
    ["google antigravity", "antigravity"], ["OpenClaw Agent", "openclaw"],
    ["hermes agent", "hermes"],
    ["Grok", "grok-bot"], ["Grok bot", "grok-bot"],
    ["grok_bot", "grok-bot"], ["GrokBot", "grok-bot"],
    ["Muse", "muse"],
  ])("reuses the setup logo for %s", (name, id) => {
    expect(agentIconForApp(name)).toBe(AGENT_ICONS[id]);
  });

  test.each([null, undefined, "", "Guv", "Fictional reader", "My ChatGPT helper", "Claudeish", "OpenAIish", "Grokish", "my grok helper"])(
    "leaves unrecognized names text-only: %s", (name) => {
      expect(agentIconForApp(name)).toBeNull();
    },
  );
});

describe("the trust step on another computer at home", () => {
  test("names the file by what it is, and says when it is an authority", () => {
    expect(homeTrustStep("NODE_EXTRA_CA_CERTS", { kind: "mkcert" })).toMatchObject({
      value: 'export NODE_EXTRA_CA_CERTS="$HOME/omnesis-gateway-ca.pem"',
      file: "~/omnesis-gateway-ca.pem",
      download: "omnesis-gateway-ca.pem",
      authority: true,
    });
    for (const certificate of [{ kind: "self-signed" }, null]) {
      const step = homeTrustStep("SSL_CERT_FILE", certificate);
      expect(step).toMatchObject({ variable: "SSL_CERT_FILE", file: "~/omnesis-gateway.pem" });
      expect(step).not.toHaveProperty("authority");
    }
  });
});
