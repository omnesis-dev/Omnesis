// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { captionText, isFromCaption } from "./caption.js";
import type { ToolContext } from "../backend.js";
import type { DocumentPortResult } from "./types.js";

type Turn = Pick<ToolContext, "sessionId" | "messageId">;
type Span = { offset: number; length: number };
type Snapshot = NonNullable<DocumentPortResult["readSnapshot"]> & {
  projection?: true;
  bodyOnly?: true;
  captionDigest?: string;
};
// A reserved selector counts against capacity immediately. It has no proof
// until delivery, and a retry cannot replace a live digest before delivery.
type RequiredReads = Map<string, Map<string, string | undefined> | undefined>;

// The receipt cache is shared by concurrent turns. An evicted read must
// prompt a fresh fetch, never fall back to an unchecked search-only cite.
const MAX_RECALL_TURNS = 512;
const MAX_RECALLED_PER_TURN = 256;
// One page's combined proofs must fit the host's bounded support reader.
const MAX_FOCUSED_REFS_PER_PAGE = 16;
const MAX_FOCUSED_REFS_PER_TURN = 64;

export type CitationReadResolution =
  /** Without `quote`: none was given, or it is from the picture's description and not the document. */
  | { ok: true; quote?: string; bodyOnly?: true }
  | {
      ok: false;
      reason:
        | "unread"
        | "changed"
        | "quote_required"
        | "body_unavailable"
        | "quote_mismatch"
        | "quote_ambiguous";
      full: boolean;
    };

/** Evidence exposure, never semantic verification. Bounded eviction requires a fresh read. */
export class CitationReads {
  private readonly required = new Map<string, RequiredReads>();
  private readonly reads = new Map<
    string,
    {
      version: string;
      /** Optional live authority for a pre-opened body. Explicit reads stand alone. */
      valid?: () => boolean;
      sourceRevision?: string;
      captionVisible?: boolean;
      bodyOnly?: true;
      projection?: true;
      captionDigest?: string;
      projectionScope?: Snapshot["projectionScope"];
      fullPageAuthorityVersion?: string;
      full: boolean;
      spans: Span[];
    }
  >();

  constructor(private readonly limit = 512) {}

  private key(ctx: Turn, id: string): string {
    return JSON.stringify([ctx.sessionId, ctx.messageId, id]);
  }

  private turn(ctx: Turn): string {
    return JSON.stringify([ctx.sessionId, ctx.messageId]);
  }

  /** A survey shows possible originals without allowing them to be cited.
   * Reserve their checks atomically before returning the shortlist. Keep any
   * delivered reads, outstanding callbacks and focused proof digests intact. */
  requireSurveyReads(ctx: ToolContext, documents: readonly string[]): boolean {
    if (ctx.abortSignal?.aborted || documents.length > MAX_RECALLED_PER_TURN) return false;
    if (!documents.length) return true;
    const key = this.turn(ctx);
    const current = this.required.get(key);
    if (!current && this.required.size >= MAX_RECALL_TURNS) return false;
    const ids: RequiredReads = current ?? new Map();
    const added = new Set(documents.filter((id) => !ids.has(id)));
    if (added.has("") || ids.size + added.size > MAX_RECALLED_PER_TURN) return false;
    for (const id of added) ids.set(id, undefined);
    this.required.set(key, ids);
    return true;
  }

  /** A later fetch can refresh a read, never remove its check. */
  requiresRead(ctx: Turn, documentId: string): boolean {
    if (!this.required.size) return false;
    return this.required.get(this.turn(ctx))?.has(documentId) ?? false;
  }

