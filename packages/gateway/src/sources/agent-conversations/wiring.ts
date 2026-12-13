// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Gateway-boot wiring for the pushed agent-conversation sources. Owns the
 * side-effects: seeds each harness source's display identity, reconciles any
 * ledger buckets whose projection is stale after a crash, and exposes the
 * `ingest` runtime the `POST /agent-messages` route drives.
 *
 * Every dependency is injected (writeGate, read handle, DocumentService
 * ingest/delete) so tests swap pieces in isolation. Mirrors the omnesis-notes
 * boot wiring.
 */

import { createHash } from "node:crypto";

import { createLogger, localDayKey, type ConversationAuthor } from "@omnesis/core";

import { SourceId } from "@omnesis/types";
import { getSource, isSourceRemoved } from "../../data/repositories/SourceRepository.js";
import { seedHarnessSourceMeta, sourceIdFor } from "./meta.js";
import { AgentConversationsUpserter, type AgentConversationsUpserterDeps } from "./upsert.js";
import {
  insertAgentMessage,
  listAllBuckets,
  listBucketMessages,
  type AgentMessageRow,
  type Bucket,
} from "./storage.js";
import type { DocumentInput } from "@omnesis/types";
import type Database from "better-sqlite3";
import type { WriteGate } from "../../write-gate.js";

const log = createLogger("gateway:agent-conversations");

export interface AgentConversationsBootDeps {
  writeGate: WriteGate;
  readDb: Database.Database;
  ingest: (docs: DocumentInput[]) => Promise<unknown>;
  deleteByIds: (providerId: string, sourceId: string, externalIds: string[]) => Promise<unknown>;
  /** Boot replay waits for verified capacity without blocking shutdown or live pushes. */
  whenGrowthAllowed?: Promise<void>;
  debounceMs?: number;
  scheduler?: AgentConversationsUpserterDeps["scheduler"];
}

/** One pushed turn, as accepted by the ingest runtime (pre-ledger shape). */
export interface PushMessageInput {
  /** Stable idempotency key; synthesized when the plugin omits one. */
  id?: string;
  harness: string;
  channel: string;
  chatId: string;
  chatName?: string;
  chatType?: string;
  role: "user" | "assistant";
  author?: ConversationAuthor;
  text: string;
  /** ISO-8601 or epoch-ms instant the turn occurred. */
  occurredAt: string | number;
}

export interface AgentConversationsRuntime {
  /**
   * Append or enrich a batch of pushed turns to the ledger and schedule re-projection of
   * every touched bucket. Returns how many turns were inserted or gained explicit attribution (dedup by
   * id) so the caller can report accepted-vs-duplicate.
   */
  ingest(messages: PushMessageInput[]): Promise<{ accepted: number; buckets: number }>;
  flushAll(): Promise<void>;
  dispose(): void;
}

