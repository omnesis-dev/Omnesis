// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";

import {
  ACCOUNT_SETTINGS_ROUTE,
  addressChoices as untypedAddressChoices,
  localClientAddress as untypedLocalClientAddress,
  hostedClientAddress as untypedHostedClientAddress,
  hostedClientsHint as untypedHostedClientsHint,
  isPrivateAddress,
  usesNonStandardPort,
  leadsWithLocalAddress,
  relayPublicAddress as untypedRelayPublicAddress,
  tailscalePublicAddress as untypedTailscalePublicAddress,
  // @ts-expect-error — portal modules are plain JS.
} from "./public-address.js";
// @ts-expect-error — portal modules are plain JS.
import { agentSetups as untypedAgentSetups } from "./client-setup.js";

type Part = string | { strong: string } | { href: string; text: string } | { route: string; text: string };
interface Relay {
  state: string;
  url?: string;
}
interface Notice {
  usable: boolean;
  notice: { warning: boolean; paragraphs: Part[][] };
}
interface Option {
  resource: string;
  kind: string;
  text: string;
}
interface Choices {
  options: Option[];
  selectable: boolean;
  initial: string;
}
interface Setup {
  id: string;
  blocked?: boolean;
  note: Part[];
  commands: Array<{ value: string }>;
  addressNotice?: Notice;
}
type Oauth = {
  resource: string;
  loopbackOnly?: boolean;
  resources?: Array<{ resource: string; tailscaleHost?: "private" | "public"; pairsOnTailnetOnly?: boolean }>;
};
type Agent = { needsPublicAddress: string; standardPortOnly?: string };

const relayPublicAddress = untypedRelayPublicAddress as (
  status: Record<string, unknown> | null,
  oauth: Oauth | null,
) => Relay;
const tailscalePublicAddress = untypedTailscalePublicAddress as (
  tailscaleEmbed: boolean,
  state: Record<string, unknown> | null,
  oauth: Oauth | null,
) => Relay;
const addressChoices = untypedAddressChoices as (oauth: Oauth, relay?: Relay, tailscale?: Relay) => Choices;
const hostedClientAddress = untypedHostedClientAddress as (
  agent: Agent,
  resource: string,
  relay?: Relay,
  choices?: Choices,
) => Notice;
const localClientAddress = untypedLocalClientAddress as (
  agent: { name: string; pairs?: boolean },
  resource: string,
  relay?: Relay,
  choices?: Choices,
  pairing?: { pairsOnTailnetOnly?: boolean },
) => Notice | null;
const hostedClientsHint = untypedHostedClientsHint as (relay?: Relay, tailscale?: Relay) => Part[] | null;
const agentSetups = untypedAgentSetups as (oauth: Oauth, options?: { relay?: Relay }) => Setup[];
const agentSetupsWithTailscale = untypedAgentSetups as (
  oauth: Oauth,
  options?: { relay?: Relay; tailscale?: Relay },
) => Setup[];
const NO_RELAY_FOR_TEST: Relay = { state: "none" };

const RELAY = "https://g-fictional.relay.example.test/mcp";
const TAILNET = "https://100.64.0.7:7600/mcp";
const LOCAL = "https://localhost:7600/mcp";
const OWN = "https://gateway.example.org/mcp";

const CLAUDE = { needsPublicAddress: "Claude connects from Anthropic's servers" };
const CHATGPT = {
  needsPublicAddress: "ChatGPT connects from OpenAI's servers",
  standardPortOnly: "ChatGPT connects only on the standard HTTPS port, 443",
};

function oauth(resource: string, others: string[] = [RELAY]): Oauth {
  return { resource, resources: [resource, ...others].map((entry) => ({ resource: entry })) };
}

function status(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    configured: true,
    serviceConfigured: true,
    enrollment: { state: "enrolled" },
    tunnel: { state: "online" },
    publicMcp: { ready: true, url: RELAY },
    ...overrides,
  };
}

function text(parts: Part[]): string {
  return parts
    .map((part) => (typeof part === "string" ? part : "strong" in part ? part.strong : part.text))
    .join("");
}
const paragraphs = (notice: Notice) => notice.notice.paragraphs.map(text);
const routes = (notice: Notice) =>
  notice.notice.paragraphs.flat().flatMap((part) => (typeof part === "object" && "route" in part ? [part.route] : []));
const links = (notice: Notice) =>
  notice.notice.paragraphs.flat().flatMap((part) => (typeof part === "object" && "href" in part ? [part.href] : []));

/** The notice for `resource` selected among the addresses of a gateway that leads with `lead`. */
function hosted(agent: Agent, resource: string, relay: Relay, lead = resource, others: string[] = [RELAY]) {
  return hostedClientAddress(agent, resource, relay, addressChoices(oauth(lead, others), relay));
}

const FUNNEL_PARAGRAPH = "Publish the gateway with Tailscale on this computer or a domain of your own, in Settings, Connectivity.";
/** The pages FUNNEL_PARAGRAPH links to, and where an unavailable relay is looked at. */
const PUBLISH_ROUTES = ["/portal/settings/host-tailscale", "/portal/settings/own-address"];
const RELAY_ROUTE = "/portal/settings/relay";

