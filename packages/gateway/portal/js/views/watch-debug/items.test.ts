// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// A watch on items, on the Technical tab: the node's box and pane, and the
// trace of a firing that names the items it was about.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it } from "vitest";
// @ts-expect-error — portal is plain JavaScript.
import { layoutWatchDag, readWatchDag } from "../../lib/watch-dag.js";
// @ts-expect-error — portal is plain JavaScript.
import { readWatchStateSnapshot, watchStateNames } from "../../lib/watch-state.js";
// @ts-expect-error — portal is plain JavaScript.
import { readWatchHistory } from "../../lib/watch-trace.js";
// @ts-expect-error — portal is plain JavaScript.
import { WatchDagCanvas } from "./canvas.js";
// @ts-expect-error — portal is plain JavaScript.
import { WatchEventTrace } from "./history.js";
// @ts-expect-error — portal is plain JavaScript.
import { WatchDagPane } from "./pane.js";

let host: HTMLElement;
let originalDocument: typeof globalThis.document | undefined;
beforeEach(() => {
  originalDocument = globalThis.document;
  const { document } = parseHTML("<html><body><main></main></body></html>");
  globalThis.document = document as unknown as Document;
  host = globalThis.document.querySelector("main")!;
});
afterEach(async () => {
  await act(() => render(null, host));
  if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = originalDocument;
});

const MAYA = "a1111111-0000-4000-8000-000000000001";
const JAMIE = "a1111111-0000-4000-8000-000000000002";

function definition(filter: Record<string, unknown> = {}, type = "source.document_item") {
  return {
    watch: {
      name: "maya-mentions-the-invoice",
      firing_policy: "stays_active",
      nodes: [
        {
          id: "messages",
          type,
          filter: {
            source: "whatsapp-messages",
            changes: ["added", "edited"],
            author: { person: [MAYA, JAMIE], isSelf: false },
            flags: { required: ["mentionsSelf"], forbidden: ["automated", "system"] },
            replyTo: "self",
            people: [{ role: "participant", isSelf: true }],
            metadata: [{ path: "chatName", op: "eq", value: "Northstar" }],
            ...filter,
          },
          recall: { lexical: { match: "token", terms: ["invoice"] } },
          judge: { proposition: "The message asks about an invoice.", output_schema: { due: "date" } },
          output_map: { who: "$e.item.author.personId", when: "$e.item.at", doc: "$e.docId" },
        },
        {
          id: "burst",
          type: "stateful.persistence",
          duration: "10 minutes",
          min_events: 3,
          inputs: { messages: { role: "arm", key: { person: "coalesce($e.item.author.personId, 'nobody')" } } },
        },
      ],
      sink: { input: "burst" },
    },
  };
}

/** A state read in which the runtime is holding a cell keyed on Maya. */
const STATE = readWatchStateSnapshot({
  watchId: "watch-example",
  readAt: "2026-05-04T09:00:00.000Z",
  nodes: [
    {
      nodeId: "burst",
      instances: [
        {
          keyHash: "k-maya",
          instance: 0,
          components: [{ name: "person", raw: MAYA, display: "Maya Reeves" }],
          armedAt: "2026-05-04T08:16:00.000Z",
        },
      ],
    },
  ],
  timers: [],
  parked: [],
});

function dagOf(value: unknown) {
  const read = readWatchDag(value);
  if (!read.ok) throw new Error(read.reason);
  return read.dag;
}

function rowsOf(section: Element) {
  return Array.from(section.querySelectorAll("dl.watch-pane-rows > div")).map((row) => [
    row.querySelector("dt")?.textContent?.trim(),
    row.querySelector("dd")?.textContent?.replace(/\s+/g, " ").trim(),
  ]);
}

function sectionTitled(title: string) {
  return Array.from(host.querySelectorAll(".watch-pane-section")).find(
    (section) => section.querySelector("h4")?.textContent === title,
  )!;
}

function openPane(value: unknown, state: unknown = null) {
  render(
    h(WatchDagPane, {
      selection: { kind: "node", id: "messages" },
      watch: { id: "watch-example", name: "maya-mentions-the-invoice", dsl: value },
      dag: dagOf(value),
      state,
      onClose: () => {},
    }),
    host,
  );
}

it.each(["source.document_event", "source.document_item"])(
  "%s describes exact title matching without repeating the document title in the filter",
  (type) => {
    const title = "Private observatory roster";
    openPane(definition({ title }, type));
    const filter = sectionTitled("Filter");
    expect(rowsOf(filter)).toContainEqual(["Document title", "Exact, case-sensitive"]);
    expect(filter.textContent).not.toContain(title);
  },
);

