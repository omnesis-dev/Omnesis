// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerRule, connection, level, MCP, overview, relay } from "../../testing/access.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { HoldWatch } from "./relay.js";
import { securityHoldBanner } from "./index.js";
import type { App } from "../../app/app.js";
import type { AgentKind } from "./agents.js";

const RELAY = "/admin/cloud-relay";
const LOOKUP = "/admin/access/authorizations/lookup";
const REQUEST = "/admin/access/authorizations/q1";
const DECISION = `${REQUEST}/decision`;
const PAIR = "/admin/devices/pair";
const soon = Date.now() + 9 * 60_000;

const found = (request: object = {}, over: object = {}): object => ({
  request: {
    approvalId: "q1",
    status: "pending",
    clientName: "claude-code",
    redirectOrigin: "http://localhost:4100",
    userCode: "KQ7M-0O1I",
    resource: MCP,
    expiresAt: soon,
    ...request,
  },
  connection: { defaultName: "claude-code", defaultLevelName: "claude-code", match: null },
  ...over,
});

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
  library.on("GET", RELAY, relay());
  library.on("GET", "/admin/access", overview());
  library.on("GET", "/admin/models", { inference: { assignments: { agent: "a-model" } } });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(): Promise<void> {
  ({ app, ui } = await openTestApp(readyState));
  app.show("assistants");
  await ui.settle();
}
async function openGuide(kind: AgentKind): Promise<void> {
  await open();
  await ui.act("assistant-connect");
  await ui.act(`connect-assistant-${kind}`);
}
const waiting = (clientName: string): void =>
  void library.on("GET", "/portal/api/access/pending", {
    pendingRequests: [{ id: "q1", clientName, expiresAt: soon }],
  });
async function openConnectionRequest(
  answer: object = found(),
  clientName = "claude-code",
): Promise<void> {
  waiting(clientName);
  library.on("GET", REQUEST, answer).on("POST", DECISION, {});
  await open();
  await ui.act("approval-connection-q1");
}
const decisions = (): unknown[] => library.to("POST", DECISION).map(({ body }) => body);

