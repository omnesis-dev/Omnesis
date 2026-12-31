// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { StubLibrary, readyState, refusal, type StubRequest } from "../../testing/library-stub.js";
import { openPerson } from "../links.js";
import { stanceOf, startsTicked } from "./judgement.js";
import { clustersOf, type Cluster } from "./merge-candidates.js";
import { undoPaths } from "./merge-rules.js";
import type { App } from "../../app/app.js";

/** A moment that reads as "3 weeks ago" on any day. */
const THREE_WEEKS_AGO = new Date(Date.now() - 23 * 86_400_000).toISOString();
const maya = {
  id: "p1",
  canonicalName: "Maya Reeves",
  isSelf: false,
  documentCount: 1,
  lastSeen: THREE_WEEKS_AGO,
  sourceIds: ["chat:one", "chat:two", "mail:one"],
};
const jamie = { ...maya, id: "p2", canonicalName: "Jamie Lopez", documentCount: 1200 };
const david = { ...maya, id: "p3", canonicalName: "David Lin", isSelf: true };
const stats = { totalPeople: 3, selfDetected: true, pendingMergeCandidates: 0 };
/** The cases every client agrees on. */
const suggestionCases = JSON.parse(
  readFileSync(
    new URL("../../../../../wire-fixtures/merge-suggestions.json", import.meta.url),
    "utf8",
  ),
) as {
  name: string;
  startsTicked: boolean;
  stances: (string | null)[];
  items: Cluster["suggestions"];
}[];
const page = (items: unknown[], next?: string) => ({
  items,
  pageInfo: { hasMore: next !== undefined, ...(next ? { nextCursor: next } : {}) },
});

let library: StubLibrary;
let opened: App | undefined;

beforeEach(() => {
  library = new StubLibrary();
  library.on("GET", "/people", page([maya, jamie]));
  library.on("GET", "/people/stats", stats);
});

afterEach(async () => {
  await opened?.close();
  opened = undefined;
  vi.useRealTimers();
  library.restore();
});

async function open(): Promise<{ app: App; ui: TestApplication }> {
  const harness = await openTestApp(readyState);
  opened = harness.app;
  harness.app.show("people");
  await harness.ui.settle();
  return harness;
}

let sequence = 900;
async function reachEnd(ui: TestApplication): Promise<void> {
  ui.runtime.receive({ type: "event", seq: ++sequence, node: ui.page.id, name: "reachEnd" });
  await ui.settle();
}

/** Only timers are faked, so a page still draws in between. */
const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
async function pass(ui: TestApplication, milliseconds: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(milliseconds);
  await ui.settle();
}

