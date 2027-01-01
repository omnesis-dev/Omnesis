// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

export const CLOCK = Date.parse("2026-12-12T12:00:00Z");
export const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
export type Medium = "letter" | "chat" | "note" | "event" | "scan" | "form";
type Relation =
  "replies-to" | "succeeds" | "accompanies" | "contains" | "calendar-event" | "part-of-thread";
type Loss = "removed" | "deleted";
type Kind = "detail" | "join" | "chain" | "revision" | "date" | "identity" | "absent" | "withdrawn";
export type Entry = [
  day: string,
  medium: Medium,
  title: string,
  body: string,
  edge?: [relation: Relation, target: number] | Loss,
];
export interface Group {
  key: string;
  kind: Kind;
  entries: Entry[];
  views: [language: string, question: string][];
}
export interface Original {
  id: string;
  source: string;
  at: string;
  medium: Medium;
  title: string;
  body: string;
  edge?: [relation: Relation, target: string];
  loss?: Loss;
}
export interface Mark {
  id: string;
  documentId: string;
  text: string;
  kind: "proof" | "rival" | "incidental";
}
export interface Request {
  key: string;
  kind: Kind;
  language: string;
  text: string;
  view: number;
  proof: string[];
  rivals: string[];
}
export interface Archive {
  originals: Original[];
  marks: Mark[];
  requests: Request[];
}

function opaque(value: string) {
  const hash = digest(value);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "a" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
}
const marker = /【([^【】〖〗〔〕]+)】|〔([^【】〖〗〔〕]+)〕|〖([^【】〖〗〔〕]+)〗/gu;
const annotated = /[【】〖〗〔〕]/u;
function unpack([day, medium, title, labeled, edge]: Entry): { doc: Original; marks: Mark[] } {
  const at = day + "T09:00:00.000Z";
  if (new Date(at).toISOString() !== at || Date.parse(at) > CLOCK)
    throw Error("Invalid archive date");
  const spans: Pick<Mark, "kind" | "text">[] = [];
  const body = labeled.replace(
    marker,
    (_match, proof?: string, rival?: string, incidental?: string) => {
      const text = proof ?? rival ?? incidental!;
      if (text !== text.trim() || text.length < 4 || text.length > 640)
        throw Error("Invalid marked text");
      spans.push({ text, kind: proof ? "proof" : rival ? "rival" : "incidental" });
      return text;
    },
  );
  if (!title.trim() || !body.trim() || annotated.test(body + title))
    throw Error("Unbalanced archive annotation");
  const id = opaque(JSON.stringify([day, medium, title, body]));
  const loss = typeof edge === "string" ? edge : undefined;
  const source = "archive:" + (loss === "removed" ? "sable" : medium);
  const marks = spans.map(({ kind, text }, n) => {
    if (body.indexOf(text) !== body.lastIndexOf(text))
      throw Error("A marked span must occur exactly once in its body");
    if (loss && kind === "proof") throw Error("Unavailable proof");
    return { id: id + "/" + n, documentId: id, text, kind };
  });
  return { doc: { id, source, at, medium, title, body, ...(loss ? { loss } : {}) }, marks };
}

/** Compile labels outside the indexed material. No story names, question
 * numbers, annotation delimiters or gold ordering enter the search store. */
export function compile(groups: readonly Group[], competition: readonly Entry[]): Archive {
  const originals: Original[] = competition.map((entry) => {
    const { doc, marks } = unpack(entry);
    if (marks.length || entry[4])
      throw Error("Unexpected labels or links on a background document");
    return doc;
  });
  const requests: Request[] = [];
  const marks: Mark[] = [];
  const keys = new Set<string>();
  for (const group of groups) {
    const { key, kind, views, entries } = group;
    if (
      keys.has(key) ||
      !key.trim() ||
      entries.length < 2 ||
      views.length < 2 ||
      new Set(views.map(([lang]) => lang)).size < 2
    )
      throw Error("Insufficient or duplicate group");
    keys.add(key);
    const docs = entries.map(unpack);
    const local = docs.flatMap((x) => x.marks);
    const proof = local.filter((m) => m.kind === "proof").map((m) => m.id);
    const rivals = local.filter((m) => m.kind === "rival").map((m) => m.id);
    const unavailable = docs.some((x) => x.doc.loss);
    const refusal = kind === "absent" || kind === "withdrawn";
    if (
      refusal === !!proof.length ||
      (kind === "withdrawn" && !unavailable) ||
      (kind === "absent" && !rivals.length)
    )
      throw Error("Check answerability, accessible proofs and controls");
    if (
      (kind === "join" || kind === "chain") &&
      new Set(local.filter((m) => m.kind === "proof").map((m) => m.documentId)).size < 2
    )
      throw Error("Independent evidence required for a join");
    for (const [i, { doc }] of docs.entries()) {
      const link = entries[i]![4];
      if (Array.isArray(link)) {
        if (!docs[link[1]] || i === link[1]) throw Error("Missing or self-referential target");
        doc.edge = [link[0], docs[link[1]]!.doc.id];
      }
      originals.push(doc);
    }
    for (const [view, [language, text]] of views.entries()) {
      if (
        !/^[a-z]{2}$/.test(language) ||
        text.length < 8 ||
        text.length > 380 ||
        annotated.test(text)
      )
        throw Error("Invalid question");
      requests.push({ key, kind, language, text, view, proof, rivals });
    }
    marks.push(...local);
  }
  if (
    !requests.length ||
    new Set(requests.map((r) => r.text)).size !== requests.length ||
    new Set(originals.map((o) => o.id)).size !== originals.length ||
    new Set(originals.map((o) => o.body)).size !== originals.length
  )
    throw Error("Duplicate query or document");
  for (const mark of marks) {
    if (originals.some((o) => o.id !== mark.documentId && o.body.includes(mark.text)))
      throw Error("A marked span also occurs in another document");
  }
  // A hash permutation breaks author ordering and keeps controls interleaved.
  originals.sort((a, b) => a.id.localeCompare(b.id));
  requests.sort((a, b) => digest(a.text).localeCompare(digest(b.text)));
  return { originals, marks, requests };
}
