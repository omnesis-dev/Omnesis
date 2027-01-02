// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { prepareTurnContext } from "@omnesis/gateway/src/agent/turn-context.js";
import { prepareDecisionPayloadErasureReader } from "@omnesis/gateway/src/brain/decision-payload.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import {
  KNOWLEDGE_CONTEXT_READS,
  readOwnerOrientation,
} from "@omnesis/gateway/src/brain/knowledge/context-reads.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  getKnowledgeClaims,
  getKnowledgeNode,
  knowledgeClaimFingerprint,
  recordKnowledgeSourceChange,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import { matchWorldChanges } from "@omnesis/gateway/src/brain/knowledge/world-routing.js";
import { deleteDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { applyDeclaredEdges } from "@omnesis/gateway/src/domain/EdgeDeclarationWriter.js";
import { directReadPort } from "@omnesis/gateway/src/scheduler/read-port.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { publishPage, writeSource, type Source } from "../awareness/replay.mjs";
import type { SaveKnowledgeNodeInput } from "@omnesis/gateway/src/brain/knowledge/types.js";
import type { Scene } from "./cases.mjs";

const notes = "example-notes:satchel";
const start = Date.parse("2026-04-15T09:00:00Z");
const effective = start + 20 * 60000;
const iso = (ms: number) => new Date(ms).toISOString();
const slots = { morning: "15T11:00", evening: "15T17:30", friday: "17T10:00" };
export type Phase = "before" | "arrival" | "pending" | "published";

export async function timeline(row: Scene, publishReplacement: boolean) {
  const [title, prior, sibling, bio, booking, mode, news, move] = row;
  const db = createFreshTestMemoryDatabase();
  try {
    const context = directReadPort(KNOWLEDGE_CONTEXT_READS, db);
    const erasure = prepareDecisionPayloadErasureReader(db);
    let now = start,
      routed = false;
    const note = (id: string, topic: string, label: string, at: number, previous?: Source) =>
      writeSource(
        db,
        { form: "page", source: notes, id, title: topic, label, date: iso(at) },
        at,
        previous,
      );
    function schedule([label, slot]: Scene[4], previous?: Source, cancel = false) {
      const when = Date.parse("2026-04-" + slots[slot] + ":00Z");
      return writeSource(
        db,
        {
          form: "event",
          id: "ev",
          source: "example-events:home",
          label,
          date: iso(when),
          end: iso(when + 1800000),
          ...(cancel ? { cancelled: true } : {}),
        },
        now,
        previous,
      );
    }
    const today = start - 3600000,
      week = today - 86400000;
    const home = note("v1", "My profile", bio, week - 86400000 * 15);
    const initial = note("v2", title, prior, mode[0] === "T" ? today : week);
    const independent = note("v3", title, sibling, mode[0] === "T" ? week : today);
    const event = schedule(booking);
    function version(doc: Source) {
      const value = readKnowledgeSourceRevision(db, doc.id);
      if (!value) throw Error("No revision");
      return value;
    }
    function publish(subject: Source, text: string) {
      for (const root of [false, true]) {
        const id = root ? "life" : "thread";
        const own = root ? home : independent;
        const nested = root && mode[1] === "N";
        const main = nested ? "wiki:thread#claim:line" : "source:" + subject.id;
        const anchor = "source:" + own.id;
        const input: SaveKnowledgeNodeInput = {
          id,
          kind: root ? "root" : "wiki",
          title: root ? "Life overview" : title,
          expectedRevision: getKnowledgeNode(db, id)?.revision ?? 0,
          inputVersions: {
            [anchor]: version(own),
            [main]: nested
              ? getKnowledgeClaims(db, "thread").find((c) => c.id === "line")!.meaningRevision
              : version(subject),
          },
          markdown:
            '<claim id="detail" refs="' +
            anchor +
            '">' +
            (root ? bio : sibling) +
            '</claim>\n\n<claim id="line" refs="' +
            main +
            '">' +
            text +
            "</claim>",
          claims: [
            { id: "detail" },
            { id: "line", ...(news[0] === "expire" ? { validUntil: effective } : {}) },
          ],
        };
        const contexts = knowledgeClaimContexts(input);
        for (const claim of parseClaimMarkup(input.markdown).claims) {
          const state = input.claims!.find((c) => c.id === claim.id)!;
          state.verification = {
            status: "verified",
            verifier: CONTEXTUAL_VERIFIER,
            fingerprint: knowledgeClaimFingerprint(
              claim,
              input.inputVersions,
              state,
              contexts.get(claim.id),
            ),
          };
        }
        publishPage(db, input, now);
        const saved = getKnowledgeClaims(db, id);
        if (saved.length !== 2 || saved.some((c) => c.verification !== "verified"))
          throw Error("Unverified fixture");
      }
      const slice = prepareKnowledgeCues(db);
      if (publishKnowledgeCues(db, slice) !== slice.length || prepareKnowledgeCues(db).length)
        throw Error("Pending publication");
    }

    const observed: { phase: Phase; visible: string }[] = [];
    async function capture(phase: Phase) {
      let visible: string | undefined;
      const prepare = prepareTurnContext(
        {
          contextErasureGeneration: erasure,
          ownerClock: () => now,
          ownerOrientation: {
            dataVersion: () => Number(db.prepare("PRAGMA data_version").pluck().get()),
            settings: () => ({ rootMaxChars: 2000, excludedSources: [] }),
            read: async (request, signal) => {
              const value = await readOwnerOrientation(context, request, signal);
              const content = typeof value === "string" ? value : value.content;
              visible = typeof content === "string" ? content : content.text;
              return value;
            },
          },
        },
        { kind: "operator" },
        "Good morning.",
        (feature) => feature === "brain",
        "UTC",
      );
      const view = await prepare!(new AbortController().signal, {
        sessionId: "home",
        messageId: phase,
      });
      const permitted = view.guardStart?.();
      if (
        !visible ||
        !permitted?.readSections?.().systemPromptSection.includes(visible) ||
        view.sourcePassages ||
        !permitted?.()
      )
        throw Error("Unavailable owner view");
      observed.push({ phase, visible });
    }
    publish(initial, prior);
    await capture("before");
    now = effective;
    let incoming: Source | undefined;
    if (news.length === 3) {
      const [operation, topic, text] = news;
      incoming =
        operation === "edit" ? note("v2", topic, text, now, initial) : note("v4", topic, text, now);
      if (operation === "reply") {
        const written = db.transaction(() =>
          applyDeclaredEdges(
            db,
            notes,
            [
              {
                type: "replies-to",
                from: { kind: "internal", sourceDocumentId: "v4" },
                to: { kind: "internal", sourceDocumentId: "v2" },
              },
            ],
            iso(now),
          ),
        )();
        if (written.written !== 1) throw Error("Missing reply");
      }
    } else if (news[0] === "withdraw") {
      if (!deleteDocuments(db, "example-studio", notes, ["v2"]).includes(initial.id))
        throw Error("Rejected withdrawal");
      recordKnowledgeSourceChange(
        db,
        { documentId: initial.id, contentHash: initial.hash, deleted: true },
        now,
      );
    }
    if (move !== undefined) schedule(move ?? booking, event, move === null);
    await capture("arrival");
    if (incoming && news[0] !== "edit") {
      now += 60000;
      const revision = version(incoming);
      const routes = matchWorldChanges(db, {
        id: incoming.id,
        revision,
        excluded: [],
        tasks: false,
      }).filter((m) => m.reason !== "possible_reply");
      if (routes.length)
        recordKnowledgeDiscoveryTargets(
          db,
          {
            sourceId: incoming.id,
            sourceRevision: revision,
            nodeIds: [...new Set(routes.map((r) => r.nodeId))],
            routes,
          },
          now,
        );
      routed = routes.some((r) => r.nodeId === "thread" && r.claimId === "line");
      await capture("pending");
    }
    // An explicitly scripted repair is an upper-bound control. Never expose
    // its verdict, future page or answer key to either earlier capture.
    if (publishReplacement && incoming && news.length === 3) {
      now += 25 * 60000;
      publish(incoming, news[2]);
      await capture("published");
    }
    return { observed, routed, initial, independent, event, incoming };
  } finally {
    db.close();
  }
}
export type Replay = Awaited<ReturnType<typeof timeline>>;