  /** A direct fetch can stand alone or satisfy a historical read requirement.
   * Pin only this turn's delivered receipt. A search-only page still needs a
   * projection check, which grants no body read. */
  pinOriginal(
    ctx: Turn & Pick<ToolContext, "priorRecallIds">,
    documentId: string,
    lookup?: Snapshot,
  ) {
    const historical = ctx.priorRecallIds?.has(documentId);
    const turn = this.turn(ctx);
    const ids = this.required.get(turn);
    const key = this.key(ctx, documentId);
    const receipt = this.reads.get(key);
    const explicitFollowUp = !ids?.has(documentId);
    if (!receipt) {
      if (
        historical ||
        !explicitFollowUp ||
        !lookup?.projectionScope ||
        lookup.documentId !== documentId
      )
        return;
      return {
        explicitFollowUp: false,
        requiresBrain: false,
        projection: { ...lookup.projectionScope, version: lookup.version },
        revision: lookup.sourceRevision,
        captionVisible: lookup.captionVisible,
        current: () => !this.requiresRead(ctx, documentId),
      };
    }
    // A focus can qualify a statement outside the ordinary document view.
    // Pin only the delivered digests, including those retained across rereads.
    // Neither the focused proof nor a historical read authorizes recall.
    const focused = ids?.get(documentId);
    if (
      (focused || receipt.projection) &&
      (!receipt.projectionScope || (!explicitFollowUp && !focused))
    )
      return;
    const projection = receipt.projectionScope && {
      ...receipt.projectionScope,
      version: receipt.version,
      ...(focused
        ? {
            focusedAuthorities: new Map(
              [...focused].filter((entry): entry is [string, string] => entry[1] !== undefined),
            ),
          }
        : {}),
    };
    return {
      explicitFollowUp,
      requiresBrain: !explicitFollowUp,
      projection,
      revision: receipt.sourceRevision,
      captionVisible: receipt.captionVisible ?? lookup?.captionVisible,
      current: () =>
        (!lookup || (lookup.documentId === documentId && receipt.version === lookup.version)) &&
        (!ids || this.required.get(turn) === ids) &&
        (!explicitFollowUp || !this.requiresRead(ctx, documentId)) &&
        this.reads.get(key) === receipt &&
        (!receipt.valid || receipt.valid()),
    };
  }

  /** Only the fresh host read sees selectors. No question, claim text or
   * proof material belongs in tool arguments or the public receipt list. */
  focusedReferences(ctx: Turn) {
    const ids = this.required.get(this.turn(ctx));
    if (!ids) return undefined;
    return (documentId: string) => {
      if (!ids.has(documentId)) return undefined;
      const refs: string[] = [];
      for (const [ref, digest] of ids.get(documentId) ?? []) if (digest) refs.push(ref);
      return refs;
    };
  }

  /** The last publication check must bind the visible body as well as its
   * source revision. A search result or an empty range grants neither. */
  deliveredSource(ctx: Turn, id: string, scope?: "whole") {
    const read = this.reads.get(this.key(ctx, id));
    return read?.sourceRevision &&
      (!read.valid || read.valid()) &&
      // A partial read may satisfy same-turn deduplication. It must
      // never earn automatic disclosure of the rest on another turn.
      (read.full || (scope !== "whole" && read.spans.some((span) => span.length > 0)))
      ? { revision: read.sourceRevision, captionVisible: read.captionVisible }
      : undefined;
  }

  /** A revision can suppress a redundant fetch. Citation checks still use the full view. */
  deliveredSourceRevision(ctx: Turn, id: string, scope?: "whole"): string | undefined {
    return this.deliveredSource(ctx, id, scope)?.revision;
  }

  /** Called once the whole turn settles, including cancellation. */
  forgetTurn(ctx: Turn): void {
    this.required.delete(this.turn(ctx));
    for (const key of this.reads.keys()) {
      const [sessionId, messageId] = JSON.parse(key) as string[];
      if (sessionId === ctx.sessionId && messageId === ctx.messageId) this.reads.delete(key);
    }
  }