describe("the list of people", () => {
  it("names everyone, with their documents and sources", async () => {
    library.on("GET", "/people", page([maya, jamie, david]));
    const { ui } = await open();
    expect(ui.page.props.subtitle).toBe("3 people across your sources");
    expect(ui.get("person-p1").props).toMatchObject({
      title: "Maya Reeves",
      subtitle: "1 document · last seen 3 weeks ago",
    });
    expect(
      ui
        .get("person-p1")
        .slots.get("trailing")!
        .map((icon) => icon.props.description),
    ).toEqual(["Chat", "Mail"]);
    expect(ui.get("person-p2").props.subtitle).toContain("1,200 documents");
    expect(ui.get("person-p1").props.badge).toBeUndefined();
    expect(ui.get("person-p3").props.badge).toBe("You");
    const listed = ui.get("people-list").slots.get("children")!;
    expect(listed.map(({ name }) => name)).toEqual(["person-p3", "person-p1", "person-p2"]);
  });

  it("searches once the owner stops typing and shows only what matches", async () => {
    const { ui } = await open();
    fakeTimers();
    await ui.act("people-search", "change", "ma");
    expect(ui.find("person-p2")).toBeUndefined();
    await ui.act("people-search", "change", "maya");
    library.on("GET", "/people", page([maya]));
    await pass(ui, 300);
    const queries = library.to("GET", "/people").map((request) => request.query.get("q"));
    expect(queries).toEqual([null, "maya"]);
    expect(ui.find("person-p1")).toBeDefined();
  });

  it("says when nobody matches", async () => {
    const { ui } = await open();
    fakeTimers();
    library.on("GET", "/people", page([]));
    await ui.act("people-search", "change", "zz");
    await pass(ui, 300);
    expect(ui.get("people-nobody").props.title).toBe("No one matches “zz”");
  });

  it("loads more by itself, and offers another try when that fails", async () => {
    library.on("GET", "/people", ({ query }: StubRequest) => {
      if (!query.get("cursor")) return page([maya], "next");
      throw refusal(500);
    });
    const { ui } = await open();
    await reachEnd(ui);
    expect(ui.get("people-more-failed").props.title).toBe("The rest could not be loaded.");
    library.on("GET", "/people", page([maya, jamie]));
    await ui.act("people-more");
    expect(ui.find("person-p2")).toBeDefined();
    expect(ui.find("people-more-failed")).toBeUndefined();
  });

  it("explains an empty library and offers a source", async () => {
    library.on("GET", "/people", page([]));
    const { ui } = await open();
    expect(ui.get("people-empty").props.title).toBe("No people yet");
    expect(ui.page.props.subtitle).toBeUndefined();
    await ui.act("people-add-source");
    expect(ui.find("people-empty")).toBeUndefined();
  });

  it("reads the list again after a failure", async () => {
    library.on("GET", "/people", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    expect(ui.get("people-failed").props.title).toBe("People could not be loaded.");
    library.on("GET", "/people", page([maya]));
    await ui.act("people-retry");
    expect(ui.find("person-p1")).toBeDefined();
  });

  it("reads everything it showed again on the way back from a person", async () => {
    library.on("GET", "/people", ({ query }: StubRequest) =>
      query.get("cursor") ? page([jamie]) : page([maya], "next"),
    );
    library.on("GET", "/people/p1", { id: "p1", canonicalName: "Maya Reeves" });
    const { app, ui } = await open();
    await reachEnd(ui);
    await ui.act("person-p1");
    expect(ui.page.props.title).toBe("Maya Reeves");
    app.nav.back();
    await ui.settle();
    expect(library.to("GET", "/people")).toHaveLength(4);
    expect(ui.find("person-p2")).toBeDefined();
  });
});

describe("who the owner is", () => {
  const answer = { personId: "p1", self: { name: "Maya Reeves", emails: [], phones: [] } };

  beforeEach(() => {
    library.on("GET", "/people/stats", { ...stats, selfDetected: false });
    library.on("GET", "/admin/self/candidate", { candidate: { email: "maya@example.com" } });
    library.on("PUT", "/admin/self", answer);
  });

  it("waits for the first people before it asks an owner nobody suggested", async () => {
    library.on("GET", "/admin/self/candidate", { candidate: null });
    library.on("GET", "/people/stats", { ...stats, totalPeople: 0, selfDetected: false });
    library.on("GET", "/people", page([]));
    const { app, ui } = await open();
    expect(ui.find("owner-question")).toBeUndefined();
    expect(ui.find("people-choose-owner")).toBeUndefined();
    library.on("GET", "/people/stats", { ...stats, selfDetected: false });
    library.on("GET", "/people", page([maya]));
    app.show("people");
    await ui.settle();
    expect(ui.get("owner-question").props.title).toBe("Who are you in your library?");
  });

  it("confirms the address the library suggests and opens the owner's page", async () => {
    library.on("GET", "/people/p1", { id: "p1", canonicalName: "Maya Reeves", isSelf: true });
    const { ui } = await open();
    expect(ui.get("owner-question").props.title).toBe("Is maya@example.com you?");
    await ui.act("owner-question-yes");
    expect(library.to("PUT", "/admin/self")[0]!.body).toEqual({ email: "maya@example.com" });
    expect(ui.get("owner-question-saved").props.title).toBe("Saved: you are Maya Reeves");
    await ui.act("owner-question-open");
    expect(ui.find("person-you")).toBeDefined();
  });

  it("keeps the question open when the answer is not saved", async () => {
    library.on("PUT", "/admin/self", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("owner-question-yes");
    expect(ui.text()).toContain("That could not be saved. Try again.");
    expect(ui.find("owner-question-yes")).toBeDefined();
  });

  it("remembers that the owner put the question off, and still lets them answer", async () => {
    const { app, ui } = await open();
    await ui.act("owner-question-later");
    expect(ui.find("owner-question")).toBeUndefined();
    app.show("people");
    await ui.settle();
    expect(ui.find("owner-question")).toBeUndefined();
    await ui.act("people-choose-owner");
    expect(ui.page.props.title).toBe("Who are you?");
  });

  it("lets the owner choose themselves from the people", async () => {
    const { ui } = await open();
    await ui.act("owner-question-choose");
    await ui.act("owner-choice-p1");
    expect(ui.get("owner-confirm").props.title).toBe("Are you Maya Reeves?");
    await ui.act("owner-confirm", "choose", "confirm");
    expect(library.to("PUT", "/admin/self")[0]!.body).toEqual({ personId: "p1" });
    expect(ui.page.props.title).toBe("People");
    expect(ui.find("owner-question-saved")).toBeDefined();
  });

  it("takes a typed number and says what is wrong with it", async () => {
    library.on("PUT", "/admin/self", () => {
      throw refusal(400);
    });
    const { ui } = await open();
    await ui.act("owner-question-choose");
    await ui.act("owner-typed", "change", "maya@");
    expect(ui.get("owner-typed-use").props.disabled).toBe(true);
    expect(ui.get("owner-typed").props.help).toContain("complete email address");
    await ui.act("owner-typed", "change", "+1 (555) 010-0123");
    await ui.act("owner-typed-use");
    expect(library.to("PUT", "/admin/self")[0]!.body).toEqual({ phone: "+1 (555) 010-0123" });
    expect(ui.text()).toContain("Check the phone number and include the country code.");
  });
});

describe("a person", () => {
  const rule = {
    id: "r1",
    kind: "user",
    sideA: { alias: "maya@example.com" },
    sideB: { alias: "Maya Reeves" },
    reason: "Same address",
    createdAt: "2026-03-01T09:00:00Z",
  };
  const record = {
    id: "p1",
    canonicalName: "Maya Reeves",
    source: "extracted",
    firstSeen: "2023-05-01T09:00:00Z",
    lastSeen: THREE_WEEKS_AGO,
    aliases: [
      { id: "a1", alias: "Maya Reeves", aliasType: "name", sourceId: "chat:one" },
      { id: "a2", alias: "maya@example.com", aliasType: "email", sourceId: "mail:one" },
      { id: "a3", alias: "maya@example.com", aliasType: "email", sourceId: "chat:one" },
    ],
    mergedFrom: [{ id: "p9", canonicalName: "M. Reeves", appliedAt: "2026-03-01T09:00:00Z" }],
  };
  const documents = page([
    { id: "d1", roles: ["from"] },
    { id: "d2", roles: ["mentioned", "to"] },
  ]);

  beforeEach(() => {
    library.on("GET", "/people/p1", record);
    library.on("GET", "/people/p1/annotations", { annotations: [] });
    library.on("GET", "/people/p1/merge-rules", { rules: [rule] });
    library.on("GET", "/people/p1/documents", documents);
    library.on("POST", "/documents/bulk", {
      docs: {
        d1: {
          title: "Lunch",
          source_id: "mail:one",
          source_created_at: "2024-03-01T09:00:00Z",
          metadata: JSON.stringify({ documentType: "email" }),
        },
        d2: { title: "", source_id: "chat:one", metadata: null },
      },
    });
    library.on("POST", "/documents/people-bulk", {
      docs: {
        d1: {
          people: [
            { personId: "p1", canonicalName: "Maya Reeves" },
            { personId: "p2", canonicalName: "Jamie Lopez" },
          ],
          total: 5,
        },
      },
    });
  });

  async function openMaya() {
    const harness = await open();
    openPerson(harness.app, "p1");
    await harness.ui.settle();
    return harness;
  }

  it("shows who they are, each address once, and where they were seen", async () => {
    const { ui } = await openMaya();
    expect(ui.page.props.title).toBe("Maya Reeves");
    expect(ui.get("person-seen").props.text).toBe("First seen May 2023 · last seen 3 weeks ago");
    expect(ui.get("person-origin").props.text).toBe("Found in your documents");
    expect(ui.get("person-aliases").props.items).toMatchObject([
      {
        id: "a2",
        title: "maya@example.com",
        tooltip: "Email address · seen in Mail. Click to copy.",
      },
      { id: "a1", title: "Maya Reeves" },
    ]);
    expect(ui.get("person-seen-in").props.text).toBe("Chat, Mail");
    await ui.act("person-aliases", "select", "a2");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: "maya@example.com" } });
  });

  it("keeps a long list of aliases short until the owner asks for all", async () => {
    const aliases = Array.from({ length: 20 }, (_, index) => ({
      id: `x${index}`,
      alias: `maya${index}@example.com`,
      aliasType: "email",
    }));
    library.on("GET", "/people/p1", { ...record, aliases });
    const { ui } = await openMaya();
    expect(ui.get("person-aliases").props.items).toHaveLength(16);
    expect(ui.get("person-aliases-all").props.title).toBe("Show All 20");
    await ui.act("person-aliases-all");
    expect(ui.get("person-aliases").props.items).toHaveLength(20);
  });

  it("shows the person before their documents arrive", async () => {
    library.on("GET", "/people/p1/documents", () => new Promise(() => {}));
    const { ui } = await openMaya();
    expect(ui.find("person-aliases")).toBeDefined();
    expect(ui.all().some((node) => node.kind === "skeleton")).toBe(true);
  });

  it("lists their documents with the others on them, and opens both", async () => {
    library.on("GET", "/people/p2", { id: "p2", canonicalName: "Jamie Lopez" });
    const { ui } = await openMaya();
    expect(ui.get("person-document-d1").props.subtitleSpans).toMatchObject([
      { text: "Mail · Email · Sender" },
      { text: "\nWith " },
      { text: "Jamie Lopez", link: "p2" },
      { text: " and 3 more" },
    ]);
    expect(ui.get("person-document-d2").props.title).toBe("Untitled");
    await ui.act("person-document-d1", "link", "p2");
    expect(ui.page.props.title).toBe("Jamie Lopez");
  });

  it("shows the picture of a document that has one", async () => {
    library.imageUnderstanding = true;
    const preview = { url: "/documents/d1/preview", width: 300, height: 200 };
    library.on("POST", "/documents/bulk", {
      docs: { d1: { title: "Harbour", preview }, d2: { title: "Packing list" } },
    });
    library.on("GET", "/documents/d1/preview", null);
    const { ui } = await openMaya();
    const pictures = ui.all().filter(({ kind }) => kind === "image");
    expect(pictures.map(({ props }) => props)).toMatchObject([
      { asset: expect.any(String), description: "Preview of Harbour" },
    ]);
  });

  it.each([false, undefined])(
    "shows no picture of a document without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      const preview = { url: "/documents/d1/preview", width: 300, height: 200 };
      library.on("POST", "/documents/bulk", { docs: { d1: { title: "Harbour", preview } } });
      const { ui } = await openMaya();
      expect(ui.get("person-document-d1")).toBeDefined();
      expect(ui.all().filter(({ kind }) => kind === "image")).toEqual([]);
      expect(library.to("GET", "/documents/d1/preview")).toEqual([]);
    },
  );

  it("filters the documents by source and by role", async () => {
    const { ui } = await openMaya();
    await ui.act("person-document-sources", "select", "mail");
    expect(ui.find("person-document-d2")).toBeUndefined();
    expect(ui.text()).toContain("Documents (1 of 2)");
    await ui.act("person-document-roles", "select", "Recipient");
    expect(ui.text()).toContain("None of the documents loaded so far match.");
    await ui.act("person-document-sources", "select", "");
    expect(ui.find("person-document-d2")).toBeDefined();
  });

  it("loads more documents at the end of the page", async () => {
    library.on("GET", "/people/p1/documents", ({ query }: StubRequest) =>
      query.get("cursor") ? page([{ id: "d2", roles: [] }]) : page([{ id: "d1", roles: [] }], "c"),
    );
    const { ui } = await openMaya();
    expect(ui.text()).toContain("Documents (1+)");
    await reachEnd(ui);
    expect(ui.find("person-document-d2")).toBeDefined();
    expect(ui.find("person-documents-more")).toBeUndefined();
  });

  it("shows what Omnesis learned and opens the document it came from", async () => {
    library.on("GET", "/people/p1/annotations", {
      annotations: [
        {
          id: "n1",
          claimText: "Plays the cello",
          confidence: 0.9,
          createdAt: "2026-03-01T09:00:00Z",
          evidenceDocId: "d7",
        },
      ],
    });
    library.on("GET", "/documents/d7", {
      id: "d7",
      source_id: "chat:one",
      title: "Concert",
      content: "Text",
    });
    const { ui } = await openMaya();
    const learned = ui.get("person-annotations");
    expect(learned.props.title).toBe("What Omnesis has learned about Maya Reeves");
    const row = learned.slots.get("children")![0]!;
    ui.runtime.receive({ type: "event", seq: ++sequence, node: row.id, name: "activate" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Concert");
  });

  it("explains a merged identity and opens the person it belongs to", async () => {
    library.on("GET", "/people/p1", {
      ...record,
      mergedFrom: [],
      mergedInto: "p2",
      mergedIntoCanonicalName: "Jamie Lopez",
    });
    library.on("GET", "/people/p2", { id: "p2", canonicalName: "Jamie Lopez" });
    const { ui } = await openMaya();
    expect(ui.get("person-merged-into").props.title).toBe("Now part of Jamie Lopez");
    expect(ui.get("person-rules").props.title).toBe("Why they were merged");
    expect(ui.find("person-merge")).toBeUndefined();
    await ui.act("person-merged-into-open");
    expect(ui.page.props.title).toBe("Jamie Lopez");
  });

  it("removes a merge decision and waits for the people to split", async () => {
    library.on("DELETE", "/people/merge-rules/r1", null);
    const { ui } = await openMaya();
    fakeTimers();
    await ui.act("person-rule-remove-r1");
    expect(ui.get("person-rule-confirm").props).toMatchObject({
      title: "Remove this merge?",
      message:
        "maya@example.com and Maya Reeves become separate people again within a few seconds.",
    });
    await ui.act("person-rule-confirm", "choose", "confirm");
    expect(ui.get("person-applying").props.title).toBe("Updating who is who…");
    library.on("GET", "/people/p1", { ...record, mergedFrom: [] });
    library.on("GET", "/people/p1/merge-rules", { rules: [] });
    await pass(ui, 1000);
    expect(ui.find("person-applying")).toBeUndefined();
    expect(ui.find("person-merged-from")).toBeUndefined();
    expect(ui.find("person-rules")).toBeUndefined();
  });

  it("keeps a decision that could not be undone, and says so", async () => {
    library.on("GET", "/people/p1/merge-rules", { rules: [{ ...rule, kind: "system" }] });
    library.on("DELETE", "/people/merge-rules/r1", () => {
      throw refusal(500);
    });
    const { ui } = await openMaya();
    expect(ui.get("person-rule-remove-r1").props.title).toBe("Veto");
    await ui.act("person-rule-remove-r1");
    await ui.act("person-rule-confirm", "choose", "confirm");
    expect(JSON.stringify(ui.get("person-rule-r1").props.subtitleSpans)).toContain(
      "This merge could not be undone. Try again.",
    );
  });

  it("merges with someone else and shows it once it applied", async () => {
    library.on("POST", "/people/merge-candidates/merge-cluster", {});
    const { ui } = await openMaya();
    await ui.act("person-merge");
    expect(ui.find("merge-with-p1")).toBeUndefined();
    await ui.act("merge-with-p2");
    expect(ui.get("merge-confirm").props.title).toBe(
      `Merge ${maya.canonicalName} and ${jamie.canonicalName}?`,
    );
    fakeTimers();
    await ui.act("merge-confirm", "choose", "confirm");
    expect(library.to("POST", "/people/merge-candidates/merge-cluster")[0]!.body).toEqual({
      personIds: ["p1", "p2"],
    });
    expect(ui.get("person-applying").props.title).toBe("Applying the merge…");
    library.on("GET", "/people/p1", {
      ...record,
      mergedFrom: [{ id: "p2", canonicalName: "Jamie Lopez" }],
    });
    await pass(ui, 1000);
    expect(ui.find("person-applying")).toBeUndefined();
    expect(ui.find("person-merged-from-p2")).toBeDefined();
  });

  it("says when a saved merge does not show yet", async () => {
    library.on("POST", "/people/merge-candidates/merge-cluster", {});
    const { ui } = await openMaya();
    await ui.act("person-merge");
    await ui.act("merge-with-p2");
    fakeTimers();
    await ui.act("merge-confirm", "choose", "confirm");
    await pass(ui, 15_000);
    expect(ui.get("person-notice").props.title).toContain("hasn’t shown yet");
  });

  it("stays on the choice when the merge is refused", async () => {
    library.on("POST", "/people/merge-candidates/merge-cluster", () => {
      throw refusal(500);
    });
    const { ui } = await openMaya();
    await ui.act("person-merge");
    await ui.act("merge-with-p2");
    await ui.act("merge-confirm", "choose", "confirm");
    expect(ui.get("merge-failed").props.title).toBe("These two could not be merged. Try again.");
  });

  it("says when the person is gone, with the way back and nothing to try again", async () => {
    library.on("GET", "/people/p1", () => {
      throw refusal(404);
    });
    const { ui } = await openMaya();
    expect(ui.get("person-gone").props.title).toContain(
      "This person is no longer in your library.",
    );
    expect(ui.find("person-retry")).toBeUndefined();
    await ui.act("page-unavailable-back");
    expect(ui.page.props.title).toBe("People");
  });

  it("tries again after a failure", async () => {
    library.on("GET", "/people/p1", () => {
      throw refusal(500);
    });
    const { ui } = await openMaya();
    library.on("GET", "/people/p1", record);
    await ui.act("person-retry");
    expect(ui.page.props.title).toBe("Maya Reeves");
  });

  it("keeps the name it was opened by when the person cannot be read", async () => {
    library.on("GET", "/people/p2", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("person-p2");
    expect(ui.page.props.title).toBe("Jamie Lopez");
    expect(ui.find("person-failed")).toBeDefined();
  });

  it("copies the person's ID and flags them for a developer", async () => {
    library.on("GET", "/status", { developer: true });
    library.on("POST", "/dev/annotations", {});
    const { ui } = await openMaya();
    await ui.act("person-more", "choose", "copy");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: "p1" } });
    await ui.act("person-more", "choose", "flag");
    await ui.act("developer-note-text", "change", "Two people");
    await ui.act("developer-note-save");
    expect(library.to("POST", "/dev/annotations")[0]!.body).toMatchObject({
      targetType: "person",
      targetId: "p1",
      note: "Two people",
    });
  });

  it("lets the owner change who they are from their own page", async () => {
    library.on("GET", "/people/p1", { ...record, isSelf: true });
    library.on("GET", "/people/p2", { id: "p2", canonicalName: "Jamie Lopez", isSelf: true });
    library.on("PUT", "/admin/self", {
      personId: "p2",
      self: { name: "Jamie Lopez", emails: [], phones: [] },
    });
    const { ui } = await openMaya();
    await ui.act("person-change-owner");
    expect(ui.find("owner-choice-p1")).toBeUndefined();
    await ui.act("owner-choice-p2");
    await ui.act("owner-confirm", "choose", "confirm");
    expect(ui.page.props.title).toBe("Jamie Lopez");
  });
});