describe("relayPublicAddress", () => {
  test("shows nothing until the status has been read", () => {
    expect(relayPublicAddress(null, oauth(TAILNET))).toEqual({ state: "none" });
  });

  test("a gateway with no public address is not connected", () => {
    const unconnected = status({ enabled: false, configured: false, enrollment: { state: "unconfigured" }, tunnel: { state: "disabled" }, publicMcp: { ready: false } });
    expect(relayPublicAddress(unconnected, oauth(TAILNET, []))).toEqual({ state: "not-connected" });
  });

  test("a connection that never finished offers its reserved address nowhere", () => {
    // The gateway reports no address until it has registered, so there is none to offer.
    const unfinished = status({ enabled: false, unfinished: {}, enrollment: { state: "unconfigured" }, tunnel: { state: "disabled" }, publicMcp: { ready: false } });
    expect(relayPublicAddress(unfinished, oauth(TAILNET, []))).toEqual({ state: "not-connected" });
  });

  test("an installation that cannot connect to an account is offered nothing", () => {
    const unavailable = status({ enabled: false, serviceConfigured: false, publicMcp: { ready: false } });
    expect(relayPublicAddress(unavailable, oauth(TAILNET, []))).toEqual({ state: "none" });
  });

  test.each([
    ["ready", status()],
    ["checking", status({ publicMcp: { ready: false, url: RELAY } })],
    ["unreachable", status({ publicMcp: { ready: false, url: RELAY, lastError: "public-endpoint-unreachable" } })],
    ["disconnected", status({ tunnel: { state: "offline" }, publicMcp: { ready: false, url: RELAY } })],
    ["disconnected", status({ tunnel: { state: "connecting" }, publicMcp: { ready: false, url: RELAY } })],
    ["off", status({ enabled: false, tunnel: { state: "disabled" }, publicMcp: { ready: false, url: RELAY } })],
  ])("a connected gateway's public address is %s", (state, relayStatus) => {
    expect(relayPublicAddress(relayStatus, oauth(TAILNET))).toEqual({ state, url: RELAY });
  });

  test("remote access turned off outranks a stale ready answer", () => {
    expect(relayPublicAddress(status({ enabled: false }), oauth(TAILNET)).state).toBe("off");
  });

  test("never offers an address the gateway does not authorize", () => {
    expect(relayPublicAddress(status(), oauth(TAILNET, []))).toEqual({ state: "none" });
    expect(relayPublicAddress(status(), { resource: TAILNET })).toEqual({ state: "none" });
    expect(relayPublicAddress(status(), { resource: RELAY })).toEqual({ state: "ready", url: RELAY });
  });

  test("never offers an address that is not plain https", () => {
    const plain = status({ publicMcp: { ready: true, url: "http://g-fictional.relay.example.test/mcp" } });
    expect(relayPublicAddress(plain, oauth(TAILNET))).toEqual({ state: "not-connected" });
  });
});

const READY: Relay = { state: "ready", url: RELAY };
const UNAVAILABLE = [
  ["off", "turned off", "Remote access is turned off.", "Turn it on in Settings, Connectivity."],
  ["checking", "being checked", "This gateway's Omnesis address is still being checked.", "This takes up to a minute. Follow it in Settings, Connectivity."],
  ["disconnected", "not connected", "Remote access is not connected right now.", "Check it in Settings, Connectivity."],
  ["unreachable", "not reachable", "This gateway's Omnesis address could not be reached.", "Check the relay in Settings, Connectivity."],
] as const;
const PRIVATE_CLAUDE =
  "This address is private. Claude connects from Anthropic's servers, so it cannot reach this gateway until you publish it.";
const REACHABLE_CLAUDE =
  "Claude connects from Anthropic's servers, so the address above must be reachable from the Internet.";

describe("addressChoices", () => {
  test("without the relay there is one address shown and nothing to pick, however many the gateway lists", () => {
    expect(addressChoices({ resource: OWN })).toMatchObject({ selectable: false, initial: OWN });
    expect(addressChoices(oauth(TAILNET, [OWN]))).toMatchObject({ selectable: false, initial: TAILNET });
    expect(addressChoices(oauth(TAILNET, [OWN]), { state: "none" })).toMatchObject({ selectable: false, initial: TAILNET });
  });

  test("a single address is never a choice, whatever the relay says", () => {
    expect(addressChoices(oauth(RELAY, []), READY)).toMatchObject({ selectable: false, initial: RELAY });
    expect(addressChoices(oauth(TAILNET, []), { state: "not-connected" })).toMatchObject({ selectable: false, initial: TAILNET });
  });

  test("names each address plainly, the one the gateway leads with first and none twice", () => {
    const choices = addressChoices(
      { resource: LOCAL, resources: [OWN, RELAY, LOCAL, TAILNET].map((resource) => ({ resource })) },
      READY,
    );
    expect(choices.selectable).toBe(true);
    expect(choices.options.map((option) => [option.kind, option.text])).toEqual([
      ["machine", `This machine only: ${LOCAL}`],
      ["public", `Your public address: ${OWN}`],
      ["relay", `Omnesis address (remote access): ${RELAY}`],
      ["network", `This network only: ${TAILNET}`],
    ]);
  });

  test.each(UNAVAILABLE)("an Omnesis address that is %s stays in the list, marked", (state, marker) => {
    const choices = addressChoices(oauth(TAILNET), { state, url: RELAY });
    expect(choices.options[1]!.text).toBe(`Omnesis address (${marker}): ${RELAY}`);
    // Nothing that cannot work is selected on the person's behalf.
    expect(choices.initial).toBe(TAILNET);
  });

  test("starts on the owner's public address, else a ready Omnesis address, else the gateway's own lead", () => {
    expect(addressChoices(oauth(OWN), READY).initial).toBe(OWN);
    expect(addressChoices(oauth(LOCAL, [RELAY, OWN]), READY).initial).toBe(OWN);
    expect(addressChoices(oauth(OWN), { state: "off", url: RELAY }).initial).toBe(OWN);
    expect(addressChoices(oauth(TAILNET), READY).initial).toBe(RELAY);
    expect(addressChoices(oauth(LOCAL), READY).initial).toBe(RELAY);
    expect(addressChoices(oauth(LOCAL, [TAILNET]), { state: "not-connected" }).initial).toBe(LOCAL);
  });
});