it.each(["source.document_event", "source.document_item"])(
  "%s explains when every record matching the filter reaches the judge",
  (type) => {
    const value = definition({ title: "Observatory roster" }, type);
    const nodes = value.watch.nodes.map((node) =>
      node.id === "messages" ? { ...node, recall: { filtered: true } } : node,
    );
    openPane({ watch: { ...value.watch, nodes } });
    const recall = sectionTitled("Recall");
    expect(recall.querySelector(".watch-pane-note")?.textContent).toBe("Judge every matching record");
    expect(rowsOf(recall)).toEqual([]);
  },
);

it("the pane shows every member of an item node's filter, then its recall and judge", () => {
  openPane(definition(), STATE);
  expect(watchStateNames(STATE).get(MAYA)).toBe("Maya Reeves");
  expect(host.querySelector("h3")?.textContent).toContain("source.document_item");
  expect(rowsOf(sectionTitled("Filter"))).toEqual([
    ["Source", "whatsapp-messages"],
    ["Changes", "added, edited"],
    // Resolved where the state read knows the person, the id beside it; the
    // id alone where it does not.
    ["Author", `Maya Reeves ${MAYA}`],
    ["", JAMIE],
    ["", "anyone but you"],
    ["Replies to", "an item you wrote"],
    ["Must be flagged", "mentionsSelf"],
    ["Must not be flagged", "automated, system"],
    ["Metadata", "chatName eq Northstar"],
    ["People", "participant: you"],
  ]);
  const recall = sectionTitled("Recall");
  expect(recall.querySelector(".watch-pane-note")?.textContent).toContain("the item's own words");
  expect(rowsOf(recall)).toEqual([
    ["Literal terms", "invoice"],
    ["Term kind", "token"],
  ]);
  expect(sectionTitled("Judge").textContent).toContain("The message asks about an invoice.");
  const line = rowsOf(sectionTitled("What it is")).find(([label]) => label === "In one line")?.[1];
  expect(line).toBe(
    `each new or edited item from Maya Reeves or ${JAMIE} not from me replying to me`
      + " in Whatsapp Messages · flagged mentions me · not flagged automated or system line",
  );
  expect(rowsOf(sectionTitled("Behaviour"))).toEqual([
    [
      "judged",
      "Nomination is never firing: a judge decides every item this source recalls, on the item's own words.",
    ],
  ]);
});

it("the pane prints `$e.item.*` expressions exactly as the definition wrote them", () => {
  openPane(definition());
  const output = sectionTitled("Output");
  expect(Array.from(output.querySelectorAll("dd code")).map((node) => node.textContent)).toEqual([
    "$e.item.author.personId",
    "$e.item.at",
    "$e.docId",
  ]);
  render(
    h(WatchDagPane, {
      selection: { kind: "node", id: "burst" },
      watch: { id: "watch-example", name: "n", dsl: definition() },
      dag: dagOf(definition()),
      onClose: () => {},
    }),
    host,
  );
  expect(sectionTitled("Inputs").textContent).toContain(
    "coalesce($e.item.author.personId, 'nobody')",
  );
});

it("a bare item node shows the default change and no row for what it does not set", () => {
  const bare = definition();
  (bare.watch.nodes[0] as { filter: unknown }).filter = { source: "whatsapp-messages" };
  openPane(bare);
  expect(rowsOf(sectionTitled("Filter"))).toEqual([
    ["Source", "whatsapp-messages"],
    ["Changes", "added"],
  ]);
});

it("author and reply members read as written when this build does not know the value", () => {
  openPane(definition({ author: { isSelf: true }, replyTo: "thread-root", flags: undefined }));
  expect(rowsOf(sectionTitled("Filter"))).toEqual([
    ["Source", "whatsapp-messages"],
    ["Changes", "added, edited"],
    ["Author", "you"],
    ["Replies to", "thread-root"],
    ["Metadata", "chatName eq Northstar"],
    ["People", "participant: you"],
  ]);
});

