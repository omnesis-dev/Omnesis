// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What one watch is shown of a source's items, and what that does to the
 * surface recorded for it.
 *
 * The property held here is the one re-stamping rests on: a watch with no item
 * node records the same surface whether or not its source declares items, and
 * a watch with an item node records the declaration it was checked against.
 */

import { describe, expect, it } from "vitest";

import { Ontology, validateWatch } from "@omnesis/watch";
import { itemSourcesOf, watchSurfaceReading } from "./surface.js";

const MAYA = "0a000000-0000-4000-8000-000000000002";

const ITEMS = {
  noun: "message",
  authored: true,
  threaded: true,
  flags: ["fromSelf", "mentionsSelf", "edited"],
};

function source(sourceId: string, items?: Record<string, unknown>) {
  return {
    sourceId,
    providerId: "example",
    semanticallyIndexed: true,
    profile: {
      documentTypes: ["chat-day"],
      personRoles: ["participant"],
      metadataFields: [{ path: "extra.channel", type: "string", description: "The channel." }],
      ...(items === undefined ? {} : { items }),
    },
  };
}

function ontology(
  fingerprint: string,
  declared: Record<string, Record<string, unknown> | undefined>,
): Ontology {
  return Ontology.parse({
    fingerprint,
    sources: Object.entries(declared).map(([id, items]) => source(id, items)),
    analyticsTables: [],
    people: [
      { id: MAYA, canonicalName: "Maya Reeves", aliases: [], isSelf: false, mergedInto: null },
    ],
  });
}

/** A watch on whole documents of `chat`. */
function onDocuments(fingerprint: string): unknown {
  return {
    watch: {
      name: "chat-days",
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [
        {
          id: "day",
          type: "source.document_event",
          filter: { source: "chat", event: ["created"], documentType: "chat-day" },
        },
      ],
      sink: { input: "day" },
    },
  };
}

/** A watch on each message of `chat`. */
function onItems(fingerprint: string, filter: Record<string, unknown> = {}): unknown {
  return {
    watch: {
      name: "chat-messages",
      firing_policy: "stays_active",
      ontology_fingerprint: fingerprint,
      nodes: [{ id: "msg", type: "source.document_item", filter: { source: "chat", ...filter } }],
      sink: { input: "msg" },
    },
  };
}

/** Validate through the watch's own view and return what it recorded. */
function surfaceOf(dsl: unknown, against: Ontology): { valid: boolean; digest: string } {
  const reading = watchSurfaceReading(dsl, against);
  const valid = validateWatch(dsl, reading).valid;
  return { valid, digest: reading.digest() };
}

describe("the sources a document's item nodes name", () => {
  it("is every source an item node names, and no other node's", () => {
    const dsl = {
      watch: {
        nodes: [
          { id: "a", type: "source.document_item", filter: { source: "chat" } },
          { id: "b", type: "source.document_item", filter: { source: ["notes", "chat"] } },
          { id: "c", type: "source.document_event", filter: { source: "mail" } },
        ],
      },
    };
    expect([...itemSourcesOf(dsl)].sort()).toEqual(["chat", "notes"]);
  });

  it.each([
    ["nothing at all", null],
    ["a string", "watch"],
    ["no watch", {}],
    ["nodes that are not a list", { watch: { nodes: "msg" } }],
    ["nodes that are not objects", { watch: { nodes: [null, 3, "msg"] } }],
    ["an item node with no filter", { watch: { nodes: [{ type: "source.document_item" }] } }],
    [
      "an item node whose source is not a name",
      { watch: { nodes: [{ type: "source.document_item", filter: { source: [7, null] } }] } },
    ],
  ])("reads %s as naming none", (_label, dsl) => {
    expect(itemSourcesOf(dsl).size).toBe(0);
  });
});

