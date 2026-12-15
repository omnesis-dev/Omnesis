// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The item events in the poc journal, held to what the ontology declares.
 *
 * A journal may not carry a fact its source never promised: a watch written
 * against the ontology would then meet events the validator said could not
 * exist, and a golden recorded over them would describe no real install.
 */

import { describe, expect, it } from "vitest";

import { isKind, type JournalEvent } from "../journal/event.js";
import { readJournal } from "../journal/read.js";
import { journalPath, loadOntology } from "./paths.js";

const ontology = loadOntology();
const journal = readJournal(journalPath());
const items = journal.filter((e): e is Extract<JournalEvent, { kind: "doc.item" }> =>
  isKind(e, "doc.item"),
);

describe("the poc journal's item events", () => {
  it("has some, on a source that declares items", () => {
    expect(items.length).toBeGreaterThan(5);
    for (const event of items) {
      const source = ontology.source(event.payload.sourceId);
      expect(source?.profile.items, event.payload.sourceId).toBeDefined();
    }
  });

  it("leaves every earlier event where it was", () => {
    // Fixtures name events by position, so items are observed after the rest.
    const first = Math.min(...items.map((e) => e.seq));
    expect(journal.slice(first - 1).every((e) => e.kind === "doc.item")).toBe(true);
  });

  it("carries only flags, authors and parents the source says it knows", () => {
    for (const event of items) {
      const declared = ontology.source(event.payload.sourceId)!.profile.items!;
      const { item } = event.payload;
      for (const flag of item.flags) expect(declared.flags, `${item.id} ${flag}`).toContain(flag);
      if (item.author !== null) expect(declared.authored, item.id).toBe(true);
      if (item.parent !== undefined) expect(declared.threaded, item.id).toBe(true);
    }
  });

  it("carries only document facts the source declares", () => {
    for (const event of items) {
      const source = ontology.source(event.payload.sourceId)!;
      expect(source.profile.documentTypes).toContain(event.payload.documentType);
      for (const person of event.payload.people) {
        expect(source.profile.personRoles, person.role).toContain(person.role);
      }
      const extra = (event.payload.metadata.extra ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(extra)) {
        expect(ontology.metadataField(source.sourceId, `extra.${key}`), key).toBeDefined();
      }
    }
  });

  it("names only people in the directory, by their surviving id", () => {
    for (const event of items) {
      const named = [
        ...event.payload.people.map((p) => p.personId),
        event.payload.item.author?.personId ?? null,
      ].filter((id): id is string => id !== null);
      for (const id of named) {
        expect(ontology.person(id), id).toBeDefined();
        expect(ontology.canonicalPersonId(id)).toBe(id);
      }
    }
  });

  it("agrees with itself about who the owner is", () => {
    for (const event of items) {
      const { author, flags } = event.payload.item;
      if (author === null) continue;
      const isOwner = author.personId !== null && ontology.person(author.personId)?.isSelf === true;
      expect(author.isSelf, event.payload.item.id).toBe(isOwner);
      expect(flags.includes("fromSelf"), event.payload.item.id).toBe(isOwner);
    }
  });

  it("dates each event when its item was written", () => {
    for (const event of items) expect(event.occurredAt).toBe(event.payload.item.at);
  });

  it("contains each awkward case an item watch has to survive", () => {
    const of = (test: (e: (typeof items)[number]["payload"]["item"]) => boolean) =>
      items.filter((e) => test(e.payload.item)).length;

    expect(of((i) => i.change === "edited")).toBeGreaterThan(0);
    expect(of((i) => i.change === "removed")).toBeGreaterThan(0);
    expect(of((i) => i.author === null && !i.hasText)).toBeGreaterThan(0);
    expect(of((i) => i.author !== null && i.author.personId === null)).toBeGreaterThan(0);
    expect(of((i) => i.author?.isSelf === true)).toBeGreaterThan(0);
    expect(of((i) => i.parent?.authorIsSelf === true)).toBeGreaterThan(0);
    expect(of((i) => i.flags.includes("mentionsSelf"))).toBeGreaterThan(1);
  });

  it("changes an edited item's fingerprint and leaves a redelivery out", () => {
    const seen = new Map<string, string>();
    for (const event of items) {
      const { id, change, fingerprint } = event.payload.item;
      const key = `${event.payload.sourceId}/${id}`;
      if (change === "added") expect(seen.has(key), `${id} is added twice`).toBe(false);
      if (change === "edited") expect(seen.get(key), id).not.toBe(fingerprint);
      if (change !== "added") expect(seen.has(key), `${id} changes before it exists`).toBe(true);
      seen.set(key, fingerprint);
    }
  });
});
