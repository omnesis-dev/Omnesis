// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the compiler is told about items, and that what it is told is true.
 *
 * Three readers have to agree: the digest that describes each source, the
 * contract that says what an item node means, and the validator that decides
 * what is accepted. A sentence in the contract the validator contradicts
 * teaches the model to write watches that are then refused.
 */

import { describe, expect, it } from "vitest";

import { Ontology } from "../ontology/snapshot.js";
import { loadOntology } from "../universe/paths.js";
import { validateWatch } from "../validator/validate.js";
import {
  DOC_ITEM_EVENT_FIELDS,
  ITEM_AUTHOR_FIELDS,
  ITEM_FIELDS,
  ITEM_PARENT_FIELDS,
} from "../validator/node-output.js";
import { examplesFor } from "./examples.js";
import { loadLoops } from "./loops.js";
import { ontologyDigest } from "./ontology-digest.js";
import { promptPrefix } from "./prompt.js";
import { dslSchemaReference } from "./schema-reference.js";

const poc = loadOntology();
const MAYA = "5e7a1c88-0000-4000-8000-000000000004";

const content = promptPrefix({ ontology: poc, loops: loadLoops(), examples: examplesFor() })[0]!
  .content;
const flat = content.replace(/\s+/g, " ");

function profile(items?: Record<string, unknown>) {
  return {
    documentTypes: ["chat"],
    personRoles: ["participant"],
    metadataFields: [],
    ...(items ? { items } : {}),
  };
}

function digestOf(sources: Record<string, Record<string, unknown> | undefined>): string {
  return ontologyDigest(
    Ontology.parse({
      fingerprint: "digest",
      sources: Object.entries(sources).map(([sourceId, items]) => ({
        sourceId,
        providerId: "example",
        semanticallyIndexed: true,
        profile: profile(items),
      })),
      analyticsTables: [],
      people: [],
    }),
    [],
  );
}

/** The lines the digest gives one source: its heading and what is indented under it. */
function sourceBlock(digest: string, sourceId: string): string[] {
  const lines = digest.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`- ${sourceId} `));
  expect(start, `${sourceId} is not in the digest`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith("    "));
  return [lines[start]!, ...rest.slice(0, end === -1 ? rest.length : end)];
}

describe("how the digest describes a source's items", () => {
  const digest = digestOf({
    chat: { noun: "message", authored: true, threaded: true, flags: ["fromSelf", "mentionsSelf"] },
    journal: { noun: "entry", authored: false, threaded: false, flags: [] },
    mailbox: undefined,
  });

  it("says each item is its own event, by the source's own noun and the node that reads it", () => {
    const line = sourceBlock(digest, "chat").find((l) => l.includes("items:"))!;
    expect(line).toContain("each message is its own event (source.document_item)");
    expect(sourceBlock(digest, "journal").find((l) => l.includes("items:"))).toContain(
      "each entry is its own event",
    );
  });

  it("says which item predicates the source can answer", () => {
    const line = sourceBlock(digest, "chat").find((l) => l.includes("items:"))!;
    expect(line).toContain("author known");
    expect(line).toContain("replies known");
    expect(line).toContain("flags: fromSelf, mentionsSelf");
  });

  it("says which it cannot, in words that cannot be read as the opposite", () => {
    const line = sourceBlock(digest, "journal").find((l) => l.includes("items:"))!;
    expect(line).toContain("author NOT known");
    expect(line).toContain("replies NOT known");
    expect(line).toContain("flags: (none)");
    expect(line).not.toMatch(/author known|replies known/);
  });

  it("gives a source without items no items line at all", () => {
    expect(sourceBlock(digest, "mailbox").some((l) => l.includes("items:"))).toBe(false);
  });

  it("lists what `$e.` reads on an item node from the validator's own field lists", () => {
    const section = digest.slice(digest.indexOf("## Event fields"));
    const itemLine = section.split("\n").find((l) => l.startsWith("- source.document_item"))!;
    for (const field of Object.keys(DOC_ITEM_EVENT_FIELDS))
      expect(itemLine).toContain(`$e.${field}`);
    const holds = (label: string) => section.split("\n").find((l) => l.includes(label))!;
    for (const field of Object.keys(ITEM_FIELDS)) expect(holds("$e.item holds")).toContain(field);
    for (const field of Object.keys(ITEM_AUTHOR_FIELDS)) {
      expect(holds("$e.item.author (")).toContain(field);
    }
    for (const field of Object.keys(ITEM_PARENT_FIELDS)) {
      expect(holds("$e.item.parent (")).toContain(field);
    }
  });

  it("describes the example universe's two chat sources differently", () => {
    const pocDigest = ontologyDigest(poc, []);
    expect(sourceBlock(pocDigest, "whatsapp-messages").join("\n")).toContain("author known");
    expect(sourceBlock(pocDigest, "apple-imessage").join("\n")).toContain("author NOT known");
    expect(sourceBlock(pocDigest, "gmail").join("\n")).not.toContain("items:");
  });
});

describe("what the contract says about item nodes", () => {
  it("introduces the node, and the schema it is told to trust has it", () => {
    expect(content).toContain("**source.document_item**");
    expect(dslSchemaReference()).toContain("source.document_item");
  });

  it("says the second and third matching item of a day each fire", () => {
    expect(flat).toContain(
      "the second and third matching messages of one day each fire, where a `source.document_event` node on the same day's document fires at most once",
    );
  });

  it("says which node a per-message condition belongs on", () => {
    expect(flat).toContain(
      "On a source with items, never put a per-message condition on `source.document_event`",
    );
  });

  it("limits once-per-document to the node it is true of", () => {
    expect(flat).toContain("On a `source.document_event` node it fires only once per document");
    expect(flat).toContain("an exact lexical arm fires once per item");
    expect(flat.match(/fires only once per document/g)).toHaveLength(1);
  });

  it("names every item predicate the schema has", () => {
    for (const predicate of ["`changes`", "`author`", "`flags`", "`replyTo`"]) {
      expect(content).toContain(`- ${predicate} —`);
    }
  });

  it("says the judge decides about the item and is shown its neighbours only as context", () => {
    expect(flat).toContain("answered about the item alone");
    expect(flat).toContain("neighbouring items marked as context only");
  });

  it("carries the example universe's item watches as worked examples", () => {
    expect(content).toContain("Tell me every time Maya sends me a WhatsApp message.");
    expect(content).toContain("Let me know when someone mentions me in a WhatsApp group chat.");
  });
});

