// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pure projection: `ConversationRecord` → dialogue-only markdown body +
 * pre-resolved citation list.
 *
 * Body shape is intentionally minimal:
 *   - User text parts and assistant text parts only.
 *   - Tool-use blocks, tool-result blocks, and assistant thinking blocks
 *     are **excluded** — they're transcript scaffolding the retrieval
 *     index doesn't benefit from.
 *   - Annotated quotes are **not** inlined as body text either; they
 *     live on the `document_links` edges as link metadata. That avoids
 *     double-indexing snippets that already exist in their source docs
 *     and keeps body searches focused on the user's framing.
 *
 * Citations are reconstructed from the persisted tool_result blocks
 * (kind `annotate.recorded` for a document citation, `cite_record.recorded`
 * for a record citation) so this projection works identically for live
 * upserts and backfill of old JSON files — both sides use the JSON transcript
 * as the source of truth.
 *
 * Every rendered message is also declared as an item of the document. The
 * transcript keeps neither an id nor a time per message, so an item is
 * identified by its position in the conversation's append-only message list,
 * and dated by the latest instant the record does keep at or before it.
 */

import {
  MAX_UNOPENED_CHARACTERS,
  MAX_UNOPENED_HITS,
  type DocRef,
  type ToolResult,
} from "@omnesis/core";
import { ItemizedText } from "@omnesis/types";
import { allDailyBriefs } from "../../agent/daily-brief-history.js";
import { completedOwnerTurn } from "../../agent/conversation-owner-turn.js";
import type { ChatMessage } from "@omnesis/agent";
import type { DocumentItemFacts, DocumentItems } from "@omnesis/types";

import type { ConversationRecord } from "../../agent/conversation-store.js";

type RetrievalOutcome = "empty" | "mixed" | "found" | "proof_gap";

export interface RenderedConversation {
  /** Dialogue-only markdown — see module doc for what is included. */
  body: string;
  /** Optional, content-free retrieval outcome for the last completed owner turn. */
  lastRetrieval?: RetrievalOutcome;
  /** Completion time is independent of later queue and metadata saves. */
  ownerTurnAt?: number;
  /** Earlier verified turns refer to existing utterances, never copied text. */
  priorRetrievals?: Array<{ utterance: number; at: number; outcome: RetrievalOutcome }>;
  /**
   * Pre-resolved citations harvested from `annotate.recorded` /
   * `cite_record.recorded` tool results. One entry per recording — the agent
   * may cite the same doc or row multiple times in a conversation; we keep
   * each separately so the downstream link upsert preserves every citation's
   * metadata.
   */
  citations: RenderedCitation[];
  /** Exact source-owned speaker ranges; Markdown labels never establish roles. */
  utterances: ConversationUtterance[];
  /** One item per rendered message, in body order. */
  items: DocumentItems;
}

export interface ConversationUtterance {
  role: "user" | "assistant";
  start: number;
  end: number;
}

/** Canonical seed eligibility shared by rendering and interactive memory. */
export function conversationEvidenceStart(record: ConversationRecord): number | null {
  if (record.originUnrecognized) return null;
  // Only a watch-firing thread opens on a hidden seed; in the Morning brief
  // conversation and a conversation about a task every message is real.
  if (record.origin?.kind !== "watch_firing") return 0;
  const start = record.origin.seedMessageCount ?? 0;
  return !Number.isSafeInteger(start) || start <= 0 ? null : start;
}

/** A harvested document citation (the `annotate` tool). */
export interface RenderedDocumentCitation {
  kind: "document";
  documentId: string;
  quote?: string;
  quoteAuthor?: string;
  note?: string;
}

/** A harvested record citation (the `cite_record` tool). */
export interface RenderedRecordCitation {
  kind: "record";
  table: string;
  recordKey: string;
  primaryKeyColumns: { name: string; value: string; castType?: string }[];
  title: string;
  keyFields: { label: string; value: string | number | boolean | null }[];
  semanticTime: string;
  snapshot: Record<string, string | number | boolean | null>;
  sourceId: string;
  sourceType: string;
  tableDisplayName: string;
  boundDocumentId: string | null;
}

