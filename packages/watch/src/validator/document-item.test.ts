// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the DSL accepts and refuses of a `source.document_item` node.
 *
 * Two layers, as everywhere else: the schema says what shape a node has, the
 * validator says whether a shape that parses can mean anything against the
 * sources it names.
 */

import { describe, expect, it } from "vitest";

import { nodeSchema, SOURCE_NODE_TYPES, watchDslSchema } from "../dsl/schema.js";
import { Ontology } from "../ontology/snapshot.js";
import { NODE_TRAITS } from "./node-traits.js";
import { validateWatch } from "./validate.js";

const SELF = "0a000000-0000-4000-8000-000000000001";
const MAYA = "0a000000-0000-4000-8000-000000000002";
const MAYA_EARLIER = "0a000000-0000-4000-8000-000000000003";

function source(sourceId: string, profile: Record<string, unknown>, indexed = true) {
  return {
    sourceId,
    providerId: "example",
    semanticallyIndexed: indexed,
    profile: {
      documentTypes: ["chat"],
      personRoles: ["participant"],
      metadataFields: [{ path: "extra.channel", type: "string", description: "The channel." }],
      ...profile,
    },
  };
}

const ontology = Ontology.parse({
  fingerprint: "item-validation",
  sources: [
    source("chat", {
      items: {
        noun: "message",
        authored: true,
        threaded: true,
        flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "edited"],
      },
    }),
    // A journal: one author, no threads, nothing the source flags.
    source("notes", { items: { noun: "entry", authored: false, threaded: false, flags: [] } }),
    source(
      "unindexed-chat",
      { items: { noun: "message", authored: true, threaded: true, flags: ["fromSelf"] } },
      false,
    ),
    source("mail", { documentTypes: ["email"], personRoles: ["sender"] }),
  ],
  analyticsTables: [],
  people: [
    { id: SELF, canonicalName: "Jordan Avery", aliases: [], isSelf: true, mergedInto: null },
    { id: MAYA, canonicalName: "Maya Reeves", aliases: [], isSelf: false, mergedInto: null },
    { id: MAYA_EARLIER, canonicalName: "M. Reeves", aliases: [], isSelf: false, mergedInto: MAYA },
  ],
});

function watch(node: Record<string, unknown>, more: readonly unknown[] = [], sink?: unknown) {
  return {
    watch: {
      name: "items",
      ontology_fingerprint: "item-validation",
      firing_policy: "stays_active",
      nodes: [{ id: "msg", type: "source.document_item", ...node }, ...more],
      sink: sink ?? { input: "msg" },
    },
  };
}

function errorsOf(raw: unknown): { code: string; path: string }[] {
  return validateWatch(raw, ontology)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code, path: d.path }));
}

function errorsFor(filter: Record<string, unknown>, node: Record<string, unknown> = {}) {
  return errorsOf(watch({ filter, ...node }));
}

const NODE = "/watch/nodes/0";