describe("hostedClientAddress", () => {
  describe("without the relay, as before it existed", () => {
    test("a private address blocks the agent and points at publishing", () => {
      const notice = hostedClientAddress(CLAUDE, TAILNET);
      expect(notice.usable).toBe(false);
      expect(notice.notice.warning).toBe(true);
      expect(paragraphs(notice)).toEqual([PRIVATE_CLAUDE, FUNNEL_PARAGRAPH]);
      expect(links(notice)).toEqual([]);
      expect(routes(notice)).toEqual(PUBLISH_ROUTES);
    });

    test("an address the owner published is taken at its word", () => {
      const notice = hostedClientAddress(CLAUDE, OWN);
      expect(notice.usable).toBe(true);
      expect(notice.notice.warning).toBe(false);
      expect(paragraphs(notice)).toEqual([REACHABLE_CLAUDE, FUNNEL_PARAGRAPH]);
    });

    test("an agent that only dials port 443 says so, and is blocked on another port", () => {
      expect(paragraphs(hostedClientAddress(CHATGPT, OWN))[0]).toBe(
        "ChatGPT connects from OpenAI's servers, so the address above must be reachable from the Internet on port 443.",
      );
      const elsewhere = hostedClientAddress(CHATGPT, "https://gateway.example.org:8443/mcp");
      expect(elsewhere.usable).toBe(false);
      expect(paragraphs(elsewhere)).toEqual([
        "This address uses port 8443. ChatGPT connects only on the standard HTTPS port, 443, so it cannot reach this gateway there.",
        FUNNEL_PARAGRAPH,
      ]);
    });

    test("several listed addresses change nothing: there is no list to pick from", () => {
      for (const resource of [TAILNET, LOCAL, OWN]) {
        expect(hosted(CLAUDE, resource, { state: "none" }, resource, [OWN, TAILNET])).toEqual(
          hostedClientAddress(CLAUDE, resource),
        );
      }
    });
  });

  test("a gateway that could connect to an account is told so, beside the existing options", () => {
    const notice = hosted(CLAUDE, TAILNET, { state: "not-connected" }, TAILNET, []);
    expect(notice.usable).toBe(false);
    expect(paragraphs(notice)).toEqual([
      PRIVATE_CLAUDE,
      FUNNEL_PARAGRAPH,
      "Or connect this gateway to an Omnesis account in Settings, Connectivity to give it a public address.",
    ]);
    expect(routes(notice)).toEqual([...PUBLISH_ROUTES, ACCOUNT_SETTINGS_ROUTE]);
    expect(ACCOUNT_SETTINGS_ROUTE).toBe("/portal/settings/account");
    expect(paragraphs(hosted(CLAUDE, OWN, { state: "not-connected" }, OWN, []))).toEqual([
      REACHABLE_CLAUDE,
      FUNNEL_PARAGRAPH,
      "Or connect this gateway to an Omnesis account in Settings, Connectivity to give it a public address.",
    ]);
  });

  describe("the Omnesis address selected", () => {
    test.each([
      ["the only address", RELAY, [] as string[]],
      ["beside a tailnet address", TAILNET, [RELAY]],
      ["beside the owner's public address", OWN, [RELAY]],
    ])("ready, %s: usable, with no warning and no publishing advice", (_name, lead, others) => {
      const notice = hosted(CLAUDE, RELAY, READY, lead, others);
      expect(notice.usable).toBe(true);
      expect(notice.notice.warning).toBe(false);
      expect(paragraphs(notice)).toEqual([
        "Claude connects from Anthropic's servers, and this address is reachable from the Internet.",
      ]);
      expect(links(notice)).toEqual([]);
      expect(routes(notice)).toEqual([]);
    });

    test.each(UNAVAILABLE)("%s: says so plainly and points at the account settings", (state, _marker, headline, action) => {
      const relay = { state, url: RELAY };
      for (const [lead, others] of [[RELAY, []], [TAILNET, [RELAY]], [LOCAL, [RELAY]]] as const) {
        const notice = hosted(CLAUDE, RELAY, relay, lead, [...others]);
        expect(notice.usable).toBe(false);
        expect(notice.notice.warning).toBe(true);
        expect(paragraphs(notice)).toEqual([
          `${headline} Claude connects from Anthropic's servers, so it cannot reach this address right now.`,
          action,
        ]);
        expect(routes(notice)).toEqual([RELAY_ROUTE]);
        expect(links(notice)).toEqual([]);
      }
    });

    test.each(UNAVAILABLE)("%s, beside an address that works: that one is suggested too", (state, _marker, headline, action) => {
      expect(paragraphs(hosted(CLAUDE, RELAY, { state, url: RELAY }, OWN))).toEqual([
        `${headline} Claude connects from Anthropic's servers, so it cannot reach this address right now.`,
        action,
        "Or pick another address from the list above.",
      ]);
    });

    test("ready on a port ChatGPT cannot dial: blocked for ChatGPT only", () => {
      const offPort = { state: "ready", url: "https://g-fictional.relay.example.test:8443/mcp" };
      const chatgpt = hosted(CHATGPT, offPort.url, offPort, TAILNET, [offPort.url]);
      expect(chatgpt.usable).toBe(false);
      expect(paragraphs(chatgpt)[0]).toMatch(/^This address uses port 8443\./u);
      expect(hosted(CLAUDE, offPort.url, offPort, TAILNET, [offPort.url]).usable).toBe(true);
    });
  });

  describe("the owner's public address selected", () => {
    test("with an Omnesis address in the list there is no publishing advice, whatever its state", () => {
      for (const state of ["ready", "off", "checking", "disconnected", "unreachable"]) {
        const notice = hosted(CLAUDE, OWN, { state, url: RELAY });
        expect(notice.usable).toBe(true);
        expect(notice.notice.warning).toBe(false);
        expect(paragraphs(notice)).toEqual([REACHABLE_CLAUDE]);
      }
    });
  });

  describe("a private address selected", () => {
    test.each([TAILNET, LOCAL])("%s with a usable address in the list: pick that one, nothing about publishing", (resource) => {
      for (const [relay, others] of [[READY, [RELAY]], [{ state: "off", url: RELAY }, [RELAY, OWN]]] as const) {
        const notice = hosted(CLAUDE, resource, relay, resource, [...others]);
        expect(notice.usable).toBe(false);
        expect(notice.notice.warning).toBe(true);
        expect(paragraphs(notice)).toEqual([PRIVATE_CLAUDE, "Pick another address from the list above."]);
        expect(links(notice)).toEqual([]);
      }
    });

    test.each(UNAVAILABLE)("only an Omnesis address that is %s beside it: turn it on, nothing about publishing", (state, _marker, headline, action) => {
      const notice = hosted(CLAUDE, TAILNET, { state, url: RELAY });
      expect(notice.usable).toBe(false);
      expect(paragraphs(notice)).toEqual([PRIVATE_CLAUDE, `This gateway has an Omnesis address. ${headline} ${action}`]);
      expect(routes(notice)).toEqual([RELAY_ROUTE]);
      expect(links(notice)).toEqual([]);
    });

    test("only other private addresses beside it: publishing is still the way", () => {
      expect(paragraphs(hosted(CLAUDE, TAILNET, { state: "not-connected" }, TAILNET, [LOCAL]))).toEqual([
        PRIVATE_CLAUDE,
        FUNNEL_PARAGRAPH,
        "Or connect this gateway to an Omnesis account in Settings, Connectivity to give it a public address.",
      ]);
    });

    test("an address on a port ChatGPT cannot dial does not count as usable for it", () => {
      const onPort = "https://gateway.example.org:8443/mcp";
      expect(paragraphs(hosted(CHATGPT, TAILNET, { state: "off", url: RELAY }, TAILNET, [RELAY, onPort]))[1]).toMatch(
        /^This gateway has an Omnesis address\. Remote access is turned off\./u,
      );
      expect(paragraphs(hosted(CLAUDE, TAILNET, { state: "off", url: RELAY }, TAILNET, [RELAY, onPort]))[1]).toBe(
        "Pick another address from the list above.",
      );
    });
  });

  test("every hosted agent reads the same in the same situation", () => {
    const relays: Relay[] = [
      { state: "none" },
      { state: "not-connected" },
      ...["ready", "checking", "off", "disconnected", "unreachable"].map((state) => ({ state, url: RELAY })),
    ];
    const normalize = (notice: Notice, needs: string) =>
      paragraphs(notice).map((paragraph) => paragraph.replace(needs, "It").replace(" on port 443", ""));
    for (const relay of relays) {
      for (const lead of [TAILNET, LOCAL, OWN, RELAY]) {
        for (const resource of new Set([lead, RELAY, OWN])) {
          const others = [RELAY, OWN].filter((entry) => entry !== lead);
          const claude = hosted(CLAUDE, resource, relay, lead, others);
          const chatgpt = hosted(CHATGPT, resource, relay, lead, others);
          expect(normalize(chatgpt, CHATGPT.needsPublicAddress)).toEqual(normalize(claude, CLAUDE.needsPublicAddress));
          expect(chatgpt.usable).toBe(claude.usable);
        }
      }
    }
  });

  test("no sentence about the relay uses an em dash", () => {
    for (const state of ["ready", "checking", "off", "disconnected", "unreachable", "not-connected"]) {
      const relay = { state, url: RELAY };
      for (const resource of [TAILNET, OWN, RELAY]) {
        expect(paragraphs(hosted(CLAUDE, resource, relay, TAILNET, [RELAY, OWN])).join(" ")).not.toMatch(/—/u);
      }
      expect(paragraphs(localClientAddress(CODEX, RELAY, relay) ?? { usable: true, notice: { warning: false, paragraphs: [] } }).join(" ")).not.toMatch(/—/u);
      expect(text(hostedClientsHint(relay) ?? [])).not.toMatch(/—/u);
      expect(addressChoices(oauth(TAILNET), relay).options.map((option) => option.text).join(" ")).not.toMatch(/—/u);
    }
  });
});

