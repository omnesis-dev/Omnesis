// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { serializeToolResultForModel } from "@omnesis/agent";
import { compactEditingView, type KnowledgeNodeView } from "./node-view.js";
import { KnowledgeStorageError } from "./types.js";
import type { ToolContext } from "@omnesis/agent";
import type { KnowledgeReferenceView } from "./reference-reader.js";

type Delivery = ToolContext["structuredReadDelivery"];
type Progress = {
  cursor: string;
  version: string;
  compact: boolean;
  next: number;
  confirmed: boolean;
  firstOffer?: symbol;
};

// Use the same projection on every backend and across changes of delivery
// budget. Below one typical tool reply keep the convenient per-claim copy.
const LONG_EDITING_VIEW = 12_000;

/**
 * Only the next offset of an acknowledged prefix is retained. Never cache
 * page text in a cursor. Each continuation reads the current page again.
 * On a changed node or a changed audience we must start over.
 */
export class KnowledgeReadPages {
  private readonly reads = new Map<string, Progress>();

  hasEditingPrefix(id: string): boolean {
    return this.reads.has(JSON.stringify([id, true]));
  }

  read(
    view: KnowledgeNodeView | KnowledgeReferenceView,
    editing: boolean,
    cursor: string | undefined,
    delivery: Delivery,
    scope: () => string,
    remember: (pagedAudience?: string, firstOffer?: symbol) => void,
    timeZone?: string,
    offer?: symbol,
  ) {
    const reference = "ref" in view;
    const original = reference && view.ref.startsWith("source:");
    const key = reference ? JSON.stringify([view.ref]) : JSON.stringify([view.id, editing]);
    const active = this.reads.get(key);
    const resultType = reference ? "knowledge_reference" : "knowledge_fetch";
    const size = (data: object) =>
      serializeToolResultForModel({ kind: "structured", resultType, data }, { timeZone }).length;
    const audience = scope();
    const tagged = editing && !reference && (view.kind === "wiki" || view.kind === "root");
    // Bind the cursor to the full view, including verification-only changes.
    // Only an identical view can reuse the first part's markup check.
    const digest = (json: string) =>
      createHash("sha256").update(audience).update("\0").update(json).digest("hex");
    const full = cursor ? JSON.stringify(view) : undefined;
    const progress = cursor ? active : undefined;
    // Do not adopt an offer that arrived between parts, even if the
    // first part had none. A complete ordinary read is still valid.
    const firstOffer = progress ? progress.firstOffer : offer;
    if (
      cursor &&
      (!delivery || !full || progress?.cursor !== cursor || progress.version !== digest(full))
    )
      throw this.restart(reference);
    const initialSize = !cursor && tagged ? size(view) : undefined;
    const longReply = initialSize !== undefined && initialSize > LONG_EDITING_VIEW;
    const reply =
      tagged && (longReply || progress?.compact)
        ? compactEditingView(view, progress?.compact)
        : view;
    const replySize = () => (reply === view ? initialSize : undefined) ?? size(reply);
    const done = () => {
      if (scope() !== audience) return;
      if (this.reads.get(key) === active) this.reads.delete(key);
      remember(progress && tagged ? audience : undefined, firstOffer);
    };
    if (
      !delivery ||
      (!cursor &&
        (delivery.maxCharacters === Infinity ||
          ((!reference || view.text.length <= delivery.maxCharacters) &&
            replySize() <= delivery.maxCharacters)))
    ) {
      if (delivery) delivery.stage(reply, done);
      else done();
      return reply;
    }

    const json = reply === view && full ? full : JSON.stringify(reply);
    const start = progress?.next ?? 0;
    const next = randomUUID();
    // Source ranges use original-text offsets for discovery. A claim can
    // have a short assertion qualified by a much larger note. Page that
    // entire view so none of the qualifications are dropped.
    const body = original ? view.text : json;
    const part = (end: number) => {
      const nextCursor = end === body.length ? null : next;
      const text = body.slice(start, end);
      return original
        ? {
            ...view,
            text,
            contentRange: {
              offset: start,
              returnedCharacters: text.length,
              totalCharacters: body.length,
              truncated: start > 0 || end < body.length,
            },
            nextCursor,
          }
        : {
            ...(reference ? { ref: view.ref } : { id: view.id, editing }),
            revision: view.revision,
            offset: start,
            total: body.length,
            nextCursor,
            jsonPart: text,
          };
    };
    // Measure escaped text, the range and the cursor as one envelope.
    let end = Math.min(body.length, start + delivery.maxCharacters);
    while (end > start) {
      if (end < body.length && /[\uD800-\uDBFF]/u.test(body[end - 1] ?? "")) end--;
      const excess = size(part(end)) - delivery.maxCharacters;
      if (excess <= 0) break;
      // A plain string usually fits exactly on the next try. Avoid
      // overshooting when escapes make the suffix much larger on the wire.
      end -= Math.min(excess, Math.ceil((end - start) / 5));
    }
    if (end <= start)
      throw new KnowledgeStorageError(
        "reference_invalid",
        "The reply limit cannot fit this entry's metadata.",
      );
    const data = part(end);
    if (end === body.length) {
      delivery.stage(data, () => {
        if (progress && (!progress.confirmed || this.reads.get(key) !== progress)) return;
        done();
      });
    } else {
      this.stagePart(
        delivery,
        data,
        key,
        progress,
        {
          cursor: next,
          version: progress?.version ?? digest(reply === view ? json : JSON.stringify(view)),
          compact: reply !== view,
          next: end,
          confirmed: false,
          firstOffer,
        },
        scope,
        audience,
      );
    }
    return data;
  }

  // An echo lets the next invocation re-read this version. Only an ordered
  // delivery confirmation can extend the confirmed prefix. Hold no node or
  // editing snapshot in the callbacks for nonterminal parts.
  private stagePart(
    delivery: NonNullable<Delivery>,
    data: object,
    key: string,
    previous: Progress | undefined,
    part: Progress,
    scope: () => string,
    audience: string,
  ) {
    const expected = this.reads.get(key);
    let offered = false;
    const offer = () => {
      if (offered || this.reads.get(key) !== expected) return;
      offered = true;
      this.reads.delete(key);
      this.reads.set(key, part);
      if (this.reads.size > 16) this.reads.delete(this.reads.keys().next().value!);
    };
    delivery.stage(
      data,
      () => {
        if ((previous && !previous.confirmed) || scope() !== audience) return;
        offer();
        part.confirmed = offered;
      },
      offer,
    );
  }

  private restart(reference: boolean) {
    return new KnowledgeStorageError(
      "revision_conflict",
      reference
        ? "Reference or cursor changed. Repeat knowledge_reference with the same ref and no cursor."
        : "Page or cursor changed. Repeat knowledge_fetch with the same id and editing mode and no cursor.",
    );
  }
}
