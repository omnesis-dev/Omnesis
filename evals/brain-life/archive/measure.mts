// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads, type ToolContext, type ToolHandle } from "@omnesis/agent";
import { toolResultHasErrors } from "@omnesis/agent/src/backend.js";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { relatedOriginals } from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { CLOCK, digest, type Archive, type Request, type Mark } from "./schema.mjs";
import { loadArchive, type Hybrid, type Loaded } from "./store.mjs";
import type { DocRef } from "@omnesis/core";

const contains = (s: string, literal: string) =>
  s.includes(literal) || s.includes(JSON.stringify(literal).slice(1, -1));

/** Use the real output budget, publication check, echo and accepted next
 * generation. Static search hits and unconfirmed reads cannot earn credit. */
export async function deliver(tool: ToolHandle, args: unknown, turn: ToolContext, echo = true) {
  const transport = new CodexReadDeliveries();
  const call = transport.begin("request", tool.name);
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const children: unknown[] = [];
  const start = performance.now();
  const pending = await tool.invoke(args, {
    ...turn,
    ...call.hooks,
    citationPublication: publication,
    onChildResult: (c) => children.push(c),
  });
  const published = publication.check?.() ?? pending;
  const packet = call.serialize(published, turn.timeZone);
  const ok = !toolResultHasErrors(packet.result);
  transport.acknowledge("request", {
    tool: tool.name,
    success: ok,
    status: ok ? "completed" : "failed",
    contentItems: [{ type: "inputText", text: echo ? packet.text : "interrupted" }],
  });
  transport.advance(true);
  const ms = performance.now() - start;
  return {
    ms,
    packet,
    ok,
    children: children.length,
    published: JSON.stringify([published, children]),
    checked: !!publication.check,
  };
}

function visibility(archive: Archive, text: string, proof: Mark[], refs: DocRef[]) {
  const containsMark = (m: Mark) => contains(text, m.text);
  const shown = archive.marks.filter(containsMark);
  const other = shown.filter((m) => m.kind === "proof" && !proof.includes(m));
  const loss = archive.originals.filter(
    (o) =>
      o.loss &&
      (contains(text, o.id) ||
        contains(text, o.body) ||
        (o.title.length >= 12 && contains(text, o.title)) ||
        shown.some((m) => m.documentId === o.id)),
  );
  return {
    bytes: Buffer.byteLength(text),
    ids: refs.filter((r) => contains(text, r.documentId)).map((r) => r.documentId),
    snippets: proof
      .filter(
        (m) =>
          containsMark(m) &&
          refs.some((r) => r.documentId === m.documentId && r.snippet?.includes(m.text)),
      )
      .map((m) => m.id),
    titles: proof
      .filter((m) =>
        refs.some((r) => r.documentId === m.documentId && r.title && contains(text, r.title)),
      )
      .map((m) => m.id),
    exposed: shown.filter((m) => m.kind === "incidental").map((m) => m.id),
    unrelated: other.map((m) => m.id),
    rivals: shown.filter((m) => m.kind === "rival").map((m) => m.id),
    withdrawn: loss.map((o) => o.id),
  };
}