it("a source type this build has never heard of keeps its raw type and its raw JSON", () => {
  const future = definition({}, "source.document_span");
  openPane(future);
  expect(host.querySelector("h3")?.textContent).toContain("source.document_span");
  expect(Array.from(host.querySelectorAll(".watch-pane-section h4")).map((node) => node.textContent)).not.toContain(
    "Filter",
  );
  expect(rowsOf(sectionTitled("What it is")).some(([label]) => label === "In one line")).toBe(false);
  expect(host.querySelector(".watch-dag-raw pre")?.textContent).toContain('"source.document_span"');
});

it("the canvas box says what an item node watches, with the names the state read resolved", () => {
  const layout = layoutWatchDag(dagOf(definition()));
  render(h(WatchDagCanvas, { layout, names: watchStateNames(STATE) }), host);
  const box = Array.from(host.querySelectorAll(".watch-dag-node")).find(
    (node) => node.querySelector(".watch-dag-node-id")?.textContent === "messages",
  )!;
  expect(box.querySelector(".watch-dag-node-type")?.textContent).toBe("source.document_item");
  expect(box.querySelector(".watch-dag-node-summary")?.textContent?.trim()).toBe(
    `each new or edited item from Maya Reeves or ${JAMIE} not from me replying to me`
      + " in Whatsapp Messages · flagged mentions me · not flagged automated or system line",
  );
  // Without a state read the people are the ids the definition wrote.
  render(h(WatchDagCanvas, { layout }), host);
  expect(host.querySelector(".watch-dag-node-summary")?.textContent).toContain(`from ${MAYA} or ${JAMIE}`);
});

function traceOf(firing: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const history = readWatchHistory({
    paths: [
      {
        seq: 61,
        at: "2026-05-04T08:16:04.000Z",
        outcome: "fired",
        nodes: [{ nodeId: "messages", key: "singleton", verdict: "fired", steps: [] }],
        firings: [{ nodeId: "burst", keyHash: "k-maya", firedAt: "2026-05-04T08:16:00.000Z", payload: {}, ...firing }],
      },
    ],
    ...extra,
  });
  render(
    h(WatchEventTrace, {
      path: history.paths[0],
      lineage: history.lineage,
      documents: history.documents,
    }),
    host,
  );
}

it("a firing's trace links each item it was about, and not its document a second time", () => {
  traceOf({
    documents: [
      { id: "doc-chat", title: "Maya Reeves", sourceId: "whatsapp-messages:example" },
      { id: "doc-plan", title: "Q4 budget review", sourceId: "files:example" },
    ],
    items: [
      { id: "chat+g.us:3EB0/1", docId: "doc-chat", at: "2026-05-04T08:16:00.000Z", author: "Maya Reeves", excerpt: "The invoice is attached." },
      { id: "chat+g.us:3EB0/2", docId: "doc-chat", at: "2026-05-04T08:19:00.000Z" },
    ],
  });
  expect(Array.from(host.querySelectorAll("a.doc-chip")).map((link) => link.getAttribute("href"))).toEqual([
    "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F1",
    "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F2",
    "/portal/doc/doc-plan",
  ]);
  expect(Array.from(host.querySelectorAll("time.watch-match-when")).map((node) => node.getAttribute("datetime"))).toEqual([
    "2026-05-04T08:16:00.000Z",
    "2026-05-04T08:19:00.000Z",
  ]);
  expect(host.querySelector(".watch-item-author")?.textContent).toBe("From Maya Reeves");
  expect(host.querySelector("q")?.textContent).toBe("The invoice is attached.");
});

it("an item whose document the firing does not list is titled from the page's documents", () => {
  traceOf(
    { documents: [], items: [{ id: "m-1", docId: "doc-chat", at: "2026-05-04T08:16:00.000Z" }] },
    { documents: { "doc-chat": { title: "Maya Reeves", sourceId: "whatsapp-messages:example" } } },
  );
  const link = host.querySelector("a.doc-chip")!;
  expect(link.getAttribute("href")).toBe("/portal/doc/doc-chat?item=m-1");
  expect(link.querySelector(".doc-chip-title")?.textContent).toBe("Maya Reeves");
  // Something in the corpus is behind this firing, so nothing says otherwise.
  expect(host.textContent).not.toContain("Nothing in the corpus");
});

it("a firing about documents reads as it does without items", () => {
  traceOf({ documents: [{ id: "doc-plan", title: "Q4 budget review", sourceId: "files:example" }] });
  expect(Array.from(host.querySelectorAll("a.doc-chip")).map((link) => link.getAttribute("href"))).toEqual([
    "/portal/doc/doc-plan",
  ]);
  expect(host.querySelector(".watch-firing-item")).toBeNull();
});
