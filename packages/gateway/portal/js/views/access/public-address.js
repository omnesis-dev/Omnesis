// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The addresses the connect dialog can give an agent, and what the page says
// about the one that is selected. An agent that connects from its vendor's
// servers needs an address the Internet can reach: one the owner published
// themselves, the Omnesis address the optional cloud relay gives the gateway,
// or the public address of the gateway's own Tailscale device. Each of these
// only adds a choice: a gateway with all three offers all three.
//
// Every agent's notice comes from `hostedClientAddress` or
// `localClientAddress`, so the same situation reads the same for each of them.
// Without the relay, the Tailscale device (`state: "none"`) or Tailscale on the
// gateway's computer there is nothing to pick.
//
// Text is a list of parts: a string, `{ strong }`, `{ href, text }` for a docs
// link, or `{ route, text }` for a link inside the portal.

import { useEffect, useState } from "preact/hooks";
import { ACCOUNT_PAGE, HOST_TAILSCALE_PAGE, MCP_PAGE, OWN_ADDRESS_PAGE, RELAY_PAGE, TAILSCALE_PAGE } from "../remote-access/manage.js";

import { relayManagement } from "../../lib/cloud-relay-api.js";
import { t } from "../../lib/i18n.js";
import { getTailscale } from "../../lib/tailscale-api.js";

/** The gateway does not serve the docs; these are the published pages. */
export const DOCS = "https://omnesis.dev/docs";

/** Where remote access is turned on, and where a gateway connects to an Omnesis account. */
export const ACCOUNT_SETTINGS_ROUTE = ACCOUNT_PAGE;
const ACCOUNT_SETTINGS = { route: ACCOUNT_PAGE, text: "Settings, Connectivity" };
/** Where the relay's own problems and its on/off switch are. */
const RELAY_SETTINGS = { route: RELAY_PAGE, text: "Settings, Connectivity" };
/** Where the gateway's own Tailscale device and its public address are managed. */
export const TAILSCALE_SETTINGS_ROUTE = TAILSCALE_PAGE;
const TAILSCALE_SETTINGS = { route: TAILSCALE_PAGE, text: "Settings, Connectivity" };

/** Where the MCP server is put on the Internet, address by address. */
const MCP_SETTINGS = { route: MCP_PAGE, text: "Settings, MCP server" };

const PRIVATE_SUFFIXES = [".local", ".internal", ".lan", ".home.arpa", ".localhost"];

/**
 * Whether an address can only be reached from the gateway's own networks:
 * loopback, link-local, RFC 1918, carrier-grade NAT (which is where Tailscale
 * addresses live), IPv6 unique-local, and the reserved private DNS suffixes.
 * A public-looking name may still be unpublished; that the gateway cannot see.
 */
export function isPrivateAddress(resource) {
  let host;
  try {
    host = new URL(resource).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    return v6 === "::1" || /^f[cd]/u.test(v6) || /^fe[89ab]/u.test(v6);
  }
  return false;
}

/** Whether an https address names a port other than 443. */
export function usesNonStandardPort(resource) {
  try {
    return new URL(resource).port !== "";
  } catch {
    return false;
  }
}

function isLoopbackAddress(resource) {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(resource).hostname);
  } catch {
    return false;
  }
}

function httpsAddress(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? `${url.origin}${url.pathname}`
      : null;
  } catch {
    return null;
  }
}

function sameAddress(left, right) {
  const [a, b] = [httpsAddress(left), httpsAddress(right)];
  return a !== null && a === b;
}

