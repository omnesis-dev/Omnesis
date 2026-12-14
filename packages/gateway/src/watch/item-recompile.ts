// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Recompiling a watch that reads whole documents on a source that has items.
 *
 * A `source.document_event` node with a recall settles once per document. On a
 * source whose documents are a day of a chat, that is a condition about one
 * message judged against the whole day: it is silent after the day's first
 * match and cannot say who wrote what. Once the source declares its items, the
 * same request compiles to a `source.document_item` node and is answered per
 * message — but only a compile can make that change, because it is a change
 * to what the watch's nodes are.
 *
 * So each such watch is recompiled, once, from its own request, through the
 * compile path every other watch is written by. The rules:
 *
 * - **The stored definition runs untouched until the replacement is proven.**
 *   The swap happens only for a document that parses, validates against the
 *   ontology evaluation reads, has an item node, and leaves what a wake may
 *   carry as it was. Every other ending leaves the watch exactly as it stood.
 * - **Once per watch and per set of item declarations.** Every ending is
 *   recorded under that key and a recorded key is never attempted again, so a
 *   compiler that keeps declining cannot be asked forever, and an ontology
 *   move that leaves those declarations alone starts nothing.
 * - **One at a time, in the background.** A compile runs for minutes; a tick
 *   starts at most one and returns, and the compile is tracked with every
 *   other compile so a stopping gateway refuses to start one and drains the
 *   one running.
 * - **Nothing already seen is seen again.** The watch keeps its id, name,
 *   status, start, delivery block, firings, trace and cursor. A node the new
 *   plan has exactly as the old one did keeps everything it held, so a
 *   document it has fired on is still one it has fired on. What every other
 *   node of the old plan held — cells, deadlines, looks, parked nominations —
 *   is cleared with the swap, because a different node cannot read it and a
 *   reused node id would misread it; a document node that is new to the plan
 *   starts out knowing the documents the watch has already fired on. The
 *   cursor does not move, so an item event from before the swap is never
 *   handed to the new plan.
 * - **Only a compiled watch.** A watch written by hand has no request to
 *   compile from; it is recorded as such and left alone.
 */

