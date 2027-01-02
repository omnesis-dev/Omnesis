// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { overview } from "../../testing/access.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import type { App } from "../../app/app.js";

const ROOT = "/admin/watch/watches";
const PATH = `${ROOT}/w1`;
const keeper = { displayName: "Desk helper", clientName: "claude-code" };
const watch = (over: object = {}): object => ({
  id: "w1",
  name: "ferry",
  label: "Ferry times change",
  status: "active",
  request: "Tell me when the ferry timetable changes",
  firings: 2,
  disclosure: { externalAgent: keeper, condition: "A message says the ferry times changed" },
  ...over,
});
const task = {
  id: "h1",
  format: "claude_task",
  host: "tasks.example.com",
  url: "https://tasks.example.com/t1",
  triggerId: "t1",
  awaitingOwner: true,
  askGrantId: "grant-c1",
};
const detail = (over: object = {}): object => ({
  watch: { ...watch(), delivery: { route: { kind: "poll" }, grantId: "grant-c1" }, ...over },
});

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
  offers("ownerActions", "watchOwnerPause", "watchTaskConfirm");
  library.on("GET", "/admin/access", overview());
  library.on("GET", ROOT, { watches: [watch()] });
  library.on("GET", PATH, detail());
  library.on("GET", `${PATH}/firings`, {
    firings: [
      {
        seq: 2,
        firedAt: "2026-03-01T10:00:00Z",
        documents: [{ id: "d1", title: "New timetable", sourceId: "mail:two" }],
        delivery: { kind: "poll", delivered: 1, received: { state: "handled" } },
      },
    ],
  });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

/** What the library says an application may do with a watch. */
function offers(...names: string[]): void {
  const capabilities = Object.fromEntries(names.map((name) => [name, { min: 1, max: 1 }]));
  library.on("GET", "/status", { lab: { watches: true }, capabilities });
}

async function open(id?: string): Promise<void> {
  ({ app, ui } = await openTestApp(readyState));
  app.show("assistants");
  await ui.settle();
  await ui.act("assistant-watches");
  if (id) await ui.act(`watch-${id}`);
}
const unreachable = (): never => {
  throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
};
const changeable = (): string[] =>
  (ui.get("watch-w1").props.menu as { id: string }[]).map(({ id }) => id);

