// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readSecretJsonFile, writeSecretJsonFile } from "@omnesis/core";

function isDraftIdentityMap(value: unknown): value is Record<string, string> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([id, anchor]) => id.length > 0 && typeof anchor === "string" && anchor.length > 0,
    )
  );
}

/** A cursor reset must not change an already indexed draft's external identity. */
export class GmailDraftIdentities {
  private saved: Record<string, string> | undefined;

  constructor(
    private readonly providerId: string,
    private readonly sourceId: string,
    private readonly path?: string,
    private readonly configDir?: string,
  ) {}

  async load(portable?: Record<string, string>): Promise<Record<string, string>> {
    // A rename can have succeeded even when the writer was interrupted before
    // returning. Re-read durable state rather than trusting the prior cache.
    if (this.path || this.saved === undefined) {
      const raw = this.path
        ? await readSecretJsonFile<unknown>(this.path, { configDir: this.configDir })
        : null;
      if (raw === null) this.saved = {};
      else {
        const stored = raw as Record<string, unknown>;
        if (
          !stored ||
          typeof stored !== "object" ||
          stored.version !== 1 ||
          stored.providerId !== this.providerId ||
          stored.sourceId !== this.sourceId ||
          !isDraftIdentityMap(stored.anchors)
        ) {
          throw new Error("Gmail draft identities are unreadable or belong to a different source");
        }
        this.saved = stored.anchors;
      }
    }
    if (portable !== undefined && !isDraftIdentityMap(portable)) {
      throw new Error("Gmail draft cursor identities are unreadable");
    }
    const incoming = portable ?? {};
    for (const [id, anchor] of Object.entries(incoming)) {
      if (this.saved[id] !== undefined && this.saved[id] !== anchor) {
        throw new Error("Gmail draft identity conflicts with retained source state");
      }
    }
    return Object.assign(Object.create(null) as Record<string, string>, this.saved, incoming);
  }

  async commit(anchors: Record<string, string>, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.path) {
      await writeSecretJsonFile(
        this.path,
        { version: 1, providerId: this.providerId, sourceId: this.sourceId, anchors },
        { configDir: this.configDir },
      );
    }
    this.saved = { ...anchors };
    signal?.throwIfAborted();
  }
}
