// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AskAttachmentBudgetError,
  AskAttachmentNotFoundError,
  AskAttachmentOwnershipError,
  AskAttachmentPendingDeletes,
  AskAttachmentStore,
  AskAttachmentUnsupportedModalityError,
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

  it("validates modality and total byte budget atomically before binding, and supports releasing reservations", () => {
    const store = AskAttachmentStore.open(tempDbPath(), null);
    try {
      const img = store.stage({
        filename: "pic.png",
        mimeType: "image/png",
        modality: "image",
        bytes: new Uint8Array(64),
      });
      const pdf = store.stage({
        filename: "doc.pdf",
        mimeType: "application/pdf",
        modality: "pdf",
        bytes: new Uint8Array(64),
      });

      // Modality failure must not bind the earlier valid image.
      expect(() =>
        store.reserveForConversation([img.id, pdf.id], "conv-1", {
          allowedModalities: ["image"],
        }),
      ).toThrow(AskAttachmentUnsupportedModalityError);
      expect(store.getMeta(img.id)?.conversationId).toBeNull();

      // Total budget failure must not bind any attachment.
      expect(() =>
        store.reserveForConversation([img.id], "conv-1", {
          allowedModalities: ["image"],
          maxTotalBytes: 32,
        }),
      ).toThrow(AskAttachmentBudgetError);
      expect(store.getMeta(img.id)?.conversationId).toBeNull();

      // Valid reservation binds and returns newlyBoundIds; release unbinds it.
      const res = store.reserveForConversation([img.id], "conv-1", {
        allowedModalities: ["image"],
        maxTotalBytes: 128,
      });
      expect(res.newlyBoundIds).toEqual([img.id]);
      expect(store.getMeta(img.id)?.conversationId).toBe("conv-1");

      expect(store.releaseReservation(res.newlyBoundIds, "conv-1")).toBe(1);
      expect(store.getMeta(img.id)?.conversationId).toBeNull();
    } finally {
      store.close();
    }
  });

  it("persists pending deletes when store is unavailable and drains them on encrypted recovery", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-ask-att-rec-"));
    dirs.push(dir);
    const dbPath = join(dir, "ask-attachments.db");
    const journalPath = join(dir, "ask-attachments-pending-deletes.json");
    const key = randomBytes(32);

    const store = AskAttachmentStore.open(dbPath, key);
    const staged = store.stage({
      filename: "secret.png",
      mimeType: "image/png",
      modality: "image",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });
    store.claimForConversation([staged.id], "conv-gone");
    store.close();

    // Simulate conversation deletion while the store could not be opened.
    const pendingDeletes = new AskAttachmentPendingDeletes(journalPath);
    pendingDeletes.record("conv-gone");
    expect(pendingDeletes.list()).toEqual(["conv-gone"]);

    // On recovery, opening the encrypted store and draining purges the bound rows.
    const recovered = AskAttachmentStore.open(dbPath, key);
    try {
      const purged = pendingDeletes.drain(recovered);
      expect(purged).toBe(1);
      expect(pendingDeletes.list()).toEqual([]);
      expect(recovered.getMeta(staged.id)).toBeNull();
    } finally {
      recovered.close();
    }
  });
});
