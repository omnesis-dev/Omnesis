// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { z } from "zod";
import { AgentSession, dispatchContext } from "@omnesis/agent";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { withoutOwnerContext } from "@omnesis/gateway/src/agent/optional-context.js";
import { prepareTurnContext } from "@omnesis/gateway/src/agent/turn-context.js";
import { prepareDecisionPayloadErasureReader } from "@omnesis/gateway/src/brain/decision-payload.js";
import {
  KNOWLEDGE_CONTEXT_READS,
  readOwnerOrientation,
  readPageNote,
} from "@omnesis/gateway/src/brain/knowledge/context-reads.js";
import { directReadPort } from "@omnesis/gateway/src/scheduler/read-port.js";
import type { Library } from "./publish.mjs";

const owner = { kind: "operator" } as const;
const refs = (text: string) => text.match(/wiki:[A-Za-z0-9_-]+/gu) ?? [];
const statement = z.object({ statement: z.string() });
const assertion = z.object({ claim: z.string(), context: z.object({ pageTitle: z.string() }) });
const projected = z.object({
  content: z.string(),
  knowledgeContext: z.object({
    nodeId: z.string(),
    validity: z.literal("current"),
    answerPolicy: z.object({ mode: z.literal("verified_support") }),
    verifiedSupport: z.array(z.object({ ref: z.string(), text: z.string() })),
  }),
});

/** An apparently correct title is insufficient if the projection or its
 * authorization to use the exact claim changed between routing and fetch. */
export function checkPage(document: unknown, ref: string, title: string, facts: string[]) {
  const { content, knowledgeContext: view } = projected.parse(document);
  if (
    "wiki:" + view.nodeId !== ref ||
    !content.endsWith(facts.join("\n\n")) ||
    view.verifiedSupport.length !== facts.length ||
    view.verifiedSupport.some((proof, i) => {
      const value = statement.parse(JSON.parse(proof.text));
      const claim = assertion.parse(JSON.parse(value.statement));
      return (
        proof.ref !== ref + "#claim:entry" + i ||
        claim.claim !== facts[i] ||
        claim.context.pageTitle !== title
      );
    })
  )
    throw Error("Unavailable or stale hint");
}

export type Observation = {
  offered: number[];
  named: number[];
  standing: number[];
  noteBytes: number;
  sql: number;
  namedSql: number;
  readMs: number;
};

/** Read the actual message at the backend boundary, without executing an
 * answer or a tool. Measure statement counts on a separate SQLite handle.
 * No SQL or bound values leave the handle. */
