// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What the portal says about a `source.document_item` node: one line in plain
// words for the canvas, the chips, and the helpers the pane builds its rows
// from. The node shapes are the DSL's; the people and sources are invented.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
const dsl = await import("./watch-dsl.js");
// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
const { __setLocaleForTest } = await import("./i18n.js");

const {
  isWatchNodeStateful,
  isWatchSourceNode,
  stringList,
  watchItemChanges,
  watchNodeBadges,
  watchNodeReportsFiredBy,
  watchNodeSummary,
  watchNodeTraits,
  watchPersonName,
  watchPropositions,
} = dsl;

const MAYA = "7f6f0f3e-2a53-4a51-9a0c-5d5a3d1f0a01";
const JAMIE = "7f6f0f3e-2a53-4a51-9a0c-5d5a3d1f0a02";
const NAMES = new Map([
  [MAYA, "Maya Reeves"],
  [JAMIE, "Jamie Lopez"],
]);

function itemNode(filter: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) {
  return {
    id: "messages",
    type: "source.document_item",
    filter: { source: "whatsapp-messages", ...filter },
    ...rest,
  };
}

test.each(["source.document_event", "source.document_item"])(
  "%s reports a document title filter without exposing the title",
  (type) => {
    const title = "Private observatory roster";
    const summary = watchNodeSummary({ type, filter: { title } });
    expect(summary).toContain("Document title");
    expect(summary).not.toContain(title);
  },
);

const LABELS: Record<string, string> = { "whatsapp-messages": "WhatsApp", "apple-notes": "Notes" };
const NOUNS: Record<string, string> = {
  "whatsapp-messages": "message",
  "apple-imessage": "message",
  "apple-notes": "note",
};
const labels = (id: string) => LABELS[id];
const nouns = (id: string) => NOUNS[id] ?? null;

afterEach(async () => {
  await __setLocaleForTest("en");
});

test("a decision is an immediate classification over incoming evidence", () => {
  const node = {
    id: "classify",
    type: "decision",
    labels: ["delay", "other"],
    question: "Does the schedule change?",
    fire_when: "delay >= 0.8",
  };
  expect(watchNodeTraits(node.type)).toEqual({
    source: false,
    cancellable: false,
    firedBy: false,
    stateful: false,
  });
  expect(watchNodeSummary(node)).toBe(node.question);
  expect(watchPropositions({ nodes: [node] })).toEqual([
    {
      kind: "decision",
      nodeId: node.id,
      proposition: node.question,
      outputSchema: { delay: "number", other: "number" },
    },
  ]);
});

describe("the item node's traits", () => {
  test("it is a stateless trip-wire that reports no branch", () => {
    const node = itemNode();
    expect(watchNodeTraits("source.document_item")).toEqual({
      source: true,
      cancellable: false,
      firedBy: false,
      stateful: false,
    });
    expect(isWatchSourceNode(node)).toBe(true);
    expect(isWatchNodeStateful(node)).toBe(false);
    expect(watchNodeReportsFiredBy(node)).toBe(false);
  });
});