export function bootAgentConversations(
  deps: AgentConversationsBootDeps,
): AgentConversationsRuntime {
  // A plugin-only harness has no collector registration, which is valid.
  const canProject = (harness: string): boolean => {
    const id = SourceId(sourceIdFor(harness));
    return !isSourceRemoved(deps.readDb, id) && getSource(deps.readDb, id)?.enabled !== false;
  };
  const upserter = new AgentConversationsUpserter({
    canProject,
    listBucket: (b) => listBucketMessages(deps.readDb, b),
    ingest: deps.ingest,
    deleteDayDoc: async (providerId, sourceId, externalId) => {
      await deps.deleteByIds(providerId, sourceId, [externalId]);
    },
    debounceMs: deps.debounceMs,
    scheduler: deps.scheduler,
  });

  // Seed a harness's display identity the first time it has data, at most once
  // per process. Fire-and-forget (display metadata never blocks ingest), but the
  // promises are collected so `flushAll` can await them for deterministic tests
  // and clean shutdown.
  const seededHarnesses = new Set<string>();
  const seedPromises: Promise<void>[] = [];
  const seedHarness = (harness: string): void => {
    if (seededHarnesses.has(harness)) return;
    seededHarnesses.add(harness);
    seedPromises.push(
      seedHarnessSourceMeta(deps.writeGate, harness).catch(() =>
        log.warn("Source metadata seed failed"),
      ),
    );
  };

  // Boot reconciliation: re-project every ledger bucket so a crash inside a
  // debounce window converges, and seed the display identity of every harness
  // that already has data. Re-projecting a current bucket is a no-op upsert, so
  // the pass is idempotent. Never rejects.
  //
  // See #83 — this walks the whole ledger, so its cost grows with how long
  // the install has had a harness connected rather than with what changed.
  let disposed = false;
  void Promise.resolve(deps.whenGrowthAllowed)
    .then(() => {
      if (disposed) return;
      // An owner may pause or remove a source while capacity is unavailable.
      const eligible = new Map<string, boolean>();
      for (const bucket of listAllBuckets(deps.readDb)) {
        if (!eligible.has(bucket.harness)) eligible.set(bucket.harness, canProject(bucket.harness));
        if (!eligible.get(bucket.harness)) continue;
        seedHarness(bucket.harness);
        upserter.enqueue(bucket);
      }
    })
    .catch(() => log.warn("Boot reconciliation failed"));

  return {
    ingest: async (messages) => {
      const touched = new Map<string, Bucket>();
      let accepted = 0;
      for (const input of messages) {
        const row = toRow(input);
        const inserted = await deps.writeGate.appendAgentMessage(row);
        if (!inserted) continue;
        accepted++;
        seedHarness(row.harness);
        const bucket: Bucket = {
          harness: row.harness,
          channel: row.channel,
          chatId: row.chatId,
          day: row.day,
        };
        touched.set(`${row.harness}/${row.channel}/${row.chatId}/${row.day}`, bucket);
      }
      for (const bucket of touched.values()) upserter.enqueue(bucket);
      if (accepted > 0) {
        log.info(
          `Ingested ${accepted}/${messages.length} pushed turns across ${touched.size} buckets`,
        );
      }
      return { accepted, buckets: touched.size };
    },
    flushAll: async () => {
      // Drain any already-admitted replay, never wait for disk recovery.
      await Promise.resolve();
      await Promise.all(seedPromises);
      await upserter.flushAll();
    },
    dispose: () => {
      disposed = true;
      upserter.dispose();
    },
  };
}

/** Normalize a pushed input into a ledger row (compute day, synthesize id). */
function toRow(input: PushMessageInput): AgentMessageRow {
  const occurredMs =
    typeof input.occurredAt === "number" ? input.occurredAt : new Date(input.occurredAt).getTime();
  const occurredAt = new Date(occurredMs).toISOString();
  const text = input.text;
  const id = input.id ?? synthesizeId(input, occurredAt, text);
  return {
    id,
    harness: input.harness,
    channel: input.channel,
    chatId: input.chatId,
    chatName: input.chatName ?? null,
    chatType: input.chatType ?? null,
    day: localDayKey(occurredMs),
    role: input.role,
    ...(input.author ? { author: input.author } : {}),
    text,
    occurredAt,
    provenance: "harness-pushed",
  };
}

/** Legacy separator retained for authorless/default-author retry compatibility. */
const FIELD_SEPARATOR = "\u001f";

/**
 * Deterministic idempotency key when the plugin cannot supply a platform
 * message id: a hash over the identity + instant + content, so an at-least-once
 * re-push of the same turn dedups to the same row.
 */
function synthesizeId(input: PushMessageInput, occurredAt: string, text: string): string {
  const fields = [input.harness, input.channel, input.chatId, input.role, occurredAt, text];
  const author = input.author;
  // Preserve legacy fingerprints for explicit defaults: these add no identity.
  // Informative attribution distinguishes otherwise identical simultaneous
  // messages from different participants. A fixed tuple ignores property order.
  const defaultKind = input.role === "assistant" ? "agent" : "unknown";
  let fingerprint = fields.join(FIELD_SEPARATOR);
  if (
    author &&
    (author.kind !== defaultKind || author.id !== undefined || author.name !== undefined)
  ) {
    fingerprint = `author-v1\u0000${JSON.stringify([fields, [author.kind, author.id ?? null, author.name ?? null]])}`;
  }
  const h = createHash("sha256").update(fingerprint).digest("hex").slice(0, 32);
  return `${input.harness}:${input.channel}:${input.chatId}:${h}`;
}