describe("the list of watches", () => {
  it("pauses and resumes one, showing what the library says afterwards", async () => {
    library.on("POST", `${PATH}/pause`, () => {
      library.on("GET", ROOT, { watches: [watch({ status: "paused", pausedBy: "owner" })] });
    });
    library.on("POST", `${PATH}/resume`, {});
    await open();
    expect(ui.get("watch-w1").props.subtitle).toContain("2 matches");
    await ui.act("watch-w1", "menu", "pause");
    expect(ui.get("watch-w1").props.status).toMatchObject({ label: "Paused by you" });
    await ui.act("watch-w1", "menu", "resume");
    expect(library.to("POST", `${PATH}/resume`)).toHaveLength(1);
  });

  it("does not offer to resume one that Omnesis stopped", async () => {
    library.on("GET", ROOT, { watches: [watch({ status: "paused" })] });
    await open();
    expect(ui.get("watch-w1").props.status).toMatchObject({ label: "Stopped" });
    expect(changeable()).toEqual(["remove"]);
  });

  it("asks for an OK when an update changed what one reads, and says what changed", async () => {
    const drifted = { status: "paused", stoppedCause: "drifted" };
    const sentence = "Example Calendar now also includes: attachment.";
    library.on("GET", ROOT, { watches: [watch(drifted)] });
    library.on(
      "GET",
      PATH,
      detail({
        ...drifted,
        drift: {
          validates: true,
          changedEntries: [
            { name: "Example Calendar", label: sentence },
            { name: "Example Calendar", label: sentence },
            { label: "Source profile mail" },
          ],
        },
      }),
    );
    library.on("POST", `${PATH}/restamp`, () => void library.on("GET", PATH, detail()));
    await open();
    expect(ui.get("watch-w1").props.status).toMatchObject({ label: "Needs you" });
    await ui.act("watch-w1");
    expect(ui.get("watch-drifted").props.message).toBe(sentence);
    expect(ui.find("watch-stopped")).toBeUndefined();
    expect(ui.find("watch-pause")).toBeUndefined();
    await ui.act("watch-drift-resume");
    expect(library.to("POST", `${PATH}/restamp`)).toHaveLength(1);
    expect(ui.find("watch-drifted")).toBeUndefined();
  });

  it("offers no OK for one whose source is gone", async () => {
    const drifted = { status: "paused", stoppedCause: "drifted" };
    library.on("GET", PATH, detail({ ...drifted, drift: { validates: false } }));
    await open("w1");
    expect(ui.find("watch-stopped")).toBeDefined();
    expect(ui.find("watch-drift-resume")).toBeUndefined();
  });

  it("removes one only after asking", async () => {
    library.on("DELETE", PATH, () => void library.on("GET", ROOT, { watches: [] }));
    await open();
    await ui.act("watch-w1", "menu", "remove");
    await ui.act("watch-remove-confirm", "choose", "cancel");
    expect(library.to("DELETE", PATH)).toHaveLength(0);
    await ui.act("watch-w1", "menu", "remove");
    await ui.act("watch-remove-confirm", "choose", "confirm");
    expect(ui.find("watches-none")).toBeDefined();
  });

  it("says what could not be changed", async () => {
    library.on("POST", `${PATH}/pause`, () => {
      throw refusal(500);
    });
    await open();
    await ui.act("watch-w1", "menu", "pause");
    expect(ui.find("watches-change-failure")).toBeDefined();
    expect(changeable()).toContain("pause");
  });

  it("says once that the library can’t be reached", async () => {
    await open();
    library.on("POST", `${PATH}/pause`, unreachable);
    library.on("GET", ROOT, unreachable);
    await ui.act("watch-w1", "menu", "pause");
    expect(ui.find("watches-failure")).toBeDefined();
    expect(ui.find("watches-change-failure")).toBeUndefined();
  });
});