describe("the shape of a source.document_item node", () => {
  function parses(node: Record<string, unknown>): boolean {
    return nodeSchema.safeParse({ id: "msg", type: "source.document_item", ...node }).success;
  }

  it("is a source node the DSL declares", () => {
    expect(SOURCE_NODE_TYPES).toContain("source.document_item");
    expect(NODE_TRAITS["source.document_item"].source).toBe(true);
  });

  it("needs only a source, and listens to added items unless told otherwise", () => {
    const parsed = watchDslSchema.parse(watch({ filter: { source: "chat" } })).watch.nodes[0]!;
    expect(parsed.type).toBe("source.document_item");
    if (parsed.type !== "source.document_item") return;
    expect(parsed.filter.changes).toEqual(["added"]);
  });

  it.each([
    ["several sources", { source: ["chat", "notes"] }],
    ["added and edited", { source: "chat", changes: ["added", "edited"] }],
    ["edits alone", { source: "chat", changes: ["edited"] }],
    ["one author", { source: "chat", author: { person: MAYA } }],
    ["several authors", { source: "chat", author: { person: [MAYA, SELF] } }],
    ["an author stance", { source: "chat", author: { isSelf: false } }],
    ["a person and a stance", { source: "chat", author: { person: MAYA, isSelf: false } }],
    ["required flags", { source: "chat", flags: { required: ["mentionsSelf"] } }],
    ["forbidden flags", { source: "chat", flags: { forbidden: ["automated", "system"] } }],
    ["a reply to the owner", { source: "chat", replyTo: "self" }],
    ["any reply", { source: "chat", replyTo: "any" }],
    [
      "the document predicates a document node takes",
      {
        source: "chat",
        documentType: "chat",
        metadata: [{ path: "extra.channel", op: "eq", value: "ops" }],
        people: [{ role: "participant", person: MAYA }],
      },
    ],
  ])("accepts %s", (_what, filter) => {
    expect(parses({ filter })).toBe(true);
  });

  it.each([
    ["no filter at all", {}],
    ["no source", { filter: {} }],
    ["an empty list of changes", { filter: { source: "chat", changes: [] } }],
    ["a removal as something to fire on", { filter: { source: "chat", changes: ["removed"] } }],
    ["a document node's event ops", { filter: { source: "chat", event: ["created"] } }],
    ["a flag that does not exist", { filter: { source: "chat", flags: { required: ["urgent"] } } }],
    ["an empty required list", { filter: { source: "chat", flags: { required: [] } } }],
    ["an empty forbidden list", { filter: { source: "chat", flags: { forbidden: [] } } }],
    ["an unknown flags key", { filter: { source: "chat", flags: { any: ["edited"] } } }],
    ["an unknown author key", { filter: { source: "chat", author: { name: "Maya" } } }],
    ["an author given as a bare string", { filter: { source: "chat", author: "self" } }],
    ["a reply target it does not know", { filter: { source: "chat", replyTo: "others" } }],
    ["an unknown filter key", { filter: { source: "chat", sender: MAYA } }],
    ["an unknown node key", { filter: { source: "chat" }, event: ["created"] }],
    [
      "a recall with neither a judge nor an exact arm",
      { filter: { source: "chat" }, recall: { lexical: { terms: ["x"], match: "token" } } },
    ],
    [
      "a judge with nothing to nominate for it",
      { filter: { source: "chat" }, judge: { proposition: "p", output_schema: {} } },
    ],
  ])("refuses %s", (_what, node) => {
    expect(parses(node)).toBe(false);
  });

  it("takes the recall and judge blocks a document node takes", () => {
    expect(
      parses({
        filter: { source: "chat" },
        recall: { lexical: { terms: ["invoice"], match: "token", exact: true } },
      }),
    ).toBe(true);
    expect(
      parses({
        filter: { source: "chat" },
        recall: {
          semantic: { query: "an invoice", threshold: 0.35 },
          lexical: { terms: ["INV-\\d+"], match: "regex" },
        },
        judge: { proposition: "This message is about an invoice", output_schema: { n: "string" } },
      }),
    ).toBe(true);
  });
});