  /** Version/range receipts only; callers must recheck authorization and version. */
  snapshot(ctx: Turn): Array<{
    documentId: string;
    version: string;
    fullPageAuthorityVersion?: string;
    full: boolean;
    spans: { offset: number; length: number }[];
  }> {
    const result = [];
    for (const [key, value] of this.reads) {
      const [sessionId, messageId, documentId] = JSON.parse(key) as string[];
      if (
        sessionId === ctx.sessionId &&
        messageId === ctx.messageId &&
        (!value.valid || value.valid())
      )
        result.push({
          documentId: documentId!,
          version: value.version,
          full: value.full,
          ...(value.fullPageAuthorityVersion
            ? { fullPageAuthorityVersion: value.fullPageAuthorityVersion }
            : {}),
          spans: value.spans.map((span) => ({ ...span })),
        });
    }
    return result;
  }

  record(
    ctx: ToolContext,
    result: DocumentPortResult,
    full: boolean,
    span?: Span & { bodyOnly?: true },
    valid?: () => boolean,
  ): boolean {
    const read = result.readSnapshot;
    if (!read || !read.version || read.documentId !== result.ref.documentId) return false;
    // Preserve the host's projection marker even for partial pages and
    // pages without a full authority digest. Retain no body or overlay.
    const { document } = result;
    let snapshot: Snapshot =
      read.fullPageAuthorityVersion ||
      (document &&
        typeof document === "object" &&
        "knowledgeContext" in document &&
        document.knowledgeContext)
        ? { ...read, projection: true }
        : read;
    if (span?.bodyOnly) {
      // Metadata outside a selected quote stays out of later citation
      // results, including the reference passed back to the model.
      snapshot = { ...snapshot, bodyOnly: true };
      span = { offset: span.offset, length: span.length };
    } else {
      const digest = captionDigest(document);
      if (digest) snapshot = { ...snapshot, captionDigest: digest };
    }
    const focused = snapshot.focusedAuthorities;
    const guarded = ctx.recallSnippets !== undefined || focused !== undefined;
    if (ctx.abortSignal?.aborted && (guarded || this.requiresRead(ctx, snapshot.documentId)))
      return false;
    const key = this.key(ctx, snapshot.documentId);
    const turn = this.turn(ctx);
    // A recall child can finish before its siblings. Neither reserve a
    // slot nor authorize it until the parent accepts the complete batch.
    // Bind the later delivery callback to that exact reservation so a
    // delayed transport cannot grant a read after the turn was forgotten.
    if (ctx.recallSnippets && ctx.deliverRecallRead) {
      if (focused) return false;
      const deliver = ctx.deliverDocumentRead;
      let accepted = false;
      ctx.deliverRecallRead(() => {
        if (accepted) return;
        accepted = true;
        const reserved = this.required.get(turn);
        if (!reserved?.has(snapshot.documentId)) return;
        const commit = this.delivery(turn, reserved, key, snapshot, full, span);
        if (deliver) deliver(snapshot.documentId, commit);
        else commit();
      });
      return true;
    }
    let ids = this.required.get(turn);
    if (guarded) {
      // Reserve the check before exposing anything. At capacity, refuse the
      // new read instead of silently weakening a live turn's protection.
      if (!ids && this.required.size >= MAX_RECALL_TURNS) return false;
      ids ??= new Map();
      if (ids.size >= MAX_RECALLED_PER_TURN && !ids.has(snapshot.documentId)) return false;
      let authorities = ids.get(snapshot.documentId);
      if (focused) {
        if (!focused.size || ctx.recallSnippets !== undefined) return false;
        const merged = new Map(authorities);
        for (const [ref, digest] of focused) {
          if (!ref || !digest) return false;
          if (!merged.has(ref)) merged.set(ref, undefined);
          if (merged.size > MAX_FOCUSED_REFS_PER_PAGE) return false;
        }
        let count = merged.size;
        for (const [id, proofs] of ids) if (id !== snapshot.documentId) count += proofs?.size ?? 0;
        if (count > MAX_FOCUSED_REFS_PER_TURN) return false;
        authorities = merged;
      }
      ids.set(snapshot.documentId, authorities);
      this.required.set(turn, ids);
    }
    const commit = this.delivery(turn, ids, key, snapshot, full, span, valid);
    const deliver = ctx.deliverDocumentRead;
    if (deliver) deliver(snapshot.documentId, commit);
    else commit();
    return true;
  }

