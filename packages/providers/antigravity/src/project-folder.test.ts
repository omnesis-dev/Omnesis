// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The project folder an Antigravity conversation is filed under: the first
 * workspace its summary records. Every conversation and path is invented.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { collectFilterList, directoryFilterId } from "@omnesis/source-sdk";
import { ProviderId, SourceId } from "@omnesis/types";
import source from "./index.js";

const SOURCE_ID = SourceId("antigravity:local");
const PROVIDER_ID = ProviderId("antigravity:local");
const FIELD = "extra.projectFolder";
const CONVERSATION = "conv-garden-1";
const AT = new Date(2026, 2, 4, 10, 0).toISOString();

/**
 * The folder id of a POSIX fixture path once it has gone through a `file:`
 * URL on this platform: unchanged on POSIX, and on Windows the same path on
 * the current drive, which a folder id spells in lower case.
 */
const folderId = (posixPath: string): string | null =>
  directoryFilterId(fileURLToPath(pathToFileURL(posixPath)));

describe("Antigravity project folder", () => {
  let home: string | undefined;

  afterEach(() => {
    if (home) rmSync(home, { recursive: true, force: true });
    home = undefined;
  });

  /** Syncs one conversation whose summary records `workspaceUris`, or has no summary at all. */
  async function syncConversation(workspaceUris: string[] | null) {
    home = mkdtempSync(join(tmpdir(), "antigravity-folder-"));
    const logs = join(home, "brain", CONVERSATION, ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    const rows = [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: AT,
        content: "Invented prompt about the watering log",
      },
      {
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: AT,
        model: "gemini-4-neon-high",
        content: "Invented answer about the watering log.",
      },
    ];
    writeFileSync(
      join(logs, "transcript_full.jsonl"),
      `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    );
    if (workspaceUris !== null) {
      const db = new DatabaseSync(join(home, "conversation_summaries.db"));
      try {
        db.exec(`CREATE TABLE conversation_summaries (
          conversation_id text PRIMARY KEY,
          title text NOT NULL DEFAULT "",
          workspace_uris text NOT NULL DEFAULT "[]",
          parent_conversation_id text NOT NULL DEFAULT "",
          nesting_depth integer NOT NULL DEFAULT 0
        )`);
        db.prepare(
          "INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?, ?)",
        ).run(CONVERSATION, JSON.stringify(workspaceUris));
      } finally {
        db.close();
      }
    }
    const instance = await source.create!({
      accountId: "local",
      sourceId: SOURCE_ID,
      providerId: PROVIDER_ID,
      config: { antigravityHome: home },
    });
    const result = await instance.sync(null);
    const listed = await collectFilterList(instance.filterLists![FIELD]!, {
      signal: new AbortController().signal,
    });
    expect(result.documents).toHaveLength(1);
    const extra = result.documents[0]!.metadata.extra as Record<string, unknown>;
    return {
      folder: "projectFolder" in extra ? extra.projectFolder : "absent",
      ids: listed.map((item) => item.id),
    };
  }

  test("declares the field from version 2 and says what a resync costs", () => {
    expect(source.contract?.outputRevision).toBe(2);
    expect(source.multiDevice?.mode).toBe("partitioned");
    const field = source.documentEventProfile?.metadataFields?.find((f) => f.path === FIELD);
    expect(field).toMatchObject({
      type: "string",
      filter: { capability: "tree", minVersion: 2, scope: "device", picker: "tree" },
    });
    expect(source.resyncCost).toMatch(/Antigravity session files are read again/);
  });

  test("a conversation is filed under the first workspace its summary records", async () => {
    const conversation = await syncConversation([
      pathToFileURL("/srv/personal/garden-notes").href,
      pathToFileURL("/srv/personal/recipes").href,
    ]);
    expect(conversation.folder).toBe(folderId("/srv/personal/garden-notes"));
    expect(conversation.ids).toEqual(
      ["/srv", "/srv/personal", "/srv/personal/garden-notes"].map(folderId),
    );
    expect(conversation.folder).toMatch(
      process.platform === "win32"
        ? /^[a-z]:\/srv\/personal\/garden-notes$/
        : /^\/srv\/personal\/garden-notes$/,
    );
  });

  test.each([
    ["a summary that records no workspace", []],
    ["no summary", null],
  ])("a conversation with %s gives no folder at all", async (_name, workspaceUris) => {
    const conversation = await syncConversation(workspaceUris);
    expect(conversation.folder).toBe("absent");
    expect(conversation.ids).toEqual([]);
  });
});