export type RenderedCitation = RenderedDocumentCitation | RenderedRecordCitation;

const USER_LABEL = "You";
const ASSISTANT_LABEL = "Omnesis";

/**
 * Remove the markup {@link renderConversation} adds around the dialogue: the
 * title heading and each speaker label, so a passage reads as what was said.
 */
export function stripDialogueMarkup(passage: string): string {
  return passage
    .replace(/^#\s.*$/m, " ")
    .replace(
      new RegExp(
        `\\*\\*(?:${USER_LABEL}|${ASSISTANT_LABEL})\\*\\*(?: \\(\\d{4}-\\d{2}-\\d{2}\\))?:`,
        "g",
      ),
      " ",
    );
}

export function renderConversation(record: ConversationRecord): RenderedConversation {
  return { ...renderDialogue(record), citations: harvestCitations(record.messages) };
}

// Historical transcripts can predate today's batch limits. Decline a hint
// rather than clipping a turn and missing a successful retry.
const MAX_RETRIEVAL_CALLS = 128;
const MAX_BATCH_ITEMS = 16;
const MAX_HIT_IDS = 1024;
const MAX_SEARCH_RESULTS = 50;

interface RetrievalCall {
  tool: string;
  issued: number;
  attempts: boolean[] | undefined;
  includeLeads: boolean;
}

function rememberHit(hits: Set<string>, ref: DocRef) {
  if (
    typeof ref?.documentId !== "string" ||
    !ref.documentId ||
    ref.documentId.length > 512 ||
    typeof ref.sourceId !== "string" ||
    !ref.sourceId ||
    typeof ref.sourceType !== "string" ||
    !ref.sourceType
  )
    return false;
  hits.add(ref.documentId);
  return hits.size <= MAX_HIT_IDS;
}

/** The host's batch runner returns items in request order. At call time
 * remember only which positions target an earlier hit. A guessed ID or
 * another parallel call's eventual result cannot establish a failure. */
function attemptedHits(
  tool: string,
  args: unknown,
  hits: ReadonlySet<string>,
  positions?: boolean[],
) {
  if (!args || typeof args !== "object") return;
  if (tool === "annotate_many" && "citationCount" in args) {
    if (
      hits.size &&
      Array.isArray(positions) &&
      positions.length === args.citationCount &&
      positions.length <= MAX_BATCH_ITEMS &&
      positions.every((flag) => typeof flag === "boolean")
    )
      return positions;
    return;
  }
  const items =
    tool === "fetch_many" && "documents" in args
      ? args.documents
      : tool === "annotate_many" && "annotations" in args
        ? args.annotations
        : undefined;
  if (!Array.isArray(items) || !items.length || items.length > MAX_BATCH_ITEMS) return;
  return items.map((item) => typeof item?.documentId === "string" && hits.has(item.documentId));
}

/** Only explicit, position-matched host refusals count. A partial success
 * is ambiguous, so keep the success. A transient or malformed batch has no
 * interpretation, even if another item in it looks like a refusal. */
function proofBatch(call: RetrievalCall, result: ToolResult, hits: Set<string>) {
  const { tool, attempts } = call;
  if (
    (result.kind !== "document.batch" && result.kind !== "annotate.batch") ||
    (tool === "annotate_many") !== (result.kind === "annotate.batch") ||
    !Array.isArray(result.items) ||
    result.items.length > MAX_BATCH_ITEMS
  )
    return;
  // Only a paired direct recall can offer alternatives. Remember their IDs
  // for subsequent attempts without treating a preview as a successful read.
  if (result.kind === "document.batch" && result.unopened !== undefined) {
    const leads = result.unopened;
    if (
      !call.includeLeads ||
      !result.items.length ||
      !Array.isArray(leads) ||
      leads.length > MAX_UNOPENED_HITS ||
      JSON.stringify(leads).length > MAX_UNOPENED_CHARACTERS
    )
      return;
    for (const lead of leads) if (!rememberHit(hits, lead)) return;
  }
  if (!result.items.length) return tool === "knowledge_recall" ? "empty" : undefined;
  let accepted = false;
  for (const [index, item] of result.items.entries()) {
    if (item?.kind === "error") {
      const failedRead = tool === "fetch_many" && item.code === "not_found";
      const refused =
        tool === "annotate_many" &&
        (item.code === "citation_read_required" || item.code === "document_not_found");
      if ((!failedRead && !refused) || attempts?.length !== result.items.length || !attempts[index])
        return;
      continue;
    }
    if (item?.kind === "annotate.recorded" && result.kind === "annotate.batch") {
      if (!item.documentId || item.documentId !== item.ref?.documentId) return;
    } else if (item?.kind === "document" && result.kind === "document.batch") {
      if (
        typeof item.ref?.documentId !== "string" ||
        !item.ref.documentId ||
        item.ref.documentId !== item.document?.id
      )
        return;
      if (tool === "knowledge_recall" && !rememberHit(hits, item.ref)) return;
    } else return;
    accepted = true;
  }
  if (!accepted) return "refused";
  return result.kind === "annotate.batch" ? "cited" : "read";
}

/**
 * One complete owner turn only. A miss suggests exploring a topic if
 * another document arrives. It cannot establish that the answer was wrong.
 * An explicit host refusal on a prior hit counts only without a successful
 * citation or a parallel/later successful retrieval. No query, result text,
 * error message, document id or agent-authored topic crosses this boundary.
 */
function turnRetrieval(
  messages: readonly ChatMessage[],
  start: number,
  end: number,
): RetrievalOutcome | undefined {
  const last = messages[end - 1];
  if (
    last?.role !== "assistant" ||
    !joinAssistantTextParts(last) ||
    last.parts.some(
      (p) =>
        p.kind === "tool_use" || (p.kind === "text" && withoutTerminalMarker(p.text) !== p.text),
    )
  )
    return;
  const hits = new Set<string>();
  const pending = new Map<string, RetrievalCall>();
  const completed = new Set<string>();
  let empty = false;
  let found = false;
  let cited = false;
  let failedAt = -1;
  let succeededAt = -1;
  let paired = true;
  for (let i = start + 1; i < end - 1; i++) {
    const message = messages[i]!;
    if (message.role === "assistant") {
      for (const part of message.parts) {
        if (part.kind !== "tool_use") continue;
        if (
          typeof part.toolCallId !== "string" ||
          !part.toolCallId ||
          pending.has(part.toolCallId) ||
          completed.has(part.toolCallId)
        )
          return;
        if (completed.size + pending.size >= MAX_RETRIEVAL_CALLS) return;
        // Bind the requested mode to this call ID. A survey stays a search
        // even when the caller also requested alternatives.
        const recall =
          part.tool === "knowledge_recall" && typeof part.args === "object" && part.args !== null
            ? part.args
            : undefined;
        const survey = recall && "survey" in recall && recall.survey === true;
        pending.set(part.toolCallId, {
          tool: survey ? "search_documents" : part.tool,
          issued: i,
          attempts: attemptedHits(part.tool, part.args, hits, part.priorHitPositions),
          includeLeads:
            !!recall &&
            "includeLeads" in recall &&
            recall.includeLeads === true &&
            (!("survey" in recall) || recall.survey === false),
        });
      }
      continue;
    }
    for (const part of message.parts) {
      if (part.kind !== "tool_result") continue;
      if (
        typeof part.toolCallId !== "string" ||
        !part.toolCallId ||
        completed.has(part.toolCallId) ||
        completed.size >= MAX_RETRIEVAL_CALLS
      )
        return;
      const call = pending.get(part.toolCallId);
      const tool = call?.tool;
      if (!call) paired = false;
      pending.delete(part.toolCallId);
      completed.add(part.toolCallId);
      const result = part.result;
      if (!result || typeof result !== "object" || !("kind" in result)) return;
      if (result.kind === "error") return;
      if (
        (tool === "search_many" && result.kind !== "search.batch") ||
        (tool === "search_documents" && result.kind !== "search.results")
      )
        return;
      if (
        tool === "knowledge_recall" ||
        tool === "fetch_many" ||
        tool === "annotate_many" ||
        result.kind === "document.batch" ||
        result.kind === "annotate.batch"
      ) {
        if (!call) return;
        const outcome = proofBatch(call, result, hits);
        if (!outcome) return;
        if (outcome === "refused") failedAt = Math.max(failedAt, call.issued);
        if (outcome === "cited") cited = true;
        if (outcome === "empty") empty = true;
        if (outcome === "read") {
          if (tool === "knowledge_recall") found = true;
          succeededAt = Math.max(succeededAt, call.issued);
        }
        continue;
      }
      if (result.kind === "annotate.recorded" || result.kind === "cite_record.recorded")
        cited = true;
      if (result.kind !== "search.results" && result.kind !== "search.batch") continue;
      const items = result.kind === "search.batch" ? result.items : [result];
      if (!Array.isArray(items) || !items.length || items.length > MAX_BATCH_ITEMS) return;
      // Legacy standalone search results can still supply counts, never a
      // proof gap. Only a matching host tool can establish a prior hit.
      if (tool !== (result.kind === "search.batch" ? "search_many" : "search_documents"))
        paired = false;
      for (const item of items) {
        if (item?.kind !== "search.results" || !Array.isArray(item.results)) return;
        if (item.results.length > 0) {
          found = true;
          if (call && paired) {
            if (item.results.length > MAX_SEARCH_RESULTS) return;
            for (const hit of item.results) if (!rememberHit(hits, hit)) return;
            succeededAt = Math.max(succeededAt, call.issued);
          }
        } else empty = true;
      }
    }
  }
  if (pending.size) return;
  if (found && paired && !cited && failedAt > succeededAt) return "proof_gap";
  if (found) return empty ? "mixed" : "found";
  return empty ? "empty" : undefined;
}

/**
 * The item id of the message at `index` of a conversation's message list.
 * The list only ever grows at its end, so a position names one message for
 * as long as the conversation exists.
 */
export function conversationItemId(conversationId: string, index: number): string {
  return `${conversationId}:${index}`;
}

/**
 * When each message was written, as closely as the record knows: the instant
 * the conversation was created, or, in the Morning brief conversation, the
 * instant the latest brief at or before the message was sent.
 */
function messageInstant(record: ConversationRecord): (index: number) => string {
  const sent = allDailyBriefs(record)
    .filter(
      (brief): brief is typeof brief & { sentAt: string } =>
        brief.sentAt !== undefined && !Number.isNaN(Date.parse(brief.sentAt)),
    )
    .sort((a, b) => a.messageIndex - b.messageIndex);
  // renderConversation visits messages in ascending order. Walk even a
  // multi-year history once, regardless of the number of stored briefs.
  let at = record.createdAt;
  let next = 0;
  return (index) => {
    while (next < sent.length && sent[next]!.messageIndex <= index) at = sent[next++]!.sentAt;
    return at;
  };
}

/**
 * Who wrote the message at `index`. The assistant's messages are the agent's.
 * A user message is the owner's only where the record vouches for it: the
 * seed a watch-firing thread opens on was written by the gateway, and a
 * thread whose origin this build cannot read vouches for nothing.
 */
function messageAuthorship(
  role: ChatMessage["role"],
  index: number,
  evidenceStart: number | null,
): Pick<DocumentItemFacts, "author" | "flags"> {
  if (role === "assistant" || (evidenceStart !== null && index < evidenceStart)) {
    return { author: { kind: "agent", name: ASSISTANT_LABEL }, flags: ["automated"] };
  }
  if (evidenceStart === null) return {};
  return { author: { name: USER_LABEL, isSelf: true }, flags: ["fromSelf"] };
}

function renderDialogue(record: ConversationRecord): Omit<RenderedConversation, "citations"> {
  const title = record.title || "(untitled)";
  const out = new ItemizedText().append(`# ${title}`);
  const utterances: ConversationUtterance[] = [];
  const evidenceStart = conversationEvidenceStart(record);
  const instantOf = messageInstant(record);
  const receipt =
    record.origin || record.originUnrecognized || record.lastTurnFailure || record.terminalFailure
      ? undefined
      : completedOwnerTurn(record);
  const feedback: Pick<RenderedConversation, "lastRetrieval" | "ownerTurnAt" | "priorRetrievals"> =
    {};
  let request = -1;
  let utterance = -1;
  let firstUserStampApplied = false;
  for (const [index, msg] of record.messages.entries()) {
    const text = msg.role === "user" ? joinUserTextParts(msg) : joinAssistantTextParts(msg);
    if (!text.length) continue;
    let label: string;
    if (msg.role === "user") {
      request = index;
      utterance = utterances.length;
      const stamp = firstUserStampApplied ? "" : ` (${formatStamp(record.createdAt)})`;
      firstUserStampApplied = true;
      label = `**${USER_LABEL}**${stamp}:`;
    } else {
      label = `**${ASSISTANT_LABEL}**:`;
      if (receipt && request >= 0) {
        const end = index + 1;
        const previous = receipt.prior?.find((turn) => turn.end === end);
        if (previous) {
          const outcome = turnRetrieval(record.messages, request, end);
          if (outcome)
            (feedback.priorRetrievals ??= []).push({ utterance, at: previous.at, outcome });
        } else if (end === record.messages.length) {
          const outcome = turnRetrieval(record.messages, request, end);
          if (outcome) {
            feedback.lastRetrieval = outcome;
            feedback.ownerTurnAt = receipt.at;
          }
        }
      }
    }
    out.append("\n\n");
    out.item(
      {
        id: conversationItemId(record.id, index),
        at: instantOf(index),
        ...messageAuthorship(msg.role, index, evidenceStart),
      },
      (writer) => {
        writer.append(`${label}\n`);
        const start = out.size;
        writer.text(text);
        if (evidenceStart !== null && index >= evidenceStart)
          utterances.push({ role: msg.role, start, end: out.size });
      },
    );
  }
  const { content, items } = out.finish();
  return { body: content, utterances, items, ...feedback };
}

function joinUserTextParts(msg: Extract<ChatMessage, { role: "user" }>): string {
  const pieces: string[] = [];
  for (const part of msg.parts) {
    if (part.kind === "text") {
      const t = part.text.trim();
      if (t.length > 0) pieces.push(t);
    }
    // tool_result parts deliberately dropped — see module doc.
  }
  return pieces.join("\n\n");
}

function joinAssistantTextParts(msg: Extract<ChatMessage, { role: "assistant" }>): string {
  const pieces: string[] = [];
  for (const part of msg.parts) {
    if (part.kind === "text") {
      const t = withoutTerminalMarker(part.text).trim();
      if (t.length > 0) pieces.push(t);
    }
    // thinking + tool_use parts deliberately dropped — see module doc.
  }
  return pieces.join("\n\n");
}

/** Prefix of the breadcrumb `@omnesis/agent` appends to a turn that failed or was stopped. */
const TERMINAL_MARKER = "Model request failed: ";

/**
 * Assistant text without the breadcrumb a dead turn ends on. The breadcrumb
 * is scaffolding for the model's next request, not dialogue, and indexing it
 * would surface every stopped or failed chat for "model request failed".
 * Anchored where the session writes it — at the start of the text, or after
 * the blank line separating it from the answer — so prose that quotes the
 * phrase mid-sentence is kept.
 */
function withoutTerminalMarker(text: string): string {
  if (text.startsWith(TERMINAL_MARKER)) return "";
  const separated = text.lastIndexOf(`\n\n${TERMINAL_MARKER}`);
  return separated < 0 ? text : text.slice(0, separated);
}

function formatStamp(iso: string): string {
  // Render the ISO timestamp as a calendar date — keeps the body
  // searchable by phrase ("Paris 2026-05") without polluting it with
  // the wall-clock noise of every individual turn.
  return iso.slice(0, 10);
}

function harvestCitations(messages: ReadonlyArray<ChatMessage>): RenderedCitation[] {
  const out: RenderedCitation[] = [];
  for (const msg of messages) {
    if (msg.role !== "user") continue;
    for (const part of msg.parts) {
      if (part.kind !== "tool_result") continue;
      out.push(...extractCitations(part.result));
    }
  }
  return out;
}

/**
 * The citations a tool result contributes to the durable graph: N (in order)
 * for an `annotate.batch` (annotate_many), one for a singular annotate /
 * cite_record, none otherwise. A failed child (`kind:"error"`) yields nothing.
 */
function extractCitations(result: unknown): RenderedCitation[] {
  if (
    result &&
    typeof result === "object" &&
    (result as { kind?: unknown }).kind === "annotate.batch"
  ) {
    const items = Array.isArray((result as { items?: unknown }).items)
      ? (result as { items: unknown[] }).items
      : [];
    const out: RenderedCitation[] = [];
    for (const item of items) {
      const c = extractCitation(item);
      if (c) out.push(c);
    }
    return out;
  }
  const single = extractCitation(result);
  return single ? [single] : [];
}

function extractCitation(result: unknown): RenderedCitation | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  if (r.kind === "annotate.recorded") {
    if (typeof r.documentId !== "string" || r.documentId.length === 0) return null;
    return {
      kind: "document",
      documentId: r.documentId,
      quote: typeof r.quote === "string" ? r.quote : undefined,
      quoteAuthor: typeof r.quoteAuthor === "string" ? r.quoteAuthor : undefined,
      note: typeof r.note === "string" ? r.note : undefined,
    };
  }
  if (r.kind === "cite_record.recorded") {
    // The tool result was validated against `citeRecordRecordedResult` at the
    // wire boundary, so the fields are well-typed; light guards keep the
    // backfill path (older JSON transcripts) defensive.
    if (typeof r.table !== "string" || typeof r.recordKey !== "string") return null;
    if (typeof r.semanticTime !== "string" || r.semanticTime.length === 0) return null;
    return {
      kind: "record",
      table: r.table,
      recordKey: r.recordKey,
      primaryKeyColumns: Array.isArray(r.primaryKeyColumns)
        ? (r.primaryKeyColumns as RenderedRecordCitation["primaryKeyColumns"])
        : [],
      title: typeof r.title === "string" ? r.title : "",
      keyFields: Array.isArray(r.keyFields)
        ? (r.keyFields as RenderedRecordCitation["keyFields"])
        : [],
      semanticTime: r.semanticTime,
      snapshot:
        r.snapshot && typeof r.snapshot === "object"
          ? (r.snapshot as RenderedRecordCitation["snapshot"])
          : {},
      sourceId: typeof r.sourceId === "string" ? r.sourceId : "",
      sourceType: typeof r.sourceType === "string" ? r.sourceType : "",
      tableDisplayName: typeof r.tableDisplayName === "string" ? r.tableDisplayName : "",
      boundDocumentId: typeof r.boundDocumentId === "string" ? r.boundDocumentId : null,
    };
  }
  return null;
}