describe("the item node in one line", () => {
  test("a bare node watches each new item of its source, by the id the definition wrote", () => {
    expect(watchNodeSummary(itemNode())).toBe("each new item in whatsapp-messages");
  });

  test("the source's own noun and label are used when the caller knows them", () => {
    expect(watchNodeSummary(itemNode(), { itemNoun: nouns, sourceLabel: labels })).toBe(
      "each new message in WhatsApp",
    );
  });

  test("a named author is resolved to a name, and reads as the id when nothing resolved it", () => {
    const node = itemNode({ author: { person: MAYA } });
    expect(
      watchNodeSummary(node, { names: NAMES, itemNoun: nouns, sourceLabel: labels }),
    ).toBe("each new message from Maya Reeves in WhatsApp");
    expect(watchNodeSummary(node)).toBe(`each new item from ${MAYA} in whatsapp-messages`);
  });

  test("several authors are any one of them", () => {
    const node = itemNode({ author: { person: [MAYA, JAMIE, "unresolved-person"] } });
    expect(watchNodeSummary(node, { names: NAMES, itemNoun: nouns })).toBe(
      "each new message from Maya Reeves, Jamie Lopez, or unresolved-person in whatsapp-messages",
    );
  });

  test("isSelf reads as from me or not from me", () => {
    expect(watchNodeSummary(itemNode({ author: { isSelf: true } }), { itemNoun: nouns })).toBe(
      "each new message from me in whatsapp-messages",
    );
    expect(watchNodeSummary(itemNode({ author: { isSelf: false } }), { itemNoun: nouns })).toBe(
      "each new message not from me in whatsapp-messages",
    );
  });

  test("a person and isSelf together are both said", () => {
    const node = itemNode({ author: { person: MAYA, isSelf: false } });
    expect(watchNodeSummary(node, { names: NAMES, itemNoun: nouns })).toBe(
      "each new message from Maya Reeves not from me in whatsapp-messages",
    );
  });

  test("the changes it listens to", () => {
    const summary = (changes: unknown) =>
      watchNodeSummary(itemNode({ changes }), { itemNoun: nouns, sourceLabel: labels });
    expect(summary(["added"])).toBe("each new message in WhatsApp");
    expect(summary(["edited"])).toBe("each edited message in WhatsApp");
    expect(summary(["added", "edited"])).toBe("each new or edited message in WhatsApp");
    expect(summary(["edited", "added"])).toBe("each new or edited message in WhatsApp");
    expect(summary(["added", "added"])).toBe("each new message in WhatsApp");
  });

  test("absent, empty or malformed changes are the DSL's default of added", () => {
    for (const changes of [undefined, [], 7, [3, null], {}]) {
      expect(watchNodeSummary(itemNode({ changes }))).toBe("each new item in whatsapp-messages");
    }
  });

  test("a change this build has never heard of is printed as written", () => {
    expect(watchNodeSummary(itemNode({ changes: ["added", "pinned"] }), { itemNoun: nouns })).toBe(
      "each message on added or pinned in whatsapp-messages",
    );
  });

  test("replies to me and replies to anything", () => {
    expect(
      watchNodeSummary(itemNode({ changes: ["added", "edited"], replyTo: "self" }), {
        itemNoun: nouns,
        sourceLabel: labels,
      }),
    ).toBe("each new or edited message replying to me in WhatsApp");
    expect(watchNodeSummary(itemNode({ replyTo: "any" }), { itemNoun: nouns })).toBe(
      "each new message replying to anything in whatsapp-messages",
    );
    expect(watchNodeSummary(itemNode({ replyTo: "thread-root" }))).toBe(
      "each new item replying to thread-root in whatsapp-messages",
    );
    expect(watchNodeSummary(itemNode({ replyTo: 4 }))).toBe("each new item in whatsapp-messages");
  });

  test("required and forbidden flags are said in words, unknown ones as written", () => {
    const node = itemNode({
      flags: { required: ["mentionsSelf", "edited"], forbidden: ["automated", "system", "pinned"] },
    });
    expect(watchNodeSummary(node, { itemNoun: nouns, sourceLabel: labels })).toBe(
      "each new message in WhatsApp · flagged mentions me and edited"
        + " · not flagged automated, system line, or pinned",
    );
    expect(
      watchNodeSummary(itemNode({ flags: { required: ["fromSelf", "repliesToSelf"] } })),
    ).toBe("each new item in whatsapp-messages · flagged from me and replies to me");
    expect(watchNodeSummary(itemNode({ flags: { required: [], forbidden: "automated" } }))).toBe(
      "each new item in whatsapp-messages · not flagged automated",
    );
  });

  test("a document type narrows it the way it narrows a document node", () => {
    expect(
      watchNodeSummary(itemNode({ documentType: ["chat-day", "call"] }), { sourceLabel: labels }),
    ).toBe("each new item in WhatsApp · chat-day, call");
  });

  test("everything at once", () => {
    const node = itemNode({
      source: ["whatsapp-messages", "apple-imessage"],
      changes: ["added", "edited"],
      author: { person: [MAYA, JAMIE], isSelf: false },
      replyTo: "self",
      flags: { required: ["mentionsSelf"], forbidden: ["automated"] },
      documentType: "chat-day",
    });
    expect(watchNodeSummary(node, { names: NAMES, itemNoun: nouns, sourceLabel: labels })).toBe(
      "each new or edited message from Maya Reeves or Jamie Lopez not from me replying to me"
        + " in WhatsApp or apple-imessage · chat-day · flagged mentions me · not flagged automated",
    );
  });

  test("sources that call their items different things are watched as items", () => {
    const node = itemNode({ source: ["whatsapp-messages", "apple-notes"] });
    expect(watchNodeSummary(node, { itemNoun: nouns, sourceLabel: labels })).toBe(
      "each new item in WhatsApp or Notes",
    );
    // One of them says nothing about its items.
    expect(
      watchNodeSummary(itemNode({ source: ["whatsapp-messages", "obsidian"] }), { itemNoun: nouns }),
    ).toBe("each new item in whatsapp-messages or obsidian");
  });

  test("a noun or label lookup that answers nothing usable falls back", () => {
    expect(
      watchNodeSummary(itemNode(), { itemNoun: () => "   ", sourceLabel: () => "" }),
    ).toBe("each new item in whatsapp-messages");
    expect(watchNodeSummary(itemNode(), { itemNoun: () => 7, names: "not a map" })).toBe(
      "each new item in whatsapp-messages",
    );
    expect(watchNodeSummary(itemNode(), null)).toBe("each new item in whatsapp-messages");
  });

  test("a node with no filter, or a filter of the wrong shape, still reads", () => {
    expect(watchNodeSummary({ type: "source.document_item" })).toBe("each new item");
    expect(watchNodeSummary({ type: "source.document_item", filter: "whatsapp" })).toBe(
      "each new item",
    );
    expect(
      watchNodeSummary(itemNode({ author: "maya", flags: ["automated"], source: [null, 3] })),
    ).toBe("each new item");
  });

  test("names in other scripts and with emoji pass through whole", () => {
    const people = new Map([
      ["p-emoji", "Maya 🧑🏽‍🚀 Reeves"],
      ["p-cjk", "李小龍"],
      ["p-rtl", "مايا ريفز"],
    ]);
    const node = itemNode({ author: { person: ["p-emoji", "p-cjk", "p-rtl"] } });
    expect(watchNodeSummary(node, { names: people, itemNoun: nouns })).toBe(
      "each new message from Maya 🧑🏽‍🚀 Reeves, 李小龍, or مايا ريفز in whatsapp-messages",
    );
    expect(
      watchNodeSummary(itemNode({ source: "notes-日記" }), { sourceLabel: () => "日記 📓" }),
    ).toBe("each new item in 日記 📓");
  });

  test("the sentence follows the interface language", async () => {
    await __setLocaleForTest("it");
    const node = itemNode({
      changes: ["added", "edited"],
      author: { person: [MAYA, JAMIE] },
      replyTo: "self",
      flags: { forbidden: ["automated"] },
    });
    expect(watchNodeSummary(node, { names: NAMES, itemNoun: nouns, sourceLabel: labels })).toBe(
      "ogni message in arrivo o dopo una modifica da Maya Reeves o Jamie Lopez in risposta a me"
        + " in WhatsApp · senza contrassegno automatico",
    );
    expect(watchNodeSummary(itemNode())).toBe("ogni elemento in arrivo in whatsapp-messages");
  });

  test("the runtime's own item watches read", () => {
    const fixtures = fileURLToPath(
      new URL("../../../../watch/universes/poc/watches/", import.meta.url),
    );
    for (const name of ["maya-messages-me", "mentioned-in-a-group"]) {
      const definition = JSON.parse(readFileSync(`${fixtures}${name}.json`, "utf8"));
      const nodes = (definition.watch ?? definition).nodes.filter(
        (node: { type: string }) => node.type === "source.document_item",
      );
      expect(nodes.length).toBeGreaterThan(0);
      for (const node of nodes) {
        expect(watchNodeSummary(node, { itemNoun: nouns })).toMatch(/^each .*message.* in /);
      }
    }
  });
});

