// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// How each common agent adds this gateway, with this gateway's own values
// filled in, and where the public docs explain that agent's setup. An agent
// that runs on the user's machine gets commands to paste into a terminal; one
// configured in a web or desktop settings page gets a note that points back at
// the address the dialog already shows. Sign-in is always the agent's own
// OAuth flow, so nothing here carries a credential.

import { AGENT_ICONS } from "./agent-brand.js";
import { DOCS, hostedClientAddress, localClientAddress, tailscaleNeeded } from "./public-address.js";
import { awayChoices, harnessAddress } from "./agent-location.js";

export { isPrivateAddress, usesNonStandardPort } from "./public-address.js";

const SERVER_NAME = "omnesis";

const DEVELOPER_MODE_GUIDE = "https://developers.openai.com/api/docs/guides/developer-mode";
export const PUBLISH_DOCS = {
  certificates: `${DOCS}/setup#certificates`,
  trust: `${DOCS}/connect#trust-certificate`,
};

/** The step before an agent's commands that tells it to trust the gateway's certificate. */
export const TRUST_STEP_LABEL = "Trust this gateway's certificate first";

/** POSIX-shell single quoting, so a value can never split a pasted command. */
function shellQuote(value) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/u.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Whether the gateway's main address serves a certificate agents do not trust
 * out of the box. Only an explicit answer counts: a gateway that does not say
 * leaves every agent's setup in place.
 */
export function servesUntrustedCertificate(oauth) {
  const main = oauth.resources?.find((entry) => entry.resource === oauth.resource);
  return main?.publiclyTrusted === false;
}

/**
 * Whether the main address is still getting its publicly trusted certificate:
 * a Tailscale name or relay address the gateway was just given. Agents that
 * require a public certificate wait for it rather than for the owner.
 */
export function mainCertificatePending(oauth) {
  const main = oauth.resources?.find((entry) => entry.resource === oauth.resource);
  return main?.certificatePending === true;
}

/**
 * The gateway's own certificate, as the overview describes it, when the main
 * address presents it. A proxy in front with a certificate of its own makes
 * the gateway's certificate, and the file that vouches for it, beside the
 * point for an agent that dials that address.
 */
export function mainAddressCertificate(oauth) {
  const main = oauth.resources?.find((entry) => entry.resource === oauth.resource);
  return main?.servedByGateway ? (oauth.certificate ?? null) : null;
}

/**
 * Whether the certificate at the main address names it. One that does not is
 * refused there even by a client told to trust it. Only an explicit "no"
 * counts: a gateway that does not say is taken to serve one that does.
 */
function certificateNamesAddress(oauth) {
  const main = oauth.resources?.find((entry) => entry.resource === oauth.resource);
  return main?.namesAddress !== false;
}

/**
 * The file an agent trusts this gateway's certificate by, when the gateway
 * names one of a kind the agent accepts: `agent.certificateTrust.kinds` lists
 * the certificate kinds its trust setting works for.
 */
function agentTrustFile(agent, certificate) {
  if (!agent.certificateTrust || !certificate?.trustFile) return null;
  return agent.certificateTrust.kinds.includes(certificate.kind) ? certificate.trustFile : null;
}

/**
 * The addresses an agent machine can pair against: every MCP resource the
 * gateway accepts, without its `/mcp`. The gateway's own listener comes first,
 * then any other address that presents its certificate — a proxy in front of
 * it that serves the same one — because the machine can check the gateway's
 * certificate at either; proxies with their own certificate come after them,
 * and last the addresses whose certificate does not name them, which the
 * machine refuses.
 */
export function harnessAddresses(oauth) {
  const resources = oauth.resources?.length
    ? oauth.resources
    : [{ resource: oauth.resource, servedByGateway: false, direct: false }];
  const rank = (address) =>
    Number(address.namesAddress !== false) * 4 + Number(address.direct) * 2 + Number(address.servedByGateway);
  return [...resources]
    .sort((left, right) => rank(right) - rank(left))
    .map(harnessAddress);
}

/**
 * The agent devices a managed integration's card can reconnect: the paired
 * devices of that harness, most recently active first.
 *
 * @param {Array<{ id: string, kind: string, capabilities?: { agentIntegration?: { harness?: string } }, lastSeenAt?: number | null, pairedAt?: number }>} devices
 * @param {string} harness
 */
export function reconnectableHarnessDevices(devices, harness) {
  const activity = (device) => device.lastSeenAt ?? device.pairedAt ?? 0;
  return devices
    .filter(
      (device) =>
        device.kind === "agent" && device.capabilities?.agentIntegration?.harness === harness,
    )
    .sort((a, b) => activity(b) - activity(a));
}

