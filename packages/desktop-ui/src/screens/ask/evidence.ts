// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  annotations,
  type DocRef,
  type RecordRef,
  type StoredMessage,
  type ToolResult,
} from "./events.js";

export interface Quote {
  readonly text: string;
  readonly author?: string;
  readonly own: boolean;
  readonly note?: string;
}

export interface CitedDocument {
  readonly ref: DocRef;
  readonly note?: string;
  readonly quotes: readonly Quote[];
}

export type Evidence =
  | { readonly key: string; readonly at: number | undefined; readonly document: CitedDocument }
  | { readonly key: string; readonly at: number | undefined; readonly record: RecordRef };

const SELF = new Set(["you", "me", "myself", "i", "self"]);

/** Everything a conversation cites, in the order it happened. */
export class EvidenceList {
  readonly #documents = new Map<string, CitedDocument>();
  readonly #records = new Map<string, RecordRef>();
  #sorted: readonly Evidence[] | undefined;

  get items(): readonly Evidence[] {
    this.#sorted ??= [
      ...[...this.#documents].map(([key, document]) => ({ key, at: document.ref.ts, document })),
      ...[...this.#records].map(([key, record]) => {
        const at = Date.parse(record.semanticTime ?? "");
        return { key, at: Number.isNaN(at) ? undefined : at, record };
      }),
    ].sort(
      (left, right) =>
        (left.at ?? Infinity) - (right.at ?? Infinity) || left.key.localeCompare(right.key),
    );
    return this.#sorted;
  }

  get empty(): boolean {
    return this.#documents.size === 0 && this.#records.size === 0;
  }

  add(result: ToolResult): void {
    for (const { documentId, ref, quote, quoteAuthor, quoteIsSelf, note } of annotations(result)) {
      const known = this.#documents.get(documentId);
      const source = known?.ref ?? ref;
      if (!source) continue;
      const own = quoteIsSelf ?? SELF.has(quoteAuthor?.trim().toLowerCase() ?? "");
      this.#documents.set(documentId, {
        ref: source,
        note: quote === undefined ? (note ?? known?.note) : known?.note,
        quotes: [
          ...(known?.quotes ?? []),
          ...(quote === undefined ? [] : [{ text: quote, author: quoteAuthor, own, note }]),
        ],
      });
      this.#sorted = undefined;
    }
    if (result.kind === "cite_record.recorded" && typeof result.recordKey === "string") {
      this.#records.set(result.recordKey, result as unknown as RecordRef);
      this.#sorted = undefined;
    }
  }

  /** Documents known only by reference, from reports that carry their sources in one list. */
  addReferences(references: readonly DocRef[]): void {
    for (const ref of references) {
      if (this.#documents.has(ref.documentId)) continue;
      this.#documents.set(ref.documentId, { ref, quotes: [] });
      this.#sorted = undefined;
    }
  }

  addMessages(messages: readonly StoredMessage[]): void {
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.kind === "tool_result" && part.result) this.add(part.result);
        if (part.kind === "report_artifact") this.addReferences(part.citations ?? []);
      }
    }
  }

  /** Adds what an earlier part of the conversation cited, keeping the order it was said in. */
  addEarlier(earlier: EvidenceList): void {
    for (const [id, before] of earlier.#documents) {
      const known = this.#documents.get(id);
      this.#documents.set(id, {
        ref: known?.ref ?? before.ref,
        note: known?.note ?? before.note,
        quotes: [...before.quotes, ...(known?.quotes ?? [])],
      });
    }
    for (const [key, record] of earlier.#records) {
      if (!this.#records.has(key)) this.#records.set(key, record);
    }
    this.#sorted = undefined;
  }
}