describe("possible duplicates", () => {
  const side = (id: string, name: string, alias: string) => ({
    id,
    canonicalName: name,
    aliases: [{ alias }],
    sourceIds: ["mail:one"],
  });
  const candidate = {
    id: "c1",
    clusterId: "k1",
    resolvedSideA: [side("p1", "Maya Reeves", "maya@example.com")],
    resolvedSideB: [side("p2", "maya@example.org", "maya@example.org")],
    status: "pending",
    judgement: { lane: "merge", verdict: "pass", score: 3.1, threshold: 3 },
  };
  const bare = { ...candidate, judgement: null };
  const second = { ...candidate, id: "c2", resolvedSideB: [side("p3", "M. R.", "+15550100123")] };
  const answer = (items: unknown[]) => ({
    ...page(items),
    counts: { pending: items.length, denied: 4 },
  });

  beforeEach(() => {
    library.on("GET", "/people/stats", { ...stats, pendingMergeCandidates: 2 });
    library.on("GET", "/people/merge-candidates", answer([candidate, second]));
  });

  const opinion = (ui: TestApplication): string =>
    (ui.get("merge-candidate-opinion-c1").props.spans as { text: string }[])[0]!.text;

  async function review() {
    const harness = await open();
    expect(harness.ui.get("people-duplicates").props.title).toBe("2 possible duplicates");
    await harness.ui.act("people-review-duplicates");
    return harness;
  }

  it("joins the suggestions about the same people into one group", () => {
    const [cluster, ...rest] = clustersOf([candidate, second]);
    expect(rest).toEqual([]);
    expect(cluster!.people.map(({ id }) => id)).toEqual(["p1", "p2", "p3"]);
    expect(clustersOf([{ ...candidate, resolvedSideB: [] }])).toEqual([]);
  });

  it("merges the people left ticked", async () => {
    library.on("POST", "/people/merge-candidates/merge-cluster", {});
    const { ui } = await review();
    expect(ui.page.props.subtitle).toBe("2 to review · 4 marked not the same");
    expect(ui.get("merge-candidate-title-k1").props.text).toBe("Maya Reeves");
    expect(opinion(ui)).toBe("Omnesis thinks this is the same person.");
    expect(ui.get("merge-candidate-reason-c1").props.text).toBe("Maya Reeves and maya@example.org");
    await ui.act("merge-candidate-include-k1-p3", "change", false);
    expect(ui.get("merge-candidate-merge-k1").props.title).toBe("Merge 2");
    await ui.act("merge-candidate-merge-k1");
    expect(library.to("POST", "/people/merge-candidates/merge-cluster")[0]!.body).toEqual({
      personIds: ["p1", "p2"],
    });
    expect(ui.get("merge-candidates-notice").props.title).toContain("Merged 2 people.");
    expect(ui.get("merge-candidates-nothing").props.title).toBe("Nothing to review");
  });

  it("needs two people to merge", async () => {
    const { ui } = await review();
    await ui.act("merge-candidate-all-k1");
    expect(ui.get("merge-candidate-merge-k1").props).toMatchObject({
      title: "Merge",
      disabled: true,
    });
    await ui.act("merge-candidate-all-k1");
    expect(ui.get("merge-candidate-merge-k1").props.title).toMatch(/^Same/);
  });

  it("dismisses every suggestion of a group", async () => {
    library.on("POST", "/people/merge-candidates/c1/deny", {});
    library.on("POST", "/people/merge-candidates/c2/deny", {});
    const { ui } = await review();
    await ui.act("merge-candidate-dismiss-k1");
    expect(library.to("POST", "/people/merge-candidates/c2/deny")).toHaveLength(1);
    expect(ui.get("merge-candidates-notice").props.title).toBe(
      "Dismissed. These 3 won’t be suggested as one person again.",
    );
    expect(ui.page.props.subtitle).toBe("0 to review · 6 marked not the same");
  });

  it("keeps the group when the choice is not saved", async () => {
    const { ui } = await review();
    await ui.act("merge-candidate-merge-k1");
    expect(ui.get("merge-candidate-failed-k1").props.title).toBe(
      "That choice could not be saved. Try again.",
    );
  });

  it("lists what was dismissed, without choices", async () => {
    const { ui } = await review();
    await ui.act("merge-candidates-status", "select", "denied");
    expect(library.to("GET", "/people/merge-candidates").at(-1)!.query.get("status")).toBe(
      "denied",
    );
    expect(ui.find("merge-candidate-k1")).toBeDefined();
    expect(ui.find("merge-candidate-merge-k1")).toBeUndefined();
  });

  it.each(suggestionCases)("starts as every client does: $name", async (sample) => {
    expect(sample.items.map((item) => stanceOf(item) ?? null)).toEqual(sample.stances);
    expect(startsTicked(sample.items)).toBe(sample.startsTicked);
    library.on("GET", "/people/merge-candidates", answer([...sample.items]));
    const harness = await open();
    await harness.ui.act("people-review-duplicates");
    const people = sample.items.length + 1;
    expect(harness.ui.get("merge-candidate-count-group").props.text).toBe(
      `${sample.startsTicked ? people : 0} of ${people} ticked`,
    );
  });

  it("says when it could not check, and folds what the check answered", async () => {
    const judgement = {
      lane: "unavailable",
      verdict: "unavailable",
      score: 2.5,
      threshold: 3,
      modelId: "example-judge",
    };
    library.on("GET", "/people/merge-candidates", answer([{ ...bare, judgement }]));
    const { ui } = await review();
    expect(opinion(ui)).toBe("Omnesis couldn’t check this one.");
    const shown = ui.text().replace(/"id":"[^"]*"/g, "");
    expect(shown).not.toMatch(/judge|shadow|verdict|candidate|cluster|2\.50/i);
    await ui.act("merge-candidate-technical-c1", "toggle", true);
    expect(ui.text()).toContain("2.50");
    expect(ui.text()).toContain("example-judge");
  });

  it("leaves a merge that was refused to the owner, and says why it was wanted", async () => {
    const refused = {
      ...candidate,
      adjudicationVerdict: "merge",
      adjudicationReason: "Same signature.",
    };
    library.on("GET", "/people/merge-candidates", answer([refused]));
    const { ui } = await review();
    expect(opinion(ui)).toBe("Omnesis isn’t sure and leaves this to you.");
    expect(ui.get("merge-candidate-reason-c1").props.text).toContain("Same signature.");
    expect(ui.get("merge-candidate-include-k1-p1").props.value).toBe(false);
  });

  it("says nothing about a pair nobody looked at", async () => {
    library.on("GET", "/people/merge-candidates", answer([bare]));
    const { ui } = await review();
    expect(ui.find("merge-candidate-opinion-c1")).toBeUndefined();
    expect(ui.find("merge-candidate-technical-c1")).toBeUndefined();
  });

  it("keeps a choice when the list is loaded again with another opinion", async () => {
    const { ui } = await review();
    await ui.act("merge-candidate-include-k1-p3", "change", false);
    await ui.act("merge-candidate-include-k1-p1", "change", false);
    await ui.act("merge-candidate-include-k1-p1", "change", true);
    const unsure = { ...second, adjudicationVerdict: "unsure" };
    library.on("GET", "/people/merge-candidates", answer([candidate, unsure]));
    await ui.act("merge-candidates-status", "select", "denied");
    await ui.act("merge-candidates-status", "select", "pending");
    expect(ui.get("merge-candidate-include-k1-p1").props.value).toBe(true);
    expect(ui.get("merge-candidate-include-k1-p2").props.value).toBe(false);
    expect(ui.get("merge-candidate-include-k1-p3").props.value).toBe(false);
  });
});

