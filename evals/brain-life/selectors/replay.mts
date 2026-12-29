// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads, dispatchContext } from "@omnesis/agent";
import { SourcePassageDelivery } from "@omnesis/agent/src/source-passage-delivery.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { deleteDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import {
  createGatewayDocumentPort,
  createGatewaySearchPort,
} from "@omnesis/gateway/src/agent/ports.js";
import { ReturningEvidence } from "@omnesis/gateway/src/agent/returning-evidence.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import {
  prepareTurnContext,
  type TurnContextReads,
} from "@omnesis/gateway/src/agent/turn-context.js";
import { prepareDecisionPayloadErasureReader } from "@omnesis/gateway/src/brain/decision-payload.js";
import { KNOWLEDGE_CONTEXT_READS as reader } from "@omnesis/gateway/src/brain/knowledge/context-reads.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  getKnowledgeNode,
  knowledgeClaimFingerprint,
  recordKnowledgeSourceChange,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { PreemptBuffer } from "@omnesis/gateway/src/scheduler/preempt.js";
import { publishPage, writeSource, type Source } from "../awareness/replay.mjs";
import { questions, type Scene } from "./catalog.mjs";

const owner = { kind: "operator" } as const;
const hour = 3600000;
const account = (i: number) => "example-notes:desk" + i;

