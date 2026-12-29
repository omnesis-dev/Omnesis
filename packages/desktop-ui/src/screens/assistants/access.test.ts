// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerRule, connection, level, overview } from "../../testing/access.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import type { App } from "../../app/app.js";

const LEVELS = "/admin/access/levels";
const DESK = "/admin/access/principals/c1";
const MOVE = "/admin/access/connections/c1/level";
const REVOKE = "/portal/api/access/revoke";

let library: StubApprovals;
let app: App;
let ui: TestApplication;

const access = (over?: object): void => void library.on("GET", "/admin/access", overview(over));

beforeEach(() => {
  library = new StubApprovals();
  access();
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
const choose = (name: string, choice: string): Promise<void> => ui.act(name, "choose", choice);
const type = (name: string, text: string): Promise<void> => ui.act(name, "change", text);

describe("the assistants page", () => {
  it("lists every level with what it allows and who is on it", async () => {
    await open();
    expect(ui.get("level-l1").props.title).toBe("Everyday");
    expect(ui.get("connection-c1").props.title).toBe("Desk helper");
    expect(ui.get("connection-c1").props.status).toEqual({ kind: "ready", label: "Connected" });
  });

  it("says in one line each what a level lets out, and leads to the policy behind it", async () => {
    await open();
    expect(ui.get("level-terms-l1").props.items).toEqual([
      { label: "Answers", value: "Reviewed by Balanced · All sources", status: "ready" },
      { label: "Originals", value: "Blocked", status: "off" },
      { label: "Add notes", value: "Blocked", status: "off" },
    ]);
    const items = ui.get("level-menu-l1").props.items as { id: string; title: string }[];
    expect(items.find(({ id }) => id === "policy")?.title).toBe("Read “Balanced”");
  });

  it("warns when answers leave without a privacy review", async () => {
    const rules = [answerRule({ release: { mode: "unreviewed" } })];
    access({ levels: [level("l1", "Everyday", { rules })] });
    await open();
    expect(ui.get("level-terms-l1").props.items).toMatchObject([
      { value: "No privacy review · All sources", status: "attention" },
      {},
      {},
    ]);
  });

  it("does not call a connection connected that nothing ever signed in to", async () => {
    access({ principals: [connection("c1", "Desk helper", "l1", { credentials: [] })] });
    await open();
    expect(ui.get("connection-c1").props.status).toBeUndefined();
  });

  it("says when a connection was signed out", async () => {
    const credentials = [{ id: "s", clientName: "claude-code", createdAt: 1, revokedAt: 2 }];
    access({ principals: [connection("c1", "Desk helper", "l1", { credentials })] });
    await open();
    expect(ui.get("connection-c1").props.status).toMatchObject({ label: "Signed out" });
  });

  it("keeps its shape and leads to connecting one when there is none", async () => {
    access({ principals: [], levels: [] });
    await open();
    expect(ui.find("assistants-none")).toBeDefined();
    expect(ui.get("access-levels").props.title).toBe("Access levels");
    expect(ui.get("access-level-create").props.style).not.toBe("suggested");
    await ui.act("assistant-connect");
    expect(ui.find("connect-assistant-chatgpt")).toBeDefined();
  });

  it("does not say that nothing is connected before it knows", async () => {
    library.on("GET", "/admin/access", () => new Promise(() => {}));
    await open();
    expect(ui.find("assistants")).toBeDefined();
    expect(ui.find("assistants-none")).toBeUndefined();
  });

  it("says why the list cannot be shown, and shows it once it can", async () => {
    library.on("GET", "/admin/access", () => {
      throw refusal(500);
    });
    await open();
    expect(ui.find("assistants-none")).toBeUndefined();
    expect(ui.find("assistant-connect")).toBeDefined();
    access();
    await ui.act("try-again");
    expect(ui.find("connection-c1")).toBeDefined();
  });
});

describe("an access level", () => {
  it("is created with exactly the permissions chosen, reading nothing until a source is", async () => {
    library.on("POST", LEVELS, {});
    await open();
    await ui.act("access-level-create");
    await type("access-level-name", "Travel");
    expect(ui.get("access-level-save").props.disabled).toBe(true);
    expect(ui.get("assistant-access-sources-count").props.text).toBe("0 of 2 allowed");
    await ui.act("assistant-access-sources-notes:one", "change", true);
    expect(ui.get("assistant-access-sources-count").props.text).toBe("1 of 2 allowed");
    await ui.act("access-level-save");
    const [request] = library.to("POST", LEVELS);
    expect(request?.body).toMatchObject({
      name: "Travel",
      rules: [
        {
          capability: "answer",
          sources: { mode: "allowlist", sourceIds: ["notes:one"] },
          release: { mode: "reviewed", policyFamilyId: "p1" },
        },
      ],
    });
    expect(library.byOwner).toContain(`POST ${LEVELS}`);
    expect(ui.page.name).toBe("assistants");
  });

  it("refuses a name that is taken", async () => {
    await open();
    await ui.act("access-level-create");
    await type("access-level-name", "everyday");
    expect(ui.get("access-level-name").props.error).toContain("already uses this name");
    await type("access-level-name", "Travel");
    expect(ui.get("access-level-name").props.error).toBeUndefined();
  });

  it("says what each permission lets out, and asks for sources once for both ways of reading", async () => {
    await open();
    await ui.act("access-level-create");
    expect(ui.get("assistant-access-direct").props).toMatchObject({
      title: "Read original documents",
      subtitle: expect.stringContaining("without a privacy check"),
    });
    await ui.act("assistant-access-direct", "change", true);
    expect(ui.find("assistant-access-sources")).toBeDefined();
    await ui.act("assistant-access-separate-sources", "change", true);
    expect(ui.find("assistant-access-sources")).toBeUndefined();
    expect(ui.get("assistant-access-answer-sources").props.title).toBe("For asking questions");
    expect(ui.get("assistant-access-direct-sources").props.title).toBe("For reading documents");
  });

  it("chooses where answers may be approved, and what is shown there", async () => {
    library.on("PATCH", `${LEVELS}/l1`, {});
    await open();
    await ui.act("access-level-l1");
    await ui.act("assistant-access-approval-cards", "change", false);
    await ui.act("assistant-access-approval-terminal", "change", false);
    expect(ui.find("assistant-access-approval-show")).toBeUndefined();
    await ui.act("assistant-access-approval-terminal", "change", true);
    await ui.act("assistant-access-approval-show", "change", "link");
    await ui.act("access-level-review");
    expect(ui.text()).toContain("Questions in the terminal, with a link");
    await ui.act("access-level-save");
    expect(library.to("PATCH", `${LEVELS}/l1`)[0]?.body).toMatchObject({
      rules: [{ agentAppApprovals: { cards: false, terminal: true, show: "link" } }],
    });
  });

  it("asks in chat apps and in the terminal alike, with a link when the owner prefers one", async () => {
    const agentAppApprovals = { cards: true, terminal: true, show: "link" };
    access({ levels: [level("l1", "Everyday", { rules: [answerRule({ agentAppApprovals })] })] });
    await open();
    await ui.act("access-level-l1");
    expect(ui.get("assistant-access-approval-cards").props.value).toBe(true);
    expect(ui.get("assistant-access-approval-terminal").props.value).toBe(true);
    expect(ui.get("assistant-access-approval-show").props).toMatchObject({
      label: "What to show",
      value: "link",
    });
  });

  it("saves only what was reviewed, bound to the revision that was opened", async () => {
    library.on("PATCH", `${LEVELS}/l1`, {});
    await open();
    await ui.act("access-level-l1");
    await ui.act("privacy-policy-picker", "change", "p2");
    await ui.act("access-level-review");
    expect(ui.find("access-level-change-release")).toBeDefined();
    expect(library.to("PATCH", `${LEVELS}/l1`)).toHaveLength(0);
    await ui.act("access-level-save");
    const [request] = library.to("PATCH", `${LEVELS}/l1`);
    expect(request?.body).toMatchObject({
      expectedRevision: 3,
      rules: [{ release: { mode: "reviewed", policyFamilyId: "p2" } }],
    });
    expect(ui.page.name).toBe("assistants");
  });

  it("keeps the changes and saves nothing over a level that changed elsewhere", async () => {
    library.on("PATCH", `${LEVELS}/l1`, () => {
      access({ levels: [level("l1", "Everyday", { revision: 4, connectionCount: 1 })] });
      throw refusal(409, "stale-level-revision");
    });
    await open();
    await ui.act("access-level-l1");
    await ui.act("privacy-policy-picker", "change", "p2");
    await ui.act("access-level-review");
    await ui.act("access-level-save");
    expect(ui.get("access-level-save-failure").props.title).toContain("nothing was saved");
    expect(ui.get("access-level-save").props.disabled).toBe(true);
    app.nav.back();
    await ui.settle();
    expect(ui.get("privacy-policy-picker").props.value).toBe("p2");
    expect(ui.get("access-level-review").props.disabled).toBe(true);
    await ui.act("access-level-latest");
    expect(ui.get("privacy-policy-picker").props.value).toBe("p1");
    expect(ui.find("access-level-moved")).toBeUndefined();
  });

  it("closes when the level was deleted elsewhere", async () => {
    await open();
    await ui.act("access-level-l2");
    await type("access-level-name", "Relatives");
    access({ levels: [level("l1", "Everyday")] });
    library.on("PATCH", `${LEVELS}/l2`, () => {
      throw refusal(409, "stale-level-revision");
    });
    await ui.act("access-level-review");
    await ui.act("access-level-save");
    app.nav.back();
    await ui.settle();
    expect(ui.get("access-level-moved").props.title).toContain("deleted on another device");
    await ui.act("access-level-latest");
    expect(ui.page.name).toBe("assistants");
  });

  it("turns watches off by name, and says they need every source before narrowing them", async () => {
    access({ levels: [level("l1", "Everyday", { rules: [answerRule({ watches: "ask" })] })] });
    library.on("PATCH", `${LEVELS}/l1`, {});
    await open();
    await ui.act("access-level-l1");
    await ui.act("assistant-access-sources-notes:one", "change", false);
    expect(ui.get("access-level-problem").props.text).toContain("Watches need “Ask questions”");
    await ui.act("assistant-access-watches", "change", "off");
    await ui.act("access-level-review");
    await ui.act("access-level-save");
    expect(library.to("PATCH", `${LEVELS}/l1`)[0]?.body).toMatchObject({
      rules: [{ watches: "off", sources: { mode: "denylist", sourceIds: ["notes:one"] } }],
    });
  });

  it("shares nothing new from an account that is no longer connected", async () => {
    const rules = [answerRule({ sources: { mode: "allowlist", sourceIds: ["old:kept"] } })];
    const filter = {
      sourceId: "old:gone",
      audience: { accessLevel: "l1", capability: "answer" },
      rules: [{ action: "share", match: [] }],
      otherwise: "hide",
    };
    access({
      levels: [
        level("l1", "Everyday", { rules: [{ ...rules[0], scopePolicies: [filter] }] }),
        level("l2", "Family"),
      ],
      sources: [
        { id: "notes:one", name: "Notes" },
        { id: "old:gone", name: "Old mail", available: false },
        { id: "old:kept", name: "Old notes", available: false },
      ],
    });
    await open();
    await ui.act("access-level-l1");
    const shown = (id: string) => ui.get(`assistant-access-sources-${id}`).props;
    expect(shown("old:gone")).toMatchObject({ value: false, disabled: true });
    await ui.act("assistant-access-sources-allow-all");
    expect(shown("notes:one").value).toBe(true);
    expect(shown("old:gone").value).toBe(false);
    expect(shown("old:kept").value).toBe(true);
    // Neither button is offered once it would change nothing.
    expect(ui.get("assistant-access-sources-allow-all").props.disabled).toBe(true);
    await ui.act("assistant-access-sources-block-all");
    expect(shown("notes:one").value).toBe(false);
    expect(ui.get("assistant-access-sources-block-all").props.disabled).toBe(true);
    // Everything is blocked, so a source connected later is as well.
    expect(shown("future").value).toBe(false);
    expect(ui.get("assistant-access-sources-allow-all").props.disabled).toBeFalsy();
  });

  it("is deleted only while nothing uses it, after asking", async () => {
    library.on("DELETE", `${LEVELS}/l2`, {});
    await open();
    const items = ui.get("level-menu-l1").props.items as { id: string; disabled?: boolean }[];
    expect(items.find(({ id }) => id === "delete")?.disabled).toBe(true);
    await choose("level-menu-l2", "delete");
    await choose("level-delete-confirm", "cancel");
    expect(library.to("DELETE", `${LEVELS}/l2`)).toHaveLength(0);
    await choose("level-menu-l2", "delete");
    await choose("level-delete-confirm", "confirm");
    expect(library.to("DELETE", `${LEVELS}/l2`)).toHaveLength(1);
  });

  it("stays when something began to use it", async () => {
    library.on("DELETE", `${LEVELS}/l2`, () => {
      throw refusal(409, "level-in-use");
    });
    await open();
    await choose("level-menu-l2", "delete");
    await choose("level-delete-confirm", "confirm");
    expect(ui.get("assistants-failure").props.title).toContain("was not deleted");
  });

  it("is renamed against the revision that was shown", async () => {
    library.on("PATCH", `${LEVELS}/l2`, {});
    await open();
    await choose("level-menu-l2", "rename");
    await type("level-rename-name", "Relatives");
    await ui.act("level-rename-save");
    expect(library.to("PATCH", `${LEVELS}/l2`)[0]?.body).toEqual({
      expectedRevision: 3,
      name: "Relatives",
    });
  });
});

describe("a connected assistant", () => {
  it("is renamed, and keeps what was typed when that fails", async () => {
    library.on("PATCH", DESK, () => {
      throw refusal(500);
    });
    await open();
    await ui.act("connection-c1", "menu", "rename");
    await type("connection-rename-name", "Study helper");
    await ui.act("connection-rename-save");
    expect(ui.find("connection-rename-failure")).toBeDefined();
    expect(ui.get("connection-rename-name").props.value).toBe("Study helper");
    library.on("PATCH", DESK, {});
    await ui.act("connection-rename-save");
    expect(library.to("PATCH", DESK).at(-1)?.body).toEqual({ name: "Study helper" });
    expect(ui.find("connection-rename-dialog")).toBeUndefined();
  });

  it("moves to a level as both were shown", async () => {
    library.on("PUT", MOVE, {});
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-access-move");
    await ui.act("assistant-move-choice", "change", "l2");
    await ui.act("assistant-move-confirm");
    expect(library.to("PUT", MOVE)[0]?.body).toEqual({
      expectedGrantRevision: 7,
      levelId: "l2",
      expectedLevelRevision: 3,
    });
    expect(ui.page.name).toBe("assistant");
  });

  it("does not move to a level that changed while it was read", async () => {
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-access-move");
    await ui.act("assistant-move-choice", "change", "l2");
    library.on("PUT", MOVE, () => {
      access({
        levels: [
          level("l1", "Everyday", { connectionCount: 1 }),
          level("l2", "Family", {
            revision: 9,
            rules: [answerRule(), { capability: "notes", sources: { mode: "all" } }],
          }),
        ],
      });
      throw refusal(409, "stale-level-revision");
    });
    await ui.act("assistant-move-confirm");
    expect(ui.get("assistant-move-failure").props.title).toContain("nothing was moved");
    library.on("PUT", MOVE, {});
    await ui.act("assistant-move-confirm");
    expect(library.to("PUT", MOVE).at(-1)?.body).toMatchObject({ expectedLevelRevision: 9 });
  });

  it("moves to a new level of its own", async () => {
    library.on("PUT", MOVE, {});
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-access-move");
    await ui.act("assistant-move-choice", "change", "new");
    await ui.act("assistant-move-confirm");
    expect(library.to("PUT", MOVE)[0]?.body).toEqual({
      expectedGrantRevision: 7,
      newLevel: { name: "Desk helper" },
    });
  });

  it("is disconnected after asking, with the level nothing else uses", async () => {
    library.on("POST", REVOKE, {}).on("DELETE", `${LEVELS}/l1`, {});
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-disconnect");
    await ui.act("assistant-disconnect-cancel");
    expect(library.to("POST", REVOKE)).toHaveLength(0);
    await ui.act("assistant-disconnect");
    await ui.act("assistant-disconnect-level", "change", true);
    await ui.act("assistant-disconnect-confirm");
    expect(library.to("POST", REVOKE)[0]?.body).toEqual({ kind: "principal", id: "c1" });
    expect(library.to("DELETE", `${LEVELS}/l1`)).toHaveLength(1);
    expect(ui.page.name).toBe("assistants");
    expect(ui.calls.at(-1)).toMatchObject({
      method: "toast",
      params: { text: expect.stringMatching(/ was disconnected\.$/) },
    });
  });

  it("can be told apart from another of the same name by its id", async () => {
    await open();
    expect(ui.get("connection-c1").props.subtitle).toMatch(/ · c1$/);
    await ui.act("connection-c1", "menu", "copy");
    expect(ui.calls.at(-1)).toMatchObject({ method: "copyText", params: { text: "c1" } });
  });

  it("keeps the access level unless the owner says otherwise", async () => {
    library.on("POST", REVOKE, {});
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-disconnect");
    expect(ui.get("assistant-disconnect-level").props.value).toBe(false);
    await ui.act("assistant-disconnect-confirm");
    expect(library.to("POST", REVOKE)).toHaveLength(1);
    expect(library.to("DELETE", `${LEVELS}/l1`)).toHaveLength(0);
  });

  it("stays connected when that could not be done", async () => {
    library.on("POST", REVOKE, () => {
      throw refusal(500);
    });
    await open();
    await ui.act("connection-c1");
    await ui.act("assistant-disconnect");
    await ui.act("assistant-disconnect-confirm");
    expect(ui.find("connection-failure")).toBeDefined();
    expect(ui.page.name).toBe("assistant");
  });
});

describe("the filter of one account", () => {
  const BASE = "/admin/access/source-filters/mail:two";
  const field = {
    field: "label",
    capability: "membership",
    noun: { one: "label", many: "labels" },
    picker: "list",
    state: { status: "ready" },
  };
  const travel = { capability: "membership", field: "label", id: "travel" };

  async function openFilter(): Promise<void> {
    await open();
    await ui.act("access-level-l1");
    await ui.act("assistant-access-sources-filter-mail:two");
  }

  it("shows the picture of an item it could not check", async () => {
    library.imageUnderstanding = true;
    library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
    library.on("GET", `${BASE}/options`, {
      sourceId: "mail:two",
      items: [{ ref: travel, label: "Travel", count: 4 }],
    });
    library.on("POST", `${BASE}/preview`, { sourceId: "mail:two", visible: 4, unmatched: 2 });
    library.on("POST", `${BASE}/unchecked`, { items: [{ id: "d1" }, { id: "d2" }] });
    library.pictures({ d1: {} });
    await openFilter();
    await ui.act("source-filter-mode", "change", "only");
    const item = ui.all().find(({ name }) => name?.startsWith("filter-picker-item-"));
    await ui.act(item!.name!, "change", true);
    await ui.act("source-filter-review");
    await vi.waitFor(() => expect(ui.find("source-filter-inspect")).toBeDefined());
    await ui.act("source-filter-inspect");
    expect(ui.get("source-filter-hidden-d1").props.icon).toMatchObject({
      asset: expect.stringContaining("/documents/d1/preview"),
    });
    expect(ui.get("source-filter-hidden-d2").props.icon).toBeDefined();
  });

  it.each([false, undefined])(
    "lists what it could not check without icons, without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
      library.on("GET", `${BASE}/options`, {
        sourceId: "mail:two",
        items: [{ ref: travel, label: "Travel", count: 4 }],
      });
      library.on("POST", `${BASE}/preview`, { sourceId: "mail:two", visible: 4, unmatched: 2 });
      library.on("POST", `${BASE}/unchecked`, { items: [{ id: "d1" }] });
      library.pictures({ d1: {} });
      await openFilter();
      await ui.act("source-filter-mode", "change", "only");
      const item = ui.all().find(({ name }) => name?.startsWith("filter-picker-item-"));
      await ui.act(item!.name!, "change", true);
      await ui.act("source-filter-review");
      await vi.waitFor(() => expect(ui.find("source-filter-inspect")).toBeDefined());
      await ui.act("source-filter-inspect");
      expect(ui.get("source-filter-hidden-d1").props.icon).toBeUndefined();
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
    },
  );

  it("shares only what was chosen, once the level is reviewed and saved", async () => {
    library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
    library.on("GET", `${BASE}/options`, {
      sourceId: "mail:two",
      items: [{ ref: travel, label: "Travel", count: 4 }],
    });
    library.on("POST", `${BASE}/preview`, {
      sourceId: "mail:two",
      visible: 4,
      hidden: 96,
      items: [{ ref: travel, label: "Travel", count: 4 }],
    });
    library.on("PATCH", `${LEVELS}/l1`, {});
    await openFilter();
    await ui.act("source-filter-mode", "change", "only");
    expect(ui.get("source-filter-review").props.disabled).toBe(true);
    const item = ui.all().find(({ name }) => name?.startsWith("filter-picker-item-"));
    await ui.act(item!.name!, "change", true);
    await ui.act("source-filter-review");
    await vi.waitFor(() =>
      expect(ui.get("source-filter-counts").props.text).toBe("4 shared · 96 hidden"),
    );
    await ui.act("source-filter-apply");
    expect(library.to("PATCH", `${LEVELS}/l1`)).toHaveLength(0);
    expect(ui.page.name).toBe("access-level");
    await vi.waitFor(() =>
      expect(ui.get("assistant-access-sources-filter-mail:two").props.subtitle).toBe(
        "4 shared · 96 hidden",
      ),
    );
    await ui.act("access-level-review");
    expect(ui.find("access-level-change-answer-data")).toBeDefined();
    await ui.act("access-level-save");
    expect(library.to("PATCH", `${LEVELS}/l1`)[0]?.body).toMatchObject({
      expectedRevision: 3,
      expectedFilterRevisions: { answer: 0 },
      rules: [
        {
          scopePolicies: [
            {
              sourceId: "mail:two",
              rules: [{ action: "share", match: [travel] }],
              otherwise: "hide",
            },
          ],
        },
      ],
    });
  });

  describe("that was saved", () => {
    const person = (value: string) => ({
      capability: "person",
      label: "Maya",
      identifiers: [{ type: "email", value }],
    });
    const broken = person("%20maya@example.com");
    const sound = person("maya@example.com");

    beforeEach(() => {
      const saved = {
        sourceId: "mail:two",
        audience: { accessLevel: "l1", capability: "answer" },
        rules: [{ action: "share", match: [broken, sound] }],
        otherwise: "hide",
      };
      const rules = [answerRule({ scopePolicies: [saved], filterRevision: 2 })];
      access({ levels: [level("l1", "Everyday", { rules })] });
      library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
      library.on("GET", `${BASE}/options`, { sourceId: "mail:two", items: [] });
      library.on("POST", `${BASE}/preview`, {
        sourceId: "mail:two",
        needsRepair: true,
        items: [
          { ref: broken, label: "Maya", unreadableIdentifiers: ["%20maya@example.com"] },
          { ref: sound, label: "Maya", count: 2 },
        ],
      });
    });

    it("says which entry can’t be checked", async () => {
      await openFilter();
      await vi.waitFor(() => expect(ui.find("source-filter-repair")).toBeDefined());
      const entries = ui.all().filter(({ name }) => name?.startsWith("source-filter-entry-"));
      expect(entries.map(({ props }) => props.subtitle)).toEqual([
        "Person · %20maya@example.com\nCouldn’t check %20maya@example.com.",
        "Person · maya@example.com",
      ]);
    });

    it("warns that all content includes everything the filter kept back", async () => {
      await openFilter();
      expect(ui.find("source-filter-removes")).toBeUndefined();
      await ui.act("source-filter-mode", "change", "all");
      expect(ui.get("source-filter-removes").props).toMatchObject({
        tone: "warning",
        text: "This removes the saved filter. The entire account will be shared.",
      });
    });

    it("asks before a cancel drops changes, and only then", async () => {
      await openFilter();
      await ui.act("source-filter-mode", "change", "except");
      await ui.act("source-filter-cancel");
      await choose("source-filter-discard", "cancel");
      expect(ui.page.name).toBe("source-filter");
      expect(ui.get("source-filter-mode").props.value).toBe("except");
      await ui.act("source-filter-mode", "change", "only");
      await ui.act("source-filter-cancel");
      expect(ui.page.name).toBe("access-level");
      await ui.act("assistant-access-sources-filter-mail:two");
      await ui.act("source-filter-mode", "change", "all");
      await ui.act("source-filter-cancel");
      await choose("source-filter-discard", "confirm");
      expect(ui.page.name).toBe("access-level");
      expect(ui.get("assistant-access-sources-filter-mail:two").props.value).toBe("Only 2 items");
    });
  });

  it("does not warn about all content where no filter was saved", async () => {
    library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
    await openFilter();
    expect(ui.find("source-filter-removes")).toBeUndefined();
    await ui.act("source-filter-cancel");
    expect(ui.page.name).toBe("access-level");
  });

  it("offers to read an account again when its filters need it, after asking", async () => {
    const state = { status: "needs-resync", text: "Mail was read before filters existed." };
    library.on("GET", BASE, {
      sourceId: "mail:two",
      connected: true,
      fields: [{ ...field, state }],
    });
    await openFilter();
    await ui.act("source-filter-mode", "change", "only");
    expect(ui.find("source-filter-needs-resync")).toBeDefined();
    const before = library.requests.filter(({ method }) => method === "POST").length;
    await ui.act("source-filter-resync");
    await choose("source-filter-resync-confirm", "cancel");
    expect(library.requests.filter(({ method }) => method === "POST")).toHaveLength(before);
  });

  it("keeps a filter it cannot draw, and lets nobody change it here", async () => {
    const unknown = { sourceId: "mail:two", rules: [{ action: "blur" }], otherwise: "share" };
    const rules = [answerRule({ scopePolicies: [unknown], filterRevision: 2 })];
    access({ levels: [level("l1", "Everyday", { rules })] });
    library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
    await openFilter();
    expect(ui.find("source-filter-saved")).toBeDefined();
    expect(ui.find("source-filter-mode")).toBeUndefined();
    expect(ui.find("source-filter-review")).toBeUndefined();
  });

  it("shows what a filter hides, and which items it cannot tell, before it applies", async () => {
    const saved = {
      sourceId: "mail:two",
      audience: { accessLevel: "l1", capability: "answer" },
      rules: [{ action: "share", match: [travel] }],
      otherwise: "hide",
    };
    const rules = [answerRule({ scopePolicies: [saved], filterRevision: 2 })];
    access({ levels: [level("l1", "Everyday", { rules })] });
    library.on("GET", BASE, { sourceId: "mail:two", connected: true, fields: [field] });
    library.on("GET", `${BASE}/options`, { sourceId: "mail:two", items: [] });
    library.on("POST", `${BASE}/preview`, {
      sourceId: "mail:two",
      visible: 12,
      hidden: 30,
      tooOld: 2,
      items: [{ ref: travel, label: "Travel", count: 12 }],
    });
    library.on("POST", `${BASE}/unchecked`, {
      items: [{ id: "d1", title: "Ferry booking", reason: "older" }],
    });
    await openFilter();
    await ui.act("source-filter-review");
    await vi.waitFor(() => expect(ui.find("source-filter-unchecked")).toBeDefined());
    expect(ui.get("source-filter-counts").props.text).toBe("12 shared · 30 hidden");
    await ui.act("source-filter-inspect");
    expect(ui.get("source-filter-hidden-d1").props.title).toBe("Ferry booking");
  });
});
