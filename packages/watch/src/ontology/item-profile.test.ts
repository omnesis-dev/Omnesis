// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOCUMENT_ITEM_FLAGS } from "@omnesis/types";
import { describe, expect, expectTypeOf, it } from "vitest";

import { loadOntology } from "../universe/paths.js";
import { Ontology, type DocumentItemProfileSnapshot } from "./snapshot.js";
import type { DocumentEventProfile, DocumentItemProfile } from "@omnesis/source-sdk";

function ontologyWith(items: unknown): Ontology {
  return Ontology.parse({
    fingerprint: "items-profile",
    sources: [
      {
        sourceId: "chat",
        providerId: "example",
        semanticallyIndexed: true,
        profile: { documentTypes: ["chat"], personRoles: ["participant"], items },
      },
    ],
    analyticsTables: [],
    people: [],
  });
}

function itemsOf(items: unknown): DocumentItemProfileSnapshot | undefined {
  return ontologyWith(items).source("chat")?.profile.items;
}

describe("a source's items declaration in the ontology snapshot", () => {
  it("is read as the source declared it", () => {
    const declared = {
      noun: "message",
      authored: true,
      threaded: false,
      flags: [...DOCUMENT_ITEM_FLAGS],
    };
    expect(itemsOf(declared)).toEqual(declared);
  });

  it("is absent for a source that declares none", () => {
    expect(itemsOf(undefined)).toBeUndefined();
    expect(loadOntology().source("gmail")?.profile.items).toBeUndefined();
  });

  it("has the shape the source contract declares", () => {
    expectTypeOf<DocumentItemProfileSnapshot>().toExtend<DocumentItemProfile>();
    expectTypeOf<DocumentItemProfileSnapshot | undefined>().toExtend<
      DocumentEventProfile["items"]
    >();
  });

  it("drops a flag this build has no name for and keeps the rest of the declaration", () => {
    // A source built against a newer contract. Its other flags, and the source
    // itself, are still good.
    expect(
      itemsOf({ noun: "message", authored: true, threaded: true, flags: ["fromSelf", "pinned"] }),
    ).toEqual({ noun: "message", authored: true, threaded: true, flags: ["fromSelf"] });
  });

  it("keeps a declaration carrying a key it does not model", () => {
    const read = itemsOf({
      noun: "turn",
      authored: true,
      threaded: false,
      flags: [],
      reactions: true,
    });
    expect(read).toMatchObject({ noun: "turn", authored: true, threaded: false, flags: [] });
  });

  it.each([
    ["not an object", "messages"],
    ["no noun", { authored: true, threaded: true, flags: [] }],
    ["an empty noun", { noun: "", authored: true, threaded: true, flags: [] }],
    [
      "an authorship that is not a yes or no",
      { noun: "m", authored: "yes", threaded: true, flags: [] },
    ],
    ["no statement about threads", { noun: "m", authored: true, flags: [] }],
    ["flags that are not a list", { noun: "m", authored: true, threaded: true, flags: "fromSelf" }],
  ])("reads an unreadable declaration (%s) as none, and keeps the source", (_what, items) => {
    const ontology = ontologyWith(items);
    expect(ontology.source("chat")).toBeDefined();
    expect(ontology.source("chat")?.profile.items).toBeUndefined();
    expect(ontology.source("chat")?.profile.documentTypes).toEqual(["chat"]);
  });

  it("is declared, differently, by the example universe's two chat sources", () => {
    const poc = loadOntology();
    expect(poc.source("whatsapp-messages")?.profile.items).toEqual({
      noun: "message",
      authored: true,
      threaded: true,
      flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "edited", "system"],
    });
    expect(poc.source("apple-imessage")?.profile.items).toEqual({
      noun: "message",
      authored: false,
      threaded: false,
      flags: ["fromSelf"],
    });
  });
});