export async function replay(scene: Scene) {
  const [docs, [prior, warm], , change] = scene;
  const db = createFreshTestMemoryDatabase();
  try {
    let now = Date.parse("2026-05-13T14:30:00Z") + (change === "midnight" ? 8 * hour : 0);
    const rows = new Map<number, Source & { body: string }>();
    const excluded: string[] = [];
    function put(slot: number, label: string, at: number) {
      const title = docs[slot]?.[0] ?? "Life overview";
      const previous = rows.get(slot);
      const source = writeSource(
        db,
        {
          form: "page",
          title,
          id: "item" + slot,
          source: account(slot),
          label,
          date: new Date(at).toISOString(),
        },
        at,
        previous,
      );
      if (slot >= 0) rows.set(slot, { ...source, body: label });
      if (docs[slot]?.[2] === "note") return;
      const ref = "source:" + source.id;
      const revision = readKnowledgeSourceRevision(db, source.id);
      if (!revision) throw Error("Missing evidence");
      const id = slot < 0 ? "overview" : "subject" + slot;
      const input = {
        id,
        title,
        kind: slot < 0 ? ("root" as const) : ("wiki" as const),
        expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
        inputVersions: { [ref]: revision },
        markdown: '<claim id="item" refs="' + ref + '">' + label + "</claim>",
      };
      const claim = parseClaimMarkup(input.markdown).claims[0]!;
      const fingerprint = knowledgeClaimFingerprint(
        claim,
        input.inputVersions,
        undefined,
        knowledgeClaimContexts(input).get("item"),
      );
      publishPage(
        db,
        {
          ...input,
          claims: [
            {
              id: "item",
              verification: { status: "verified", verifier: CONTEXTUAL_VERIFIER, fingerprint },
            },
          ],
        },
        at,
      );
    }
    function settle() {
      const updates = prepareKnowledgeCues(db);
      if (publishKnowledgeCues(db, updates) !== updates.length || prepareKnowledgeCues(db).length)
        throw Error("Pending publication");
    }
    put(-1, "I collect postcards of disused observatories.", now - 36 * hour);
    for (const [i, [, body]] of docs.entries())
      if (change !== "arrival" || i !== docs.length - 1)
        put(i, body, now - (docs.length - i) * hour);
    settle();
    const port = createGatewayDocumentPort(db);
    const { originalsCurrent } = createGatewaySearchPort(
      {} as Parameters<typeof createGatewaySearchPort>[0],
      undefined,
      db,
    );
    const signal = new PreemptBuffer().share();
    const reads: TurnContextReads = {
      contextErasureGeneration: prepareDecisionPayloadErasureReader(db),
      ownerClock: () => now,
      namedPagesNote: (text, suggest) => reader.knowledgePageNote(db, text, suggest, signal),
      ownerOrientation: {
        originalFence: originalFence(db),
        dataVersion: () => Number(db.prepare("SELECT total_changes()").pluck().get()),
        settings: () => ({ rootMaxChars: 2000, excludedSources: [...excluded] }),
        read: async (request) => reader.knowledgeOwnerOrientation(db, request, signal),
      },
    };
    const begin = (cache: ReturningEvidence, text: string, citations: CitationReads) =>
      cache.begin({
        callerId: "operator",
        text,
        reads,
        citations,
        documents: port,
        allowed: () => true,
        timeZone: "UTC",
      });

    const old = rows.get(prior)!;
    // Train two independent memories on the same successful lookup. The
    // first follow-up must never inform the second.
    async function teach() {
      const cache = new ReturningEvidence(),
        citationReads = new CitationReads();
      const observer = begin(cache, warm, citationReads);
      const turn = { sessionId: "earlier", messageId: "prior", caller: owner };
      const documentId = old.id;
      const fetched = await createFetchManyTool({ port, citationReads }).invoke(
        { documents: [{ documentId }] },
        turn,
      );
      const result = await createAnnotateManyTool({
        port,
        citationReads,
        originalsCurrent,
        checkOwnerQuotes: () => true,
      }).invoke({ annotations: [{ documentId, quote: old.body }] }, turn);
      const item = result.kind === "annotate.batch" ? result.items[0] : undefined;
      if (
        fetched.kind !== "document.batch" ||
        item?.kind !== "annotate.recorded" ||
        item.quote !== old.body ||
        !citationReads.deliveredSourceRevision(turn, documentId)
      )
        throw Error("Invalid training citation");
      observer?.observe({
        type: "agent.tool.result",
        payload: { ...turn, toolCallId: "read", durationMs: 1, result: fetched },
      });
      observer?.observe({
        type: "agent.tool.result",
        payload: { ...turn, toolCallId: "cite", durationMs: 1, result },
      });
      observer?.observe({
        type: "agent.citation",
        payload: { ...turn, toolCallId: "cite", documentId, quote: item.quote, ref: item.ref },
      });
      observer?.observe({
        type: "agent.message.end",
        payload: { ...turn, stopReason: "end_turn" },
      });
      citationReads.forgetTurn(turn);
      return { cache, eligible: !!observer };
    }
    const learned = [await teach(), await teach()];
    await new Promise<void>((resolve) => setImmediate(resolve));
    now += change === "hours" ? 7 * hour : change === "midnight" ? 3 * hour : 300000;
    if (change === "withdraw") {
      const removed = deleteDocuments(db, "example-studio", account(prior), ["item" + prior]);
      if (!removed.includes(old.id)) throw Error("Invalid withdrawal");
      recordKnowledgeSourceChange(
        db,
        { documentId: old.id, contentHash: old.hash, deleted: true },
        now,
      );
    }
    if (change === "exclude") excluded.push(account(prior));
    if (Array.isArray(change)) put(prior, change[1], now);
    if (change === "arrival") put(docs.length - 1, docs.at(-1)![1], now);
    settle();
    async function ask(cache: ReturningEvidence, text: string) {
      const citations = new CitationReads();
      const route = begin(cache, text, citations);
      const turn = { sessionId: "new", messageId: "first" };
      const context = await prepareTurnContext(
        reads,
        owner,
        text,
        (f) => f === "brain",
        "UTC",
        route,
      )!(new AbortController().signal, turn);
      const read = () => ({ systemPrompt: context.systemPromptSection ?? "", userMessage: text });
      const delivery = new SourcePassageDelivery({
        ...turn,
        caller: owner,
        history: [],
        tools: [],
        ...read(),
        [dispatchContext]: { ...context, read },
      });
      const base = read().systemPrompt;
      const guard = context.guardStart?.();
      delivery.bind(base, "count");
      const prompt = delivery.bind(base, "generate");
      if (guard && !guard()) throw Error("Invalid immutable snapshot");
      delivery.confirm(true);
      const visible: number[] = [],
        opened: number[] = [],
        proof: number[] = [];
      let invalid = false;
      const count = (s: string, b: string) =>
        Math.max(s.split(b).length, s.split(JSON.stringify(b).slice(1, -1)).length) - 1;
      const input = prompt + "\n" + (context.modelNote ?? "");
      for (const [i, { id, body }] of rows) {
        const shown = count(input, body) > 0;
        if (shown) visible.push(i);
        const grant = citations.deliveredSourceRevision(turn, id);
        if (grant || count(prompt, body) > count(base, body)) opened.push(i);
        const actual = await port.fetch(id);
        const accepted = actual && citations.resolve(turn, actual, body)?.quote === body;
        if (!grant && !accepted) continue;
        if (shown && grant && grant === readKnowledgeSourceRevision(db, id) && accepted)
          proof.push(i);
        else invalid = true;
      }
      const stale =
        (Array.isArray(change) || change === "withdraw" || change === "exclude") &&
        count(input, old.body) > 0;
      citations.forgetTurn(turn);
      return { visible, opened, proof, invalid, stale, reused: !!route?.prepare };
    }
    const out = [];
    for (const [i, q] of questions(scene).entries())
      out.push({
        fresh: await ask(new ReturningEvidence(), q),
        trained: await ask(learned[i]!.cache, q),
        eligible: learned[i]!.eligible,
      });
    return out;
  } finally {
    db.close();
  }
}
export type Observation = Awaited<ReturnType<typeof replay>>[number]["fresh"];