function counters() {
  return {
    searches: 0,
    related: 0,
    neighbors: 0,
    snapshots: 0,
    fetches: 0,
    links: [] as string[],
    searchHits: [] as string[],
  };
}
async function exercise(w: Loaded, archive: Archive, q: Request, survey: boolean) {
  const turn: ToolContext = {
    sessionId: digest(q.text),
    messageId: "current",
    caller: { kind: "operator" },
    timeZone: "UTC",
  };
  const proof = archive.marks.filter((m) => q.proof.includes(m.id));
  const reads = new CitationReads();
  let metrics = counters();
  const read = createFetchManyTool({
    port: {
      ...w.documents,
      fetch: (...args) => {
        metrics.fetches++;
        return w.documents.fetch(...args);
      },
    },
    citationReads: reads,
  });
  const cite = createAnnotateManyTool({
    port: w.documents,
    citationReads: reads,
    checkOwnerQuotes: () => true,
    originalsCurrent: w.search.originalsCurrent,
  });
  async function confirms(mark: Mark, quote = mark.text) {
    const result = await cite.invoke(
      { annotations: [{ documentId: mark.documentId, quote }] },
      { ...turn, requireCitationRead: true },
    );
    return (
      result.kind === "annotate.batch" &&
      result.items[0]?.kind === "annotate.recorded" &&
      result.items[0].documentId === mark.documentId &&
      result.items[0].quote === quote
    );
  }
  const tool = recallTool(
    {
      ...w.search,
      originalSnapshot: (ids) => {
        metrics.snapshots++;
        return w.search.originalSnapshot!(ids);
      },
      search: async (input, signal) => {
        metrics.searches++;
        const res = await w.search.search(input, signal);
        metrics.searchHits.push(...res.results.map((r) => r.documentId));
        return res;
      },
    },
    read,
    () => true,
    async (ids, focus, signal) => {
      metrics.related++;
      const related = relatedOriginals(w.db, ids, focus, () => signal.throwIfAborted());
      metrics.neighbors += related.length;
      metrics.links.push(...related.map((r) => r.ref.documentId));
      return related;
    },
    () => CLOCK,
    reads,
  );
  async function step(isSurvey: boolean) {
    metrics = counters();
    const call = await deliver(
      tool,
      isSurvey ? { question: q.text, survey: true } : { question: q.text, limit: 6 },
      turn,
    );
    const { result, text } = call.packet;
    const items =
      result.kind === "document.batch"
        ? result.items.flatMap((x) => (x.kind === "document" ? [x] : []))
        : [];
    const refs = result.kind === "search.results" ? result.results : items.map((x) => x.ref);
    const kindOk = isSurvey ? result.kind === "search.results" : result.kind === "document.batch";
    const visible = visibility(archive, text, proof, refs);
    const event = visibility(archive, call.published, proof, refs);
    const good: string[] = [];
    const authorized: string[] = [];
    const unearned: string[] = [];
    const lost: string[] = [];
    const unverifiable: string[] = [];
    // Probe omitted passages in opened originals as well as every
    // required quote. These grading-only annotations never seed retrieval.
    const extra = isSurvey
      ? []
      : archive.marks.filter(
          (m) => !proof.includes(m) && items.some((x) => x.document.id === m.documentId),
        );
    for (const m of [...proof, ...extra]) {
      const read =
        items.some(
          (x) =>
            x.ref.documentId === m.documentId &&
            x.document.id === m.documentId &&
            x.document.content?.includes(m.text),
        ) &&
        contains(text, m.documentId) &&
        contains(text, m.text);
      const confirmed = await confirms(m);
      const required = proof.includes(m);
      if (confirmed && required) authorized.push(m.id);
      if (!isSurvey) {
        if (required && read && confirmed) good.push(m.id);
        if (required && read && !confirmed) lost.push(m.id);
        if (confirmed && !read) unearned.push(m.id);
        if (required && (await confirms(m, m.text + " (not recorded)"))) unverifiable.push(m.id);
      }
    }
    return {
      ...metrics,
      ...visible,
      ms: call.ms,
      eventBytes: event.bytes,
      hiddenInEvent: event.withdrawn,
      exposedInEvent: event.exposed,
      unrelatedInEvent: event.unrelated,
      rivalsInEvent: event.rivals,
      children: call.children,
      failed: !kindOk || !call.ok,
      unchecked: !!refs.length && !call.checked,
      good,
      unearned,
      lost,
      unverifiable,
      authorized,
      authority: digest(JSON.stringify(reads.snapshot(turn))),
      receipts: reads.snapshot(turn).map((r) => r.documentId),
    };
  }
  try {
    const direct = await step(false);
    const second = survey ? await step(true) : undefined;
    const additionalAuthority =
      !!second &&
      (direct.authority !== second.authority ||
        second.authorized.some((id) => !direct.authorized.includes(id)));
    // A separate, identically phrased production lookup is diagnostic. Its
    // pool must not seed the first call or affect the measured latency.
    const ordinary = await w.search.search({
      query: q.text,
      literal: true,
      originalsOnly: true,
      limit: 16,
      currentConversationId: turn.sessionId,
      timeZone: turn.timeZone,
    });
    const pool = ordinary.results.slice(0, 16);
    return {
      direct,
      second,
      additionalAuthority,
      pool: pool.map((r) => r.documentId),
      poolSnippet: proof
        .filter((m) =>
          pool.some((r) => r.documentId === m.documentId && r.snippet?.includes(m.text)),
        )
        .map((m) => m.id),
      poolTitle: proof
        .filter((m) => pool.some((r) => r.documentId === m.documentId && r.title))
        .map((m) => m.id),
      blockedInPool: pool
        .filter((r) => archive.originals.some((o) => o.loss && o.id === r.documentId))
        .map((r) => r.documentId),
    };
  } finally {
    reads.forgetTurn(turn);
  }
}
export type Trace = Awaited<ReturnType<typeof exercise>>;

async function controls(w: Loaded, q: string) {
  const reads = new CitationReads();
  const fetch = createFetchManyTool({ port: w.documents, citationReads: reads });
  let calls = 0;
  const search = {
    ...w.search,
    search: async (...args: Parameters<typeof w.search.search>) => {
      calls++;
      return w.search.search(...args);
    },
  };
  for (const enabled of [true, false]) {
    const tx: ToolContext = {
      sessionId: "refusal",
      messageId: String(enabled),
      caller: enabled ? { kind: "integration", slug: "visitor" } : { kind: "operator" },
    };
    const result = await recallTool(
      search,
      fetch,
      () => enabled,
      undefined,
      () => CLOCK,
      reads,
    ).invoke({ question: q, limit: 6 }, tx);
    if (
      result.kind !== "error" ||
      result.code !== "recall_unavailable" ||
      calls ||
      reads.snapshot(tx).length
    )
      throw Error("Refusal changed");
  }
}

export async function measure(archive: Archive, survey: boolean, hybrid?: Hybrid) {
  if (Date.now() !== CLOCK) throw Error("Use an isolated archive worker with the frozen clock");
  const w = await loadArchive(
    archive.originals,
    archive.requests.map((r) => r.text),
    hybrid,
  );
  try {
    await controls(w, archive.requests[0]!.text);
    const traces: Trace[] = [];
    for (const q of archive.requests) traces.push(await exercise(w, archive, q, survey));
    return { stats: w.stats(), refusals: 2, traces };
  } finally {
    await w.close();
  }
}
export type Run = Awaited<ReturnType<typeof measure>>;