function harnessCommands(harness, oauth, address, pairingCode) {
  const flags = [
    `--gateway-url ${shellQuote(address.gatewayUrl)}`,
    ...(pairingCode ? [`--code ${shellQuote(pairingCode)}`] : []),
    ...(address.servedByGateway && oauth.tlsFingerprintSha256
      ? [`--trust-fingerprint sha256:${oauth.tlsFingerprintSha256}`]
      : []),
  ].join(" ");
  return [
    {
      label: "Omnesis not installed",
      value: `curl -fsSL https://omnesis.dev/install.sh | sh -s -- --${harness} ${flags}`,
    },
    { label: "Omnesis CLI installed", value: `omnesis connect ${harness} ${flags}` },
  ];
}

/**
 * The agents the Connect dialog offers, in grid order.
 *
 * - `icon` is a bundled image under /portal/img/agents/ or a provider logo the
 *   gateway serves.
 * - `commands` may be empty for agents configured outside a terminal; with
 *   `alternatives`, they are ways to do the same thing and the user picks one.
 * - `note` is a list of text parts: a string, `{ code }` for a command name,
 *   or `{ href, text }` for a link. `headless`, when present, says how to
 *   finish the sign-in on a machine without a browser, with an optional
 *   command to run there.
 * - `needsPublicAddress` marks agents that reach the gateway from the Internet,
 *   and `standardPortOnly` those that only dial port 443. Each gets an
 *   `addressNotice` (see `hostedClientAddress`): whether it can use the
 *   address, and the notice shown with it. With an address such an agent
 *   cannot reach, it is `blocked` and has no commands or instructions,
 *   because none of them could work. Any other agent gets an `addressNotice`,
 *   and is `blocked`, only for an Omnesis address that cannot be used right
 *   now, or one that says its computer has to be on the owner's Tailscale
 *   network (see `localClientAddress`).
 * - `needsTrustedCertificate` marks agents that only accept a certificate an
 *   authority they trust issued. Where the gateway's address serves one no
 *   public authority issued, the agent is `blocked` too, unless
 *   `certificateTrust` names the setting that makes it trust the file the
 *   gateway offers for its kind of certificate: then the agent gets a
 *   `trustStep`, a command to run before its own. The file is only offered
 *   where the main address presents the gateway's own certificate, and only
 *   where that certificate names the address.
 * - `pairs` marks the managed integrations, which pair the machine they run on
 *   as an agent device before signing in. They trust the gateway's own
 *   certificate by its fingerprint, but refuse an address it does not name:
 *   there the agent is `blocked`, with that address's host in `unnamedHost`.
 *
 * `location` is where the agent runs (see `agent-location.js`). On this
 * computer or another one at home, the agents that connect from their
 * vendor's servers are left out: they could never reach those addresses. On
 * another computer at home the trust step names the file the owner downloads
 * from the dialog and saves there, since the gateway's own copy is on another
 * machine.
 *
 * @param {{ resource: string, resources?: Array<{ resource: string, servedByGateway: boolean, direct: boolean, publiclyTrusted?: boolean, certificatePending?: boolean, namesAddress?: boolean, pairsOnTailnetOnly?: boolean }>, tlsFingerprintSha256?: string | null, certificate?: { kind: string, trustFile: string | null } | null }} oauth
 * @param {{ harnessAddress?: { gatewayUrl: string, servedByGateway: boolean, direct: boolean, namesAddress?: boolean, pairsOnTailnetOnly?: boolean }, pairingCode?: string, relay?: { state: string, url?: string }, tailscale?: { state: string, url?: string }, location?: "machine" | "home" | "away" }} [options]
 *   `oauth.resource` is the address selected in the dialog, `relay` the
 *   gateway's relay-hosted address, from `relayPublicAddress`, and `tailscale`
 *   its Tailscale device's address, from `tailscalePublicAddress`.
 */