describe("an item node against the sources it names", () => {
  it("accepts every predicate on a source that backs it", () => {
    expect(
      errorsFor({
        source: "chat",
        changes: ["added", "edited"],
        author: { person: MAYA, isSelf: false },
        flags: { required: ["mentionsSelf"], forbidden: ["edited"] },
        replyTo: "self",
        metadata: [{ path: "extra.channel", op: "eq", value: "ops" }],
      }),
    ).toEqual([]);
  });

  it("refuses a source that declares no items", () => {
    expect(errorsFor({ source: "mail" })).toEqual([
      { code: "ITEM_SOURCE_WITHOUT_ITEMS", path: `${NODE}/filter/source` },
    ]);
  });

  it("refuses the node when any one of several sources declares none", () => {
    expect(errorsFor({ source: ["chat", "mail"] })).toEqual([
      { code: "ITEM_SOURCE_WITHOUT_ITEMS", path: `${NODE}/filter/source` },
    ]);
  });

  it("says a source it has never heard of is unknown, not that it lacks items", () => {
    expect(errorsFor({ source: "pager" }).map((e) => e.code)).toEqual(["SOURCE_UNKNOWN"]);
  });

  it("refuses an author predicate where items name no author", () => {
    expect(errorsFor({ source: "notes", author: { isSelf: true } })).toEqual([
      { code: "ITEM_AUTHOR_UNDECLARED", path: `${NODE}/filter/author` },
    ]);
    // One source that cannot answer is enough to make the condition partial.
    expect(errorsFor({ source: ["chat", "notes"], author: { isSelf: false } })).toEqual([
      { code: "ITEM_AUTHOR_UNDECLARED", path: `${NODE}/filter/author` },
    ]);
  });

  it("refuses a reply predicate where items name no parent", () => {
    for (const replyTo of ["self", "any"]) {
      expect(errorsFor({ source: "notes", replyTo })).toEqual([
        { code: "ITEM_REPLY_UNDECLARED", path: `${NODE}/filter/replyTo` },
      ]);
    }
  });

  it("refuses a flag the source never sets, required or forbidden", () => {
    expect(
      errorsFor({ source: "chat", flags: { required: ["mentionsSelf", "automated"] } }),
    ).toEqual([{ code: "ITEM_FLAG_UNDECLARED", path: `${NODE}/filter/flags/required/1` }]);
    expect(errorsFor({ source: "chat", flags: { forbidden: ["system"] } })).toEqual([
      { code: "ITEM_FLAG_UNDECLARED", path: `${NODE}/filter/flags/forbidden/0` },
    ]);
    expect(errorsFor({ source: "notes", flags: { required: ["edited"] } })).toEqual([
      { code: "ITEM_FLAG_UNDECLARED", path: `${NODE}/filter/flags/required/0` },
    ]);
  });

  it("refuses an author predicate that says nothing", () => {
    expect(errorsFor({ source: "chat", author: {} })).toEqual([
      { code: "ITEM_AUTHOR_UNBOUND", path: `${NODE}/filter/author` },
    ]);
  });

  it("refuses an author who does not exist", () => {
    const unknown = "0a000000-0000-4000-8000-00000000dead";
    expect(errorsFor({ source: "chat", author: { person: unknown } })).toEqual([
      { code: "PERSON_UNKNOWN", path: `${NODE}/filter/author/person` },
    ]);
    expect(errorsFor({ source: "chat", author: { person: [MAYA, unknown] } })).toEqual([
      { code: "PERSON_UNKNOWN", path: `${NODE}/filter/author/person/1` },
    ]);
  });

  it.each([
    [
      "someone else who must be the owner",
      { author: { person: MAYA, isSelf: true } },
      "author/person",
    ],
    [
      "the owner who must not be the owner",
      { author: { person: SELF, isSelf: false } },
      "author/person",
    ],
    [
      "a merged id of someone else who must be the owner",
      { author: { person: MAYA_EARLIER, isSelf: true } },
      "author/person",
    ],
    [
      "one flag both required and forbidden",
      { flags: { required: ["edited"], forbidden: ["edited"] } },
      "flags/required/0",
    ],
    [
      "not from the owner, yet flagged as from the owner",
      { author: { isSelf: false }, flags: { required: ["fromSelf"] } },
      "flags/required/0",
    ],
    [
      "from the owner, yet never flagged as from the owner",
      { author: { isSelf: true }, flags: { forbidden: ["mentionsSelf", "fromSelf"] } },
      "flags/forbidden/1",
    ],
  ])("refuses a filter no item can satisfy: %s", (_what, filter, where) => {
    expect(errorsFor({ source: "chat", ...filter })).toEqual([
      { code: "ITEM_PREDICATE_CONTRADICTION", path: `${NODE}/filter/${where}` },
    ]);
  });

  it("accepts the consistent spellings of the same things", () => {
    expect(errorsFor({ source: "chat", author: { person: SELF, isSelf: true } })).toEqual([]);
    expect(
      errorsFor({ source: "chat", author: { isSelf: true }, flags: { required: ["fromSelf"] } }),
    ).toEqual([]);
    expect(
      errorsFor({ source: "chat", author: { isSelf: false }, flags: { forbidden: ["fromSelf"] } }),
    ).toEqual([]);
  });

  it("holds the document predicates to what the source declares", () => {
    expect(errorsFor({ source: "chat", documentType: "email" }).map((e) => e.code)).toEqual([
      "DOCUMENT_TYPE_UNDECLARED",
    ]);
    expect(
      errorsFor({ source: "chat", metadata: [{ path: "extra.thread", op: "exists" }] }).map(
        (e) => e.code,
      ),
    ).toEqual(["METADATA_FIELD_UNDECLARED"]);
    expect(
      errorsFor({ source: "chat", people: [{ role: "sender", isSelf: false }] }).map((e) => e.code),
    ).toEqual(["PERSON_ROLE_UNDECLARED"]);
  });

  it("asks of a semantic arm what a document node's is asked", () => {
    const semantic = {
      recall: { semantic: { query: "an overdue invoice", threshold: 0.35 } },
      judge: { proposition: "This message is about an invoice", output_schema: {} },
    };
    expect(errorsFor({ source: "chat" }, semantic)).toEqual([]);
    expect(errorsFor({ source: "unindexed-chat" }, semantic)).toHaveLength(1);
    expect(errorsFor({ source: "unindexed-chat" }, semantic)).toEqual(
      errorsOf({
        watch: {
          ...watch({}).watch,
          nodes: [
            {
              id: "msg",
              type: "source.document_event",
              filter: { source: "unindexed-chat", event: ["created"] },
              ...semantic,
            },
          ],
        },
      }),
    );
  });
});