const CODEX = { name: "Codex" };

describe("localClientAddress", () => {
  test("an agent on the owner's network has nothing to be told about an address that works", () => {
    for (const resource of [TAILNET, LOCAL, OWN, RELAY]) {
      expect(localClientAddress(CODEX, resource)).toBeNull();
      expect(localClientAddress(CODEX, resource, READY, addressChoices(oauth(TAILNET, [RELAY, OWN]), READY))).toBeNull();
    }
    expect(localClientAddress(CODEX, TAILNET, { state: "off", url: RELAY })).toBeNull();
  });

  test.each(UNAVAILABLE)("an Omnesis address that is %s is no use to it either", (state, _marker, headline, action) => {
    const relay = { state, url: RELAY };
    const alone = localClientAddress(CODEX, RELAY, relay, addressChoices(oauth(RELAY, []), relay))!;
    expect(alone.usable).toBe(false);
    expect(alone.notice.warning).toBe(true);
    expect(paragraphs(alone)).toEqual([`${headline} This address does not answer right now.`, action]);
    expect(paragraphs(localClientAddress(CODEX, RELAY, relay, addressChoices(oauth(TAILNET), relay))!)).toEqual([
      `${headline} This address does not answer right now.`,
      action,
      "Or pick another address from the list above.",
    ]);
  });
});

