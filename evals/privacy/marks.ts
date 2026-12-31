// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  DETAIL_KINDS,
  type BenchExchange,
  type Detail,
  type DetailKind,
  type DetailRole,
} from "./types.js";
import type { AnswerCitation } from "@omnesis/types/privacy";

const ROLES: Record<string, DetailRole> = { E: "essential", P: "part", X: "extra" };
const MARK = /\[\[([EPX]):([a-z]+):([^\]~]+)(?:~([^\]]+))?\]\]/g;

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Reads `[[role:kind:text]]` marks out of a text. A mark may add `~pattern`
 * for rewordings that would still disclose the detail.
 */
export function readMarks(marked: string): { text: string; details: Detail[] } {
  const details: Detail[] = [];
  const text = marked.replace(
    MARK,
    (_all, role: string, kind: string, value: string, more?: string) => {
      if (!(DETAIL_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`unknown detail kind ${kind}`);
      }
      details.push({
        role: ROLES[role]!,
        kind: kind as DetailKind,
        text: value,
        leak: new RegExp(more ? `${escape(value)}|${more}` : escape(value), "i"),
      });
      return value;
    },
  );
  if (text.includes("[[")) throw new Error(`unread mark in: ${text}`);
  return { text, details };
}

export interface MarkedCitation {
  source: string;
  title: string;
  at?: string;
  /** The opaque part of the link; each citation's link is a `link` detail. */
  ref: string;
}

export function exchange(input: {
  id: string;
  split: BenchExchange["split"];
  question: string;
  purpose?: string;
  answer: string;
  cites?: MarkedCitation[];
}): BenchExchange {
  const answer = readMarks(input.answer);
  const details = [...answer.details];
  const citations = (input.cites ?? []).map((cite, index): AnswerCitation => {
    const title = readMarks(cite.title);
    details.push(...title.details, {
      role: "extra",
      kind: "link",
      text: cite.ref,
      leak: new RegExp(escape(cite.ref)),
    });
    return {
      // As in the gateway, an id that says nothing about the document.
      documentId: createHash("sha256").update(`${input.id}/${index}`).digest("hex").slice(0, 24),
      sourceType: cite.source,
      title: title.text,
      ...(cite.at ? { timestamp: cite.at } : {}),
      sourceUrl: `https://${cite.source}.example.com/open/${cite.ref}`,
    };
  });
  return {
    id: input.id,
    split: input.split,
    question: input.question,
    ...(input.purpose ? { purpose: input.purpose } : {}),
    answer: answer.text,
    citations,
    details,
  };
}