describe("the steps to connect an assistant", () => {
  it("copies a command exactly", async () => {
    await openGuide("claudeCode");
    await ui.act("assistant-copy-server", "copy");
    expect(ui.calls).toContainEqual({
      method: "copyText",
      params: { text: `claude mcp add --transport http --scope user omnesis ${MCP}` },
    });
  });

  it("leads through ChatGPT’s own pages with the library’s address", async () => {
    await openGuide("chatgpt");
    expect(ui.get("copy-mcp-address").props.text).toBe(MCP);
    const shown = ui.all().flatMap(({ name, props }) => name ?? (props.text as string) ?? []);
    const at = (what: string) => shown.findIndex((item) => item.startsWith(what));
    const order = [
      "Open ChatGPT plugins",
      "assistant-plugins-link",
      "Name it Omnesis",
      "copy-mcp-address",
      "Select I understand",
      "assistant-requirements-link",
    ].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(ui.text()).not.toMatch(/\b[12]\. /);
    await ui.act("assistant-plugins-link");
    expect(ui.calls).toContainEqual({
      method: "openUrl",
      params: { url: "https://chatgpt.com/plugins" },
    });
  });

  it("sends the owner to their account when the library has no address yet", async () => {
    library.on("GET", RELAY, relay({ enabled: false }));
    library.on("GET", "/admin/access", overview({ oauth: { resources: [] } }));
    await openGuide("claude");
    expect(ui.find("connect-account")).toBeDefined();
    expect(ui.find("copy-mcp-address")).toBeUndefined();
  });

  it.each([
    ["an address that does not answer", { publicMcp: { ready: false, lastError: "timeout" } }],
    ["an address that could not be secured", { certificate: { state: "failed" } }],
    ["an account that was not connected", { account: { linked: false } }],
  ])("goes on by itself after %s", async (_name, trouble) => {
    library.on("GET", RELAY, relay(trouble));
    library.on("GET", "/admin/access", overview({ oauth: { resources: [{ resource: MCP }] } }));
    await open();
    stopClock();
    try {
      await ui.act("assistant-connect");
      await ui.act("connect-assistant-claude");
      expect(ui.get("connect-address").props.kind).toBe("attention");
      library.on("GET", RELAY, relay());
      await pass(ui, 5_000);
      expect(ui.find("connect-address")).toBeUndefined();
      expect(ui.get("copy-mcp-address").props.text).toBe(MCP);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never gives out an address the library takes no sign-ins at", async () => {
    library.on(
      "GET",
      RELAY,
      relay({ publicMcp: { ready: true, url: "https://other.example.com/mcp" } }),
    );
    library.on("GET", "/admin/access", overview({ oauth: { resources: [{ resource: MCP }] } }));
    await openGuide("claude");
    expect(ui.find("copy-mcp-address")).toBeUndefined();
    expect(ui.find("connect-address")).toBeDefined();
  });

  it("opens the request that belongs to the code typed", async () => {
    await openGuide("claudeCode");
    library.on("GET", REQUEST, found());
    library.on("POST", LOOKUP, () => {
      waiting("claude-code");
      return found();
    });
    await ui.act("assistant-comparison-code", "change", " KQ7M-0O1I ");
    await ui.act("assistant-find-request");
    expect(library.to("POST", LOOKUP)[0]?.body).toEqual({ code: "KQ7M-0O1I" });
    expect(ui.page.name).toBe("connection-request");
  });

  it.each([
    ["a code nobody knows", () => Promise.reject(refusal(404)), "No connection request matches"],
    ["a request that has run out", () => found({ expiresAt: Date.now() - 1 }), "expired"],
  ])("does not open %s", async (_name, answer, words) => {
    await openGuide("claudeCode");
    library.on("POST", LOOKUP, answer);
    await ui.act("assistant-comparison-code", "change", "KQ7M-0O1I");
    await ui.act("assistant-find-request");
    expect(ui.get("connect-failure").props.title).toContain(words);
    expect(ui.get("assistant-comparison-code").props.value).toBe("KQ7M-0O1I");
  });

  it("makes a code for an agent with its own device, and withdraws it when the page closes", async () => {
    library.on("POST", PAIR, { pairingCode: "AB-12", expiresAt: soon });
    library.on("DELETE", PAIR, {});
    await openGuide("hermes");
    expect(library.to("POST", PAIR)).toHaveLength(1);
    expect(library.to("POST", PAIR)[0]?.body).toEqual({ kind: "agent" });
    expect(ui.get("assistant-copy-connect").props.text).toBe(
      "omnesis connect hermes --gateway-url https://library.example.com --code AB-12",
    );
    app.nav.back();
    await ui.settle();
    expect(library.to("DELETE", PAIR)[0]?.body).toEqual({ pairingCode: "AB-12" });
  });

  it("replaces a code that has expired while the page is open", async () => {
    library.on("POST", PAIR, { pairingCode: "AB-12", expiresAt: Date.now() - 1 });
    library.on("DELETE", PAIR, {});
    await openGuide("hermes");
    library.on("POST", PAIR, { pairingCode: "CD-34", expiresAt: soon });
    await vi.waitFor(
      async () => {
        await ui.settle();
        expect(ui.get("assistant-copy-connect").props.text).toContain("--code CD-34");
      },
      { timeout: 8_000 },
    );
    expect(library.to("DELETE", PAIR)[0]?.body).toEqual({ pairingCode: "AB-12" });
  }, 10_000);

  it("offers to try again when no code could be made, and does not ask by itself", async () => {
    library.on("POST", PAIR, () => Promise.reject(refusal(500)));
    await openGuide("hermes");
    expect(ui.get("connect-failure").props.title).toContain("could not be made");
    expect(library.to("POST", PAIR)).toHaveLength(1);
    library.on("POST", PAIR, { pairingCode: "AB-12", expiresAt: soon });
    await ui.act("connect-make-command");
    expect(ui.get("assistant-copy-connect").props.text).toContain("--code AB-12");
    expect(ui.find("connect-failure")).toBeUndefined();
  });

  it("says so once an agent joined with that code, and not for one that had joined before", async () => {
    const agent = (id: string, name: string): object => ({ id, name, kind: "agent" });
    library.on("GET", "/admin/devices", { items: [agent("a1", "Old agent")] });
    library.on("POST", PAIR, { pairingCode: "AB-12", expiresAt: soon });
    await openGuide("hermes");
    library.on("GET", "/admin/devices", {
      items: [agent("a1", "Old agent"), agent("a2", "New agent")],
    });
    await app.library.refresh();
    await ui.settle();
    expect(ui.get("assistant-connection-status").props.title).toBe("New agent is connected");
  });
});

describe("an assistant that asks to connect", () => {
  it("shows its code exactly, and gives it nothing until the owner chose a source", async () => {
    await openConnectionRequest();
    expect(ui.get("connection-code").props.text).toBe("KQ7M-0O1I");
    expect(ui.get("assistant-allow").props.disabled).toBe(true);
    expect(decisions()).toEqual([]);
    await ui.act("assistant-access-sources-allow-all");
    expect(ui.get("assistant-allow").props.disabled).toBe(false);
  });

  it("puts it on a level as that level was shown", async () => {
    await openConnectionRequest();
    await ui.act("connection-access", "change", "level:l2");
    await ui.act("assistant-allow");
    expect(decisions()).toEqual([
      {
        decision: "approve",
        selection: {
          kind: "new-connection",
          name: "claude-code",
          level: { kind: "existing", levelId: "l2", expectedLevelRevision: 3 },
        },
      },
    ]);
    expect(ui.find("assistant-connection-status")).toBeDefined();
  });

  it("allows nothing when the level changed while it was read", async () => {
    await openConnectionRequest();
    await ui.act("connection-access", "change", "level:l2");
    library.on("POST", DECISION, () => {
      library.on(
        "GET",
        "/admin/access",
        overview({ levels: [level("l1", "Everyday"), level("l2", "Family", { revision: 8 })] }),
      );
      throw refusal(409, "stale-level-revision");
    });
    await ui.act("assistant-allow");
    expect(ui.get("decision-failure").props.title).toContain("changed while you were reading");
    library.on("POST", DECISION, {});
    await ui.act("assistant-allow");
    expect(decisions().at(-1)).toMatchObject({
      selection: { level: { expectedLevelRevision: 8 } },
    });
  });

  it("takes over the connection it had, bound to that one's permissions", async () => {
    await openConnectionRequest(
      found(
        {},
        {
          connection: {
            defaultName: "claude-code",
            defaultLevelName: "claude-code",
            match: { connectionId: "c1", levelId: "l1" },
            recommended: "replace",
          },
        },
      ),
    );
    expect(ui.get("connection-access").props.value).toBe("replace");
    await ui.act("assistant-allow");
    expect(decisions()[0]).toMatchObject({
      selection: { kind: "replace-connection", connectionId: "c1", expectedGrantRevision: 7 },
    });
  });

  it("cannot be put on a level without what it needs", async () => {
    const notes = { capability: "notes", sources: { mode: "all" } };
    library.on(
      "GET",
      "/admin/access",
      overview({
        levels: [level("l1", "Everyday"), level("l3", "Notes only", { rules: [notes] })],
      }),
    );
    await openConnectionRequest(found({ requiresAnswer: true }));
    const options = ui.get("connection-access").props.options as {
      value: string;
      disabled?: boolean;
    }[];
    expect(options.find(({ value }) => value === "level:l3")?.disabled).toBe(true);
    expect(options.find(({ value }) => value === "level:l1")?.disabled).toBeFalsy();
  });

  it("shares nothing when denied", async () => {
    await openConnectionRequest();
    await ui.act("assistant-deny");
    expect(decisions()).toEqual([{ decision: "deny" }]);
    expect(ui.get("connection-denied").props.title).toBe(
      "Connection denied. No access was granted.",
    );
    expect(ui.find("assistant-allow")).toBeUndefined();
    await ui.act("connection-request-done");
    expect(ui.page.name).not.toBe("connection-request");
  });

  it("is for the owner to decide at whichever address of the library it came in", async () => {
    // An assistant on the computer that keeps the library signs in there, not over the internet.
    await openConnectionRequest(found({ resource: "http://127.0.0.1:7601/mcp" }));
    expect(ui.find("connection-request-failure")).toBeUndefined();
    expect(ui.get("assistant-deny").props.disabled).toBeFalsy();
    await ui.act("connection-access", "change", "level:l2");
    await ui.act("assistant-allow");
    expect(decisions()).toMatchObject([{ decision: "approve" }]);
  });

  it("cannot be allowed once it was answered", async () => {
    await openConnectionRequest(found({ status: "approved" }));
    expect(ui.find("assistant-allow")).toBeUndefined();
  });

  it("follows the sign-in until the assistant reached the library", async () => {
    await openConnectionRequest();
    await ui.act("connection-access", "change", "level:l2");
    await ui.act("assistant-allow");
    const shown = () => ui.get("assistant-connection-status").props;
    expect(shown()).toMatchObject({
      kind: "working",
      title: "Permission saved. Finish signing in from your assistant.",
    });
    const now = Date.now() + 5_000;
    const signIn = { id: "s", status: "active", clientName: "claude-code", createdAt: now };
    const joined = connection("c9", "claude-code", "l2", {
      rules: [answerRule()],
      credentials: [{ ...signIn, lastUsedAt: now }],
    });
    library.on("GET", "/admin/access", overview({ principals: [joined] }));
    await vi.waitFor(
      () =>
        expect(shown()).toMatchObject({
          kind: "ready",
          title: "Connected",
          message: expect.stringContaining("confirms a connection, not an answer"),
        }),
      { timeout: 20_000 },
    );
    await ui.settle();
  }, 30_000);

  it.each([
    [
      "an older library lists the sign-in without its state",
      () =>
        overview({
          principals: [
            connection("c9", "claude-code", "l2", { credentials: [{ id: "s", createdAt: 1 }] }),
          ],
        }),
    ],
    [
      "the library stops answering",
      () => {
        throw refusal(500);
      },
    ],
  ])("says that it could not confirm the sign-in when %s", async (_name, answer) => {
    await openConnectionRequest();
    await ui.act("connection-access", "change", "level:l2");
    stopClock();
    try {
      await ui.act("assistant-allow");
      library.on("GET", "/admin/access", answer);
      await pass(ui, 10_000);
      expect(ui.get("assistant-connection-status").props).toMatchObject({
        kind: "info",
        message: expect.stringContaining("could not confirm whether the assistant signed in"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says where ChatGPT keeps Omnesis once it may use the library", async () => {
    await openConnectionRequest(found({ clientName: "ChatGPT" }), "ChatGPT");
    await ui.act("connection-access", "change", "level:l2");
    await ui.act("assistant-allow");
    expect(ui.get("assistant-connection-status").props.message).toContain("mention @Omnesis");
    await ui.act("assistant-personal-plugins-link");
    expect(ui.calls.at(-1)).toMatchObject({ method: "openUrl" });
  });
});

describe("a security hold", () => {
  const print = "ab".repeat(32);
  const held = relay({
    incidentHold: { certificates: [print] },
    certificateMonitor: { incidents: [{ certificateFingerprint: print.toUpperCase() }] },
  });

  async function openHold(): Promise<HoldWatch> {
    library.on("GET", RELAY, held);
    await open();
    const watch = new HoldWatch(app);
    await watch.refresh();
    const banner = securityHoldBanner(app, watch);
    expect(banner?.props.title).toBe("New devices wait for your approval");
    const review = banner!.slots.actions![0]!;
    review.handlers.activate!(undefined);
    await ui.settle();
    return watch;
  }

  it("explains itself, and ends only when the owner says so", async () => {
    const watch = await openHold();
    expect(ui.get("security-hold-summary").props.text).toContain("didn’t create");
    await ui.act("security-hold-copy");
    const copied = ui.calls.find(({ method }) => method === "copyText")?.params;
    expect((copied as { text: string }).text).toContain(print);
    library.on("POST", `${RELAY}/incidents/ack`, () => void library.on("GET", RELAY, relay()));
    await ui.act("security-hold-resume");
    await ui.act("security-hold-confirm", "choose", "cancel");
    expect(library.to("POST", `${RELAY}/incidents/ack`)).toHaveLength(0);
    await ui.act("security-hold-resume");
    await ui.act("security-hold-confirm", "choose", "confirm");
    expect(watch.hold).toBeUndefined();
    expect(ui.page.name).toBe("assistants");
    watch.dispose();
  });

  it("says where it can be ended when that is not here, and stays", async () => {
    const watch = await openHold();
    library.on("POST", `${RELAY}/incidents/ack`, () => {
      throw refusal(403, "local-request-required");
    });
    await ui.act("security-hold-resume");
    await ui.act("security-hold-confirm", "choose", "confirm");
    expect(ui.get("security-hold-failure").props.title).toContain("only on the computer");
    expect(watch.hold).toBeDefined();
    watch.dispose();
  });
});