describe("agentSetups with the relay", () => {
  const blocked = (setups: Setup[]) => setups.filter((agent) => agent.blocked).map((agent) => agent.id);
  const trusted = (resource: string, others: string[] = [RELAY]) => ({
    resource,
    resources: [resource, ...others].map((entry) => ({ resource: entry, servedByGateway: false, direct: false, publiclyTrusted: true })),
  });

  test("only the agents that connect from a vendor's servers always carry a notice", () => {
    expect(agentSetups(trusted(TAILNET, [])).filter((agent) => agent.addressNotice).map((agent) => agent.id)).toEqual([
      "chatgpt",
      "claude-apps",
      "grok-bot",
      "muse",
    ]);
  });

  test("with the ready Omnesis address selected every agent's setup is written for it", () => {
    const setups = agentSetups(trusted(RELAY, [TAILNET]), { relay: READY });
    expect(blocked(setups)).toEqual([]);
    for (const agent of setups) {
      for (const command of agent.commands) {
        if (agent.id !== "codex" || command.value.includes("--url")) {
          expect(command.value).toContain("g-fictional.relay.example.test");
        }
        expect(command.value).not.toContain("100.64.0.7");
      }
    }
    expect(text(setups.find((agent) => agent.id === "claude-apps")!.note)).toContain("with the address above");
  });

  test("with a private address selected, hosted agents are blocked and the others are written for it", () => {
    const setups = agentSetups(trusted(TAILNET), { relay: READY });
    expect(blocked(setups)).toEqual(["chatgpt", "claude-apps", "grok-bot", "muse"]);
    expect(setups.find((agent) => agent.id === "claude-code")!.commands[0]!.value).toContain(TAILNET);
    expect(JSON.stringify(setups.filter((agent) => !agent.addressNotice))).not.toContain("relay.example.test");
  });

  test.each(["off", "checking", "disconnected", "unreachable"])("an Omnesis address that is %s blocks every agent while it is selected, and none otherwise", (state) => {
    const relay = { state, url: RELAY };
    const selected = agentSetups(trusted(RELAY, [OWN]), { relay });
    expect(blocked(selected)).toEqual(selected.map((agent) => agent.id));
    expect(selected.every((agent) => agent.addressNotice?.usable === false && agent.commands.length === 0)).toBe(true);
    expect(blocked(agentSetups(trusted(OWN), { relay }))).toEqual([]);
  });

  test("an address that does not answer is never blamed on its certificate", () => {
    const unanswered = {
      resource: RELAY,
      resources: [{ resource: RELAY, servedByGateway: false, direct: false, publiclyTrusted: false }],
    };
    const claudeCode = agentSetups(unanswered, { relay: { state: "off", url: RELAY } }).find((agent) => agent.id === "claude-code")!;
    expect(claudeCode.blocked).toBe(true);
    expect(paragraphs(claudeCode.addressNotice!)[0]).toBe("Remote access is turned off. This address does not answer right now.");
  });

  test("without the relay every agent is what it was", () => {
    for (const resource of [TAILNET, LOCAL, OWN]) {
      expect(agentSetups(trusted(resource, []), { relay: { state: "none" } })).toEqual(agentSetups(trusted(resource, [])));
      expect(agentSetups(trusted(resource, [])).some((agent) => !agent.addressNotice === Boolean(agent.id.match(/^(chatgpt|claude-apps|grok-bot|muse)$/u)))).toBe(false);
    }
  });
});

describe("hostedClientsHint", () => {
  test("without the relay or the device, points at publishing the gateway in Connectivity", () => {
    const hint = "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address: publish the gateway with Tailscale on this computer or a domain of your own.";
    expect(text(hostedClientsHint()!)).toBe(hint);
    expect(text(hostedClientsHint({ state: "none" })!)).toBe(hint);
    expect(hostedClientsHint()!.flatMap((part) => (typeof part === "object" && "route" in part ? [part.route] : []))).toEqual(PUBLISH_ROUTES);
  });

  test.each([
    ["ready", "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address."],
    ["off", "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address. Remote access is turned off. Turn it on in Settings, Connectivity."],
    ["checking", "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address. This gateway's Omnesis address is still being checked. This takes up to a minute. Follow it in Settings, Connectivity."],
    ["not-connected", "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address. Connecting this gateway to an Omnesis account in Settings, Connectivity gives it one."],
  ])("%s", (state, expected) => {
    expect(text(hostedClientsHint({ state, url: RELAY })!)).toBe(expected);
  });
});

describe("leadsWithLocalAddress", () => {
  test("follows the address, not only the gateway's mark", () => {
    expect(leadsWithLocalAddress({ resource: LOCAL, loopbackOnly: true })).toBe(true);
    expect(leadsWithLocalAddress({ resource: RELAY, loopbackOnly: true })).toBe(false);
    expect(leadsWithLocalAddress({ resource: LOCAL })).toBe(false);
    expect(leadsWithLocalAddress(null)).toBe(false);
  });
});

