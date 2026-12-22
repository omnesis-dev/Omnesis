// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestApp, type TestApplication } from "../testing/harness.js";
import { readyState } from "../testing/library-stub.js";
import { StubApprovals } from "../testing/approvals-stub.js";
import { pass, stopClock } from "../testing/timers.js";
import type { App } from "../app/app.js";

const THIS_COMPUTER = "collector-1";
const source = (id: string, more: object = {}) => ({
  id,
  type: id,
  accountId: "local",
  enabled: true,
  deviceId: THIS_COMPUTER,
  members: [THIS_COMPUTER],
  ...more,
});

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
  library.on("GET", "/agent/conversations", { conversations: [] });
  library.on("GET", "/status", { documents: { total: 1200 } });
  library.on("GET", "/portal/source-meta.json", {
    notes: { displayName: "Notes" },
    mail: { displayName: "Mail" },
  });
  library.on("GET", "/admin/sources", { items: [source("notes"), source("mail")] });
  library.on("GET", "/admin/devices", {
    items: [{ id: THIS_COMPUTER, name: "Study", kind: "collector", online: true }],
  });
  library.on("GET", "/admin/sync/status", {
    items: [
      { sourceId: "notes", state: "synced" },
      { sourceId: "mail", state: "synced" },
    ],
  });
  library.on("POST", "/admin/sync-now", {});
});

afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(hello = {}): Promise<void> {
  ({ app, ui } = await openTestApp(
    {
      ...readyState,
      installationId: "home-1",
      connection: { ...readyState.connection!, collectorDeviceId: THIS_COMPUTER },
    },
    hello,
  ));
}

const items = () => ui.get("tray").props.items as { id: string; title: string; disabled?: true }[];
const item = (id: string) => items().find((entry) => entry.id === id);

describe("the tray", () => {
  it("is there only on a desktop that shows it", async () => {
    await open();
    expect(ui.find("tray")).toBeUndefined();
  });

  it("says how collecting goes and asks every source for what is new", async () => {
    await open({ hasTray: true });
    expect(item("status")?.title).toBe("Last sync complete · 1,200 items");
    await ui.act("tray", "choose", "sync");
    expect(library.to("POST", "/admin/sync-now").map(({ body }) => body)).toEqual([
      { sourceIds: ["notes", "mail"] },
    ]);
  });

  it("names the source that needs the owner and leads to it", async () => {
    library.on("GET", "/admin/sync/status", {
      items: [
        { sourceId: "notes", state: "synced" },
        { sourceId: "mail", state: "needs-auth" },
      ],
    });
    await open({ hasTray: true });
    expect(ui.get("tray").props.status).toEqual({ kind: "attention" });
    expect(item("status")?.title).toBe("Needs you: Mail");
    await ui.act("tray", "choose", "status");
    expect(app.nav.place).toBe("sources");
    expect(ui.calls.at(-1)?.method).toBe("presentWindow");
  });

  it("pauses and resumes what this computer collects", async () => {
    const rows = [source("notes"), source("mail", { members: [THIS_COMPUTER, "other"] })];
    library.on("GET", "/admin/sources", () => ({ items: rows }));
    library.on("PATCH", "/admin/sources/notes", ({ body }: { body: unknown }) => {
      Object.assign(rows[0]!, body);
    });
    await open({ hasTray: true });
    await ui.act("tray", "choose", "pause");
    expect(rows.map(({ enabled }) => enabled)).toEqual([false, true]);
    expect(item("pause")?.title).toMatch(/^Resume/);
    await ui.act("tray", "choose", "pause");
    expect(rows[0]!.enabled).toBe(true);
  });

  it("offers only what works while no library is open", async () => {
    ({ app, ui } = await openTestApp({ phase: "welcome" }, { hasTray: true }));
    expect(
      items()
        .filter(({ disabled }) => !disabled)
        .map(({ id }) => id),
    ).toEqual(["open", "settings", "quit"]);
    await ui.act("tray", "choose", "quit");
    expect(ui.calls.at(-1)?.method).toBe("quit");
  });
});

describe("what waits for the owner", () => {
  beforeEach(() => {
    library.on("GET", "/portal/api/access/pending", {
      pendingRequests: [
        { id: "r1", clientName: "Example Assistant", expiresAt: Date.now() + 600_000 },
      ],
    });
  });

  it("is counted in the sidebar and named above the page", async () => {
    await open();
    expect(ui.get("sidebar-place-assistants").props.count).toBe(1);
    expect(ui.get("sidebar-place-devices").props.count).toBeUndefined();
    expect(ui.get("approval-strip").props.title).toContain("asking to connect");
  });
});

describe("a question asked outside the window", () => {
  it("waits for the library and is then asked once", async () => {
    const opened = await openTestApp({ phase: "waiting" });
    ({ app, ui } = opened);
    ui.runtime.receive({ type: "app", name: "ask", value: "When is the workshop?" });
    await ui.settle();
    opened.lifecycle.state = readyState;
    await app.session.command("status");
    await ui.settle();
    expect(app.nav.place).toBe("ask");
    expect(ui.text()).toContain("When is the workshop?");
  });

  it("is only written, not sent, once its answer can no longer be expected", async () => {
    stopClock();
    const opened = await openTestApp({ phase: "welcome" });
    ({ app, ui } = opened);
    expect(ui.find("held-question-notice")).toBeUndefined();
    ui.runtime.receive({ type: "app", name: "ask", value: "When is the workshop?" });
    await ui.settle();
    expect(ui.find("held-question-notice")).toBeDefined();
    await pass(ui, 120_000);
    expect(ui.find("held-question-notice")).toBeUndefined();
    opened.lifecycle.state = readyState;
    await app.session.command("status");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("When is the workshop?");
    expect(library.to("POST", "/agent/sessions")).toHaveLength(0);
  });
});
