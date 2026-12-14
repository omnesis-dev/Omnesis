// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AskAttachmentNotFoundError,
  AskAttachmentOwnershipError,
  AskAttachmentStore,
} from "./attachment-store.js";

const dirs: string[] = [];

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-ask-att-"));
  dirs.push(dir);
  return join(dir, "ask-attachments.db");
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("AskAttachmentStore", () => {
  it("stages, claims for a conversation, serves bytes, and deletes on conversation delete", () => {
    const store = AskAttachmentStore.open(tempDbPath(), null);
    try {
      const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
      const staged = store.stage({
        filename: "../nested/photo.png",
        mimeType: "image/png",
        modality: "image",
        bytes: payload,
      });

      expect(staged.conversationId).toBeNull();
      expect(staged.filename).toBe("photo.png");
      expect(staged.byteLength).toBe(payload.byteLength);
      expect(store.getForConversation("conv-1", staged.id)).toBeNull();

      const claimed = store.claimForConversation([staged.id], "conv-1");
      expect(claimed).toHaveLength(1);
      expect(claimed[0]!.conversationId).toBe("conv-1");

      // Claiming again for the same conversation is idempotent (retries).
      expect(store.claimForConversation([staged.id], "conv-1")).toHaveLength(1);

      // Claiming for another conversation is rejected.
      expect(() => store.claimForConversation([staged.id], "conv-2")).toThrow(
        AskAttachmentOwnershipError,
      );

      // Serving enforces conversation ownership.
      expect(store.getForConversation("conv-2", staged.id)).toBeNull();
      const loaded = store.getForConversation("conv-1", staged.id);
      expect(loaded).not.toBeNull();
      expect(loaded!.bytes.equals(Buffer.from(payload))).toBe(true);

      // Deletion removes all rows for the conversation.
      expect(store.deleteForConversation("conv-1")).toBe(1);
      expect(store.getMeta(staged.id)).toBeNull();
    } finally {
      store.close();
    }
  });

  it("rejects missing attachment ids and prunes stale staged uploads", () => {
    const store = AskAttachmentStore.open(tempDbPath(), null);
    try {
      expect(() => store.claimForConversation(["missing-id"], "conv-1")).toThrow(
        AskAttachmentNotFoundError,
      );

      const old = store.stage({
        filename: "old.pdf",
        mimeType: "application/pdf",
        modality: "pdf",
        bytes: new TextEncoder().encode("%PDF-1.7\n"),
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const fresh = store.stage({
        filename: "fresh.pdf",
        mimeType: "application/pdf",
        modality: "pdf",
        bytes: new TextEncoder().encode("%PDF-1.7\n"),
        createdAt: "2026-01-01T01:55:00.000Z",
      });
      const claimed = store.stage({
        filename: "claimed.pdf",
        mimeType: "application/pdf",
        modality: "pdf",
        bytes: new TextEncoder().encode("%PDF-1.7\n"),
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      store.claimForConversation([claimed.id], "conv-1");

      const pruned = store.pruneStaleStaged(60 * 60 * 1000, Date.parse("2026-01-01T02:00:00.000Z"));
      expect(pruned).toBe(1);
      expect(store.getMeta(old.id)).toBeNull();
      expect(store.getMeta(fresh.id)).not.toBeNull();
      expect(store.getMeta(claimed.id)).not.toBeNull();
    } finally {
      store.close();
    }
  });
});