export async function observe(lib: Library, questions: string[]): Promise<Observation[]> {
  const { db, active } = lib;
  const reads = directReadPort(KNOWLEDGE_CONTEXT_READS, db);
  const erasure = prepareDecisionPayloadErasureReader(db);
  const port = createGatewayDocumentPort(db);
  const pending = lib.pending();
  const slot = (ref: string) => {
    const page = active.get(ref);
    if (!page) throw Error("Unexpected reference");
    return page[2];
  };
  async function dispatch(question: string) {
    let observed: { note: string; system: string } | undefined;
    let materialized: string | undefined;
    let requested = false;
    const session = new AgentSession({
      sessionId: "owner",
      caller: owner,
      timeZone: "UTC",
      systemPrompt: "",
      tools: [],
      backend: {
        name: "scripted",
        model: "scripted",
        async *runTurn(input) {
          const context = input[dispatchContext];
          const check = context?.guardStart?.();
          const bound = context?.read(check);
          const note = bound?.modelNote ?? "";
          if (
            observed ||
            input.history.length ||
            input.caller?.kind !== "operator" ||
            !bound ||
            bound.userMessage !== input.userMessage ||
            input.userMessage !== (note ? question + "\n\n" + note : question) ||
            context?.sourcePassages ||
            !check?.()
          )
            throw Error("Unexpected owner context");
          observed = { note, system: bound.systemPrompt };
          yield {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "end_turn",
            },
          };
        },
      },
    });
    const prepareContext = prepareTurnContext(
      {
        contextErasureGeneration: erasure,
        ownerClock: lib.clock,
        ownerOrientation: {
          dataVersion: () => Number(db.prepare("PRAGMA data_version").pluck().get()),
          settings: () => ({ rootMaxChars: 2000, excludedSources: [] }),
          read: (request, signal) => {
            requested = true;
            return readOwnerOrientation(reads, request, signal);
          },
        },
        namedPagesNote: async (text, suggest, signal) => {
          requested = true;
          if (text !== question || !suggest) throw Error("Unexpected audience");
          materialized = await readPageNote(reads, text.slice(0, 8192), suggest, signal);
          return materialized;
        },
      },
      owner,
      question,
      (f) => f === "brain",
      "UTC",
    );
    const end = await session.send(question, { prepareContext }).completion;
    if (end.stopReason !== "end_turn" || !observed) throw Error("Failed owner read");
    const { note, system } = observed;
    if (withoutOwnerContext(question)) {
      if (requested || note || refs(system).length) throw Error("Unexpected personal context");
      return { note, standing: [], offered: [] };
    }
    if (note !== materialized) throw Error("Missing materialized note");
    const chosen = refs(note);
    const standing = [...new Set(refs(system))].map(slot);
    if (
      !standing.length ||
      chosen.length > 3 ||
      new Set(chosen).size !== chosen.length ||
      !!note !== !!chosen.length ||
      [...active.values()].some((p) => p[4].some((s) => note.includes(s) || system.includes(s)))
    )
      throw Error("Unrecognized page note");
    for (const ref of chosen) {
      const page = active.get(ref)!;
      const title = page[3];
      const opened = await port.fetch(ref);
      checkPage(opened?.document, ref, title, page[4]);
      if (
        opened?.ref.title !== title ||
        ![JSON.stringify({ title, ref }), JSON.stringify({ ref, title })].some((row) =>
          note.includes(row),
        )
      )
        throw Error("Mismatched hint title");
    }
    return { note, standing, offered: chosen.map(slot) };
  }
  let count = 0;
  const traced = new Database(db.serialize(), {
    verbose: () => {
      count++;
    },
  });
  try {
    traced.pragma("query_only = ON");
    const trace = directReadPort(KNOWLEDGE_CONTEXT_READS, traced);
    const results: Observation[] = [];
    const notes: string[] = [];
    for (const q of questions) {
      const { note, standing, offered } = await dispatch(q);
      // An intentional opt-out has no directory, query, timing pass or note.
      // Don't let a withheld read masquerade as an opt-out on other messages.
      if (!standing.length) {
        results.push({
          offered,
          named: [],
          standing,
          noteBytes: 0,
          sql: 0,
          namedSql: 0,
          readMs: 0,
        });
        notes.push(note);
        continue;
      }
      count = 0;
      const check = await readPageNote(trace, q, true, new AbortController().signal);
      const sql = count;
      count = 0;
      const named = refs(await readPageNote(trace, q, false, new AbortController().signal)).map(
        slot,
      );
      const namedSql = count;
      if (
        note !== check ||
        !sql ||
        !namedSql ||
        offered.some((id) => pending.has(id) && !named.includes(id))
      )
        throw Error("Mismatched dispatch or pending cue");
      results.push({
        offered,
        named,
        standing,
        noteBytes: Buffer.byteLength(note),
        sql,
        namedSql,
        readMs: 0,
      });
      notes.push(note);
    }
    // Round-robin, reverse, round-robin. Verify identity after every timed
    // read. Exclude tracing, document fetches, orchestration and score logic.
    const times = questions.map(() => [] as number[]);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < questions.length; i++) {
        const j = pass === 1 ? questions.length - i - 1 : i;
        if (!results[j]!.sql) continue;
        const signal = new AbortController().signal;
        const start = performance.now();
        const note = await readPageNote(reads, questions[j]!, true, signal);
        times[j]!.push(performance.now() - start);
        if (note !== notes[j]) throw Error("Unstable route");
      }
    }
    for (const [i, t] of times.entries())
      if (t.length) results[i]!.readMs = t.sort((a, b) => a - b)[1]!;
    return results;
  } finally {
    traced.close();
  }
}
