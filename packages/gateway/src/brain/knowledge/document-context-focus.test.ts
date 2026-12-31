// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { routingReferences, routingTerms } from "./cue-index.js";
import { focusClaimGroups, linkedClaimGroup } from "./document-context-focus.js";
import { createKnowledgeTables, saveKnowledgeNode } from "./storage.js";

it("keeps literal search spellings aligned with routed codes across width and normalization changes", () => {
  const title = "Oﬃce # 001238 · Qr-0731 QR0731 Qr-0731-B Qr/0731/03 ＬＫ－４０８";
  const spellings = routingReferences(title);
  expect([...spellings]).toEqual([
    ["#001238", "# 001238"],
    ["qr0731", "Qr-0731"],
    ["qr0731b", "Qr-0731-B"],
    ["qr0731_03", "Qr/0731/03"],
    ["lk408", "ＬＫ－４０８"],
  ]);
  for (const key of spellings.keys()) expect(routingTerms(title)).toContain(key);
  expect(
    routingReferences(Array.from({ length: 18 }, (_, i) => "VX-" + (200 + i)).join(" ")).size,
  ).toBe(16);
  expect(routingReferences(" ".repeat(4096) + "ZZ099").size).toBe(0);
});

function withDispatchPage(entries: string[], check: (db: Database.Database) => void) {
  const db = new Database(":memory:");
  try {
    db.exec(
      "CREATE TABLE documents(id TEXT PRIMARY KEY, source_id TEXT, content_hash TEXT, content TEXT, title TEXT)",
    );
    createKnowledgeTables(db);
    saveKnowledgeNode(
      db,
      {
        id: "dispatch",
        title: "Dispatch",
        kind: "wiki",
        expectedRevision: 0,
        inputVersions: {},
        markdown: entries
          .map((entry, index) => `<claim id="c${index}" refs="">${entry}</claim>`)
          .join("\n"),
        claims: entries.map((_, index) => ({
          id: "c" + index,
          modality: "question",
          epistemicStatus: "unsupported",
        })),
      },
      10,
    );
    check(db);
  } finally {
    db.close();
  }
}

it("follows only complete linked groups and caps cycles and nesting at the normal focus budget", () => {
  withDispatchPage(
    Array.from({ length: 9 }, (_, i) => "Window " + i),
    (db) => {
      const setParent = db.prepare(
        "UPDATE knowledge_claims SET parent_id=? WHERE node_id='dispatch' AND id=?",
      );
      for (let i = 1; i <= 8; i++) setParent.run("c" + (i - 1), "c" + i);
      const follow = (id: string) => linkedClaimGroup(db, "dispatch", id);
      expect(follow("c7")).toMatchObject({
        ids: ["c7", "c6", "c5", "c4", "c3", "c2", "c1", "c0"],
        truncated: true,
      });
      expect(follow("c8")).toBeUndefined();
      setParent.run("c7", "c4");
      expect(follow("c7")).toBeUndefined();
      setParent.run("unknown", "c4");
      expect(follow("c7")).toBeUndefined();
    },
  );
});

it("ranks a shorthand reference above similar phrases while keeping numbered variants distinct", () => {
  withDispatchPage(
    [
      "Winter shipment for QR-0731-A is held.",
      "Winter shipment awaits collection.",
      "Paid against Qr/0731.",
      "Winter shipment for QR-731 was refunded.",
      "Winter shipment for QR-0731-04 rejected.",
      "Winter shipment for PL-0731 confirmed.",
    ],
    (db) => {
      expect(focusClaimGroups(db, "dispatch", "Winter shipment QR0731", 11, 32).ids).toEqual([
        "c2",
        "c1",
      ]);
      expect(focusClaimGroups(db, "dispatch", "QR-0731-04", 11, 32).ids).toEqual(["c4"]);
      expect(focusClaimGroups(db, "dispatch", "QR-07310", 11, 32).ids).toEqual([]);
      const longQuestion = "Compare " + "the ".repeat(156) + "QR-0731";
      expect(focusClaimGroups(db, "dispatch", longQuestion, 11, 32).ids).toEqual(["c2"]);
    },
  );
});

it("keeps both references in a comparison when one dominates the page", () => {
  withDispatchPage(
    [
      ...Array.from({ length: 18 }, (_, i) => `Winter shipment QR-0731, inspection ${i}.`),
      "PL-0731 cleared.",
      "PL-0731-B also cleared.",
    ],
    (db) => {
      const focus = focusClaimGroups(
        db,
        "dispatch",
        "Compare winter shipments QR0731 and PL/0731",
        11,
        32,
      );
      expect(focus.ids).toHaveLength(8);
      expect(focus.ids.slice(0, 2)).toEqual(["c0", "c18"]);
      expect(focus.ids).not.toContain("c19");
      expect(focus.omittedMatch).toBe(true);
    },
  );
});

it("lets a date use the normal row budget and reserves space for active disputes", () => {
  withDispatchPage(
    Array.from({ length: 40 }, (_, i) => `Check shipment ${i}.`),
    (db) => {
      db.exec(`UPDATE knowledge_claims SET valid_from=10,valid_until=20;
             UPDATE knowledge_claims SET epistemic_status='disputed' WHERE id='c39'`);
      const at = (instant: number) => focusClaimGroups(db, "dispatch", undefined, instant, 32);
      expect(at(9).ids).toEqual([]);
      const selected = at(10);
      expect(selected.ids).toHaveLength(32);
      expect(selected.ids).toContain("c39");
      expect(selected.omittedMatch).toBe(true);
      expect(at(20).ids).toEqual([]);
    },
  );
});

it("prefers active witnesses for both codes to expired comparisons and out-of-period parents", () => {
  withDispatchPage(
    [
      ...Array.from({ length: 10 }, () => "Winter shipment QR-0731 and PL-0731 combined."),
      "QR-0731 cleared.",
      "PL-0731 held.",
      "Winter shipment QR-0731 and PL-0731 combined.",
      "Seasonal terms.",
      "Experimental period.",
    ],
    (db) => {
      db.exec(`UPDATE knowledge_claims SET valid_until=10;
        UPDATE knowledge_claims SET valid_from=10,valid_until=20 WHERE id IN ('c10','c11','c12');
        UPDATE knowledge_claims SET parent_id='c13' WHERE id='c12';
        UPDATE knowledge_claims SET parent_id='c14',valid_until=NULL WHERE id='c13'`);
      const query = "Compare winter shipment QR0731 and PL/0731";
      const ranked = (at: number) => focusClaimGroups(db, "dispatch", query, at, 32, true);
      expect(ranked(9).ids).not.toContain("c10");
      expect(ranked(10).ids.slice(0, 2)).toEqual(["c10", "c11"]);
      expect(ranked(10).missingReference).toBe(false);
      expect(focusClaimGroups(db, "dispatch", undefined, 10, 32).ids).toEqual(["c10", "c11"]);
      expect(ranked(20).ids).not.toContain("c11");
      // A non-historical search can still find the combined comparison.
      expect(focusClaimGroups(db, "dispatch", query, 10, 32).ids[0]).toBe("c12");
    },
  );
});

it("skips historical groups that cannot fit their entire excerpt and continues looking", () => {
  withDispatchPage(
    [...Array.from({ length: 9 }, (_, i) => `${i}. ${"x".repeat(450)}`), "Final note."],
    (db) => {
      db.exec("UPDATE knowledge_claims SET valid_from=10");
      const selected = focusClaimGroups(db, "dispatch", undefined, 10, 32);
      expect(selected.ids).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c9"]);
      expect(selected.truncated).toBe(true);
    },
  );
});
