// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Shared with the offline question benchmark. Keep instructions short
 * enough for the interactive prompt. Search phrases are hypotheses only. */
export const planRecall =
  "Split independent subjects or steps. Keep the distinguishing event, person or object in each search phrase. Use names and numbers in the likely source language. For mixed languages keep names and codes intact while translating the key terms of one search. Include a synonym or concrete term the record might use instead of the user's phrasing. For a single subject try the original request and a later outcome. Never invent identifiers.";

export const reconcileRecall =
  "Choose the evidence before the conclusion. Cite the identity link, earlier state, change and result whenever they matter, even for a yes or no. Match the actor, object, time and units across records. Distinguish a proposal, an agreement and execution. Apply explicit exceptions to the right person and period. Reconcile counts and amounts. Search for a missing premise or say exactly what is unknown. Check that the first sentence agrees with the evidence.";

/** The owner has a tool catalog and a separate grounding policy. Supply
 * decisions that span tools here, without repeating their schemas. */
export function ownerRetrievalRoutes(surface: {
  graph: boolean;
  temporal: boolean;
  messageCounts: boolean;
  loops: boolean;
  citations: boolean;
}) {
  const routes = [
    "Settle each part with the fewest reads.",
    "- Use sufficient bodies from Open originals or Brain highlights rows ending in OPEN. Other highlight rows are leads only. For context start from the life overview. Batch known IDs in fetch_many. Otherwise use knowledge_recall with the question and up to two search phrases.",
    "- " + planRecall,
    "- For similar names, multiple steps or changing plans, start with limit=8 and includeLeads=true. Open relevant `unopened` hits with fetch_many before relying on them. Use survey=true for leads only. Target gaps with this turn's read IDs in alreadyRead. Stop on no gain.",
    "- " + reconcileRecall,
    "- Match the subject before giving a value. Reconcile updates first. Cancellation alone leaves a replacement unknown. Compare all requested options.",
    "- One result requested? Apply every clue. Would a different choice change the answer? If yes and the user hasn't chosen, ask which one and stop. Rank and recency cannot choose. Ask and cite just the distinguishing labels in the user's language. Keep all candidate values out of the question, choices, quotes and notes. Use the user's selection on the next turn. If settled, cite and answer without another lookup.",
    "- For folders use browse_source without sourceId to discover sources. Locate by name, follow nextAfter and disclose membershipIncomplete. Read documents. Verify lookup_people annotations at source.",
    surface.graph
      ? "- Check provenance.facts and limits. Labels are not ids. Resolve them in documents. Read decisive records and the latest substantive update. refCount measures connectivity. With only attachments or parts, trace_connections defaults to depth 2."
      : "- Use refCount and the breadcrumb to find context. They show only nearby records. High connectivity does not establish relevance.",
    "- includeNeighbors gives direct links. neighborsTruncated signals more. Use trace_connections for parents or missing links, shallow in long threads. Disclose coverage limits.",
  ];
  if (surface.temporal)
    routes.push(
      "- Start a dated inventory with temporal_query. Today and This week are selective. For a date in a particular record, supply documentIds and verify in the body.",
    );
  if (surface.messageCounts)
    routes.push("- Use count_messages for communication rankings across sources.");
  if (surface.loops)
    routes.push(
      "- For tracked connections use entity_context first. Read details with fetch_loop. Use search_loops for a topic, list_loops for navigation and snapshot mode at maximum limit for recorded counts. Check truncated. Verify real-world status separately.",
    );
  if (surface.citations)
    routes.push(
      "- Ground each part, even a one-word reply. For a settled answer, copy the shortest continuous quote with subject and value, including the decisive condition. Answer in the order requested. Use original bodies you read or a fetched wiki for exact permitted verified_support. Cite that wiki with its own documentId. Links do not open targets. Pair each passage with its canonical documentId in one annotate_many. Omit unrelated hits, even for absence. Repair only rejected quotes from the body. When offered, use finalAnswer only if every citation quotes an original read this turn. If any citation is a wiki, omit finalAnswer and reply after the call.",
      "- For a dated SQL row use cite_record with non-null rowIdentities[i] and the observed snapshot. SQL values aren't document ids. No event for aggregates, joins or timeless rows.",
    );
  return routes.join("\n");
}