describe("what an item node's output can read", () => {
  function referenceErrors(
    output_map: Record<string, string>,
    node: Record<string, unknown> = {},
  ): string[] {
    return errorsOf(watch({ filter: { source: "chat" }, ...node, output_map })).map(
      (e) => `${e.code} ${e.path}`,
    );
  }

  it("reads the item, its author, what it answers, and its document", () => {
    expect(
      referenceErrors({
        id: "$e.item.id",
        at: "$e.item.at",
        change: "$e.item.change",
        flags: "$e.item.flags",
        fingerprint: "$e.item.fingerprint",
        has_text: "$e.item.hasText",
        author: "$e.item.author.personId",
        author_name: "$e.item.author.name",
        mine: "$e.item.author.isSelf",
        kind: "$e.item.author.kind",
        parent: "$e.item.parent.itemId",
        parent_doc: "$e.item.parent.docId",
        parent_mine: "$e.item.parent.authorIsSelf",
        doc: "$e.docId",
        title: "$e.title",
        source: "$e.sourceId",
        channel: "$e.metadata.extra.channel",
        who: "$e.people[role=participant].personId",
      }),
    ).toEqual([]);
  });

  it.each([
    ["an item field that does not exist", "$e.item.text"],
    ["an author field that does not exist", "$e.item.author.email"],
    ["a parent field that does not exist", "$e.item.parent.text"],
    ["a path through a field that holds nothing", "$e.item.id.length"],
    ["a document event's own clock", "$e.semanticTime"],
    ["a document event's op", "$e.op"],
  ])("refuses %s", (_what, reference) => {
    expect(referenceErrors({ x: reference })).toEqual([
      `REF_EVENT_FIELD_UNKNOWN ${NODE}/output_map/x`,
    ]);
  });

  it("does not offer item fields to a document node", () => {
    expect(
      errorsOf({
        watch: {
          ...watch({}).watch,
          nodes: [
            {
              id: "msg",
              type: "source.document_event",
              filter: { source: "chat", event: ["created"] },
              output_map: { x: "$e.item.id" },
            },
          ],
        },
      }),
    ).toEqual([{ code: "REF_EVENT_FIELD_UNKNOWN", path: `${NODE}/output_map/x` }]);
  });

  it("reads the judge's output only where there is a judge", () => {
    expect(referenceErrors({ tone: "$judge.tone" }).map((e) => e.split(" ")[0])).toEqual([
      "REF_JUDGE_WITHOUT_SEMANTIC_MATCH",
    ]);
    expect(
      referenceErrors(
        { tone: "$judge.tone" },
        {
          recall: { lexical: { terms: ["invoice"], match: "token" } },
          judge: { proposition: "This message is curt", output_schema: { tone: "string" } },
        },
      ),
    ).toEqual([]);
  });

  /**
   * A key cannot be null, so keying a downstream node on a field is the
   * place a nullable field shows: the validator refuses it unless the
   * filter guarantees a value.
   */
  function keyErrors(filter: Record<string, unknown>, field: string): string[] {
    return errorsOf(
      watch(
        { filter: { source: "chat", ...filter }, output_map: { k: field } },
        [
          {
            id: "calm",
            type: "stateful.cooldown",
            inputs: { msg: { role: "arm", key: { k: ".k" } } },
            min_interval: "1 hours",
          },
        ],
        { input: "calm" },
      ),
    ).map((e) => e.code);
  }

  it("treats the author as possibly absent until the filter requires one", () => {
    expect(keyErrors({}, "$e.item.author.personId")).toEqual(["REF_NULLABLE_UNSAFE"]);
    expect(keyErrors({}, "$e.item.author.isSelf")).toEqual(["REF_NULLABLE_UNSAFE"]);
    expect(keyErrors({ author: { isSelf: false } }, "$e.item.author.isSelf")).toEqual([]);
    expect(keyErrors({ author: { isSelf: false } }, "$e.item.author.kind")).toEqual([]);
  });

  it("treats the author's person as known only when the filter names one", () => {
    // An author no person matched passes `isSelf: false` with a null id.
    expect(keyErrors({ author: { isSelf: false } }, "$e.item.author.personId")).toEqual([
      "REF_NULLABLE_UNSAFE",
    ]);
    expect(keyErrors({ author: { person: MAYA } }, "$e.item.author.personId")).toEqual([]);
    expect(keyErrors({ author: { person: MAYA } }, "$e.item.author.name")).toEqual([
      "REF_NULLABLE_UNSAFE",
    ]);
  });

  it("treats the parent as possibly absent until the filter requires a reply", () => {
    expect(keyErrors({}, "$e.item.parent.itemId")).toEqual(["REF_NULLABLE_UNSAFE"]);
    expect(keyErrors({ replyTo: "any" }, "$e.item.parent.itemId")).toEqual([]);
    expect(keyErrors({ replyTo: "any" }, "$e.item.parent.docId")).toEqual(["REF_NULLABLE_UNSAFE"]);
  });

  it("always has the item's own id and time", () => {
    expect(keyErrors({}, "$e.item.id")).toEqual([]);
    expect(keyErrors({}, "$e.item.at")).toEqual([]);
    expect(keyErrors({}, "$e.docId")).toEqual([]);
  });
});