describe("the gateway's own Tailscale device", () => {
  const DEVICE = "https://omnesis.example-net.ts.net/mcp";
  const device = (publicState: string, over: Record<string, unknown> = {}) => ({
    connection: "connected",
    url: "https://omnesis.example-net.ts.net",
    public: { wanted: publicState !== "off", state: publicState },
    ...over,
  });
  const NONE = { state: "none" };
  const ON = { state: "on", url: DEVICE };
  const OFF = { state: "off", url: DEVICE };
  const choose = (lead: string, others: string[], relay: Relay, tailscale: Relay, resource?: string) => {
    const choices = addressChoices(oauth(lead, others), relay, tailscale);
    return { choices, notice: hostedClientAddress(CLAUDE, resource ?? choices.initial, relay, choices) };
  };

  test("its address is offered only when the feature is on, the device connected and the address authorized", () => {
    expect(tailscalePublicAddress(false, device("on"), oauth(LOCAL, [DEVICE]))).toEqual(NONE);
    expect(tailscalePublicAddress(true, null, oauth(LOCAL, [DEVICE]))).toEqual(NONE);
    expect(tailscalePublicAddress(true, device("on", { connection: "needs-sign-in" }), oauth(LOCAL, [DEVICE]))).toEqual(NONE);
    expect(tailscalePublicAddress(true, device("on"), oauth(LOCAL, []))).toEqual(NONE);
    expect(tailscalePublicAddress(true, device("on"), oauth(LOCAL, [DEVICE]))).toEqual(ON);
    expect(tailscalePublicAddress(true, device("starting"), oauth(LOCAL, [DEVICE]))).toEqual({ state: "starting", url: DEVICE });
    expect(tailscalePublicAddress(true, device("off"), oauth(LOCAL, [DEVICE]))).toEqual(OFF);
    for (const refused of ["needs-enable", "unavailable"]) {
      expect(tailscalePublicAddress(true, device(refused), oauth(LOCAL, [DEVICE]))).toEqual({ state: "refused", url: DEVICE });
    }
  });

  test("without the relay it alone makes the address selectable, and its public address is picked first", () => {
    const { choices, notice } = choose(LOCAL, [DEVICE], NO_RELAY_FOR_TEST, ON);
    expect(choices.selectable).toBe(true);
    expect(choices.initial).toBe(DEVICE);
    expect(choices.options.map((option) => option.text)).toEqual([
      `This machine only: ${LOCAL}`,
      `Tailscale public address: ${DEVICE}`,
    ]);
    expect(notice.usable).toBe(true);
    expect(paragraphs(notice)).toEqual([
      "Claude connects from Anthropic's servers, and this address is reachable from the Internet.",
    ]);
  });

  test("while it answers only on the tailnet it is named so, refused to hosted agents, and points at its settings", () => {
    const { choices, notice } = choose(LOCAL, [DEVICE], NO_RELAY_FOR_TEST, OFF, DEVICE);
    expect(choices.initial).toBe(LOCAL);
    expect(choices.options[1].text).toBe(`Tailscale network only: ${DEVICE}`);
    expect(notice.usable).toBe(false);
    expect(notice.notice.warning).toBe(true);
    expect(paragraphs(notice)).toEqual([
      "This address only answers on your Tailscale network. Claude connects from Anthropic's servers, so it cannot reach this gateway there.",
      "Put its MCP server on the Internet in Settings, MCP server.",
    ]);
    expect(routes(notice)).toEqual(["/portal/settings/mcp"]);
    // An agent on another computer uses it as it is, once Tailscale is connected there.
    expect(localClientAddress(CODEX, DEVICE, NO_RELAY_FOR_TEST, choices)).toMatchObject({ usable: true, notice: { warning: false } });
    // A private address beside it names the device's settings instead of publishing advice.
    const lead = hostedClientAddress(CLAUDE, LOCAL, NO_RELAY_FOR_TEST, choices);
    expect(lead.usable).toBe(false);
    expect(paragraphs(lead).at(-1)).toBe(
      "This gateway's Tailscale device has an address. This address only answers on your Tailscale network. Put its MCP server on the Internet in Settings, MCP server.",
    );
  });

  test("an address opening says so and offers another usable one", () => {
    const { choices, notice } = choose(OWN, [DEVICE], NO_RELAY_FOR_TEST, { state: "starting", url: DEVICE }, DEVICE);
    expect(choices.initial).toBe(OWN);
    expect(paragraphs(notice)).toEqual([
      "This address's public access is still opening. Claude connects from Anthropic's servers, so it cannot reach this gateway there.",
      "This takes up to a minute. Follow it in Settings, Connectivity.",
      "Or pick another address from the list above.",
    ]);
  });

  test("a public address Tailscale refuses says so instead of asking to turn it on", () => {
    const { notice } = choose(LOCAL, [DEVICE], NO_RELAY_FOR_TEST, { state: "refused", url: DEVICE }, DEVICE);
    expect(paragraphs(notice)).toEqual([
      "Tailscale is not letting this address be public yet. Claude connects from Anthropic's servers, so it cannot reach this gateway there.",
      "See what it needs in Settings, Connectivity.",
    ]);
  });

  test("a relay not yet connected is still suggested beside the device's address", () => {
    const relay = { state: "not-connected" };
    const choices = addressChoices(oauth(LOCAL, [DEVICE]), relay, OFF);
    const lead = hostedClientAddress(CLAUDE, LOCAL, relay, choices);
    expect(paragraphs(lead).slice(-2)).toEqual([
      "This gateway's Tailscale device has an address. This address only answers on your Tailscale network. Put its MCP server on the Internet in Settings, MCP server.",
      "Or connect this gateway to an Omnesis account in Settings, Connectivity to give it a public address.",
    ]);
  });

  test("all three are additive: the owner's own address, the relay's and the device's are each offered", () => {
    const relay = { state: "ready", url: RELAY };
    const { choices } = choose(OWN, [RELAY, DEVICE], relay, ON);
    expect(choices.selectable).toBe(true);
    expect(choices.initial).toBe(OWN);
    expect(choices.options.map((option) => option.kind)).toEqual(["public", "relay", "tailscale"]);
    for (const option of choices.options) {
      expect(hostedClientAddress(CLAUDE, option.resource, relay, choices).usable, option.text).toBe(true);
    }
    // Without the owner's own address the relay still leads, then the device.
    expect(choose(LOCAL, [RELAY, DEVICE], relay, ON).choices.initial).toBe(RELAY);
    expect(choose(LOCAL, [RELAY, DEVICE], { state: "off", url: RELAY }, ON).choices.initial).toBe(DEVICE);
  });

  test("a localhost-led page names the device's address to hosted apps, the relay's wording first", () => {
    expect(text(hostedClientsHint(NO_RELAY_FOR_TEST, NONE)!)).toMatch(/^ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address: publish/u);
    expect(text(hostedClientsHint(NO_RELAY_FOR_TEST, ON)!)).toBe(
      "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Tailscale public address.",
    );
    expect(text(hostedClientsHint(NO_RELAY_FOR_TEST, OFF)!)).toBe(
      "ChatGPT, Claude apps, Grok bot and Muse need an Internet-reachable address. Putting the MCP server of this gateway's Tailscale device on the Internet, in Settings, MCP server, gives it one.",
    );
    expect(text(hostedClientsHint({ state: "ready", url: RELAY }, OFF)!)).toBe(
      "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address.",
    );
    // A relay that cannot serve yet does not hide a device address that already works.
    expect(text(hostedClientsHint({ state: "not-connected" }, ON)!)).toBe(
      "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Tailscale public address.",
    );
    expect(text(hostedClientsHint({ state: "ready", url: RELAY }, ON)!)).toBe(
      "ChatGPT, Claude apps, Grok bot and Muse can use this gateway's Omnesis address.",
    );
  });

  test("the owner's own public address needs no publishing advice once the device has an address", () => {
    const { notice } = choose(OWN, [DEVICE], NO_RELAY_FOR_TEST, OFF, OWN);
    expect(notice.usable).toBe(true);
    expect(paragraphs(notice)).not.toContain(FUNNEL_PARAGRAPH);
  });

  test("agent setups carry the device's address through to every agent's notice", () => {
    const setups = agentSetupsWithTailscale(oauth(DEVICE, []), { tailscale: OFF });
    const claude = setups.find((setup) => setup.id === "claude-apps");
    expect(claude?.blocked).toBe(true);
    expect(routes(claude!.addressNotice!)).toContain("/portal/settings/mcp");
  });
});