describe("one watch", () => {
  it("offers no change to one that cannot be opened", async () => {
    offers("watchOwnerPause");
    await open("w1");
    expect(ui.find("watch-remove")).toBeDefined();
    app.nav.back();
    library.on("GET", PATH, () => {
      throw refusal(404);
    });
    await ui.act("watch-w1");
    expect(ui.find("watch-failure")).toBeDefined();
    expect(ui.find("watch-pause")).toBeUndefined();
    expect(ui.find("watch-remove")).toBeUndefined();
  });

  it("shows what it looks for, what it found and where matches go", async () => {
    await open("w1");
    const text = ui.text();
    expect(text).toContain("Tell me when the ferry timetable changes");
    expect(text).toContain("A message says the ferry times changed");
    expect(text).toContain("New timetable");
    expect(ui.get("watch-route").props.text).toContain("Desk helper next checks");
  });

  it("shows the pictures of what it found", async () => {
    library.imageUnderstanding = true;
    const found = (id: string): object => ({ id, title: `Photo ${id}`, sourceId: "mail:two" });
    library.pictures({ d1: {}, d2: {} });
    library.on("GET", `${PATH}/firings`, {
      firings: [
        { seq: 3, firedAt: "2026-03-02T10:00:00Z", documents: [found("d2"), found("d3")] },
        { seq: 2, firedAt: "2026-03-01T10:00:00Z", documents: [found("d1")] },
      ],
    });
    await open("w1");
    const images = ui.all().filter(({ kind }) => kind === "image");
    expect(images.map(({ props }) => props.description)).toEqual(["Preview of Photo d1"]);
    const icons = ui
      .all()
      .filter(({ kind, props }) => kind === "row" && String(props.title).startsWith("Photo"))
      .map(({ props }) => (props.icon as { asset?: string }).asset);
    expect(icons.map((asset) => asset?.includes("/documents/d2/preview") ?? false)).toEqual([
      true,
      false,
    ]);
  });

  it.each([false, undefined])(
    "shows no picture of what it found without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      library.pictures({ d1: {} });
      await open("w1");
      expect(ui.text()).toContain("New timetable");
      expect(ui.all().filter(({ kind }) => kind === "image")).toEqual([]);
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
    },
  );

  it("leaves its page once removed, and offers no other way to stop it than a pause", async () => {
    library.on("DELETE", PATH, {});
    await open("w1");
    const actions = ui.page.slots.get("actions");
    expect(actions?.map(({ props }) => props.title)).toEqual(["Pause", "Remove…"]);
    await ui.act("watch-remove");
    await ui.act("watch-remove-confirm", "choose", "confirm");
    expect(ui.page.name).toBe("watches");
  });

  it("confirms the task that was shown, for the connection that may ask", async () => {
    library.on("GET", PATH, detail({ delivery: { hook: task, grantId: "grant-c1" } }));
    library.on("GET", `${PATH}/hook`, {
      hook: task,
      askConnections: [{ grantId: "grant-c1", name: "Desk helper" }],
    });
    library.on("POST", `${PATH}/hook/confirm`, {});
    await open("w1");
    await ui.act("watch-task-confirm");
    expect(library.to("POST", `${PATH}/hook/confirm`)[0]?.body).toEqual({ askGrantId: "grant-c1" });
  });

  it("does not confirm a task that took the place of the one shown", async () => {
    library.on("GET", PATH, detail({ delivery: { hook: task, grantId: "grant-c1" } }));
    library.on("GET", `${PATH}/hook`, { hook: { ...task, triggerId: "t9" }, askConnections: [] });
    library.on("POST", `${PATH}/hook/confirm`, {});
    await open("w1");
    await ui.act("watch-task-confirm");
    expect(library.to("POST", `${PATH}/hook/confirm`)).toHaveLength(0);
    expect(ui.get("watch-notice").props.title).toContain("changed or was already decided");
  });

  it("removes only the unconfirmed task that was shown", async () => {
    library.on("GET", PATH, detail({ delivery: { hook: task, grantId: "grant-c1" } }));
    library.on("DELETE", `${PATH}/hook`, {});
    await open("w1");
    await ui.act("watch-task-decline");
    expect(library.to("DELETE", `${PATH}/hook`)[0]?.query.get("awaitingHookId")).toBe("h1");
  });

  it("sends matches to an address of the owner's, and shows its secret once", async () => {
    library.on("GET", `${PATH}/hook`, { hook: null, askConnections: [] });
    library.on("PUT", `${PATH}/hook`, { secret: "made-up-secret" });
    await open("w1");
    await ui.act("watch-destination-change");
    expect(ui.get("watch-destination-format").props.value).toBe("app");
    expect(ui.get("watch-destination-save").props.disabled).toBe(true);
    expect(ui.find("watch-destination-url")).toBeUndefined();
    await ui.act("watch-destination-format", "change", "signed");
    expect(ui.get("watch-destination-save").props.disabled).toBe(true);
    await ui.act("watch-destination-url", "change", "https://hooks.example.com/ferry");
    await ui.act("watch-destination-save");
    expect(library.to("PUT", `${PATH}/hook`)[0]?.body).toEqual({
      format: "signed",
      url: "https://hooks.example.com/ferry",
    });
    expect(ui.get("watch-destination-secret").props.text).toBe("made-up-secret");
    await ui.act("watch-destination-secret", "copy");
    expect(ui.calls.at(-1)).toMatchObject({ method: "copyText", params: { sensitive: true } });
    await ui.act("watch-destination-done");
    expect(ui.text()).not.toContain("made-up-secret");
  });

  it("sends matches back to the assistant that asked as a choice of destination, after asking", async () => {
    const hook = { ...task, id: "h2", format: "signed", awaitingOwner: false };
    library.on("GET", PATH, detail({ delivery: { hook, grantId: "grant-c1" } }));
    library.on("GET", `${PATH}/hook`, { hook, askConnections: [] });
    library.on("DELETE", `${PATH}/hook`, {});
    await open("w1");
    expect(ui.get("watch-hook").props.menu).toBeUndefined();
    await ui.act("watch-destination-change");
    expect(ui.get("watch-destination-format").props.options).toMatchObject([
      { value: "app", title: "Desk helper" },
      { value: "signed" },
      { value: "claude_task" },
    ]);
    await ui.act("watch-destination-format", "change", "app");
    await ui.act("watch-destination-save");
    await ui.act("watch-hook-remove-confirm", "choose", "cancel");
    expect(library.to("DELETE", `${PATH}/hook`)).toHaveLength(0);
    await ui.act("watch-destination-save");
    await ui.act("watch-hook-remove-confirm", "choose", "confirm");
    expect(library.to("DELETE", `${PATH}/hook`)).toHaveLength(1);
    expect(ui.find("watch-destination")).toBeUndefined();
  });

  describe("in a library that takes some of this only on its web page", () => {
    const waiting = detail({ delivery: { hook: task, grantId: "grant-c1" } });

    it("offers neither a pause, another destination nor the decision about a task", async () => {
      offers();
      library.on("GET", PATH, waiting);
      await open();
      expect(changeable()).toEqual(["remove"]);
      await ui.act("watch-w1");
      expect(ui.page.slots.get("actions")?.map(({ name }) => name)).toEqual(["watch-remove"]);
      expect(ui.find("watch-destination-change")).toBeUndefined();
      expect(ui.find("watch-task-decline")).toBeUndefined();
      expect(ui.find("watch-task-confirm")).toBeUndefined();
      await ui.act("watch-task-open");
      expect(ui.calls.at(-1)).toMatchObject({
        method: "openUrl",
        params: { url: expect.stringContaining("/portal/watches/w1") as string },
      });
    });

    it("does not call a paused watch stopped, since it does not say who paused it", async () => {
      offers();
      library.on("GET", ROOT, { watches: [watch({ status: "paused" })] });
      library.on("GET", PATH, detail({ status: "paused" }));
      await open();
      expect(ui.get("watch-w1").props.status).toMatchObject({ label: "Paused" });
      await ui.act("watch-w1");
      expect(ui.find("watch-stopped")).toBeUndefined();
      expect(ui.find("watch-pause")).toBeUndefined();
    });

    it.each([
      ["watchOwnerPause", "watch-pause"],
      ["ownerActions", "watch-destination-change"],
      ["watchTaskConfirm", "watch-task-confirm"],
    ])("offers what %s allows and nothing else", async (capability, control) => {
      offers(capability);
      library.on("GET", PATH, waiting);
      await open("w1");
      const found = ["watch-pause", "watch-destination-change", "watch-task-confirm"].filter(
        (name) => ui.find(name),
      );
      expect(found).toEqual([control]);
    });
  });

  it("turns the owner's own notification on at once, and back when it was refused", async () => {
    const own = { disclosure: null, delivery: null, dsl: { watch: { delivery: null } } };
    library.on("GET", PATH, detail(own));
    library.on("PUT", `${PATH}/delivery`, () => {
      throw refusal(500);
    });
    await open("w1");
    await ui.act("watch-notify", "change", true);
    expect(library.to("PUT", `${PATH}/delivery`)[0]?.body).toEqual({ kind: "omnesis-notify" });
    expect(ui.find("watch-change-problem")).toBeDefined();
    expect(ui.get("watch-notify").props.value).toBe(false);
  });
});
