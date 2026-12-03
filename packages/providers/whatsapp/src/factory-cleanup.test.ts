// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { ownedProcessCleanupReceipt } from "@omnesis/core";
import { WhatsAppProvider } from "./provider.js";
import { MessageStore } from "./message-store.js";
import definition from "./index.js";

afterEach(() => vi.restoreAllMocks());

test.each(["initialize", "refused", "credentials", "authenticate"])(
  "closes the real message store when source creation fails at %s",
  async (phase) => {
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-wa-factory-"));
    const failure = new Error("Invented source creation failure");
    vi.spyOn(WhatsAppProvider.prototype, "persistedRefusal").mockResolvedValue(
      phase === "refused" ? "Invented persistent refusal" : null,
    );
    vi.spyOn(WhatsAppProvider.prototype, "isAuthenticated").mockResolvedValue(
      phase !== "credentials",
    );
    const initialize = vi.spyOn(WhatsAppProvider.prototype, "initialize");
    if (phase === "initialize") initialize.mockRejectedValue(failure);
    vi.spyOn(WhatsAppProvider.prototype, "authenticate").mockRejectedValue(failure);
    const close = vi.spyOn(MessageStore.prototype, "close");
    try {
      await expect(
        definition.create!({
          accountId: "+15550100003",
          sourceId: SourceId("whatsapp:fictional-account"),
          providerId: ProviderId("whatsapp:fictional-account"),
          host: fakeSourceHost({ configDir }),
        }),
      ).rejects.toThrow(
        phase === "refused"
          ? "Invented persistent refusal"
          : phase === "credentials"
            ? "invalid credentials"
            : failure.message,
      );
      // This wraps the actual close: constructor/open and SQLite teardown stay
      // real, so Windows can remove the directory immediately after rejection.
      expect(close).toHaveBeenCalledTimes(1);
      const closedStore = close.mock.contexts[0] as MessageStore;
      expect(() => closedStore.totalChats).toThrow(/not open/);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
);

test("transfers store ownership to the returned source until disposal", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "omnesis-wa-factory-owned-"));
  vi.spyOn(WhatsAppProvider.prototype, "persistedRefusal").mockResolvedValue(null);
  vi.spyOn(WhatsAppProvider.prototype, "isAuthenticated").mockResolvedValue(true);
  vi.spyOn(WhatsAppProvider.prototype, "authenticate").mockResolvedValue();
  const close = vi.spyOn(MessageStore.prototype, "close");
  const source = await definition.create!({
    accountId: "+15550100003",
    sourceId: SourceId("whatsapp:fictional-account"),
    providerId: ProviderId("whatsapp:fictional-account"),
    host: fakeSourceHost({ configDir }),
  });
  try {
    expect(close).not.toHaveBeenCalled();
  } finally {
    await source.dispose!();
    expect(close).toHaveBeenCalledTimes(1);
    const closedStore = close.mock.contexts[0] as MessageStore;
    expect(() => closedStore.totalChats).toThrow(/not open/);
    rmSync(configDir, { recursive: true, force: true });
  }
});

test.each([
  { creationPending: undefined, cleanupPending: false, expected: "cleanup" },
  { creationPending: undefined, cleanupPending: true, expected: "cleanup" },
  { creationPending: false, cleanupPending: true, expected: "creation" },
  { creationPending: true, cleanupPending: false, expected: "cleanup" },
])(
  "preserves cleanup receipts: $creationPending/$cleanupPending -> $expected",
  async ({ creationPending, cleanupPending, expected }) => {
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-wa-factory-failures-"));
    const failure = new Error("Invented authentication failure");
    if (creationPending !== undefined)
      Object.assign(failure, {
        cleanupFailure: "Invented creation cleanup receipt",
        cleanupPending: creationPending,
      });
    const cleanupFailure = Object.assign(new Error("Invented cleanup failure"), {
      cleanupFailure: undefined,
      cleanupPending,
    });
    vi.spyOn(WhatsAppProvider.prototype, "persistedRefusal").mockResolvedValue(null);
    vi.spyOn(WhatsAppProvider.prototype, "isAuthenticated").mockResolvedValue(true);
    vi.spyOn(WhatsAppProvider.prototype, "authenticate").mockRejectedValue(failure);
    const disconnect = WhatsAppProvider.prototype.disconnect;
    vi.spyOn(WhatsAppProvider.prototype, "disconnect").mockImplementation(async function (
      this: WhatsAppProvider,
    ) {
      await disconnect.call(this);
      throw cleanupFailure;
    });
    try {
      const error = await definition.create!({
        accountId: "+15550100003",
        sourceId: SourceId("whatsapp:fictional-account"),
        providerId: ProviderId("whatsapp:fictional-account"),
        host: fakeSourceHost({ configDir }),
      }).catch((error: unknown) => error);
      expect(error).toMatchObject({
        name: "AggregateError",
        cause: failure,
        errors: [failure, cleanupFailure],
      });
      expect(ownedProcessCleanupReceipt(error)).toEqual(
        expected === "creation"
          ? { failure: "Invented creation cleanup receipt", pending: false }
          : { failure: undefined, pending: cleanupPending },
      );
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
);