import { createHash } from "node:crypto";
import { createLogger, type Logger } from "@omnesis/core";
import {
  canonicalJson,
  documentNodesThatShouldReadItems,
  nodeInputs,
  validateWatch,
  watchDslSchema,
  watchReadsItems,
  type Ontology,
  type OntologyReads,
  type WatchDefinition,
} from "@omnesis/watch";
import { wakesAnAgent } from "./anchors.js";
import { withFingerprint } from "./definitions.js";
import { watchSurfaceReading } from "./surface.js";
import { wakeEvidenceKind } from "./wake-evidence.js";
import type { CompileRequest } from "./authoring.js";
import type {
  ItemRecompileOutcome,
  StoredWatch,
  WatchDefinitionStore,
  WatchRevisionReason,
} from "./definitions.js";
import type { InFlightRequests } from "./in-flight-requests.js";
import type { WriteLease } from "./write-lease.js";
import type { EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import type { PeriodicTask, TaskOutcome } from "../scheduler/types.js";

const log: Logger = createLogger("gateway").child("watch-v2:item-recompile");

/** How often the watches are looked over for one to recompile. */
const DEFAULT_PERIOD_MS = 60_000;
/** And when the last look found nothing to do. */
const DEFAULT_IDLE_PERIOD_MS = 10 * 60_000;
/** How long after boot the first look waits, so it does not compete with startup. */
const DEFAULT_START_DELAY_MS = 2 * 60_000;

/**
 * How long nothing is started after a compile ended on the install's side
 * rather than the compiler's: a deadline, a backend fault.
 *
 * Each watch has one attempt, and an outage spends the attempt of whichever
 * watch is tried during it. Waiting keeps one bad hour from costing every
 * watch on the install its recompile.
 */
const DEFAULT_FAULT_COOLDOWN_MS = 60 * 60_000;

/**
 * The tables of the runtime's state that belong to a watch's *plan*: what its
 * nodes hold between events. Every table the runtime keeps per watch is either
 * one of these or the watch's own, which a replaced plan keeps.
 */
export const PLAN_STATE_TABLES = [
  "node_cells",
  "timers",
  "node_looks",
  "pending_nominations",
  "item_looks",
  "pending_item_nominations",
  "pending_index",
] as const;

/**
 * The plan state that is not any one node's: index events waiting for their
 * document, which whichever nodes the plan has will settle.
 */
const PLAN_WIDE_TABLES: readonly (typeof PLAN_STATE_TABLES)[number][] = ["pending_index"];

/**
 * The nodes of `next` that are the nodes `previous` had: the same id, the same
 * definition, and reading from nodes that are themselves the same.
 *
 * The last part matters because a node's state is made of what its inputs
 * sent it. A join whose own definition did not move, fed by a source that
 * did, holds cells the new source never produced.
 */
export function survivingNodeIds(
  previous: WatchDefinition,
  next: WatchDefinition,
): ReadonlySet<string> {
  const before = new Map(previous.nodes.map((node) => [node.id, canonicalJson(node)]));
  const surviving = new Map<string, readonly string[]>();
  for (const node of next.nodes) {
    if (before.get(node.id) === canonicalJson(node)) {
      surviving.set(node.id, Object.keys(nodeInputs(node)));
    }
  }
  for (let settled = false; !settled;) {
    settled = true;
    for (const [id, inputs] of surviving) {
      if (inputs.every((input) => surviving.has(input))) continue;
      surviving.delete(id);
      settled = false;
    }
  }
  return new Set(surviving.keys());
}

/**
 * Bring a watch's plan state across a change of plan.
 *
 * A surviving node ({@link survivingNodeIds}) keeps every row it has. Every
 * other node's rows go. A document node the new plan has and the old one did
 * not then takes a look, marked as fired, for each document any node of the
 * old plan fired on: it stands where one of those nodes stood, whatever the
 * compiler called it this time, and the watch has already spoken about those
 * documents.
 */
export function carryPlanState(
  db: EncryptedSqliteDatabase,
  watchId: string,
  previous: WatchDefinition,
  next: WatchDefinition,
): void {
  const surviving = survivingNodeIds(previous, next);
  const fired = db
    .prepare<[string], { doc_id: string; looked_on: number }>(
      `SELECT doc_id, MAX(looked_on) AS looked_on FROM node_looks
        WHERE watch_id = ? AND matched = 1 GROUP BY doc_id`,
    )
    .all(watchId);
  const kept = JSON.stringify([...surviving]);
  for (const table of PLAN_STATE_TABLES) {
    if (PLAN_WIDE_TABLES.includes(table)) {
      if (surviving.size === 0) {
        db.prepare<[string]>(`DELETE FROM ${table} WHERE watch_id = ?`).run(watchId);
      }
      continue;
    }
    db.prepare<[string, string]>(
      `DELETE FROM ${table}
        WHERE watch_id = ? AND node_id NOT IN (SELECT value FROM json_each(?))`,
    ).run(watchId, kept);
  }
  const inherit = db.prepare<[string, string, string, number]>(
    `INSERT INTO node_looks (watch_id, node_id, doc_id, looked_on, matched)
     VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(watch_id, node_id, doc_id) DO NOTHING`,
  );
  for (const node of next.nodes) {
    if (node.type !== "source.document_event" || surviving.has(node.id)) continue;
    for (const look of fired) inherit.run(watchId, node.id, look.doc_id, look.looked_on);
  }
}

/** What the revision says, for a surface with no copy of its own. */
export const ITEM_REVISION_NOTE =
  "Recompiled from its original request so its condition is asked of each item of a document on its own.";

const ITEM_REVISION_REASON: WatchRevisionReason = "items";

/**
 * What the compiler is told beyond the request.
 *
 * Appended to the request because the request is the only thing a compile is
 * given; the stored `nl_query` stays the owner's own words.
 */
export const ITEM_RECOMPILE_NOTE =
  "(Note from the gateway: this request already runs as a watch that reads whole documents. " +
  "A source it reads declares the items its documents are made of, so where the request is " +
  "about a single message, note, turn or other item, write the condition on a " +
  "source.document_item node so it is asked of each item on its own. Where the request is " +
  "about a document as a whole, keep it on the document.)";

export interface ItemRecompileDeps {
  /** Live Lab admission, read at every tick and again before the swap. */
  readonly enabled?: () => boolean;
  readonly definitions: WatchDefinitionStore;
  /**
   * The connection the definitions are stored on. The runtime's state lives in
   * the same file, so the plan state is cleared on it in the transaction that
   * swaps the definition.
   */
  readonly db: EncryptedSqliteDatabase;
  /** The ontology evaluation reads; a swapped document is stamped against it. */
  readonly ontology: () => Promise<Ontology>;
  /** Absent on an install that cannot compile. */
  readonly compile?: CompileRequest;
  /** The compiles this gateway is running, which a recompile is one of. */
  readonly inFlight: InFlightRequests;
  readonly writes: WriteLease;
  /**
   * Run `work` while no evaluation pass is running.
   *
   * A pass that started on the old plan would otherwise go on writing that
   * plan's state after it was cleared.
   */
  readonly betweenPasses: <T>(work: () => Promise<T>) => Promise<T>;
  readonly now?: () => number;
  readonly faultCooldownMs?: number;
}

/** What one look over the watches did. */
export interface ItemRecompileTick {
  /** The watch a recompile was started for, if one was. */
  readonly started: string | null;
  /** Watches recorded as written by hand in this look. */
  readonly notRecompilable: number;
  /** Whether there was nothing to start and nothing running. */
  readonly idle: boolean;
}

interface Candidate {
  readonly stored: StoredWatch;
  readonly watch: WatchDefinition;
  readonly surfaceKey: string;
  readonly request: string;
}

/** How a finished compile was disposed of. */
type Ending =
  | { readonly outcome: Exclude<ItemRecompileOutcome, "upgraded">; readonly detail: string }
  | { readonly outcome: "upgraded" }
  /** Nothing was decided about the watch; it may be attempted again. */
  | { readonly outcome: "undecided"; readonly why: string };

/**
 * A digest of the item declarations a watch's text nodes would read.
 *
 * The key an attempt is recorded under. It covers the sources those nodes
 * name that declare items, each with its declaration, and nothing else — so
 * it moves when one of those declarations does and holds through every other
 * change to the ontology.
 */
export function itemSurfaceKey(watch: WatchDefinition, ontology: OntologyReads): string {
  const nodes = new Set(documentNodesThatShouldReadItems(watch, ontology));
  const declarations = new Map<string, unknown>();
  for (const node of watch.nodes) {
    if (!nodes.has(node.id) || node.type !== "source.document_event") continue;
    const named =
      typeof node.filter.source === "string" ? [node.filter.source] : node.filter.source;
    for (const sourceId of named) {
      const items = ontology.source(sourceId)?.profile.items;
      if (items !== undefined) declarations.set(sourceId, items);
    }
  }
  const sorted = [...declarations.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(canonicalJson(sorted)).digest("hex").slice(0, 32);
}

/**
 * The request a watch was compiled from, or null for one written by hand.
 *
 * A compiled watch carries its request as `nl_query` and a record of having
 * been compiled: the run that wrote it, or the key of the asker's request. A
 * hand-written document may carry an `nl_query` too, as a description; without
 * either record there is nothing to say a compiler ever read it.
 */
export function recompilableRequest(stored: StoredWatch, watch: WatchDefinition): string | null {
  const request = watch.nl_query?.trim();
  if (!request) return null;
  return stored.compileRunId !== null || stored.requestKey !== null ? request : null;
}

/**
 * The compiled document as the watch it replaces: everything its owner chose
 * is the stored definition's, everything else the compiler's.
 *
 * The name, the request, how long the watch lives and what a firing does were
 * settled when the watch was installed and are not the compiler's to settle
 * again — a recompile that moved an expiry computed from "next week" would
 * extend a watch nobody asked to extend. The fingerprint is the ontology the
 * document is about to be validated against.
 */
export function asTheSameWatch(compiled: unknown, stored: unknown, fingerprint: string): unknown {
  const copy = JSON.parse(JSON.stringify(compiled ?? null)) as {
    watch?: Record<string, unknown>;
  } | null;
  const previous = (stored as { watch?: Record<string, unknown> } | null)?.watch;
  if (!copy?.watch || typeof copy.watch !== "object" || !previous) return copy;
  for (const field of ["name", "nl_query", "firing_policy", "expires_at", "delivery"]) {
    if (previous[field] === undefined) delete copy.watch[field];
    else copy.watch[field] = JSON.parse(JSON.stringify(previous[field])) as unknown;
  }
  copy.watch["ontology_fingerprint"] = fingerprint;
  return copy;
}

/** Whether two stored documents are one definition, whichever ontology each is stamped with. */
function sameDefinition(left: unknown, right: unknown): boolean {
  return canonicalJson(withFingerprint(left, "")) === canonicalJson(withFingerprint(right, ""));
}

export class ItemRecompiler {
  private readonly now: () => number;
  private readonly faultCooldownMs: number;
  /** The recompile in flight, if one is. */
  private running: Promise<void> | null = null;
  /** Nothing is started before this instant. */
  private resumeAtMs = 0;
  /** Whether the absence of a compiler model has been said. */
  private saidNoModel = false;

  constructor(private readonly deps: ItemRecompileDeps) {
    this.now = deps.now ?? Date.now;
    this.faultCooldownMs = deps.faultCooldownMs ?? DEFAULT_FAULT_COOLDOWN_MS;
  }

  /**
   * Look over the active watches and start at most one recompile.
   *
   * Returns once the recompile is started, not once it is finished.
   */
  async tick(): Promise<ItemRecompileTick> {
    const nothing: ItemRecompileTick = { started: null, notRecompilable: 0, idle: true };
    if (this.running !== null) return { ...nothing, idle: false };
    if (!this.admitted() || this.now() < this.resumeAtMs) return nothing;

    const ontology = await this.deps.ontology();
    // The cheap answer first: on an install where no source declares items
    // there is no watch to find, and no definition needs decoding to know it.
    if (!ontology.sourceIds().some((id) => ontology.source(id)?.profile.items !== undefined)) {
      return nothing;
    }
    if (this.running !== null) return { ...nothing, idle: false };

    let candidate: Candidate | null = null;
    const byHand: { id: string; name: string; surfaceKey: string }[] = [];
    for (const stored of this.deps.definitions.active()) {
      const parsed = watchDslSchema.safeParse(stored.dsl);
      if (!parsed.success) continue;
      const watch = parsed.data.watch;
      if (documentNodesThatShouldReadItems(watch, ontology).length === 0) continue;
      const surfaceKey = itemSurfaceKey(watch, ontology);
      if (this.deps.definitions.itemRecompile(stored.id, surfaceKey) !== null) continue;
      const request = recompilableRequest(stored, watch);
      if (request === null) byHand.push({ id: stored.id, name: stored.name, surfaceKey });
      else candidate ??= { stored, watch, surfaceKey, request };
    }

    if (byHand.length > 0) {
      const at = new Date(this.now()).toISOString();
      await this.deps.writes.run(() => {
        for (const watch of byHand) {
          this.deps.definitions.recordItemRecompile({
            watchId: watch.id,
            surfaceKey: watch.surfaceKey,
            outcome: "not-recompilable",
            detail: "not-compiled",
            compileRunId: null,
            at,
          });
        }
        return Promise.resolve();
      });
      for (const watch of byHand) {
        log.info(
          `watch ${watch.name} reads whole documents on a source that has items and was written by hand — left as it is`,
        );
      }
    }

    const compile = this.deps.compile;
    if (candidate === null || compile === undefined || !this.admitted()) {
      return { started: null, notRecompilable: byHand.length, idle: true };
    }
    this.start(candidate, compile, ontology);
    return { started: candidate.stored.id, notRecompilable: byHand.length, idle: false };
  }

  /** Resolves once no recompile is running. */
  async settled(): Promise<void> {
    while (this.running !== null) await this.running;
  }

  /** Whether a recompile may be started, or its result installed, right now. */
  private admitted(): boolean {
    return (this.deps.enabled?.() ?? true) && this.deps.inFlight.open;
  }

  private start(candidate: Candidate, compile: CompileRequest, ontology: Ontology): void {
    const { stored } = candidate;
    // Tracked like every other compile, so a stop knows it is running and
    // waits for it within the drain's own budget.
    const work = this.deps.inFlight
      .run(null, null, () => this.attempt(candidate, compile, ontology))
      .catch((error: unknown) => {
        // Reached only when the gateway began stopping between the check and
        // the start, or when recording the ending failed. Either way nothing
        // was recorded, so the watch is looked at again.
        log.warn(
          `the recompile of watch ${stored.name} did not complete: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        if (this.running === work) this.running = null;
      });
    this.running = work;
  }

  /** Compile one watch's request and dispose of the result. */
  private async attempt(
    candidate: Candidate,
    compile: CompileRequest,
    ontology: Ontology,
  ): Promise<void> {
    const { stored, surfaceKey } = candidate;
    log.info(
      `recompiling watch ${stored.name}: it reads whole documents on a source that declares items`,
    );
    let result: Awaited<ReturnType<CompileRequest>>;
    try {
      result = await compile({
        request: `${candidate.request}\n\n${ITEM_RECOMPILE_NOTE}`,
        ontology,
        authoredBy: stored.requestKey === null ? "operator" : "integration",
        replaces: stored.id,
      });
    } catch (error) {
      // A compile cut off by a stopping gateway decided nothing.
      if (!this.deps.inFlight.open) return;
      log.warn(
        `the recompile of watch ${stored.name} threw; it stays as it is — ${error instanceof Error ? error.message : String(error)}`,
      );
      this.resumeAtMs = this.now() + this.faultCooldownMs;
      await this.record(candidate, { outcome: "failed", detail: "error" }, null);
      return;
    }

    if (result.status === "no-model") {
      // Nothing is recorded: no condition was considered, and the watch is
      // recompiled once a model is assigned.
      if (!this.saidNoModel) {
        log.info("no model is assigned for compiling — watches are not recompiled until one is");
        this.saidNoModel = true;
      }
      return;
    }
    this.saidNoModel = false;
    if (result.status === "withdrawn") return;
    if (result.status === "timed-out") {
      log.warn(`the recompile of watch ${stored.name} ran out of time; it stays as it is`);
      this.resumeAtMs = this.now() + this.faultCooldownMs;
      await this.record(candidate, { outcome: "failed", detail: "timed-out" }, result.compileRunId);
      return;
    }
    if (result.status === "refused") {
      log.info(
        `the recompile of watch ${stored.name} was refused (${result.codes.join(", ")}); it stays as it is`,
      );
      await this.record(
        candidate,
        { outcome: "failed", detail: `refused:${result.codes.join(",")}` },
        result.compileRunId,
      );
      return;
    }

    let ending: Ending;
    try {
      ending = await this.install(candidate, result.document, result.compileRunId);
    } catch (error) {
      if (!this.deps.inFlight.open) return;
      // The swap is one transaction, so a throw left the watch as it was. It
      // is recorded all the same: a swap that throws would throw again, and an
      // unrecorded one would be compiled for on every look.
      log.warn(
        `installing the recompile of watch ${stored.name} threw; it stays as it is — ${error instanceof Error ? error.message : String(error)}`,
      );
      this.resumeAtMs = this.now() + this.faultCooldownMs;
      await this.record(candidate, { outcome: "failed", detail: "error" }, result.compileRunId);
      return;
    }
    if (ending.outcome === "undecided") {
      log.info(`the recompile of watch ${stored.name} was set aside: ${ending.why}`);
      return;
    }
    if (ending.outcome === "upgraded") {
      log.info(
        `watch ${stored.name} was recompiled to read individual items (${surfaceKey}); its cursor, firings and delivery are unchanged`,
      );
      return;
    }
    log.info(
      `the recompile of watch ${stored.name} was not installed (${ending.detail}); it stays as it is`,
    );
    await this.record(candidate, ending, result.compileRunId);
  }

  /**
   * Prove the compiled document and, if it holds, swap it in.
   *
   * An `upgraded` ending has already recorded itself, in the transaction that
   * made the swap.
   */
  private async install(
    candidate: Candidate,
    compiled: unknown,
    compileRunId: string | null,
  ): Promise<Ending> {
    const { stored, surfaceKey } = candidate;
    // Read again rather than reused: the compile ran for minutes, and the
    // document has to hold against the ontology the next evaluation reads.
    const ontology = await this.deps.ontology();
    const document = asTheSameWatch(compiled, stored.dsl, ontology.fingerprint);
    const parsed = watchDslSchema.safeParse(document);
    if (!parsed.success) return { outcome: "failed", detail: "invalid:unparseable" };
    if (!watchReadsItems(parsed.data.watch)) {
      return { outcome: "unchanged", detail: "no-item-node" };
    }
    const reading = watchSurfaceReading(document, ontology);
    const check = validateWatch(document, reading);
    if (!check.valid) {
      const codes = check.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) => diagnostic.code);
      return { outcome: "failed", detail: `invalid:${[...new Set(codes)].sort().join(",")}` };
    }
    // The wake record was approved for what a firing may carry. A plan that
    // changed that would have its record replaced at the next reconciliation,
    // which is a decision about the owner's approval and not this one's.
    if (
      wakesAnAgent(stored.dsl) &&
      wakeEvidenceKind(parsed.data.watch) !== wakeEvidenceKind(candidate.watch)
    ) {
      return { outcome: "failed", detail: "wake-evidence" };
    }

    const referenceDigest = reading.digest();
    const referenceEntries = reading.surfaceEntries();
    return this.deps.betweenPasses(() =>
      this.deps.writes.run((): Promise<Ending> => {
        if (!this.admitted()) {
          return Promise.resolve({ outcome: "undecided", why: "watches are off or stopping" });
        }
        // The watch as it stands inside the turn, not as it stood when its
        // compile began: its owner may have removed, paused or rewritten it
        // since, and a swap would then replace a definition nobody recompiled.
        const current = this.deps.definitions.get(stored.id);
        if (current === null) {
          return Promise.resolve({ outcome: "undecided", why: "the watch was removed" });
        }
        if (current.status !== "active") {
          return Promise.resolve({ outcome: "undecided", why: "the watch is no longer running" });
        }
        if (!sameDefinition(current.dsl, stored.dsl)) {
          return Promise.resolve({ outcome: "undecided", why: "its definition changed meanwhile" });
        }
        const at = new Date(this.now()).toISOString();
        this.deps.db.transaction(() => {
          this.deps.definitions.revise({
            id: stored.id,
            dsl: document,
            compileRunId,
            reason: ITEM_REVISION_REASON,
            note: ITEM_REVISION_NOTE,
            at,
            referenceDigest,
            referenceEntries,
          });
          carryPlanState(this.deps.db, stored.id, candidate.watch, parsed.data.watch);
          this.deps.definitions.recordItemRecompile({
            watchId: stored.id,
            surfaceKey,
            outcome: "upgraded",
            detail: null,
            compileRunId,
            at,
          });
        })();
        return Promise.resolve({ outcome: "upgraded" });
      }),
    );
  }

  /** Record an ending that left the watch as it was. */
  private async record(
    candidate: Candidate,
    ending: {
      readonly outcome: Exclude<ItemRecompileOutcome, "upgraded">;
      readonly detail: string;
    },
    compileRunId: string | null,
  ): Promise<void> {
    const at = new Date(this.now()).toISOString();
    await this.deps.writes.run(() =>
      Promise.resolve(
        this.deps.definitions.recordItemRecompile({
          watchId: candidate.stored.id,
          surfaceKey: candidate.surfaceKey,
          outcome: ending.outcome,
          detail: ending.detail,
          compileRunId,
          at,
        }),
      ),
    );
  }
}

/**
 * The recompiler as a scheduler task.
 *
 * A tick only looks and starts; the compile it starts runs outside the task,
 * so the scheduler is never held for the minutes a compile takes.
 */
export function itemRecompileTask(
  recompiler: ItemRecompiler,
  tunables: { periodMs?: number; idlePeriodMs?: number; startDelayMs?: number } = {},
): PeriodicTask<unknown, ItemRecompileTick> {
  return {
    name: "watchV2.itemRecompile.tick",
    runner: "main",
    priority: "background",
    periodMs: tunables.periodMs ?? DEFAULT_PERIOD_MS,
    idlePeriodMs: tunables.idlePeriodMs ?? DEFAULT_IDLE_PERIOD_MS,
    startDelayMs: tunables.startDelayMs ?? DEFAULT_START_DELAY_MS,
    initialArgs: undefined,
    isIdle: (result) => result.idle,
    async run(): Promise<TaskOutcome<unknown, ItemRecompileTick>> {
      try {
        return { kind: "done", value: await recompiler.tick() };
      } catch (error) {
        log.warn(
          `looking for watches to recompile failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { kind: "done", value: { started: null, notRecompilable: 0, idle: true } };
      }
    },
  };
}