function originOf(value) {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Whether the address the dialog leads with only works on the gateway's own
 * machine. The gateway marks every overview without a configured public URL,
 * including one whose address is the relay's, so the address itself decides.
 */
export function leadsWithLocalAddress(oauth) {
  return Boolean(oauth?.loopbackOnly) && isLoopbackAddress(oauth.resource);
}

export const NO_RELAY = Object.freeze({ state: "none" });

/**
 * The gateway's relay-hosted public address, from `GET /admin/cloud-relay`:
 *
 * - `none`: its status is unknown, or this installation cannot connect to an
 *   account. Nothing about the relay is shown.
 * - `not-connected`: the gateway can connect and has no public address yet.
 * - `ready`: `url` answers from the Internet.
 * - `checking`: connected, and the gateway is still confirming `url` answers.
 * - `off`: the gateway keeps `url`, with remote access turned off.
 * - `disconnected`: remote access is on and the relay connection is down.
 * - `unreachable`: connected, and `url` did not answer the gateway's check.
 *
 * An address the gateway does not list among the resources it authorizes is
 * never offered: a sign-in against it would be refused.
 *
 * @param {object | null} status the relay management status, when it was read
 * @param {{ resource: string, resources?: Array<{ resource: string }> } | null} oauth
 */
export function relayPublicAddress(status, oauth) {
  if (!status) return NO_RELAY;
  const url = httpsAddress(status.publicMcp?.url);
  if (!url) return status.serviceConfigured === true ? { state: "not-connected" } : NO_RELAY;
  const authorized = oauth?.resources?.length ? oauth.resources : [{ resource: oauth?.resource }];
  if (!authorized.some((entry) => sameAddress(entry.resource, url))) return NO_RELAY;
  if (!status.enabled) return { state: "off", url };
  if (status.publicMcp.ready === true) return { state: "ready", url };
  if (status.publicMcp.lastError) return { state: "unreachable", url };
  return { state: status.tunnel?.state === "online" ? "checking" : "disconnected", url };
}

export const NO_TAILSCALE = Object.freeze({ state: "none" });

/**
 * The address of the gateway's own Tailscale device, from `GET /admin/tailscale`:
 *
 * - `none`: the feature is off, its state is unknown, or the device is not on
 *   the network. Nothing about it is shown.
 * - `on`: `url` is also the device's public address and answers from the Internet.
 * - `starting`: the public address is being opened.
 * - `refused`: the owner asked for it and Tailscale does not allow it yet
 *   (Funnel not enabled for the tailnet, or unavailable).
 * - `off`: `url` answers only on the owner's Tailscale network.
 *
 * `url` is the agent address the gateway authorizes on the device's origin;
 * an origin the gateway does not authorize is never offered.
 *
 * @param {boolean} tailscaleEmbed whether the gateway advertises the feature
 * @param {object | null} state the device's state, when it was read
 * @param {{ resource: string, resources?: Array<{ resource: string }> } | null} oauth
 */
export function tailscalePublicAddress(tailscaleEmbed, state, oauth) {
  if (!tailscaleEmbed || !state || state.connection !== "connected") return NO_TAILSCALE;
  const origin = originOf(state.url);
  if (!origin) return NO_TAILSCALE;
  const authorized = oauth?.resources?.length ? oauth.resources : [{ resource: oauth?.resource }];
  const url = authorized.map((entry) => entry.resource).find((resource) => originOf(resource) === origin);
  if (!url) return NO_TAILSCALE;
  const publicState = state.public?.state;
  if (publicState === "on" || publicState === "starting") return { state: publicState, url };
  if (publicState === "needs-enable" || publicState === "unavailable") return { state: "refused", url };
  return { state: "off", url };
}

/** Why the Tailscale device's address cannot serve an agent on the Internet, and what to do. */
const TAILSCALE_PRIVATE = {
  off: {
    lead: "This gateway's Tailscale device has an address.",
    headline: "This address only answers on your Tailscale network.",
    action: ["Put its MCP server on the Internet in ", MCP_SETTINGS, "."],
  },
  starting: {
    headline: "This address's public access is still opening.",
    action: ["This takes up to a minute. Follow it in ", TAILSCALE_SETTINGS, "."],
  },
  refused: {
    headline: "Tailscale is not letting this address be public yet.",
    action: ["See what it needs in ", TAILSCALE_SETTINGS, "."],
  },
};

/** Why this computer's Tailscale address cannot serve an agent on the Internet, and what to do. */
const HOST_PRIVATE = {
  lead: "Tailscale on this computer has an address.",
  headline: "This address only answers on your Tailscale network.",
  action: ["Put its MCP server on the Internet in ", MCP_SETTINGS, "."],
};

/** The same computer's address at another port, while the one Tailscale publishes is on the Internet. */
const HOST_PRIVATE_PORT = { headline: HOST_PRIVATE.headline };

/**
 * What is wrong with an Omnesis address that cannot be used right now, how its
 * choice is marked, and what to do about it.
 */
const RELAY_UNAVAILABLE = {
  off: {
    marker: "turned off",
    headline: "Remote access is turned off.",
    action: ["Turn it on in ", RELAY_SETTINGS, "."],
  },
  checking: {
    marker: "being checked",
    headline: "This gateway's Omnesis address is still being checked.",
    action: ["This takes up to a minute. Follow it in ", RELAY_SETTINGS, "."],
  },
  disconnected: {
    marker: "not connected",
    headline: "Remote access is not connected right now.",
    action: ["Check it in ", RELAY_SETTINGS, "."],
  },
  unreachable: {
    marker: "not reachable",
    headline: "This gateway's Omnesis address could not be reached.",
    action: ["Check the relay in ", RELAY_SETTINGS, "."],
  },
};

/** Publishing the gateway yourself, from Settings → Connectivity. */
const PUBLISH_IT_YOURSELF = [
  "Publish the gateway with ",
  { route: HOST_TAILSCALE_PAGE, text: "Tailscale on this computer" },
  " or ",
  { route: OWN_ADDRESS_PAGE, text: "a domain of your own" },
  ", in Settings, Connectivity.",
];

const CONNECT_AN_ACCOUNT = [
  "Or connect this gateway to an Omnesis account in ",
  ACCOUNT_SETTINGS,
  " to give it a public address.",
];

const PICK_ANOTHER = ["Pick another address from the list above."];
const OR_PICK_ANOTHER = ["Or pick another address from the list above."];

/**
 * One address the gateway authorizes, as the dialog's list names it:
 *
 * - `relay`: the Omnesis address, with `problem` when it cannot be used now.
 * - `tailscale`: the Tailscale device's address while its public address is on.
 * - `tailnet`: the Tailscale device's address, reachable only on the owner's
 *   Tailscale network for now, with `private` saying why and, where the owner
 *   can change that, what to do.
 * - `public`: an address the owner published themselves, or this computer's
 *   Tailscale address while its MCP server is on the Internet (`published`).
 * - `network` and `machine`: reachable only from the gateway's networks, or
 *   only on its own machine.
 */
function describeAddress(resource, relay, tailscale = NO_TAILSCALE, entry = null, hostPublished = false) {
  if (relay.url !== undefined && sameAddress(resource, relay.url)) {
    const problem = RELAY_UNAVAILABLE[relay.state];
    return {
      resource,
      kind: "relay",
      // The state leads, so a closed list that cuts a long address short still shows it.
      text: `Omnesis address (${problem ? problem.marker : "remote access"}): ${resource}`,
      ...(problem ? { problem } : {}),
    };
  }
  if (tailscale.url !== undefined && sameAddress(resource, tailscale.url)) {
    return tailscale.state === "on"
      ? { resource, kind: "tailscale", text: `Tailscale public address: ${resource}` }
      : {
          resource,
          kind: "tailnet",
          text: `Tailscale network only: ${resource}`,
          private: TAILSCALE_PRIVATE[tailscale.state],
        };
  }
  if (isLoopbackAddress(resource)) {
    return { resource, kind: "machine", text: `This machine only: ${resource}` };
  }
  // This computer's Tailscale address: kept to the owner's Tailscale network, or published.
  if (entry?.tailscaleHost === "private") {
    return {
      resource,
      kind: "tailnet",
      text: `Tailscale network only: ${resource}`,
      private: hostPublished ? HOST_PRIVATE_PORT : HOST_PRIVATE,
    };
  }
  if (entry?.tailscaleHost === "public") {
    return { resource, kind: "public", published: true, text: `Tailscale on this computer, public: ${resource}` };
  }
  return isPrivateAddress(resource)
    ? { resource, kind: "network", text: `This network only: ${resource}` }
    : { resource, kind: "public", text: `Your public address: ${resource}` };
}

/**
 * The addresses the dialog can give an agent: every MCP resource the gateway
 * authorizes, the one it leads with first.
 *
 * - `selectable` says the person picks between them. That takes more than one
 *   address, and the relay or a Tailscale address among them.
 * - `initial` is the address selected until they pick: one the owner
 *   published themselves, since that is their explicit choice and the agents
 *   they already connected use it; else a ready Omnesis address; else the
 *   Tailscale device's public address; else the one the gateway leads with.
 * - `tailscale` is the Tailscale device's address as given, for the notices.
 *
 * @param {{ resource: string, resources?: Array<{ resource: string, tailscaleHost?: "private" | "public" }> }} oauth
 * @param {{ state: string, url?: string }} [relay] from `relayPublicAddress`
 * @param {{ state: string, url?: string }} [tailscale] from `tailscalePublicAddress`
 */
export function addressChoices(oauth, relay = NO_RELAY, tailscale = NO_TAILSCALE) {
  const resources = [...new Set([oauth.resource, ...(oauth.resources ?? []).map((entry) => entry.resource)])];
  const entries = oauth.resources ?? [];
  const hostPublished = entries.some((entry) => entry.tailscaleHost === "public");
  const options = resources.map((resource) =>
    describeAddress(
      resource,
      relay,
      tailscale,
      entries.find((entry) => sameAddress(entry.resource, resource)),
      hostPublished,
    ),
  );
  const managed =
    relay.state !== "none" || tailscale.state !== "none" || entries.some((entry) => entry.tailscaleHost);
  const selectable = managed && options.length > 1;
  const preferred = selectable
    ? (options.find((option) => option.kind === "public") ??
      options.find((option) => option.kind === "relay" && !option.problem) ??
      options.find((option) => option.kind === "tailscale"))
    : undefined;
  return { options, selectable, initial: preferred?.resource ?? oauth.resource, tailscale };
}

/** The selected address as the dialog's list describes it. */
function selectedAddress(resource, relay, choices) {
  return (
    choices.options.find((option) => sameAddress(option.resource, resource)) ??
    describeAddress(resource, relay, choices.tailscale)
  );
}

/** Whether an agent that dials in from the Internet can use an address right now. */
function hostedClientCanUse(agent, option) {
  if (agent.standardPortOnly && usesNonStandardPort(option.resource)) return false;
  return option.kind === "public" || option.kind === "tailscale" || (option.kind === "relay" && !option.problem);
}

/** What an address means for an agent that dials in from the Internet. */
function ownAddress(agent, resource) {
  if (isPrivateAddress(resource)) {
    return {
      reachable: false,
      text: [
        { strong: "This address is private." },
        ` ${agent.needsPublicAddress}, so it cannot reach this gateway until you publish it.`,
      ],
    };
  }
  if (agent.standardPortOnly && usesNonStandardPort(resource)) {
    return {
      reachable: false,
      text: [
        { strong: `This address uses port ${new URL(resource).port}.` },
        ` ${agent.standardPortOnly}, so it cannot reach this gateway there.`,
      ],
    };
  }
  return {
    reachable: true,
    text: [
      `${agent.needsPublicAddress}, so the address above must be reachable from the Internet${agent.standardPortOnly ? " on port 443" : ""}.`,
    ],
  };
}

/**
 * Whether an agent that connects from its vendor's servers can use the
 * selected address, and the notice shown with it.
 *
 * - `usable` is false when the agent cannot connect with this address now.
 * - `notice.paragraphs` is the text, and `notice.warning` marks it as a problem.
 *
 * An Omnesis address that cannot be used right now is explained and points
 * at the account settings. An address the agent cannot reach points at
 * another one in the list when one would work, then at an Omnesis address
 * that only needs turning on, and only without either at publishing the
 * gateway.
 *
 * @param {{ needsPublicAddress: string, standardPortOnly?: string }} agent
 * @param {string} resource the selected address
 * @param {{ state: string, url?: string }} [relay] from `relayPublicAddress`
 * @param {{ options: Array<object>, selectable: boolean }} [choices] from `addressChoices`
 */
export function hostedClientAddress(agent, resource, relay = NO_RELAY, choices = { options: [], selectable: false }) {
  const selected = selectedAddress(resource, relay, choices);
  const others = choices.selectable
    ? choices.options.filter((option) => !sameAddress(option.resource, resource))
    : [];
  const another = others.some((option) => hostedClientCanUse(agent, option));
  if (selected.problem) {
    return {
      usable: false,
      notice: {
        warning: true,
        paragraphs: [
          [
            { strong: selected.problem.headline },
            ` ${agent.needsPublicAddress}, so it cannot reach this address right now.`,
          ],
          selected.problem.action,
          ...(another ? [OR_PICK_ANOTHER] : []),
        ],
      },
    };
  }
  if (selected.kind === "tailnet") {
    return {
      usable: false,
      notice: {
        warning: true,
        paragraphs: [
          [
            { strong: selected.private.headline },
            ` ${agent.needsPublicAddress}, so it cannot reach this gateway there.`,
          ],
          ...(selected.private.action ? [selected.private.action] : []),
          ...(another ? [selected.private.action ? OR_PICK_ANOTHER : PICK_ANOTHER] : []),
          ...(another || selected.private.action ? [] : [PUBLISH_IT_YOURSELF]),
        ],
      },
    };
  }
  const own = ownAddress(agent, resource);
  // An address the gateway itself knows to be on the Internet needs no advice about publishing.
  if ((selected.kind === "relay" || selected.kind === "tailscale" || selected.published) && own.reachable) {
    return {
      usable: true,
      notice: {
        warning: false,
        paragraphs: [[`${agent.needsPublicAddress}, and this address is reachable from the Internet.`]],
      },
    };
  }
  const waiting = others.find((option) => option.problem)?.problem;
  const tailnet = others.find((option) => option.kind === "tailnet" && option.private.action)?.private;
  // The device's own address is the shortest way to a public one; with it, publishing the
  // gateway some other way goes unmentioned.
  const publish = [
    tailnet ? [`${tailnet.lead ?? "This gateway's Tailscale device has an address."} ${tailnet.headline} `, ...tailnet.action] : PUBLISH_IT_YOURSELF,
    ...(relay.state === "not-connected" ? [CONNECT_AN_ACCOUNT] : []),
  ];
  if (own.reachable) {
    // With an Omnesis or Tailscale address in the list, nothing more needs publishing.
    const managed = relay.url !== undefined || choices.tailscale?.url !== undefined;
    return {
      usable: true,
      notice: { warning: false, paragraphs: [own.text, ...(managed ? [] : publish)] },
    };
  }
  return {
    usable: false,
    notice: {
      warning: true,
      paragraphs: [
        own.text,
        ...(another
          ? [PICK_ANOTHER]
          : waiting
            ? [[`This gateway has an Omnesis address. ${waiting.headline} `, ...waiting.action]]
            : publish),
      ],
    },
  };
}

/** What an agent's own computer needs before it reaches an address on the owner's Tailscale network. */
export function tailscaleNeeded(agent) {
  return {
    usable: true,
    notice: {
      warning: false,
      paragraphs: [
        [t(agent.pairs ? "access.connect.tailscaleToPair" : "access.connect.tailscaleToConnect", { name: agent.name })],
      ],
    },
  };
}

/**
 * The notice for an agent on a computer of the owner's, which every address
 * suits except an Omnesis address that cannot be used right now. At an
 * address only the owner's Tailscale network reaches, that computer has to be
 * on it; an agent that pairs its machine needs that wherever `pairing` says
 * so, even where MCP itself is public. Null when there is nothing to say.
 *
 * @param {{ name: string, pairs?: boolean }} agent
 * @param {{ pairsOnTailnetOnly?: boolean }} [pairing] the address the agent's machine pairs at
 */
export function localClientAddress(
  agent,
  resource,
  relay = NO_RELAY,
  choices = { options: [], selectable: false },
  pairing = undefined,
) {
  const { problem, kind } = selectedAddress(resource, relay, choices);
  if (!problem) {
    const onTailnet = agent.pairs ? pairing?.pairsOnTailnetOnly === true : kind === "tailnet";
    return onTailnet ? tailscaleNeeded(agent) : null;
  }
  return {
    usable: false,
    notice: {
      warning: true,
      paragraphs: [
        [{ strong: problem.headline }, " This address does not answer right now."],
        problem.action,
        ...(choices.selectable ? [OR_PICK_ANOTHER] : []),
      ],
    },
  };
}

/**
 * What a page that leads with a localhost address says about hosted agents, or
 * null when neither the relay nor the Tailscale device changes anything and the
 * page keeps its own sentence. A working address is named first: the relay's,
 * then the device's; otherwise the relay's advice comes before the device's.
 */
export function hostedClientsHint(relay = NO_RELAY, tailscale = NO_TAILSCALE) {
  if (tailscale.state === "on" && relay.state !== "ready") {
    return ["ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Tailscale public address."];
  }
  if (relay.state === "none") {
    if (tailscale.state === "none") {
      return [
        "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address: publish the gateway with ",
        { route: HOST_TAILSCALE_PAGE, text: "Tailscale on this computer" },
        " or ",
        { route: OWN_ADDRESS_PAGE, text: "a domain of your own" },
        ".",
      ];
    }
    return [
      "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address. Putting the MCP server of this gateway's Tailscale device on the Internet, in ",
      MCP_SETTINGS,
      ", gives it one.",
    ];
  }
  if (relay.state === "not-connected") {
    return [
      "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address. Connecting this gateway to an Omnesis account in ",
      ACCOUNT_SETTINGS,
      " gives it one.",
    ];
  }
  const uses = "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address.";
  const unavailable = RELAY_UNAVAILABLE[relay.state];
  return unavailable ? [`${uses} ${unavailable.headline} `, ...unavailable.action] : [uses];
}

/** While the dialog is open the page follows the relay and the Tailscale device closely; otherwise with the overview. */
const RELAY_POLL_OPEN_MS = 5_000;
const RELAY_POLL_IDLE_MS = 30_000;

/**
 * The relay management status. A failed read keeps the last answer; before the
 * first one it is null.
 */
export function useRelayStatus(watching = false) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let current = true;
    const read = () => {
      relayManagement("")
        .then((next) => {
          if (current) setStatus(next);
        })
        .catch(() => {});
    };
    read();
    const timer = setInterval(
      () => {
        if (globalThis.document?.visibilityState !== "hidden") read();
      },
      watching ? RELAY_POLL_OPEN_MS : RELAY_POLL_IDLE_MS,
    );
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [watching]);
  return status;
}

/**
 * The gateway's own Tailscale device, read only where the gateway advertises
 * the feature. A failed read keeps the last answer; before the first one it is null.
 */
export function useTailscaleState(tailscaleEmbed, watching = false) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!tailscaleEmbed) {
      setState(null);
      return undefined;
    }
    let current = true;
    const read = () => {
      getTailscale()
        .then((next) => {
          if (current) setState(next);
        })
        .catch(() => {});
    };
    read();
    const timer = setInterval(
      () => {
        if (globalThis.document?.visibilityState !== "hidden") read();
      },
      watching ? RELAY_POLL_OPEN_MS : RELAY_POLL_IDLE_MS,
    );
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [tailscaleEmbed, watching]);
  return state;
}