export function agentSetups(oauth, { harnessAddress: pairsAt, pairingCode, relay, tailscale, location = "away" } = {}) {
  const url = shellQuote(oauth.resource);
  const address = pairsAt ?? harnessAddresses(oauth)[0];
  const untrustedCertificate = servesUntrustedCertificate(oauth);
  const agents = [
    {
      id: "claude-code",
      name: "Claude Code",
      icon: AGENT_ICONS["claude-code"],
      commands: [
        {
          label: "Install the plugin (recommended)",
          value: `claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude && claude plugin install omnesis@omnesis --config omnesis_mcp_url=${url}`,
        },
        {
          label: "Only add the server",
          value: `claude mcp add --transport http --scope user ${SERVER_NAME} ${url}`,
        },
      ],
      note: [
        "Then run ",
        { code: "/mcp" },
        " in Claude Code, select omnesis and choose Authenticate. The plugin adds the same server plus skills that teach Claude to use Omnesis.",
      ],
      headless: {
        note: [
          "Claude Code prints a sign-in link. Open it on a device with a browser and approve, then paste the address that browser lands on into Claude Code, even if the page does not load.",
        ],
      },
      alternatives: true,
      // See #168 — planned: a per-install local CA so this agent can trust a self-signed gateway.
      needsTrustedCertificate: "Claude Code only accepts a certificate issued by an authority it trusts",
      // Node adds the file to its authorities; a self-signed leaf is not one.
      certificateTrust: { variable: "NODE_EXTRA_CA_CERTS", kinds: ["mkcert"] },
      docs: `${DOCS}/connect#claude-code`,
    },
    {
      id: "codex",
      name: "Codex",
      icon: AGENT_ICONS["codex"],
      commands: [
        {
          label: "1) Add the server",
          value: `codex mcp add ${SERVER_NAME} --url ${url} --oauth-resource ${url}`,
        },
        {
          label: "2) Recommended: add the skills that teach Codex to use Omnesis",
          value:
            "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis && codex plugin add omnesis@omnesis",
        },
      ],
      note: [
        "Needs Codex 0.147 or later: check with ",
        { code: "codex --version" },
        " and run ",
        { code: "codex update" },
        " if it is older. Codex opens the sign-in as soon as you add the server. The plugin carries guidance only, so it needs the server either way. Start a new thread afterwards.",
      ],
      headless: {
        note: [
          "Adding the server starts a sign-in that cannot finish here. Once Codex says the server is added, press Ctrl+C and sign in with the command below: open the link it prints on a device with a browser, approve, then paste the address that browser lands on, even if the page does not load.",
        ],
        command: `codex mcp login ${SERVER_NAME} --no-browser`,
      },
      needsTrustedCertificate: "Codex only accepts a certificate issued by an authority it trusts",
      // OpenSSL-based programs such as curl and Python take SSL_CERT_FILE as
      // the only authorities they trust, so it is kept to Codex's own command
      // rather than every shell.
      // SSL_CERT_FILE may replace the authorities Codex trusts rather than add to them,
      // which could cut it off from its own service (#168), so it is not offered for a
      // computer other than the gateway's until that is shown not to happen.
      certificateTrust: { variable: "SSL_CERT_FILE", kinds: ["mkcert", "self-signed"], gatewayComputerOnly: true },
      docs: `${DOCS}/connect#codex`,
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      icon: AGENT_ICONS["chatgpt"],
      commands: [],
      note: [
        "In ChatGPT on the web, turn on ",
        { href: DEVELOPER_MODE_GUIDE, text: "developer mode" },
        " and create an app for a remote MCP server with the address above and OAuth authentication.",
      ],
      needsPublicAddress: "ChatGPT connects from OpenAI's servers",
      standardPortOnly: "ChatGPT connects only on the standard HTTPS port, 443",
      docs: `${DOCS}/connect#chatgpt`,
    },
    {
      id: "claude-apps",
      name: "Claude apps",
      icon: AGENT_ICONS["claude-apps"],
      commands: [],
      note: [
        "On claude.ai or in the Claude desktop app, open Customize → Connectors and add a custom connector with the address above.",
      ],
      needsPublicAddress: "Claude connects from Anthropic's servers",
      docs: `${DOCS}/connect#claude-desktop`,
    },
    {
      id: "grok-bot",
      name: "Grok bot",
      icon: AGENT_ICONS["grok-bot"],
      commands: [{
        label: "Paste this into Grok bot",
        value: `Please connect to Omnesis using my MCP server at ${oauth.resource} and authenticate with OAuth.`,
      }],
      note: [],
      needsPublicAddress: "Grok connects from xAI's servers",
      docs: `${DOCS}/connect#grok-bot`,
    },
    {
      id: "muse",
      name: "Muse",
      icon: AGENT_ICONS["muse"],
      commands: [{
        label: "Paste this into Muse",
        value: `Please install this MCP server in Muse: ${oauth.resource} (Omnesis). Authenticate with OAuth.`,
      }],
      note: [],
      needsPublicAddress: "Muse connects from Meta's servers",
      docs: `${DOCS}/connect#muse`,
    },
    {
      id: "antigravity",
      name: "Antigravity",
      icon: AGENT_ICONS["antigravity"],
      commands: [{ label: "Add the server", value: `agy mcp add ${SERVER_NAME} ${url}` }],
      note: [
        "Then run ",
        { code: "/mcp" },
        " in Antigravity CLI, select omnesis and choose Authenticate, then approve in the browser that opens, or open the link it prints on any device. After you approve, the browser opens an Antigravity page with an authorization code: copy it and paste it into Antigravity.",
      ],
      // It takes authorities from the system's store alone, so no setting of its own helps.
      needsTrustedCertificate: "Antigravity only accepts a certificate issued by an authority it trusts",
      docs: `${DOCS}/connect#antigravity`,
    },
    {
      id: "openclaw",
      name: "OpenClaw",
      icon: AGENT_ICONS["openclaw"],
      commands: harnessCommands("openclaw", oauth, address, pairingCode),
      note: ["Run it on the machine that runs OpenClaw. It restarts OpenClaw once the plugin is installed, asking first."],
      alternatives: true,
      pairs: true,
      docs: `${DOCS}/connect#harness-install`,
    },
    {
      id: "hermes",
      name: "Hermes",
      icon: AGENT_ICONS["hermes"],
      commands: harnessCommands("hermes", oauth, address, pairingCode),
      note: ["Run it on the machine that runs Hermes. It restarts Hermes once the plugin is installed, asking first."],
      alternatives: true,
      pairs: true,
      docs: `${DOCS}/connect#harness-install`,
    },
  ];
  // Away from home the loopback address is no alternative: it is this computer's own.
  const choices = awayChoices(oauth, relay, tailscale);
  const reachable = location === "away" ? agents : agents.filter((agent) => !agent.needsPublicAddress);
  return reachable.map((listed) => {
    // Addresses at home need no notice about the relay or publishing: the dialog says what they are.
    const addressNotice = listed.needsPublicAddress
      ? hostedClientAddress(listed, oauth.resource, relay, choices)
      : location === "away"
        ? localClientAddress(listed, oauth.resource, relay, choices, address)
        : // The address that stands in for this computer's own may be on the Tailscale network.
          address.pairsOnTailnetOnly && (listed.pairs || oauth.resource.startsWith("https:"))
          ? tailscaleNeeded(listed)
          : null;
    const agent = addressNotice ? { ...listed, addressNotice } : listed;
    const blocked = { ...agent, blocked: true, commands: [], alternatives: false, note: [], headless: undefined };
    // An address that does not answer says nothing about the certificate behind it.
    if (addressNotice && !addressNotice.usable) return blocked;
    if (agent.pairs && address.namesAddress === false)
      return { ...blocked, addressNotice: undefined, unnamedHost: new URL(address.gatewayUrl).hostname };
    const trustable =
      certificateNamesAddress(oauth) &&
      (location !== "home" || !agent.certificateTrust?.gatewayComputerOnly);
    const trustFile =
      untrustedCertificate && trustable ? agentTrustFile(agent, mainAddressCertificate(oauth)) : null;
    if (agent.needsTrustedCertificate && untrustedCertificate && !trustFile)
      return { ...blocked, addressNotice: undefined };
    if (!trustFile) return agent;
    const { variable } = agent.certificateTrust;
    if (location === "home") return { ...agent, trustStep: homeTrustStep(variable, oauth.certificate) };
    return {
      ...agent,
      trustStep: {
        label: TRUST_STEP_LABEL,
        value: `export ${variable}=${shellQuote(trustFile)}`,
        variable,
        file: trustFile,
      },
    };
  });
}

/** The trust step on another computer at home, where the owner saves the downloaded file. */
export function homeTrustStep(variable, certificate) {
  const saved = downloadedTrustFile(certificate);
  return {
    label: TRUST_STEP_LABEL,
    value: `export ${variable}="$HOME/${saved}"`,
    variable,
    file: `~/${saved}`,
    download: saved,
    // mkcert's authority vouches for every certificate it makes, not this gateway's alone.
    ...(certificate?.kind === "mkcert" ? { authority: true } : {}),
  };
}

/** Where the dialog serves the gateway's trust file for an agent on another computer. */
export const CERTIFICATE_DOWNLOAD = "/portal/api/access/certificate";

/**
 * The name the downloaded trust file has, which the trust step on another
 * computer expects in the home folder: mkcert's authority, or the gateway's
 * own certificate.
 */
export function downloadedTrustFile(certificate) {
  return certificate?.kind === "mkcert" ? "omnesis-gateway-ca.pem" : "omnesis-gateway.pem";
}