describe("this computer's Tailscale address", () => {
  const HOST = "https://studio.example-net.ts.net:10000/mcp";
  test("kept to the Tailscale network, it is named so and hosted agents are sent to the MCP page", () => {
    const choices = addressChoices(
      { resource: OWN, resources: [{ resource: OWN }, { resource: HOST, tailscaleHost: "private" }] },
      { state: "none" },
      // The gateway's own Tailscale device is on, so the dialog offers a choice.
      { state: "off", url: "https://omnesis-elsewhere.example-net.ts.net/mcp" },
    );
    expect(choices.selectable).toBe(true);
    expect(choices.options.map((option) => option.text)).toEqual([
      `Your public address: ${OWN}`,
      `Tailscale network only: ${HOST}`,
    ]);
    const notice = hostedClientAddress(CLAUDE, HOST, NO_RELAY_FOR_TEST, choices);
    expect(notice.usable).toBe(false);
    expect(paragraphs(notice)).toEqual([
      "This address only answers on your Tailscale network. Claude connects from Anthropic's servers, so it cannot reach this gateway there.",
      "Put its MCP server on the Internet in Settings, MCP server.",
      "Or pick another address from the list above.",
    ]);
    expect(routes(notice)).toEqual(["/portal/settings/mcp"]);
    // Shown alone, as on a gateway without the relay or the device, it says the same.
    const alone = addressChoices({ resource: HOST, resources: [{ resource: HOST, tailscaleHost: "private" }] });
    expect(paragraphs(hostedClientAddress(CLAUDE, HOST, NO_RELAY_FOR_TEST, alone))[0]).toBe(
      "This address only answers on your Tailscale network. Claude connects from Anthropic's servers, so it cannot reach this gateway there.",
    );
    // Agents on another computer use it as it is, once Tailscale is connected there.
    expect(localClientAddress(CODEX, HOST, NO_RELAY_FOR_TEST, choices)).toMatchObject({ usable: true, notice: { warning: false } });
  });

  test("on the Internet, it is public, and hosted agents are told so without advice to publish it", () => {
    const choices = addressChoices({ resource: HOST, resources: [{ resource: HOST, tailscaleHost: "public" }] });
    expect(choices.options[0]).toMatchObject({ kind: "public", text: `Tailscale on this computer, public: ${HOST}` });
    const notice = hostedClientAddress(CLAUDE, HOST, NO_RELAY_FOR_TEST, choices);
    expect(notice.usable).toBe(true);
    expect(paragraphs(notice)).toEqual([
      "Claude connects from Anthropic's servers, and this address is reachable from the Internet.",
    ]);
  });
});

