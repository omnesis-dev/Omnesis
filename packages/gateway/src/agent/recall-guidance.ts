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
    "Use the shortest route that settles every part of the question.",
    "- First look for opened bodies in Open originals or rows ending in OPEN in Brain highlights. Use those if sufficient. Other highlight rows are leads only. For broader context start from the life overview. For known IDs batch fetch_many. For a precise unknown use knowledge_recall with the user's question and up to two search phrases.",
    "- " + planRecall,
    "- For similar names, multiple steps or changing plans, start with limit=8 and includeLeads=true. Open relevant `unopened` hits with fetch_many before relying on them. Use survey=true only to choose records for a later read. If a premise is missing, target it and pass ids read this turn as alreadyRead. Stop when a lookup adds nothing.",
    "- " + reconcileRecall,
    "- Match the subject before giving a value. Ignore values for other matches. If several still fit, ask using only distinguishing names. Keep all candidate values out of the question, choices, quotes and notes. Cite only the ambiguity. A cancellation without a replacement leaves the value unknown. If settled, cite and answer without another lookup.",
    "- For folder membership use browse_source. Discover sources without sourceId, find the container by name, follow nextAfter and disclose membershipIncomplete. Read the relevant documents before using their contents. Verify any lookup_people annotation at its source.",
    surface.graph
      ? "- Read provenance.facts, resolve labels in documents and check limits. Labels are not ids. Fetch the latest substantive message and any document the answer turns on. Treat refCount as connectivity only. For seeds that are all attachments or parts, trace_connections defaults to depth 2."
      : "- Use refCount and the breadcrumb to find context. They show only nearby records. High connectivity does not establish relevance.",
    "- Use includeNeighbors for direct links. neighborsTruncated means more exist. Use trace_connections to identify a parent or follow unexplored links. Keep depth small in long threads. State when a walk stopped early and affects coverage.",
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
      "- Even a one-word factual reply needs support. Match each requested part to its own source. For a settled answer, copy the shortest continuous quote with subject and value, including the decisive condition. Answer in the order requested, even if the records arrived in a different order. Use original bodies you read or a fetched wiki for exact permitted verified_support. Cite that wiki with its own documentId. Links do not open targets. Pair each passage with its canonical documentId in one annotate_many. Omit other hits. An unrelated record cannot support absence. Repair only rejected quotes from the body. When offered, use finalAnswer only if every citation quotes an original read this turn. If any citation is a wiki, omit finalAnswer and reply after the call.",
      "- For an individual dated SQL row pass its non-null rowIdentities[i] reference and the observed snapshot to cite_record. Never substitute a SQL value for a document id. Aggregates, joins and timeless rows have no citable event.",
    );
  return routes.join("\n");
}
