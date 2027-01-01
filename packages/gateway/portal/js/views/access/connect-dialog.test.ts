// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The connect dialog by itself, for every address it can give an agent and
// every reason it can give for an address that will not work.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  listDevices: vi.fn(),
  lookupAccessAuthorization: vi.fn(),
  pairDevice: vi.fn(),
}));
const router = vi.hoisted(() => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));
const remoteApi = vi.hoisted(() => ({ updateRemoteAccess: vi.fn() }));
vi.mock("../../api.js", () => api);
vi.mock("../../lib/router.js", () => router);
vi.mock("../../lib/remote-access-api.js", () => remoteApi);

/** An agent no listed one resembles, when a test shows what the dialog does with it. */
const extra = vi.hoisted(() => ({ agent: null as null | ((location: string) => Record<string, unknown>) }));
vi.mock("./client-setup.js", async (original) => {
  const real = await original<{ agentSetups: (...args: unknown[]) => unknown[] }>();
  return {
    ...real,
    agentSetups: (oauth: unknown, options: { location: string }) => [
      ...real.agentSetups(oauth, options),
      ...(extra.agent ? [extra.agent(options.location)] : []),
    ],
  };
});

// @ts-expect-error — portal modules are plain JS.
import { ConnectAgentDialog } from "./connect-dialog.js";

const LOCAL = "https://localhost:7600/mcp";
const PLAIN = "http://localhost:7601/mcp";
const HOME = "https://omnesis.local:7600/mcp";
const DOMAIN = "https://omnesis.example.org/mcp";
const RELAY = "https://gw-fictional.relay.example.net/mcp";

type Entry = Record<string, unknown> & { resource: string };
const entry = (resource: string, over: Record<string, unknown> = {}): Entry => ({
  resource,
  servedByGateway: true,
  direct: true,
  publiclyTrusted: false,
  ...over,
});
const LISTENING = { state: "listening", resource: PLAIN, port: 7601, gatewayUrl: "https://localhost:7600" };
const SELF_SIGNED = { kind: "self-signed", trustFile: "/home/fictional/tls/cert.pem" };
const MKCERT = { kind: "mkcert", trustFile: "/home/fictional/mkcert/rootCA.pem" };

/** A gateway at the owner's domain, on this computer and at home. */
function gateway(over: Record<string, unknown> = {}) {
  return {
    resource: DOMAIN,
    loopbackOnly: false,
    resources: [entry(DOMAIN)],
    tlsFingerprintSha256: "ab".repeat(32),
    certificate: SELF_SIGNED,
    thisComputer: LISTENING,
    homeNetwork: { allowed: true, resources: [entry(HOME)] },
    ...over,
  };
}
/** The same gateway with no address away from home. */
const atHomeOnly = (over: Record<string, unknown> = {}) =>
  gateway({ resource: LOCAL, loopbackOnly: true, resources: [entry(LOCAL)], ...over });