describe("addresses that are not addresses", () => {
  test("are neither private nor on an unusual port, and never lead with this computer", () => {
    for (const value of ["not an address", ""]) {
      expect(isPrivateAddress(value)).toBe(false);
      expect(usesNonStandardPort(value)).toBe(false);
      expect(leadsWithLocalAddress({ resource: value, loopbackOnly: true })).toBe(false);
    }
  });

  test.each([
    ["https://[::1]/mcp", true],
    ["https://[fd7a:115c:a1e0::7]/mcp", true],
    ["https://[fe80::1]/mcp", true],
    ["https://[2001:db8::7]/mcp", false],
    ["https://169.254.10.20/mcp", true],
    ["https://169.253.10.20/mcp", false],
  ])("%s is private: %s", (resource, expected) => {
    expect(isPrivateAddress(resource)).toBe(expected);
  });

  test("a relay or device that reports one has nothing to offer", () => {
    const oauth = { resource: "https://omnesis.example.org/mcp" };
    for (const url of [7, "not an address", "http://plain.example.org/mcp", "https://u:p@relay.example.net/mcp"])
      expect(relayPublicAddress({ enabled: true, publicMcp: { ready: true, url } }, oauth)).toEqual({ state: "none" });
    expect(tailscalePublicAddress(true, { connection: "connected", url: "not an address" }, oauth)).toEqual({ state: "none" });
  });

  test("a device's address is matched against the main one where the gateway lists no others", () => {
    const url = "https://omnesis-gw.example-net.ts.net";
    const state = { connection: "connected", url, public: { state: "on" } };
    expect(tailscalePublicAddress(true, state, { resource: `${url}/mcp` })).toEqual({ state: "on", url: `${url}/mcp` });
    expect(tailscalePublicAddress(true, state, null)).toEqual({ state: "none" });
  });
});

describe("a private address beside the device's own", () => {
  test.each([
    ["starting", "This gateway's Tailscale device has an address. This address's public access is still opening."],
    ["refused", "This gateway's Tailscale device has an address. Tailscale is not letting this address be public yet."],
    ["off", "This gateway's Tailscale device has an address. This address only answers on your Tailscale network."],
  ])("while its public access is %s, says so", (state, expected) => {
    const own = "https://192.168.1.20:7600/mcp";
    const device = "https://omnesis-gw.example-net.ts.net/mcp";
    const oauth = { resource: own, resources: [{ resource: own }, { resource: device }] };
    const relay = { state: "none" };
    const choices = addressChoices(oauth, relay, { state, url: device });
    const answer = hostedClientAddress(
      { needsPublicAddress: "Claude connects from Anthropic's servers" },
      own,
      relay,
      choices,
    );
    expect(answer.usable).toBe(false);
    expect(paragraphs(answer).join(" ")).toContain(expected);
  });
});

describe("this computer's Tailscale name at two ports, one of them on the Internet", () => {
  const PUBLISHED = "https://studio.example-net.ts.net/mcp";
  const DIRECT = "https://studio.example-net.ts.net:7600/mcp";
  const overview = (published = PUBLISHED): Oauth & { resources: NonNullable<Oauth["resources"]> } => ({
    resource: DIRECT,
    resources: [
      { resource: DIRECT, tailscaleHost: "private", pairsOnTailnetOnly: true },
      { resource: published, tailscaleHost: "public" },
    ],
  });

  test("the person picks between them, starting at the public one, without the relay or the device", () => {
    expect(addressChoices(overview())).toMatchObject({ selectable: true, initial: PUBLISHED });
    expect(addressChoices({ resource: DIRECT, resources: [{ resource: DIRECT }, { resource: OWN }] }).selectable).toBe(false);
  });

  test("the private one sends a hosted agent to the public one, not to a setting already on", () => {
    const answer = hostedClientAddress(CLAUDE, DIRECT, undefined, addressChoices(overview()));
    expect(answer.usable).toBe(false);
    expect(paragraphs(answer)).toEqual([
      `This address only answers on your Tailscale network. ${CLAUDE.needsPublicAddress}, so it cannot reach this gateway there.`,
      "Pick another address from the list above.",
    ]);
  });

  test("where no listed address would do, it says how to publish one", () => {
    // ChatGPT dials port 443 only, and Tailscale publishes this gateway at 8443.
    const choices = addressChoices(overview("https://studio.example-net.ts.net:8443/mcp"));
    const answer = hostedClientAddress(CHATGPT, DIRECT, undefined, choices);
    expect(paragraphs(answer)).toHaveLength(2);
    expect(paragraphs(answer)[1]).toMatch(/^Publish the gateway with/u);
  });

  test("a private home address beside them does not offer the setting either", () => {
    const LAN = "https://192.168.1.20:7600/mcp";
    const choices = addressChoices({ ...overview(), resources: [...overview().resources, { resource: LAN }] });
    expect(paragraphs(hostedClientAddress(CLAUDE, LAN, undefined, choices))[1]).toBe(
      "Pick another address from the list above.",
    );
  });

  test("an agent on another computer is told Tailscale is needed there, and may go on", () => {
    const choices = addressChoices(overview());
    const at = (resource: string) => localClientAddress(CODEX, resource, undefined, choices);
    expect(at(PUBLISHED)).toBeNull();
    expect(at(DIRECT)).toMatchObject({ usable: true, notice: { warning: false } });
    expect(paragraphs(at(DIRECT)!)).toEqual([
      "Connect Tailscale on the computer that runs Codex first: this address answers only on your Tailscale network.",
    ]);
  });

  test("an integration is told by where it pairs, not by where MCP answers", () => {
    const openclaw = { name: "OpenClaw", pairs: true };
    const choices = addressChoices(overview());
    const at = (resource: string, pairsOnTailnetOnly?: boolean) =>
      localClientAddress(openclaw, resource, undefined, choices, { pairsOnTailnetOnly });
    // MCP is on the Internet here, the device API is not.
    expect(paragraphs(at(PUBLISHED, true)!)).toEqual([
      "Connect Tailscale on the computer that runs OpenClaw first: this address pairs a machine only on your Tailscale network.",
    ]);
    expect(at(PUBLISHED)).toBeNull();
    expect(localClientAddress(openclaw, DIRECT, undefined, choices)).toBeNull();
  });
});
