// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { MAX_RENDERED_REPLY_BYTES, shortReplyText } from "./reply-content.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { isDistinctRoutingReference, isRoutingReference, routingTerms } from "./routing-terms.js";
import { routedFieldComparison, routingTransition } from "./routing-values.js";
import type { originalHeader } from "./reply-links.js";
import type Database from "better-sqlite3";

// A one-word answer can arrive through another channel before the
// question exists. Never rely on a year, a bare number or competing codes.
export function referenceSubject(terms: readonly string[]) {
  const [code, other] = terms.filter(isRoutingReference);
  if (other || !code || !isDistinctRoutingReference(code)) return;
  const topic = terms.filter((t) => /^\p{L}{4,}$/u.test(t));
  return topic.length >= 2 ? { code, topic } : undefined;
}

const recent = `
  SELECT g.subject_id AS id,g.input_revision AS revision FROM (
    SELECT subject_id,input_revision,reconsider_at
    FROM knowledge_discovery_coverage INDEXED BY knowledge_coverage_organization
    WHERE phase='organization' AND policy_version=? AND status='gated'
    ORDER BY reviewed_at DESC,subject_id DESC LIMIT 32
  ) g CROSS JOIN documents d ON d.id=g.subject_id
  WHERE g.reconsider_at IS NOT 0 AND octet_length(d.title)<=512
    AND octet_length(d.content)<=${MAX_RENDERED_REPLY_BYTES}`;

/** Share one recent window across a cue batch. Only open a possible
 * answer after checking both the reference and the subject. A second
 * plausible record blocks the shortcut. */
export function screenedMessageReader(
  db: Database.Database,
  header: ReturnType<typeof originalHeader>,
) {
  // Leave partial replay stores to their original review schedule.
  if (
    !db
      .prepare(
        `SELECT 1 FROM sqlite_schema WHERE name='knowledge_coverage_organization'
      AND 3=(SELECT COUNT(*) FROM pragma_table_info('documents') WHERE name IN ('title','source_created_at','content'))`,
      )
      .get()
  )
    return () => undefined;
  const read = db.prepare<[string], { title: string; at: string | null }>(`
    SELECT title,source_created_at AS at FROM documents
    WHERE id=? AND octet_length(title)<=512 AND octet_length(source_created_at)<=64`);
  function lookup(id: string) {
    const row = read.get(id);
    const labels = row && referenceSubject(routingTerms(row.title));
    return row && labels && { id, ...labels, title: row.title, at: Date.parse(row.at ?? "") };
  }
  function readRecent() {
    return db
      .prepare<[string], { id: string; revision: string }>(recent)
      .all(KNOWLEDGE_DISCOVERY_POLICY)
      .flatMap(({ id, revision }) => (header(id)?.revision === revision ? (lookup(id) ?? []) : []));
  }
  let candidates: ReturnType<typeof readRecent> | undefined;
  return (parent: string, asked?: NonNullable<ReturnType<typeof referenceSubject>>) => {
    const request = lookup(parent);
    if (!request || (asked && request.code !== asked.code)) return;
    const topics = asked ? request.topic.filter((t) => asked.topic.includes(t)) : request.topic;
    if (topics.length < 2) return;
    candidates ??= readRecent();
    const [first, second] = candidates.filter(
      (row) =>
        row.code === request.code &&
        row.at > request.at &&
        topics.filter((t) => row.topic.includes(t)).length >= 2,
    );
    if (!first || second) return;
    const content = db
      .prepare<[string, number], string>(
        "SELECT content FROM documents WHERE id=? AND octet_length(content)<=?",
      )
      .pluck()
      .get(first.id, MAX_RENDERED_REPLY_BYTES);
    if (!content) return;
    const body = shortReplyText(first.title, content);
    if (!body || /[<>“”«»"„\r\n]/u.test(body)) return;
    return { id: first.id, code: request.code, body, rendered: content.startsWith("# ") };
  };
}

export function earlierReferenceReader(
  db: Database.Database,
  header: ReturnType<typeof originalHeader>,
) {
  const find = screenedMessageReader(db, header);
  return (
    asked: NonNullable<ReturnType<typeof referenceSubject>>,
    parent: string,
    statement?: string,
  ) => {
    const first = find(parent, asked);
    if (!first) return;
    const { body } = first;
    if (statement !== undefined) {
      // A matching reference alone says nothing about a settled fact.
      // Use only a change the ordinary matcher can also recognize.
      return routedFieldComparison(body, new Set([asked.code]), true)?.(statement) === "different"
        ? first
        : undefined;
    }
    const word = body.replace(/[.!。！]$/u, "");
    return word && routingTransition.exec(word)?.[0] === word ? first : undefined;
  };
}