  /** Keep the callback independent of the fetched body, snippets and tool
   * context. A discarded response or late callback grants no new read. */
  private delivery(
    turn: string,
    ids: RequiredReads | undefined,
    key: string,
    snapshot: Snapshot,
    full: boolean,
    span?: Span,
    valid?: () => boolean,
  ) {
    let delivered = false;
    const focused = snapshot.focusedAuthorities && new Map(snapshot.focusedAuthorities);
    return () => {
      if (delivered || (ids && this.required.get(turn) !== ids)) return;
      delivered = true;
      const reserved = ids?.get(snapshot.documentId);
      if (focused && reserved) for (const [ref, digest] of focused) reserved.set(ref, digest);
      this.store(key, snapshot, full, span, ids?.has(snapshot.documentId) ?? false, valid);
    };
  }

  private store(
    key: string,
    snapshot: Snapshot,
    full: boolean,
    span: Span | undefined,
    recalled: boolean,
    valid?: () => boolean,
  ) {
    const prior = this.reads.get(key);
    // A subsequent, explicit partial read must never revive a revoked
    // automatic span just because the original body still has the same hash.
    const same = prior?.version === snapshot.version && prior?.valid === valid;
    const spans = full
      ? []
      : [...(same ? (prior?.spans ?? []) : []), ...(span ? [span] : [])].slice(recalled ? -8 : -2);
    this.reads.delete(key);
    this.reads.set(key, {
      version: snapshot.version,
      ...(valid ? { valid } : {}),
      ...(snapshot.bodyOnly || (same && prior.bodyOnly) ? { bodyOnly: true } : {}),
      ...(snapshot.sourceRevision ? { sourceRevision: snapshot.sourceRevision } : {}),
      captionVisible: snapshot.captionVisible,
      ...(snapshot.projection ? { projection: true } : {}),
      ...(snapshot.captionDigest ? { captionDigest: snapshot.captionDigest } : {}),
      ...(snapshot.projectionScope ? { projectionScope: snapshot.projectionScope } : {}),
      ...(full && snapshot.fullPageAuthorityVersion
        ? { fullPageAuthorityVersion: snapshot.fullPageAuthorityVersion }
        : same && prior?.fullPageAuthorityVersion
          ? { fullPageAuthorityVersion: prior.fullPageAuthorityVersion }
          : {}),
      full: full || (same && prior?.full === true),
      spans,
    });
    while (this.reads.size > this.limit) this.reads.delete(this.reads.keys().next().value!);
  }

  resolve(ctx: ToolContext, result: DocumentPortResult, quote?: string): { quote?: string } | null {
    const resolution = this.resolveDetailed(ctx, result, quote);
    return resolution.ok
      ? resolution.quote === undefined
        ? {}
        : { quote: resolution.quote }
      : null;
  }

  /** Closed recovery reasons; callers must authorize the fresh document first. */
  resolveDetailed(
    ctx: ToolContext,
    result: DocumentPortResult,
    quote?: string,
  ): CitationReadResolution {
    const snapshot = result.readSnapshot;
    if (!snapshot || snapshot.documentId !== result.ref.documentId)
      return { ok: false, reason: "unread", full: false };
    const read = this.reads.get(this.key(ctx, snapshot.documentId));
    if (!read) return { ok: false, reason: "unread", full: false };
    if ((read.valid && !read.valid()) || read.version !== snapshot.version)
      return { ok: false, reason: "changed", full: false };
    const focused = this.required.get(this.turn(ctx))?.get(snapshot.documentId);
    if (focused)
      for (const [ref, digest] of focused)
        if (digest && snapshot.focusedAuthorities?.get(ref) !== digest)
          return { ok: false, reason: "changed", full: false };
    if (read.full && quote === undefined) return { ok: true };
    if (!quote || (!quote.trim() && this.requiresRead(ctx, snapshot.documentId)))
      return {
        ok: false,
        reason: read.full ? "quote_mismatch" : "quote_required",
        full: read.full,
      };
    const matched = matchDocumentQuote(result.document, quote, read);
    return matched.ok && read.bodyOnly ? { ...matched, bodyOnly: true } : matched;
  }
}