describe("ConnectAgentDialog", () => {
  let host: HTMLElement;
  const originals = { document: globalThis.document, window: globalThis.window };
  const onClose = vi.fn();
  const onRefresh = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    extra.agent = null;
    api.listDevices.mockResolvedValue({ items: [] });
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });
  afterEach(async () => {
    await act(() => render(null, host));
    Object.assign(globalThis, originals);
  });

  const settle = async () => {
    for (let i = 0; i < 4; i += 1) await act(async () => void (await Promise.resolve()));
  };
  async function open(oauth: Record<string, unknown>, props: Record<string, unknown> = {}) {
    await act(() => render(h(ConnectAgentDialog, { oauth, onClose, onRefresh, ...props }), host));
    await settle();
  }
  const text = () => host.textContent!.replace(/\s+/gu, " ");
  async function click(element: Element | null | undefined) {
    expect(element).toBeTruthy();
    await act(async () => void element!.dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true })));
    await settle();
  }
  async function change(element: Element | null, type = "change") {
    expect(element).toBeTruthy();
    await act(async () => void element!.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true })));
    await settle();
  }
  const runOn = (where: string) =>
    change(host.querySelector(`input[name='access-agent-location'][value='${where}']`));
  const choose = (agent: string) => click(host.querySelector(`button[data-agent='${agent}']`));
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((one) => one.textContent?.trim().startsWith(label));
  const agents = () =>
    [...host.querySelectorAll("button[data-agent]")].map((one) => one.getAttribute("data-agent"));
  const commands = () => [...host.querySelectorAll(".access-agent-command code")].map((one) => one.textContent);

  describe("the address it gives", () => {
    test.each([
      ["port-in-use", "port 7601 is in use by another program"],
      ["failed", "couldn't start on port 7601"],
      ["container", "runs in a container"],
      ["starting", "is still starting"],
      ["off", "is turned off"],
    ])("on this computer, with the plain address %s, it says why", async (state, reason) => {
      await open(atHomeOnly({ thisComputer: { state, port: 7601, gatewayUrl: "https://localhost:7600" } }));
      expect(text()).toContain(reason);
      expect(host.querySelector(".access-mcp-resource code")?.textContent).toBe(LOCAL);
    });

    test("on this computer, the plain address needs nothing else", async () => {
      await open(gateway());
      await runOn("machine");
      expect(host.querySelector(".access-mcp-resource code")?.textContent).toBe(PLAIN);
      expect(host.querySelector(".access-agent-public.is-warning")).toBeNull();
    });

    test("on this computer, no address at all is said, and no code is asked for", async () => {
      await open(gateway({ thisComputer: null }));
      await runOn("machine");
      expect(host.querySelector(".access-agent-public.is-warning")).not.toBeNull();
      expect(host.querySelector(".access-code-input")).toBeNull();
      expect(agents()).toEqual([]);
    });

    test("at home, a gateway that listens on this computer alone says so", async () => {
      await open(gateway({ homeNetwork: undefined }));
      await runOn("home");
      expect(host.querySelector(".access-agent-public.is-warning")).not.toBeNull();
      expect(host.querySelector(".access-home-allow")).toBeNull();
      expect(agents()).toEqual([]);
    });

    test("at home, a gateway with no address there says so", async () => {
      await open(gateway({ homeNetwork: { allowed: true, resources: [] } }));
      await runOn("home");
      expect(host.querySelector(".access-agent-public.is-warning")).not.toBeNull();
      expect(agents()).toEqual([]);
    });

    test("away from home, a gateway with no address there points at Connectivity", async () => {
      await open(atHomeOnly());
      await runOn("away");
      const link = host.querySelector<HTMLAnchorElement>(".access-agent-public a")!;
      await click(link);
      expect(router.navigate).toHaveBeenCalledWith(link.getAttribute("href"));
      expect(agents()).toEqual([]);
    });
  });

  describe("choosing between addresses", () => {
    const pick = async (resource: string) => {
      const select = host.querySelector<HTMLSelectElement>("#access-mcp-address")!;
      Object.defineProperty(select, "value", { configurable: true, value: resource });
      await change(select);
    };
    const listed = () =>
      [...host.querySelectorAll("#access-mcp-address option")].map((option) => option.textContent);

    test("away from home, the one picked is the one every agent and machine gets", async () => {
      const oauth = gateway({
        resources: [entry(DOMAIN, { publiclyTrusted: true }), entry(RELAY, { publiclyTrusted: true })],
        certificate: null,
      });
      await open(oauth, { relay: { state: "ready", url: RELAY } });
      expect(listed()).toEqual(expect.arrayContaining([DOMAIN, RELAY]));
      for (const resource of [DOMAIN, RELAY]) {
        await pick(resource);
        await choose("openclaw");
        expect(host.querySelector("#access-agent-address")).toBeNull();
        expect(commands()[0]).toContain(`--gateway-url ${resource.replace("/mcp", "")}`);
        await choose("openclaw");
      }
    });

    test("at home, the one picked there is kept apart from the one away", async () => {
      const byNumber = "https://192.168.0.20:7600/mcp";
      await open(gateway({ homeNetwork: { allowed: true, resources: [entry(HOME), entry(byNumber)] } }));
      await runOn("home");
      expect(listed()).toEqual([HOME, byNumber]);
      await pick(byNumber);
      await choose("openclaw");
      expect(commands()[0]).toContain("--gateway-url https://192.168.0.20:7600");
      await runOn("away");
      expect(host.querySelector(".access-mcp-resource code")?.textContent).toBe(DOMAIN);
    });
  });

  describe("allowing agents at home", () => {
    const closed = () => gateway({ homeNetwork: { allowed: false, resources: [] } });
    const allow = () => click(host.querySelector(".access-home-allow button"));

    test("allowing it reads the overview again", async () => {
      remoteApi.updateRemoteAccess.mockResolvedValue({});
      await open(closed());
      await runOn("home");
      await allow();
      expect(remoteApi.updateRemoteAccess).toHaveBeenCalledWith({ mcp: { home: "on" } });
      expect(onRefresh).toHaveBeenCalled();
    });

    test("without a reader for the overview, allowing it still ends", async () => {
      remoteApi.updateRemoteAccess.mockResolvedValue({});
      await open(closed(), { onRefresh: undefined });
      await runOn("home");
      await allow();
      expect(host.querySelector(".access-home-allow .access-error")).toBeNull();
      expect(host.querySelector<HTMLButtonElement>(".access-home-allow button")!.disabled).toBe(false);
    });

    test.each([
      [{ stepUp: true, message: "Confirm with your passkey." }, "Confirm with your passkey."],
      [{ serverMessage: "The gateway said no." }, "The gateway said no."],
      [undefined, null],
    ])("a refusal %j is shown", async (cause, shown) => {
      remoteApi.updateRemoteAccess.mockRejectedValue(cause);
      await open(closed());
      await runOn("home");
      await allow();
      const error = host.querySelector(".access-home-allow .access-error")!.textContent;
      if (shown) expect(error).toBe(shown);
      else expect(error).toBeTruthy();
    });
  });

  describe("a certificate an agent will not accept", () => {
    const EXTERNAL = { kind: "external", trustFile: null };
    /** What the chosen agent's setup says first about the certificate. */
    const said = () =>
      host
        .querySelector(".access-agent-steps .access-agent-public.is-warning, .access-agent-trust")
        ?.textContent!.replace(/\s+/gu, " ")
        .trim();

    test.each([
      ["claude-code", SELF_SIGNED, "Claude Code cannot trust a self-signed certificate"],
      ["claude-code", MKCERT, `export NODE_EXTRA_CA_CERTS=${MKCERT.trustFile}`],
      ["claude-code", EXTERNAL, "Claude Code only accepts a certificate issued by an authority it trusts"],
      ["claude-code", null, "Claude Code only accepts a certificate issued by an authority it trusts"],
      ["codex", SELF_SIGNED, `export SSL_CERT_FILE=${SELF_SIGNED.trustFile}`],
      ["codex", MKCERT, `export SSL_CERT_FILE=${MKCERT.trustFile}`],
      ["codex", { kind: "self-signed", trustFile: null }, "Codex only accepts a certificate issued by an authority it trusts"],
      ["codex", EXTERNAL, "Codex only accepts a certificate issued by an authority it trusts"],
      ["antigravity", SELF_SIGNED, "Antigravity cannot trust a self-signed certificate"],
      ["antigravity", MKCERT, "Antigravity only accepts a certificate issued by an authority it trusts"],
    ])("away from home, %s with certificate %j", async (agent, certificate, expected) => {
      await open(gateway({ certificate }));
      await choose(agent);
      expect(said()).toContain(expected);
    });

    test("a self-signed certificate offers mkcert to an agent that can be told to trust it, and links to the owner's own address", async () => {
      await open(gateway());
      await choose("claude-code");
      expect(said()).toContain("mkcert");
      await click(host.querySelector(".access-agent-steps .is-warning a[href='/portal/settings/own-address']"));
      expect(router.navigate).toHaveBeenCalledWith("/portal/settings/own-address");
    });

    test.each([
      ["claude-code", SELF_SIGNED, "It can't trust a self-signed certificate", "mkcert"],
      ["claude-code", EXTERNAL, "It accepts only a certificate that an authority it knows issued for the address it connects to", null],
      ["claude-code", null, "It accepts only a certificate that an authority it knows issued for the address it connects to", null],
      ["codex", SELF_SIGNED, "doesn't offer it for another computer yet", null],
      ["codex", MKCERT, "doesn't offer it for another computer yet", null],
    ])("at home, %s with certificate %j", async (agent, certificate, why, offered) => {
      for (const plain of [true, false]) {
        await act(() => render(null, host));
        const thisComputer = plain ? LISTENING : { state: "off", gatewayUrl: "https://localhost:7600" };
        await open(gateway({ certificate, thisComputer }));
        await runOn("home");
        await choose(agent);
        expect(said()).toContain(why);
        expect(said()).toContain("Settings, Connectivity");
        expect(said()!.includes("mkcert")).toBe(offered === "mkcert");
        // This computer is a way out only while its plain address answers.
        expect(host.querySelector(".access-link-button") !== null).toBe(plain);
        expect(commands()).toEqual([]);
      }
    });

    test("at home, mkcert's authority is downloaded, with what trusting it means", async () => {
      await open(gateway({ certificate: MKCERT }));
      await runOn("home");
      await choose("claude-code");
      expect(host.querySelector(".access-agent-download")?.getAttribute("href")).toBe("/portal/api/access/certificate");
      expect(said()).toContain("also trusts every other certificate made with it there");
      expect(commands()[0]).toBe('export NODE_EXTRA_CA_CERTS="$HOME/omnesis-gateway-ca.pem"');
    });

    test("the way out at home leads to this computer, or to Connectivity", async () => {
      await open(gateway({ certificate: { kind: "external", trustFile: null } }));
      await runOn("home");
      await choose("claude-code");
      await click([...host.querySelectorAll(".access-agent-steps .is-warning a")].at(-1));
      expect(router.navigate).toHaveBeenCalledWith("/portal/settings/connectivity");
      await click(host.querySelector(".access-link-button"));
      expect(host.querySelector(".access-mcp-resource code")?.textContent).toBe(PLAIN);
    });

    test("one still being issued asks only for patience", async () => {
      await open(gateway({ resources: [entry(DOMAIN, { certificatePending: true })] }));
      await choose("claude-code");
      expect(host.querySelector(".access-agent-steps .access-agent-public[role='status']")).not.toBeNull();
      expect(host.querySelector(".access-agent-steps .is-warning")).toBeNull();
    });

    test("a publicly trusted one warns nobody", async () => {
      await open(gateway({ resources: [entry(DOMAIN, { publiclyTrusted: true })], certificate: null }));
      for (const agent of agents()) {
        await choose(agent!);
        expect(host.querySelector(".access-agent-steps .is-warning"), agent!).toBeNull();
        expect(host.querySelector(".access-agent-trust"), agent!).toBeNull();
      }
    });
  });

  describe("notices about the address itself", () => {
    test("every link in them opens the page it names", async () => {
      await open(gateway({ resource: RELAY, resources: [entry(RELAY, { publiclyTrusted: true })] }), {
        relay: { state: "off", url: RELAY },
      });
      for (const agent of agents()) {
        await choose(agent!);
        for (const link of host.querySelectorAll(".access-agent-public a[href^='/portal']")) {
          router.navigate.mockClear();
          await click(link);
          expect(router.navigate).toHaveBeenCalledWith(link.getAttribute("href"));
        }
      }
    });
  });

  describe("a managed integration", () => {
    const trusted = () =>
      gateway({
        resources: [entry(DOMAIN, { publiclyTrusted: true }), entry(HOME, { direct: false })],
        certificate: null,
      });
    const device = (over: Record<string, unknown>) => ({
      id: "dev-1",
      name: "omnesis-openclaw",
      kind: "agent",
      online: true,
      capabilities: { agentIntegration: { harness: "openclaw" } },
      ...over,
    });

    describe("where the certificate does not name the address", () => {
      const unnamed = (resource: string, over = {}) => entry(resource, { namesAddress: false, ...over });
      const steps = () => host.querySelector(".access-agent-steps")!.textContent!.replace(/\s+/gu, " ");

      test("its own list leaves that address out while another would do", async () => {
        await open(gateway({ resources: [unnamed(DOMAIN), entry(HOME, { namesAddress: true })] }));
        await choose("openclaw");
        expect(host.querySelector("#access-agent-address")).toBeNull();
        expect(commands().join("\n")).toContain("https://omnesis.local:7600");
        expect(commands().join("\n")).not.toContain("omnesis.example.org");
      });

      test("at home it asks for no code, and sends to another address or away", async () => {
        const byNumber = "https://192.168.0.20:7600/mcp";
        const away = [entry(DOMAIN, { publiclyTrusted: true, namesAddress: true })];
        for (const [entries, way] of [
          [[unnamed(HOME), entry(byNumber, { namesAddress: true })], "Pick another address"],
          [[unnamed(HOME), unnamed(byNumber)], "Choose Somewhere else"],
        ] as const) {
          await act(() => render(null, host));
          await open(gateway({ resources: away, homeNetwork: { allowed: true, resources: entries } }));
          await runOn("home");
          await choose("hermes");
          expect(steps()).toContain("Hermes refuses to connect to this address.");
          expect(steps()).toContain("doesn't name omnesis.local");
          expect(steps()).toContain(way);
          expect(button("Create")).toBeUndefined();
          expect(commands()).toEqual([]);
        }
        await click(button("Choose Somewhere else"));
        expect(host.querySelector(".access-mcp-resource code")?.textContent).toBe(DOMAIN);
      });

      test("on this computer, with no address that would do, it links to the certificate docs", async () => {
        const thisComputer = { ...LISTENING, namesAddress: false };
        await open(atHomeOnly({ resources: [unnamed(LOCAL)], thisComputer }));
        await choose("openclaw");
        expect(steps()).toContain("doesn't name localhost");
        expect(host.querySelector(".access-agent-steps .is-warning a")?.getAttribute("href")).toContain("#certificates");
      });

      test("on this computer, an address that stands in is the one it pairs at", async () => {
        const thisComputer = { ...LISTENING, gatewayUrl: "https://omnesis.example.org" };
        await open(gateway({ resources: [entry(DOMAIN, { publiclyTrusted: true, namesAddress: true })], thisComputer }));
        await runOn("machine");
        await choose("openclaw");
        expect(commands().join("\n")).toContain("--gateway-url https://omnesis.example.org");
        await choose("codex");
        expect(commands()[0]).toContain(PLAIN);
      });
    });

    test("is told to connect Tailscale where only the tailnet can pair", async () => {
      await open(
        gateway({
          resources: [entry(DOMAIN, { publiclyTrusted: true, tailscaleHost: "public", pairsOnTailnetOnly: true })],
          certificate: null,
        }),
      );
      await choose("openclaw");
      expect(text()).toContain("this address pairs a machine only on your Tailscale network");
      expect(button("Create")).toBeTruthy();
      await choose("codex");
      expect(host.querySelector(".access-agent-steps .access-agent-public")).toBeNull();
    });

    test("pairs against the address chosen, with a code the commands carry", async () => {
      api.pairDevice.mockResolvedValue({ pairingCode: "K7Q2-M9XD", expiresAt: Date.now() + 600_000 });
      await open(trusted());
      await choose("openclaw");
      const select = host.querySelector<HTMLSelectElement>("#access-agent-address")!;
      expect(select.querySelectorAll("option")).toHaveLength(2);
      Object.defineProperty(select, "value", { configurable: true, value: "1" });
      await change(select);
      await click(button("Create"));
      expect(api.pairDevice).toHaveBeenCalledWith({ kind: "agent" });
      expect(commands().join("\n")).toContain("https://omnesis.local:7600");
      expect(commands().join("\n")).toContain("K7Q2-M9XD");
    });

    test("tells its known devices apart by their state, and reconnects the one chosen", async () => {
      api.pairDevice.mockResolvedValue({ pairingCode: "R3C0-NN3C", expiresAt: Date.now() + 600_000 });
      api.listDevices.mockResolvedValue({
        items: [
          device({ id: "on", name: "one", lastSeenAt: 3 }),
          device({ id: "off", name: "two", online: false, pairedAt: 2 }),
          device({ id: "gone", name: "three", revokedAt: 1 }),
        ],
      });
      await open(trusted());
      await choose("openclaw");
      const states = [...host.querySelectorAll(".access-agent-reconnect-state")].map((one) => one.textContent);
      expect(new Set(states).size).toBe(3);
      await change(host.querySelector("input[name='access-agent-reconnect'][value='off']"));
      await click(button("Create"));
      expect(api.pairDevice).toHaveBeenCalledWith({ kind: "agent", repairDeviceId: "off" });
      expect([...host.querySelectorAll(".access-agent-pairing p strong")].at(-1)?.textContent).toBe("two");
      await change(host.querySelector("input[name='access-agent-reconnect'][value='another']"));
      await click(button("Create"));
      expect(api.pairDevice).toHaveBeenLastCalledWith({ kind: "agent" });
    });

    test("a device list that cannot be read leaves ordinary pairing", async () => {
      api.listDevices.mockRejectedValue(new Error("offline"));
      await open(trusted());
      await choose("openclaw");
      expect(host.querySelector(".access-agent-reconnect")).toBeNull();
      expect(button("Create")!.disabled).toBe(false);
    });

    test("a code that cannot be made says so", async () => {
      api.pairDevice.mockRejectedValue(new Error("no"));
      await open(trusted());
      await choose("openclaw");
      await click(button("Create"));
      expect(host.querySelector(".access-agent-pairing .access-error")).not.toBeNull();
    });

    test.each(["resolve", "reject"] as const)(
      "an answer (%s) for an agent no longer chosen changes nothing",
      async (how) => {
        const settleCode: { resolve?: (value: unknown) => void; reject?: (reason: unknown) => void } = {};
        const settleDevices: typeof settleCode = {};
        api.pairDevice.mockReturnValue(new Promise((resolve, reject) => Object.assign(settleCode, { resolve, reject })));
        await open(trusted());
        await choose("openclaw");
        await click(button("Create"));
        api.listDevices.mockReturnValue(new Promise((resolve, reject) => Object.assign(settleDevices, { resolve, reject })));
        await choose("hermes");
        await choose("claude-code");
        const before = host.innerHTML;
        settleCode[how]!({ pairingCode: "L4TE-C0DE", expiresAt: Date.now() });
        settleDevices[how]!({ items: [] });
        await settle();
        expect(host.innerHTML).toBe(before);
        expect(before).not.toContain("L4TE-C0DE");
      },
    );
  });

  describe("the setup it shows", () => {
    test("choosing the chosen agent again puts it away, and its ways are tabs", async () => {
      await open(gateway({ resources: [entry(DOMAIN, { publiclyTrusted: true })], certificate: null }));
      let tabbed = 0;
      for (const agent of agents()) {
        await choose(agent!);
        for (const tab of [...host.querySelectorAll("[role='tab']")].reverse()) {
          await click(tab);
          expect(tab.getAttribute("aria-selected")).toBe("true");
          tabbed += 1;
        }
        await choose(agent!);
        expect(host.querySelector(".access-agent-steps")).toBeNull();
      }
      expect(tabbed).toBeGreaterThan(0);
    });
  });

  describe("an agent unlike the listed ones", () => {
    const novel = (over: Record<string, unknown> = {}) => ({
      id: "novel",
      name: "Novel",
      icon: { src: "/portal/img/agents/novel.svg" },
      commands: [],
      note: [],
      docs: "https://omnesis.dev/docs/connect",
      ...over,
    });

    test("one with no setting for trusting a certificate is told so, away and at home", async () => {
      extra.agent = () => novel({ blocked: true, needsTrustedCertificate: "Novel only accepts a public certificate" });
      await open(gateway());
      await choose("novel");
      expect(text()).toContain("Novel cannot trust a self-signed certificate");
      await runOn("home");
      await choose("novel");
      expect(text()).toContain("It can't trust a self-signed certificate");
    });

    test("a notice may link outside the portal", async () => {
      const link = { href: "https://omnesis.dev/docs/connect#mcp-address", text: "the docs" };
      extra.agent = () =>
        novel({ addressNotice: { usable: true, notice: { warning: false, paragraphs: [["See ", link]] } } });
      await open(gateway());
      await choose("novel");
      expect(host.querySelector(".access-agent-public a")?.getAttribute("href")).toBe(link.href);
    });

    test("one left with fewer ways than the tab chosen shows its first", async () => {
      const ways = [
        { label: "First", value: "novel first" },
        { label: "Second", value: "novel second" },
      ];
      let left = ways;
      extra.agent = () => novel({ alternatives: true, commands: left });
      await open(gateway());
      await choose("novel");
      await click(host.querySelectorAll("[role='tab']")[1]);
      expect(commands()).toEqual(["novel second"]);
      left = ways.slice(0, 1);
      await open(gateway());
      expect(commands()).toEqual(["novel first"]);
    });
  });

  describe("a managed integration on this computer", () => {
    test("is left out while the gateway has no HTTPS address there", async () => {
      await open(atHomeOnly({ thisComputer: { state: "listening", resource: PLAIN, port: 7601 } }));
      const listed = agents();
      expect(listed).toContain("claude-code");
      expect(listed).not.toContain("openclaw");
    });
  });

  describe("the code an agent shows", () => {
    async function enter(code: string) {
      const input = host.querySelector<HTMLInputElement>(".access-code-input")!;
      Object.defineProperty(input, "value", { configurable: true, writable: true, value: code });
      await change(input, "input");
      await change(host.querySelector("form"), "submit");
    }
    const request = (over: Record<string, unknown> = {}) => ({
      request: { approvalId: "ap/1", status: "pending", expiresAt: Date.now() + 60_000, ...over },
    });
    const error = () => host.querySelector(".access-connect-step .access-error")?.textContent;

    test("a pending one opens its own page, once the dialog is closed", async () => {
      api.lookupAccessAuthorization.mockResolvedValue(request());
      await open(gateway());
      await enter(" abcd-efgh ");
      expect(api.lookupAccessAuthorization).toHaveBeenCalledWith("ABCD-EFGH");
      expect(onClose).toHaveBeenCalledOnce();
      expect(router.navigate).toHaveBeenCalledWith("/portal/settings/access/authorizations/ap%2F1");
    });

    test("while it is looked up, the form says so and waits", async () => {
      let found!: (value: unknown) => void;
      api.lookupAccessAuthorization.mockReturnValue(new Promise((resolve) => (found = resolve)));
      await open(gateway());
      await enter("ABCD-EFGH");
      expect(host.querySelector("form")?.getAttribute("aria-busy")).toBe("true");
      expect(host.querySelector(".access-connect-status")?.textContent).toBeTruthy();
      expect(host.querySelector<HTMLButtonElement>("form button")!.disabled).toBe(true);
      found(request());
      await settle();
      expect(host.querySelector("form")?.getAttribute("aria-busy")).toBe("false");
    });

    test("nothing typed asks nothing", async () => {
      await open(gateway());
      await enter("   ");
      expect(api.lookupAccessAuthorization).not.toHaveBeenCalled();
    });

    test.each([
      ["one that lapsed", request({ expiresAt: 1 })],
      ["one that lapsed after it was decided", request({ status: "approved", expiresAt: 1 })],
      ["one already decided", request({ status: "denied" })],
    ])("%s says why it cannot be opened", async (_what, found) => {
      api.lookupAccessAuthorization.mockResolvedValue(found);
      await open(gateway());
      await enter("ABCD-EFGH");
      expect(error()).toBeTruthy();
      expect(router.navigate).not.toHaveBeenCalled();
    });

    test.each([
      ["unknown to the gateway", Object.assign(new Error("missing"), { status: 404 })],
      ["that could not be checked", new Error("offline")],
      ["that failed without a reason", undefined],
    ])("one %s says so", async (_what, failure) => {
      api.lookupAccessAuthorization.mockRejectedValue(failure);
      await open(gateway());
      await enter("ABCD-EFGH");
      expect(error()).toBeTruthy();
    });
  });
});