describe("a watch with no item node", () => {
  it("records the same surface when its source starts declaring items", () => {
    const before = surfaceOf(onDocuments("one"), ontology("one", { chat: undefined }));
    const after = surfaceOf(onDocuments("two"), ontology("two", { chat: ITEMS }));

    expect(before.valid && after.valid).toBe(true);
    expect(after.digest, "an additive items declaration read as a moved surface").toBe(
      before.digest,
    );
  });

  it("records the same surface however the declaration then changes", () => {
    const declared = surfaceOf(onDocuments("one"), ontology("one", { chat: ITEMS }));
    const changed = surfaceOf(
      onDocuments("two"),
      ontology("two", { chat: { ...ITEMS, threaded: false, flags: [] } }),
    );
    expect(changed.digest).toBe(declared.digest);
  });

  it("is not shown the declaration at all", () => {
    const reading = watchSurfaceReading(onDocuments("one"), ontology("one", { chat: ITEMS }));
    const shown = reading.source("chat");
    expect(shown?.profile.items).toBeUndefined();
    expect(shown?.profile, "the key was left behind as undefined").not.toHaveProperty("items");
    // Everything else about the source is what the ontology says.
    expect(shown?.profile.documentTypes).toEqual(["chat-day"]);
  });

  it("still records a move in what it does read", () => {
    const before = surfaceOf(onDocuments("one"), ontology("one", { chat: ITEMS }));
    const moved = Ontology.parse({
      fingerprint: "two",
      sources: [
        {
          ...source("chat", ITEMS),
          profile: { ...source("chat", ITEMS).profile, documentTypes: ["chat-day", "chat-week"] },
        },
      ],
      analyticsTables: [],
      people: [],
    });
    expect(surfaceOf(onDocuments("two"), moved).digest).not.toBe(before.digest);
  });
});

describe("a watch with an item node", () => {
  it("is shown the declaration of the source it names", () => {
    const reading = watchSurfaceReading(onItems("one"), ontology("one", { chat: ITEMS }));
    expect(reading.source("chat")?.profile.items).toEqual(ITEMS);
  });

  it.each([
    ["stops being threaded", { ...ITEMS, threaded: false }],
    ["stops being authored", { ...ITEMS, authored: false }],
    ["loses a flag", { ...ITEMS, flags: ["fromSelf"] }],
    ["gains a flag", { ...ITEMS, flags: [...ITEMS.flags, "repliesToSelf"] }],
    ["is called something else", { ...ITEMS, noun: "post" }],
  ])("records a different surface when the declaration %s", (_label, changed) => {
    const before = surfaceOf(onItems("one"), ontology("one", { chat: ITEMS }));
    const after = surfaceOf(onItems("two"), ontology("two", { chat: changed }));
    expect(before.valid).toBe(true);
    expect(after.digest, "a changed items declaration read as the same surface").not.toBe(
      before.digest,
    );
  });

  it("stops validating when the declaration no longer supports what it asks", () => {
    const replies = onItems("one", { replyTo: "any" });
    expect(surfaceOf(replies, ontology("one", { chat: ITEMS })).valid).toBe(true);
    expect(
      surfaceOf(
        onItems("two", { replyTo: "any" }),
        ontology("two", { chat: { ...ITEMS, threaded: false } }),
      ).valid,
    ).toBe(false);
  });

  it("is shown items only on the sources its item nodes name", () => {
    const dsl = {
      watch: {
        name: "mixed",
        firing_policy: "stays_active",
        ontology_fingerprint: "one",
        nodes: [
          { id: "msg", type: "source.document_item", filter: { source: "chat" } },
          {
            id: "day",
            type: "source.document_event",
            filter: { source: "notes", event: ["created"], documentType: "chat-day" },
          },
          { id: "either", type: "stateless.or", inputs: { a: "msg", b: "day" } },
        ],
        sink: { input: "either" },
      },
    };
    const reading = watchSurfaceReading(dsl, ontology("one", { chat: ITEMS, notes: ITEMS }));
    expect(reading.source("chat")?.profile.items).toEqual(ITEMS);
    expect(reading.source("notes")?.profile).not.toHaveProperty("items");
  });
});

describe("the view", () => {
  it("is stamped against the ontology it reads, not a world of its own", () => {
    const against = ontology("the-live-one", { chat: ITEMS });
    expect(watchSurfaceReading(onDocuments("x"), against).fingerprint).toBe("the-live-one");
  });

  it("answers everything but a source's items as the ontology does", () => {
    const against = ontology("one", { chat: ITEMS, notes: undefined });
    const reading = watchSurfaceReading(onDocuments("one"), against);
    expect(reading.sourceIds()).toEqual(against.sourceIds());
    expect(reading.source("notes")).toEqual(against.source("notes"));
    expect(reading.source("nowhere")).toBeUndefined();
    expect(reading.person(MAYA)).toEqual(against.person(MAYA));
    expect(reading.metadataField("chat", "extra.channel")).toEqual(
      against.metadataField("chat", "extra.channel"),
    );
  });
});