describe("node types this build does not know", () => {
  test("a future source type is not summarised, has no traits, and is placed by its shape", () => {
    const future = { id: "calls", type: "source.document_span", filter: { source: "phone" } };
    expect(watchNodeSummary(future, { names: NAMES })).toBeNull();
    expect(watchNodeTraits(future.type)).toBeNull();
    expect(isWatchSourceNode(future)).toBe(true);
    expect(isWatchNodeStateful(future)).toBe(false);
    expect(watchNodeBadges(future)).toEqual([]);
  });

  test("a type named like an object's own machinery is not mistaken for a known one", () => {
    for (const type of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(watchNodeSummary({ type })).toBeNull();
      expect(watchNodeTraits(type)).toBeNull();
    }
    expect(watchNodeSummary(null)).toBeNull();
    expect(watchNodeSummary(undefined)).toBeNull();
  });

  test("a document node's line does not change with what the caller knows", () => {
    const node = {
      type: "source.document_event",
      filter: { source: "gmail", documentType: "email", event: ["created"] },
    };
    expect(watchNodeSummary(node)).toBe("gmail · email · on created");
    expect(watchNodeSummary(node, { names: NAMES, sourceLabel: () => "Gmail" })).toBe(
      "gmail · email · on created",
    );
  });
});

describe("the item node's chips and propositions", () => {
  const judged = itemNode(
    {},
    {
      recall: { lexical: { match: "token", terms: ["invoice"] } },
      judge: { proposition: "The message asks about an invoice.", output_schema: { due: "date" } },
    },
  );

  test("a judged item node says the judge reads the item's own words", () => {
    expect(watchNodeBadges(judged)).toEqual([
      {
        label: "judged",
        title:
          "Nomination is never firing: a judge decides every item this source recalls, on the"
          + " item's own words.",
      },
    ]);
    expect(watchNodeBadges(itemNode())).toEqual([]);
  });

  test("a judged document node keeps its own wording", () => {
    const [badge] = watchNodeBadges({ type: "source.document_event", judge: {} });
    expect(badge.title).toContain("every document this source recalls");
  });

  test("its judge is one of the sentences the watch puts to a model", () => {
    expect(watchPropositions({ nodes: [judged] })).toEqual([
      {
        nodeId: "messages",
        kind: "judge",
        proposition: "The message asks about an invoice.",
        outputSchema: { due: "date" },
      },
    ]);
  });
});

