// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentLibrary } from "../../testing/agent-library.js";
import { openTestApp, TestApplication } from "../../testing/harness.js";
import { readyState, refusal, type StubRequest } from "../../testing/library-stub.js";
import { ui as nodes } from "../../runtime/element.js";
import { showConversation } from "../links.js";
import { conversationsSection } from "./index.js";
import type { App } from "../../app/app.js";

let library: AgentLibrary;
let app: App;
/** The section alone in the sidebar, whatever else the application draws there. */
let list: TestApplication;

const rows = [
  { id: "p1", title: "Garden plans", pinned: true },
  { id: "c1", title: "Spring concert", unread: true },
  { id: "b1", title: "Morning brief", origin: { kind: "daily_brief" } },
];
const items = () => list.all().filter((node) => node.kind === "conversationItem");
const until = (check: () => void): Promise<void> =>
  vi.waitFor(
    async () => {
      await list.settle();
      check();
    },
    { timeout: 5_000, interval: 20 },
  );

const open = async (): Promise<void> => {
  ({ app } = await openTestApp(readyState));
  list = new TestApplication(() =>
    nodes.window(
      {
        title: "",
        layout: "library",
        sidebar: nodes.sidebar({ title: "Omnesis" }, conversationsSection(app)),
      },
      nodes.pageStack({}, app.nav.pages()),
    ),
  );
  app.library.subscribe(list.runtime.invalidate);
  app.nav.subscribe(list.runtime.invalidate);
  list.runtime.start();
  await list.settle();
};

beforeEach(() => {
  library = new AgentLibrary();
  library.serve("p1");
  library.on("GET", "/agent/conversations", ({ query }: StubRequest) => {
    const q = query.get("q")?.toLowerCase();
    if (q) return { conversations: rows.filter(({ title }) => title.toLowerCase().includes(q)) };
    if (query.get("cursor") === "next") return { conversations: [{ id: "o1", title: "Old" }] };
    return { conversations: rows, nextCursor: "next" };
  });
});
afterEach(async () => {
  list.runtime.close();
  await app.close();
  library.restore();
});

it("lists, marks and opens conversations", async () => {
  await open();
  expect(items().map((node) => node.name)).toEqual([
    "sidebar-conversation-p1",
    "sidebar-conversation-c1",
    "sidebar-conversation-b1",
  ]);
  expect(items()[0]!.props.pinned).toBe(true);
  expect(items()[1]!.props.unread).toBe(true);
  await list.act("sidebar-conversation-c1");
  expect(items()[1]!.props).toMatchObject({ selected: true, unread: false });
  // Pressing the open one again opens it again.
  await list.act("sidebar-conversation-c1");
  expect(library.to("POST", "/agent/sessions")).toHaveLength(2);
});

it("reads older ones at the end, and offers to try again", async () => {
  await open();
  const working = library.to("GET", "/agent/conversations").length;
  library.on("GET", "/agent/conversations", () => {
    throw refusal(500);
  });
  await list.act("sidebar-conversations-search", "reachEnd");
  expect(items()).toHaveLength(3);
  library.on("GET", "/agent/conversations", { conversations: [{ id: "o1", title: "Old" }] });
  await list.act("sidebar-conversations-more");
  expect(items().at(-1)!.name).toBe("sidebar-conversation-o1");
  expect(list.find("sidebar-conversations-more")).toBeUndefined();
  expect(library.to("GET", "/agent/conversations")).toHaveLength(working + 2);
});

it("drops the last one when it was deleted on another computer", async () => {
  const short = (listed: typeof rows) =>
    library.on("GET", "/agent/conversations", { conversations: listed, nextCursor: null });
  short(rows);
  await open();
  expect(items()).toHaveLength(3);
  short(rows.slice(0, 2));
  await app.library.conversations.refresh();
  await list.settle();
  expect(items().map((node) => node.name)).toEqual([
    "sidebar-conversation-p1",
    "sidebar-conversation-c1",
  ]);
});

it("searches once typing pauses", async () => {
  await open();
  await list.act("sidebar-conversations-search", "search", "gar");
  await list.act("sidebar-conversations-search", "search", "garden");
  expect(list.get("sidebar-conversations-search").props.busy).toBe(true);
  await until(() => expect(items().map((node) => node.props.title)).toEqual(["Garden plans"]));
  const searches = library
    .to("GET", "/agent/conversations")
    .flatMap(({ query }) => query.get("q") ?? []);
  expect(searches).toEqual(["garden"]);
  await list.act("sidebar-conversations-search", "search", "nothing");
  await until(() => expect(list.get("sidebar-conversations-empty").props.text).toBe("No matches"));
  await list.act("sidebar-conversations-search", "search", "");
  expect(items()).toHaveLength(3);
});

it("pins at once and takes it back when the library refuses", async () => {
  await open();
  let answer = (_?: unknown): void => undefined;
  library.on(
    "PATCH",
    "/agent/conversations/c1",
    () => new Promise((_, reject) => (answer = reject)),
  );
  await list.act("sidebar-conversation-c1", "menu", "pin");
  expect(list.get("sidebar-conversation-c1").props.pinned).toBe(true);
  expect(library.to("PATCH", "/agent/conversations/c1")[0]!.body).toEqual({ pinned: true });
  answer(refusal(500));
  await list.settle();
  expect(list.get("sidebar-conversation-c1").props.pinned).toBe(false);
  expect(list.get("sidebar-conversations-failure").props.text).toContain("couldn’t be saved");
});

it("deletes after asking, and leaves the conversation that was open", async () => {
  await open();
  library.on("DELETE", "/agent/conversations/c1", {});
  showConversation(app, "c1");
  await list.settle();
  await list.act("sidebar-conversation-c1", "menu", "delete");
  const [alert] = app.nav.overlays();
  expect(alert).toMatchObject({
    name: "sidebar-conversation-delete-confirm",
    props: { title: "Delete “Spring concert”?" },
  });
  alert!.handlers.choose!("confirm");
  await list.settle();
  expect(list.find("sidebar-conversation-c1")).toBeUndefined();
  expect(app.library.conversations.open).toBeUndefined();
  expect(list.get("chat-empty-title").kind).toBe("landing");
  // The library keeps the conversation of the brief.
  const brief = list.get("sidebar-conversation-b1").props.menu as { id: string }[];
  expect(brief.map(({ id }) => id)).toEqual(["pin"]);
});

it("shows an answer under way after its page closed, until it ends", async () => {
  await open();
  await list.act("chat-input", "submit", "Hello");
  expect(list.get("sidebar-conversation-c1").props.busy).toBe(true);
  library.controls = { busy: true };
  app.show("people");
  await list.settle();
  expect(list.get("sidebar-conversation-c1").props.busy).toBe(true);
  library.controls = { busy: false };
  await until(() => expect(list.get("sidebar-conversation-c1").props.busy).toBe(false));
});

it("says when the history cannot be read", async () => {
  library.on("GET", "/agent/conversations", () => {
    throw refusal(500);
  });
  await open();
  expect(list.get("sidebar-conversations-empty").props.text).toBe("History unavailable");
});