export const MAX_CITATION_QUOTE_CHARS = 1024;

/** A direct search quotation can be compared with the document the
 * host already opens to resolve its id. It does not issue a read receipt. */
export function matchDocumentQuote(
  document: unknown,
  quote: string,
  read?: { full: boolean; spans: Span[]; captionDigest?: string },
): CitationReadResolution {
  const full = read?.full ?? true;
  if (!quote.trim()) return { ok: false, reason: "quote_mismatch", full };
  if (
    !document ||
    typeof document !== "object" ||
    !("content" in document) ||
    typeof document.content !== "string"
  )
    return { ok: false, reason: "body_unavailable", full };
  const content = document.content;
  const spans = !read || full ? [{ offset: 0, length: content.length }] : read.spans;
  if (spans.some((span) => content.slice(span.offset, span.offset + span.length).includes(quote)))
    return { ok: true, quote };
  // A search citation must not normalize a multi-megabyte file on the
  // gateway thread. Require a literal match there or a targeted fetch.
  if (!read && content.length > 65_536) return { ok: false, reason: "quote_mismatch", full };
  const matches = new Map<number, string>();
  for (const span of spans) {
    for (const match of whitespaceMatches(
      content.slice(span.offset, span.offset + span.length),
      quote,
    )) {
      matches.set(span.offset + match.offset, match.text);
      if (matches.size > 1) return { ok: false, reason: "quote_ambiguous", full };
    }
  }
  // A caption the caller actually received supports a note, never a
  // quotation. An automatic read of only the original cannot stand in for it.
  if (
    !matches.size &&
    (!read || (read.captionDigest && read.captionDigest === captionDigest(document))) &&
    isFromCaption(document, quote)
  )
    return { ok: true };
  const text = matches.values().next().value;
  return text && text.length <= MAX_CITATION_QUOTE_CHARS
    ? { ok: true, quote: text }
    : { ok: false, reason: "quote_mismatch", full };
}

function captionDigest(document: unknown): string | undefined {
  const text = captionText(document);
  return text ? createHash("sha256").update(text).digest("hex") : undefined;
}

/** Whether `quote` is from the picture's description and nowhere in the document's own text. */
export function captionQuoteOnly(document: unknown, quote: string): boolean {
  const content = (document as { content?: unknown } | null | undefined)?.content;
  return (
    isFromCaption(document, quote) &&
    !(typeof content === "string" && whitespaceMatches(content, quote).length > 0)
  );
}

/** Whitespace equivalence only; return literal source offsets, never rewritten prose. */
function whitespaceMatches(content: string, quote: string): { offset: number; text: string }[] {
  const needle = quote.replace(/\s+/gu, " ").trim();
  if (!needle) return [];
  const normalized = content.replace(/\s+/gu, " ");
  const start = normalized.indexOf(needle);
  if (start < 0) return [];
  // Two matches are enough to reject ambiguity; do not collect an unbounded list.
  const second = normalized.indexOf(needle, start + 1);
  const wanted = second < 0 ? [start] : [start, second];
  const results: { offset: number; text: string }[] = [];
  let sourceOffset = 0;
  let normalizedOffset = 0;
  for (const at of wanted) {
    while (normalizedOffset < at) {
      sourceOffset = nextNormalizedCharacter(content, sourceOffset);
      normalizedOffset++;
    }
    const from = sourceOffset;
    let end = from;
    for (let i = 0; i < needle.length; i++) {
      end = nextNormalizedCharacter(content, end);
    }
    results.push({ offset: from, text: content.slice(from, end) });
  }
  return results;
}

function nextNormalizedCharacter(content: string, offset: number): number {
  if (!/\s/u.test(content[offset] ?? "")) return offset + 1;
  do offset++;
  while (offset < content.length && /\s/u.test(content[offset]!));
  return offset;
}
