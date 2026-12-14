// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import { Ontology } from "../ontology/snapshot.js";
import { watchReadsItems } from "../runtime/engine.js";
import { watchNames } from "../backtest/golden.js";
import { loadWatch } from "../runtime/run.js";
import { loadOntology } from "../universe/paths.js";
import { documentNodesThatShouldReadItems, watchShouldReadItems } from "./item-shape.js";
import { watchDslSchema, type WatchDefinition } from "./schema.js";

function source(sourceId: string, items: boolean) {
  return {
    sourceId,
    providerId: "example",
    semanticallyIndexed: true,
    profile: {
      documentTypes: [],
      personRoles: ["participant"],
      metadataFields: [],
      ...(items
        ? { items: { noun: "message", authored: true, threaded: false, flags: ["fromSelf"] } }
        : {}),
    },
  };
}

const ontology = Ontology.parse({
  fingerprint: "shape",
  sources: [source("chat", true), source("notes", true), source("mail", false)],
  analyticsTables: [],
  people: [],
});

const RECALL = { lexical: { terms: ["invoice"], match: "token", exact: true } };

function watchOf(...nodes: Record<string, unknown>[]): WatchDefinition {
  return watchDslSchema.parse({
    watch: {
      name: "shape",
      ontology_fingerprint: "shape",
      firing_policy: "stays_active",
      nodes: nodes.map((node, i) => ({ id: `n${i}`, ...node })),
      sink: { input: "n0" },
    },
  }).watch;
}

function documentNode(sourceId: string | string[], extra: Record<string, unknown> = {}) {
  return {
    type: "source.document_event",
    filter: { source: sourceId, event: ["created", "updated"] },
    ...extra,
  };
}

describe("document nodes that ask an item's question", () => {
  it("names a node that reads text on a source whose documents are made of items", () => {
    const watch = watchOf(documentNode("chat", { recall: RECALL }));
    expect(documentNodesThatShouldReadItems(watch, ontology)).toEqual(["n0"]);
    expect(watchShouldReadItems(watch, ontology)).toBe(true);
  });

  it("names a judged node as well as an exact one", () => {
    const watch = watchOf(
      documentNode("chat", {
        recall: { semantic: { query: "an invoice", threshold: 0.35 } },
        judge: { proposition: "This is about an invoice", output_schema: {} },
      }),
    );
    expect(documentNodesThatShouldReadItems(watch, ontology)).toEqual(["n0"]);
  });

  it("leaves a source without items alone", () => {
    expect(watchShouldReadItems(watchOf(documentNode("mail", { recall: RECALL })), ontology)).toBe(
      false,
    );
  });

  it("leaves a source the ontology does not know alone", () => {
    expect(
      watchShouldReadItems(watchOf(documentNode("disconnected", { recall: RECALL })), ontology),
    ).toBe(false);
  });

  it("leaves a structural node alone: a filter on the document is answered by the document", () => {
    expect(watchShouldReadItems(watchOf(documentNode("chat")), ontology)).toBe(false);
  });

  it("leaves a node that only hears deletions alone, since a deletion carries no text", () => {
    const watch = watchOf({
      type: "source.document_event",
      filter: { source: "chat", event: ["deleted"] },
      recall: { lexical: { terms: ["invoice"], match: "token" } },
      judge: { proposition: "A chat about an invoice was removed", output_schema: {} },
    });
    expect(watchShouldReadItems(watch, ontology)).toBe(false);
  });

  it("names a node when any one of its sources has items", () => {
    const watch = watchOf(documentNode(["mail", "notes"], { recall: RECALL }));
    expect(documentNodesThatShouldReadItems(watch, ontology)).toEqual(["n0"]);
  });

  it("names every such node and no other, in the watch's order", () => {
    const watch = watchOf(
      documentNode("chat", { recall: RECALL }),
      documentNode("mail", { recall: RECALL }),
      { type: "source.document_item", filter: { source: "chat" }, recall: RECALL },
      documentNode("notes", { recall: RECALL }),
    );
    expect(documentNodesThatShouldReadItems(watch, ontology)).toEqual(["n0", "n3"]);
  });

  it("has nothing to say about a watch already written on items", () => {
    const watch = watchOf({
      type: "source.document_item",
      filter: { source: "chat" },
      recall: RECALL,
    });
    expect(watchShouldReadItems(watch, ontology)).toBe(false);
    expect(watchReadsItems(watch)).toBe(true);
  });

  it("finds no such node in the example corpus's item watches, and reads them as item watches", () => {
    const poc = loadOntology();
    const onItems = watchNames().filter((name) => watchReadsItems(loadWatch(name)));
    expect(onItems).toEqual(["maya-messages-me", "mentioned-in-a-group"]);
    for (const name of onItems)
      expect(watchShouldReadItems(loadWatch(name), poc), name).toBe(false);
  });
});