describe("the direction refusal, now that some sources carry authors", () => {
  const start = content.indexOf("**4. ");
  const duty = content
    .slice(start, content.indexOf("## And the reverse duty"))
    .replace(/\s+/g, " ");

  it("still refuses a direction on a source that can carry none", () => {
    expect(duty).toContain("needs a per-message sender");
    expect(duty).toContain("A source with neither cannot express the direction");
    expect(duty).toContain("`unsupported_condition`");
  });

  it("names both things that carry one", () => {
    expect(duty).toContain("a `sender` role on the source's documents");
    expect(duty).toContain("items whose author the source knows");
    expect(duty).toContain("`source.document_item`");
  });

  it("forbids refusing where the items carry an author", () => {
    expect(duty).toContain("where the source's items carry an author the direction IS expressible");
  });

  it("scopes its example to a source with neither", () => {
    expect(duty).toContain(
      "<a source whose profile declares no role saying who sent what and lists no items with a known author>",
    );
  });
});

describe("the contract's claims about items, held against the validator", () => {
  function codes(node: Record<string, unknown>, more: unknown[] = [], sink = "msg"): string[] {
    return validateWatch(
      {
        watch: {
          name: "claim-under-test",
          firing_policy: "stays_active",
          ontology_fingerprint: poc.fingerprint,
          nodes: [{ id: "msg", type: "source.document_item", ...node }, ...more],
          sink: { input: sink },
        },
      },
      poc,
    )
      .diagnostics.filter((d) => d.severity === "error")
      .map((d) => d.code);
  }

  it("holds: naming a source without an items line is an error", () => {
    expect(codes({ filter: { source: "gmail" } })).toEqual(["ITEM_SOURCE_WITHOUT_ITEMS"]);
  });

  it("holds: `author` is allowed only where the items line says author known", () => {
    expect(codes({ filter: { source: "whatsapp-messages", author: { isSelf: false } } })).toEqual(
      [],
    );
    expect(codes({ filter: { source: "apple-imessage", author: { isSelf: false } } })).toEqual([
      "ITEM_AUTHOR_UNDECLARED",
    ]);
  });

  it("holds: `replyTo` is allowed only where the items line says replies known", () => {
    expect(codes({ filter: { source: "whatsapp-messages", replyTo: "self" } })).toEqual([]);
    expect(codes({ filter: { source: "apple-imessage", replyTo: "self" } })).toEqual([
      "ITEM_REPLY_UNDECLARED",
    ]);
  });

  it("holds: only the flags the items line names", () => {
    expect(
      codes({ filter: { source: "whatsapp-messages", flags: { required: ["mentionsSelf"] } } }),
    ).toEqual([]);
    expect(
      codes({ filter: { source: "whatsapp-messages", flags: { required: ["automated"] } } }),
    ).toEqual(["ITEM_FLAG_UNDECLARED"]);
  });

  it("holds: the document's predicates are accepted beside the item's own", () => {
    expect(
      codes({
        filter: {
          source: "whatsapp-messages",
          documentType: "chat",
          metadata: [{ path: "extra.isGroup", op: "eq", value: true }],
          people: [{ role: "participant", person: MAYA }],
          author: { person: MAYA },
        },
      }),
    ).toEqual([]);
  });

  it("holds: the output paths it lists all resolve", () => {
    expect(
      codes({
        filter: { source: "whatsapp-messages" },
        output_map: {
          id: "$e.item.id",
          at: "$e.item.at",
          flags: "$e.item.flags",
          author: "$e.item.author.personId",
          parent: "$e.item.parent.itemId",
          doc: "$e.docId",
          title: "$e.title",
          group: "$e.metadata.extra.isGroup",
          who: "$e.people[role=participant].personId",
        },
      }),
    ).toEqual([]);
  });

  it("holds: items are counted by a persistence keyed on the author", () => {
    const burst = {
      id: "burst",
      type: "stateful.persistence",
      inputs: { msg: { role: "arm", key: { author: ".author" } } },
      duration: "10 minutes",
      min_events: 3,
    };
    expect(
      codes(
        {
          filter: { source: "whatsapp-messages", author: { person: MAYA } },
          output_map: { author: "$e.item.author.personId" },
        },
        [burst],
        "burst",
      ),
    ).toEqual([]);
  });

  it("holds: an author who may be unresolved has to be coalesced before it can be a key", () => {
    const burst = (key: string) => ({
      id: "burst",
      type: "stateful.persistence",
      inputs: { msg: { role: "arm", key: { author: key } } },
      duration: "10 minutes",
      min_events: 3,
    });
    const node = {
      filter: { source: "whatsapp-messages", author: { isSelf: false } },
      output_map: { author: "$e.item.author.personId" },
    };
    expect(codes(node, [burst(".author")], "burst")).toEqual(["REF_NULLABLE_UNSAFE"]);
    expect(codes(node, [burst("coalesce(.author, 'unknown')")], "burst")).toEqual([]);
    expect(flat).toContain("wrap it in `coalesce(...)`");
  });
});