describe("merge decisions", () => {
  const source = { ruleId: "r1", alias: "maya@example.org", reason: "Same number" };
  const merged = (key: string, sources: unknown[]) => ({
    key,
    name: "Maya Reeves",
    canonicalEmail: "maya@example.com",
    latest: THREE_WEEKS_AGO,
    sources,
  });

  beforeEach(() => {
    library.on(
      "GET",
      "/people/merge-rule-groups",
      page([
        merged("g1", [source]),
        merged("g2", [
          { ...source, ruleId: "r2", groupId: "whole" },
          { ...source, ruleId: "r3", groupId: "whole" },
        ]),
      ]),
    );
    library.on("DELETE", "/people/merge-rules/r1", null);
    library.on("DELETE", "/people/merge-rules/group/whole", null);
  });

  async function decisions() {
    const harness = await open();
    await harness.ui.act("people-merges", "choose", "rules");
    return harness;
  }

  it("waits for the merges before it says there are none", async () => {
    library.on("GET", "/people/merge-rule-groups", () => new Promise(() => {}));
    const { ui } = await decisions();
    expect(ui.get("merge-cards-loading").kind).toBe("skeleton");
    expect(ui.find("merge-rules-nothing")).toBeUndefined();
  });

  it("shows each merged person and, when opened, what was merged and why", async () => {
    const { ui } = await decisions();
    expect(ui.get("merge-rule-expand-g2").props.subtitle).toBe(
      "maya@example.com · 2 merges · 3 weeks ago",
    );
    expect(ui.text()).not.toContain("Same number");
    await ui.act("merge-rule-expand-g1", "toggle", true);
    expect(ui.text()).toContain("Same number");
  });

  it("says Omnesis made a merge, and folds the scores it went by", async () => {
    const judgement = { lane: "merge", verdict: "pass", score: 3.8, threshold: 3, enforced: true };
    const byOmnesis = { ...source, reason: "example-judge scored it 3.8", judgement };
    library.on("GET", "/people/merge-rule-groups", page([merged("g1", [byOmnesis])]));
    const { ui } = await decisions();
    await ui.act("merge-rule-expand-g1", "toggle", true);
    expect(ui.text()).toContain("Omnesis merged them. You can undo it.");
    expect(ui.text()).not.toContain("3.8");
    await ui.act("merge-rule-technical-r1", "toggle", true);
    expect(ui.text()).toContain("3.80");
  });

  it("undoes one merge after a confirmation", async () => {
    const { ui } = await decisions();
    await ui.act("merge-rule-undo-g1");
    expect(library.to("DELETE", "/people/merge-rules/r1")).toHaveLength(0);
    library.on("GET", "/people/merge-rule-groups", page([]));
    await ui.act("merge-rules-confirm", "choose", "confirm");
    expect(library.to("DELETE", "/people/merge-rules/r1")).toHaveLength(1);
    expect(ui.get("merge-rules-nothing").props.title).toBe("No merges yet");
  });

  it("undoes several at once, a whole merge with one request", async () => {
    const { ui } = await decisions();
    await ui.act("merge-rule-expand-g1", "check", true);
    expect(ui.get("merge-rule-expand-g1").props).toMatchObject({ checked: true, expanded: false });
    await ui.act("merge-rule-expand-g2", "check", true);
    expect(ui.get("merge-rules-undo-selected").props.title).toBe("Undo 2 Selected…");
    await ui.act("merge-rules-undo-selected");
    await ui.act("merge-rules-confirm", "choose", "confirm");
    expect(library.to("DELETE", "/people/merge-rules/r1")).toHaveLength(1);
    expect(library.to("DELETE", "/people/merge-rules/group/whole")).toHaveLength(1);
    expect(undoPaths([{ sources: [{ ruleId: "r 1", alias: "a" }] }])).toEqual([
      "/people/merge-rules/r%201",
    ]);
  });

  it("says when a merge could not be undone", async () => {
    library.on("DELETE", "/people/merge-rules/r1", () => {
      throw refusal(500);
    });
    const { ui } = await decisions();
    await ui.act("merge-rule-undo-g1");
    await ui.act("merge-rules-confirm", "choose", "confirm");
    expect(ui.get("merge-rules-undo-failed").props.title).toBe(
      "The merge could not be undone. Try again.",
    );
    expect(ui.find("merge-rule-expand-g1")).toBeDefined();
  });

  it("filters by who decided", async () => {
    const { ui } = await decisions();
    await ui.act("merge-rules-kind", "select", "user");
    expect(library.to("GET", "/people/merge-rule-groups").at(-1)!.query.get("kind")).toBe("user");
  });
});
