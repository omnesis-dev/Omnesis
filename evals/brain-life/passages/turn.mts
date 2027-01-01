// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads, type DocumentPortResult } from "@omnesis/agent";
import { createAnnotateTool } from "@omnesis/agent/src/tools/annotate.js";
import { dispatchContext, type TurnInput } from "@omnesis/agent/src/backend.js";
import { SourcePassageDelivery } from "@omnesis/agent/src/source-passage-delivery.js";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { ReturningEvidence } from "@omnesis/gateway/src/agent/returning-evidence.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import {
  prepareTurnContext,
  type TurnContextReads,
} from "@omnesis/gateway/src/agent/turn-context.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { namedPagesNote } from "@omnesis/gateway/src/brain/knowledge/page-directory.js";
import { now, type Store } from "./library.mjs";

export const races = ["before", "counted", "queued", "inFlight", "received", "declined"] as const;
export type Phase = (typeof races)[number] | "ordinary";
const turn = { sessionId: "study", messageId: "opening" };
const caller = { kind: "operator" } as const;

// No answers, reference passages or rankings are inputs to the owner turn.
export async function generate(
  { db, edit, ids }: Store,
  text: string,
  phase: Phase,
  orientation: typeof captureOwnerOrientation = captureOwnerOrientation,
  instant = now,
) {
  if (phase === "before") edit();
  const citations = new CitationReads();
  const raw = createGatewayDocumentPort(db);
  let fetches = 0;
  const documents = {
    ...raw,
    fetch: (...params: Parameters<typeof raw.fetch>) => {
      fetches++;
      return raw.fetch(...params);
    },
  };
  const reads: TurnContextReads = {
    ownerClock: () => instant,
    contextErasureGeneration: () => 0,
    namedPagesNote: (message, suggest) => namedPagesNote(db, message, suggest),
    ownerOrientation: {
      originalFence: originalFence(db),
      // One private in-memory connection. Cross-connection PRAGMA
      // data_version does not advance for these in-process edits.
      dataVersion: () => db.prepare<[], { n: number }>("SELECT total_changes() AS n").get()!.n,
      settings: () => ({ rootMaxChars: 2000, excludedSources: [] }),
      read: (request) => {
        const owner = orientation(db, request);
        return Promise.resolve(owner.excerpts ?? owner.text);
      },
    },
  };
  const timeZone = "UTC";
  const signal = new AbortController().signal;
  const begin = new ReturningEvidence().begin({
    reads,
    documents,
    citations,
    text,
    callerId: "reader",
    timeZone,
    allowed: () => true,
  });
  const prepare = prepareTurnContext(
    reads,
    caller,
    text,
    (key) => key === "brain",
    timeZone,
    begin,
  );
  if (!prepare) throw Error("No owner context");
  const context = await prepare(signal, turn);
  const read = () => ({
    systemPrompt: context.systemPromptSection ?? "",
    modelNote: context.modelNote ?? "",
    userMessage: text,
  });
  const input: TurnInput = {
    ...turn,
    ...read(),
    caller,
    timeZone,
    history: [],
    tools: [],
    [dispatchContext]: { sourcePassages: context.sourcePassages, read },
  };
  const transport = new SourcePassageDelivery(input);
  const snapshot = () => citations.snapshot(turn);
  const bind = (stage: "count" | "generate") => {
    const { systemPrompt, modelNote } = read();
    const prompt = transport.bind(systemPrompt, stage);
    return { base: systemPrompt + "\n" + modelNote, input: prompt + "\n" + modelNote };
  };
  const counted = bind("count");
  let early = snapshot().length > 0;
  if (phase === "counted") {
    edit();
    await context.refresh?.();
  }
  const authorized = context.guardStart?.();
  const generated = bind("generate");
  if (!authorized?.()) throw Error("No stable prompt");
  early ||= snapshot().length > 0;
  if (phase === "inFlight" || phase === "queued") edit();
  const sent = phase !== "queued" || authorized();
  transport.confirm(sent && phase !== "declined", signal);
  const confirmed = snapshot();
  if (phase === "received") edit();
  const withdrawn = phase === "inFlight" || phase === "received";
  if (withdrawn) await context.refresh?.();
  const next = withdrawn ? bind("generate") : undefined;
  const receipts = snapshot();
  // Quote probes are separate from the model's reads and occur only
  // after its exposure and authority have been measured.
  const originals = new Map<string, DocumentPortResult>();
  for (const id of ids.flat()) {
    const fresh = await raw.fetch(id);
    if (!fresh) throw Error("Missing source in quote probe");
    originals.set(id, fresh);
  }
  const cite = (id: string, q?: string) => citations.resolve(turn, originals.get(id)!, q) !== null;
  const tool = createAnnotateTool({
    port: raw,
    citationReads: citations,
    checkOwnerQuotes: () => true,
  });
  const verify = async (id: string, quotes: string[]) => {
    // Without automatic delivery the search-only quote path can resolve
    // a directly supplied quote. Test the protected path on offered IDs.
    const required = citations.requiresRead(turn, id);
    if (!required) return !confirmed.some((r) => r.documentId === id);
    for (const quote of new Set([undefined, ...quotes])) {
      const result = await tool.invoke({ documentId: id, quote }, { ...turn, caller });
      if (result.kind === "annotate.recorded") {
        if (!cite(id, quote) || result.documentId !== id || result.quote !== quote) return false;
      } else if (
        result.kind !== "error" ||
        result.code !== "citation_read_required" ||
        cite(id, quote)
      )
        return false;
    }
    return true;
  };
  return { counted, generated, sent, next, fetches, early, confirmed, receipts, cite, verify };
}
export type Observation = Awaited<ReturnType<typeof generate>>;
