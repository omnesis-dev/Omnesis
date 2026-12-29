// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MaildirIndex } from "./index-store.js";
import { maildirStateSpec } from "./state.js";

describe("maildirStateSpec", () => {
  test("decodes the one shape every page returns", () => {
    expect(maildirStateSpec.decode({ generation: "g-1", seq: 0 })).toEqual({
      generation: "g-1",
      seq: 0,
    });
    expect(maildirStateSpec.decode({ generation: "g-1", seq: 42 })).toEqual({
      generation: "g-1",
      seq: 42,
    });
  });

  test.each([
    null,
    [],
    { generation: "", seq: 1 },
    { generation: "g", seq: -1 },
    { generation: "g", seq: 1.5 },
    { generation: "x".repeat(65), seq: 1 },
    { seq: 1 },
  ])("rejects %j", (value) => {
    expect(maildirStateSpec.decode(value)).toBeNull();
  });

  test("an unreadable cursor restarts from the tree, which is always there to re-read", () => {
    expect(maildirStateSpec.onUnreadable).toBe("rebootstrap");
  });
});

describe("MaildirIndex", () => {
  test("drops rows newer than the committed page, and leaves another generation's to be emitted again", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-maildir-index-"));
    try {
      const index = new MaildirIndex(join(dir, "index.sqlite"));
      index.alignWithCursor("g1", 0);
      const row = (key: string, seq: number) => ({
        key,
        signature: "s",
        contentFingerprint: "f",
        seq,
        attachments: [],
      });
      index.recordEmissions("g1", [row("a", 1), row("b", 2)], []);
      index.alignWithCursor("g1", 1);
      expect([...index.allEmitted().keys()]).toEqual(["a"]);
      index.alignWithCursor("g2", 5);
      expect([...index.allEmitted().values()]).toEqual([
        { key: "a", seq: 0, signature: "", contentFingerprint: "", attachments: [] },
      ]);
      expect(() => index.recordEmissions("g1", [row("c", 6)], [])).toThrow(/restarted/);
      index.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("undoing an uncommitted re-emission restores the version the gateway committed", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-maildir-index-"));
    try {
      const index = new MaildirIndex(join(dir, "index.sqlite"));
      index.alignWithCursor("g1", 0);
      const row = (signature: string, seq: number) => ({
        key: "a",
        signature,
        contentFingerprint: "f",
        seq,
        attachments: [],
      });
      index.recordEmissions("g1", [row("s1", 1)], []);
      index.alignWithCursor("g1", 1);
      index.recordEmissions("g1", [row("s2", 2)], []);
      // The gateway never committed page 2.
      index.alignWithCursor("g1", 1);
      expect(index.allEmitted().get("a")).toMatchObject({ signature: "s1", seq: 1 });
      index.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps what it learned about files across generations", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-maildir-index-"));
    try {
      const path = join(dir, "index.sqlite");
      const index = new MaildirIndex(path);
      index.applyListing(
        [{ mailboxId: "INBOX", uniq: "1", relPath: "cur/1:2,S", flags: "S", version: "" }],
        [],
      );
      index.recordScans([{ mailboxId: "INBOX", uniq: "1", key: "mid:k", dateMs: 5 }]);
      index.alignWithCursor("g1", 0);
      index.close();
      const reopened = new MaildirIndex(path);
      reopened.alignWithCursor("g2", 0);
      expect(reopened.allFiles()).toEqual([
        {
          mailboxId: "INBOX",
          uniq: "1",
          relPath: "cur/1:2,S",
          flags: "S",
          version: "",
          key: "mid:k",
          dateMs: 5,
        },
      ]);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