describe("the types an item node's output carries", () => {
  it("types each field as the journal carries it, for whatever binds it downstream", () => {
    const result = validateWatch(
      watch({
        filter: { source: "chat", author: { person: MAYA }, replyTo: "any" },
        output_map: {
          id: "$e.item.id",
          at: "$e.item.at",
          flags: "$e.item.flags",
          has_text: "$e.item.hasText",
          author: "$e.item.author.personId",
          mine: "$e.item.author.isSelf",
          parent: "$e.item.parent.itemId",
          parent_doc: "$e.item.parent.docId",
          doc: "$e.docId",
        },
      }),
      ontology,
    );
    expect(result.valid).toBe(true);
    const types = result.types!.nodes.get("msg")!;
    const described = Object.fromEntries([...types].map(([field, type]) => [field, type.kind]));

    expect(described).toEqual({
      id: "string",
      at: "timestamp",
      flags: "list",
      has_text: "boolean",
      author: "id",
      mine: "boolean",
      parent: "string",
      parent_doc: "id",
      doc: "id",
    });
  });

  it("forwards the whole event when the node maps nothing", () => {
    const result = validateWatch(watch({ filter: { source: "chat" } }), ontology);
    expect([...result.types!.nodes.get("msg")!.keys()].sort()).toEqual([
      "degraded",
      "docId",
      "documentType",
      "item",
      "metadata",
      "people",
      "providerId",
      "sourceId",
      "title",
    ]);
  });
});