describe("the helpers a pane builds item rows from", () => {
  test("watchItemChanges keeps the DSL's order, drops repeats and defaults to added", () => {
    expect(watchItemChanges(["edited", "added", "edited"])).toEqual(["edited", "added"]);
    expect(watchItemChanges(undefined)).toEqual(["added"]);
    expect(watchItemChanges([])).toEqual(["added"]);
    expect(watchItemChanges("edited")).toEqual(["edited"]);
    expect(watchItemChanges(["removed"])).toEqual(["removed"]);
  });

  test("watchPersonName prefers a resolved name and never invents one", () => {
    expect(watchPersonName(MAYA, NAMES)).toBe("Maya Reeves");
    expect(watchPersonName("someone-else", NAMES)).toBe("someone-else");
    expect(watchPersonName(MAYA)).toBe(MAYA);
    expect(watchPersonName(MAYA, new Map([[MAYA, ""]]))).toBe(MAYA);
    expect(watchPersonName(MAYA, { [MAYA]: "Maya Reeves" })).toBe(MAYA);
  });

  test("stringList reads a string or an array of them and nothing else", () => {
    expect(stringList("a")).toEqual(["a"]);
    expect(stringList(["a", 2, "", null, "b"])).toEqual(["a", "b"]);
    expect(stringList("")).toEqual([]);
    expect(stringList({ 0: "a" })).toEqual([]);
    expect(stringList(undefined)).toEqual([]);
  });
});
