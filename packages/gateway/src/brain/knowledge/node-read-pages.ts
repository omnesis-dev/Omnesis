// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { KnowledgeStorageError } from "./types.js";
import type { ToolContext } from "@omnesis/agent";
import type { KnowledgeNodeView } from "./node-view.js";

type Delivery = ToolContext["structuredReadDelivery"];
type Progress = { cursor: string; version: string; next: number };

/**
 * Only the next offset of an acknowledged prefix is retained. Never cache
 * page text in a cursor. Each continuation reads the current page again.
 * On a changed node or a changed audience we must start over.
 */
export class KnowledgeNodePages {
  private readonly reads = new Map<string, Progress>();

  read(
    view: KnowledgeNodeView,
    editing: boolean,
    cursor: string | undefined,
    delivery: Delivery,
    scope: () => string,
    remember: () => void,
  ) {
    const key = JSON.stringify([view.id, editing]);
    const size = (data: object) =>
      JSON.stringify({ kind: "structured", resultType: "knowledge_fetch", data }).length;
    const audience = scope();
    const done = () => {
      if (scope() !== audience) return;
      this.reads.delete(key);
      remember();
    };
    if (!delivery || (!cursor && size(view) <= delivery.maxCharacters)) {
      if (cursor) throw this.restart();
      if (delivery) delivery.stage(view, done);
      else done();
      return view;
    }

    // On long pages the plain text duplicates the markdown. The cursor
    // fixes the exact serialized view, including verification-only changes.
    const { plainText: _plainText, ...compact } = view;
    if (!cursor && size(compact) <= delivery.maxCharacters) {
      delivery.stage(compact, done);
      return compact;
    }
    const json = JSON.stringify(compact);
    const version = createHash("sha256").update(audience).update("\0").update(json).digest("hex");
    const progress = cursor ? this.reads.get(key) : undefined;
    if (cursor && (progress?.cursor !== cursor || progress.version !== version))
      throw this.restart();
    const start = progress?.next ?? 0;
    const next = randomUUID();
    const header = {
      id: view.id,
      revision: view.revision,
      editing,
      offset: start,
      total: json.length,
      nextCursor: next,
      jsonPart: "",
    };
    // A substring of valid JSON needs at most two characters per code
    // unit when escaped as a string, except a split surrogate pair.
    const capacity = delivery.maxCharacters - size(header);
    let end = Math.min(json.length, start + capacity);
    while (
      end > start &&
      size({ ...header, jsonPart: json.slice(start, end) }) > delivery.maxCharacters
    )
      end = start + Math.floor((end - start) * 0.8);
    if (end < json.length && /[\uD800-\uDBFF]/u.test(json[end - 1] ?? "")) end--;
    if (end <= start)
      throw new KnowledgeStorageError("reference_invalid", "No space for a knowledge page part");
    const data = {
      ...header,
      nextCursor: end === json.length ? null : next,
      jsonPart: json.slice(start, end),
    };
    delivery.stage(data, () => {
      if ((progress && this.reads.get(key) !== progress) || scope() !== audience) return;
      if (end === json.length) return done();
      this.reads.delete(key);
      this.reads.set(key, { cursor: next, version, next: end });
      if (this.reads.size > 16) this.reads.delete(this.reads.keys().next().value!);
    });
    return data;
  }

  private restart() {
    return new KnowledgeStorageError(
      "revision_conflict",
      "Page or cursor changed. Repeat knowledge_fetch with the same id and editing mode and no cursor.",
    );
  }
}
