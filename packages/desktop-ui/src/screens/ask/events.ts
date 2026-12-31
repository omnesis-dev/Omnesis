// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a conversation reads from the library's agent. The library may be newer than this
 * application, so every field that is not needed is optional and unknown kinds pass through.
 */
export interface DocRef {
  readonly documentId: string;
  readonly sourceId?: string;
  readonly documentType?: string;
  readonly mimeType?: string;
  readonly title?: string;
  /** Milliseconds since 1970. */
  readonly ts?: number;
  readonly url?: string;
  readonly appUrl?: string;
}

export interface RecordRef {
  readonly recordKey: string;
  readonly table?: string;
  readonly tableDisplayName?: string;
  readonly title?: string;
  readonly keyFields?: readonly { readonly label: string; readonly value: unknown }[];
  /** An ISO 8601 date. */
  readonly semanticTime?: string;
  readonly sourceId?: string;
  readonly boundDocumentId?: string | null;
}

/** One result of a tool, told apart by its kind. */
export interface ToolResult {
  readonly kind: string;
  readonly [field: string]: unknown;
}

export interface Annotation extends ToolResult {
  readonly documentId: string;
  readonly ref?: DocRef;
  readonly quote?: string;
  readonly quoteAuthor?: string;
  readonly quoteIsSelf?: boolean;
  readonly note?: string;
}

export interface AgentEvent {
  readonly type: string;
  readonly payload: Payload;
}

export interface Payload {
  readonly sessionId?: string;
  readonly messageId?: string;
  readonly userMessageId?: string;
  readonly submissionIds?: readonly string[];
  readonly text?: string;
  readonly delta?: string;
  readonly toolCallId?: string;
  readonly childIndex?: number;
  readonly tool?: string;
  readonly args?: unknown;
  readonly argsSummary?: string;
  readonly result?: ToolResult;
  readonly stopReason?: string;
  readonly failure?: FailurePayload;
  readonly code?: string;
  readonly message?: string;
  readonly provider?: ProviderDetail;
  readonly subagentId?: string;
  readonly specialist?: string;
  readonly title?: string;
  readonly task?: string;
  readonly parentToolCallId?: string;
  readonly event?: AgentEvent;
  readonly status?: string;
  readonly summary?: string;
  readonly citations?: readonly DocRef[];
  readonly added?: readonly DocRef[];
}

export interface ProviderDetail {
  readonly status?: number;
  readonly type?: string;
  readonly code?: string;
  readonly param?: string;
  readonly requestId?: string;
}

export interface FailurePayload {
  readonly code?: string;
  readonly message?: string;
  readonly provider?: ProviderDetail;
}

export interface MessagePart {
  readonly kind: string;
  readonly text?: string;
  readonly toolCallId?: string;
  readonly tool?: string;
  readonly args?: unknown;
  readonly result?: ToolResult;
  readonly citations?: readonly DocRef[];
}

export interface StoredMessage {
  readonly role: string;
  readonly parts: readonly MessagePart[];
}

export interface PlanItem {
  readonly id: string;
  readonly label: string;
  readonly status: string;
}

/** The fields of a tool call's arguments, whatever they are. */
export const fields = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

export const words = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

const annotationsIn = (results: readonly unknown[]): Annotation[] =>
  results.filter(
    (item): item is Annotation =>
      fields(item).kind === "annotate.recorded" && typeof fields(item).documentId === "string",
  );

/** The documents one result cites: one for a single citation, several for a batch. */
export function annotations(result: ToolResult): Annotation[] {
  return annotationsIn(result.kind === "annotate.batch" ? list(result.items) : [result]);
}

/** The documents one result found or read. */
export function documentsIn(result: ToolResult | undefined): DocRef[] {
  switch (result?.kind) {
    case "search.results":
      return list(result.results) as DocRef[];
    case "document":
    case "document.byUrl":
      return result.ref ? [result.ref as DocRef] : [];
    case "search.batch":
    case "document.batch":
      return list(result.items).flatMap((item) => documentsIn(item as ToolResult));
    case "event_trail.built":
      return list(result.events).flatMap((event) => {
        const found = [event, ...list(fields(event).attachments)];
        return found.flatMap((item) => (fields(item).doc as DocRef | undefined) ?? []);
      });
    default:
      return [];
  }
}
