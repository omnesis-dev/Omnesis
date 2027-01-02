// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hintText } from "./root-inputs.js";
import type { KnowledgeFrontierView } from "./engine.js";
import type { KnowledgeDependency } from "./types.js";

// Eight complete reads plus individual settlements leave room for synthesis and repair
// within the background tool budget. This caps presentation, not batch membership.
export const MAX_SOURCE_FRONTIER_ITEMS = 8;
export const MAINTENANCE_INPUT_PAGE_SIZE = 32;

/** Allow roughly 32 pages of originals alongside decisions, settlement
 * and follow-ups. Use a conservative body size for hosts that shorten
 * serialized replies. Stored bytes are a cheap estimate, never evidence
 * of how many characters have actually been delivered. */
export function sourceOfferBytes(documentReadChars: number) {
  return 32 * Math.min(documentReadChars, 8_192);
}

// Reserved for the run-local sourceRead status and a MAX_SAFE_INTEGER offset.
export const SOURCE_READ_PROGRESS_CHARS = 96;

/** A settled source frontier can still owe an explicit joint organization decision. */
export function knowledgeFrontierPreflight(
  frontier: Pick<
    KnowledgeFrontierView,
    "done" | "items" | "organization" | "continuation" | "candidateDecisions" | "heldUntil"
  >,
): "complete" | "continue" | "yield" | "defer" | { deferUntil: number } {
  if (frontier.done) return "complete";
  if (frontier.heldUntil !== undefined) return { deferUntil: frontier.heldUntil };
  if (
    frontier.items.length ||
    frontier.organization?.readyToComplete ||
    frontier.candidateDecisions?.length
  )
    return "continue";
  return frontier.continuation ? "yield" : "defer";
}

type Item = KnowledgeFrontierView["items"][number];

// Adding a field to an existing object replaces two braces with one comma.
const reviewSize = (inputReview: NonNullable<Item["inputReview"]>) =>
  JSON.stringify({ inputReview }).length - 1;
const minReviewSize = reviewSize({ unchangedSources: MAINTENANCE_INPUT_PAGE_SIZE, remaining: {} });

// Wait for all asynchronous work, including the presentation receipt, before
// rereading the inputs. Never spend the space of evidence or split the directory.
export function withWikiInputReview<T extends KnowledgeFrontierView>(
  packet: T,
  limit: number,
  read: (item: Item) => Item["inputReview"],
): T {
  const [item] = packet.items;
  if (
    packet.items.length !== 1 ||
    !item?.inputVersionsOmitted ||
    item.fetchRequired?.kind !== "wiki" ||
    item.fetchRequired.id !== item.id
  )
    return packet;
  // Pending claims may already have consumed the budget. Avoid rereading
  // a large dependency set when even an empty directory cannot fit.
  const room =
    limit -
    JSON.stringify({
      kind: "structured",
      resultType: "knowledge_next_frontier",
      data: packet,
    }).length;
  if (room < minReviewSize) return packet;
  const inputReview = read(item);
  if (!inputReview || reviewSize(inputReview) > room) return packet;
  return { ...packet, items: [{ ...item, inputReview }] };
}

/** Editing reads build claim.refs from these same dependencies, each bound
 * to a stored claim by foreign key. Only fold a direct citation at the same
 * version on every use. Routed evidence stays visible. Never grant a read. */
export function wikiInputReview(
  item: Item,
  versions: Item["inputVersions"],
  dependencies: readonly KnowledgeDependency[],
  arrivals: readonly string[],
): Item["inputReview"] {
  const entries = Object.entries(versions);
  if (entries.some(([, v]) => v === "missing")) return;
  const keep = new Set(arrivals.map((id) => "source:" + id));
  for (const hint of item.reconciliation ?? []) keep.add("source:" + hint.sourceId);
  const unchanged = new Set<string>();
  for (const dep of dependencies) {
    if (dep.nodeId !== item.id) return;
    const { ref } = dep;
    if (keep.has(ref)) continue;
    if (
      dep.targetKind !== "source" ||
      ref !== "source:" + dep.targetId ||
      typeof dep.inputVersion !== "string" ||
      versions[ref] !== dep.inputVersion
    ) {
      keep.add(ref);
      unchanged.delete(ref);
    } else unchanged.add(ref);
  }
  if (unchanged.size < MAINTENANCE_INPUT_PAGE_SIZE) return;
  const remaining = Object.fromEntries(entries.filter(([ref]) => !unchanged.has(ref)));
  return { unchangedSources: unchanged.size, remaining };
}

/** Navigation only. Never claim an item is ready to settle, repeat private
 * text, change the offer, or displace a source, dependency or receipt. */
export function guideFrontier<T extends KnowledgeFrontierView>(
  packet: T,
  limit: number,
  tasksEnabled = false,
): T & { nextAction?: string } {
  if (packet.done || packet.interrupted || packet.heldUntil !== undefined) return packet;
  const first = packet.items[0];
  let nextAction: string;
  if (first?.source || first?.id.startsWith("source:")) {
    nextAction = [
      "Finish incomplete reads and check later evidence. What would the owner lose if nothing were saved?",
      tasksEnabled &&
        !packet.organization &&
        "Use open_loop_search. Update or resolve a match when warranted. An empty search finds no duplicate. Use open_loop_create only for a distinct, supported obligation still open after reconciliation.",
      packet.organization
        ? "After comparing the originals, what would still matter after each action is complete? Check the shared subject, roles, timing, place and conditions against knowledge_list (mode=inventory includes knowledge_candidates). Preserve a supported enduring connection on its page, or use knowledge_propose_page then knowledge_save for a distinct one. Shared wording alone is insufficient."
        : "What do related records establish together? For enduring context check knowledge_list (mode=inventory includes knowledge_candidates), then target an existing page or use knowledge_propose_page and knowledge_save for a new one when warranted.",
      tasksEnabled &&
        packet.organization &&
        "A task records an action. Check for context it leaves out. Target a task only for an actual change or gap.",
      "Skip noise. Only then call knowledge_discovery_complete for each reviewed id. Omit inputFingerprint for stable offers.",
    ]
      .filter(Boolean)
      .join(" ");
  } else if (first?.node || first?.fetchRequired) {
    nextAction =
      "Inspect the offered record and its evidence. Resolve any required changes before saving the review. Refresh after progress or a changed offer.";
  } else if (packet.candidateDecisions?.length) {
    nextAction =
      "Read the offered candidates with knowledge_candidates. Resolve each current revision before requesting more work.";
  } else if (packet.organization?.readyToComplete) {
    nextAction =
      "Does any durable relationship across the originals remain unrepresented? Preserve it if supported. Record the joint decision with knowledge_organization_complete using the offered organization id and fingerprint.";
  } else return packet;
  const data = { ...packet, nextAction };
  return JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data })
    .length <= limit
    ? data
    : packet;
}

/** Stable presentation only. Routes cannot add a claim to the writer's
 * pending set. Give each matched claim one lead before repeating a claim. */
function prioritizePending(item: Item): Item {
  if (!item.reconciliation?.length) return item;
  const rest = new Set(item.pendingClaimIds);
  const priority = new Set<string>();
  const first: typeof item.reconciliation = [];
  const more: typeof item.reconciliation = [];
  for (const hint of item.reconciliation) {
    if (rest.delete(hint.claimId)) {
      priority.add(hint.claimId);
      first.push(hint);
    } else if (priority.has(hint.claimId)) more.push(hint);
  }
  const result = { ...item, pendingClaimIds: [...priority, ...rest] };
  if (first.length) result.reconciliation = [...first, ...more];
  else delete result.reconciliation;
  return result;
}

/** Keep a lead together with its pending claim. Try at most the bounded
 * route list on a small prefix, then fill spare space with pending ids in
 * one pass rather than serializing a large page once per omitted claim. */
function fitPending(compact: Item, remaining: number): Item | null {
  if (JSON.stringify(compact).length <= remaining) return compact;
  const ids = compact.pendingClaimIds;
  if (!ids.length) return null;
  const total = compact.pendingClaimCount ?? ids.length;
  const show = (count: number) => {
    compact.pendingClaimIds = ids.slice(0, count);
    if (count < total) {
      compact.pendingClaimIdsOmitted = true;
      compact.pendingClaimCount = total;
    } else {
      delete compact.pendingClaimIdsOmitted;
      delete compact.pendingClaimCount;
    }
  };
  const canFitAllIds =
    compact.reconciliation?.length &&
    JSON.stringify({ ...compact, reconciliation: undefined }).length <= remaining;
  while (compact.reconciliation?.length) {
    show(new Set(compact.reconciliation.map((h) => h.claimId)).size);
    if (JSON.stringify(compact).length <= remaining) break;
    compact.reconciliation.pop();
    if (!compact.reconciliation.length) delete compact.reconciliation;
    // For a short list, the entire tail can cost less than the omission flag.
    if (canFitAllIds) {
      show(ids.length);
      if (JSON.stringify(compact).length <= remaining) return compact;
    }
  }
  show(1);
  let spare = remaining - JSON.stringify(compact).length;
  if (spare < 0) return null;
  for (const id of ids.slice(1)) {
    spare -= JSON.stringify(id).length + 1;
    if (spare < 0) break;
    compact.pendingClaimIds.push(id);
  }
  return compact;
}

/** Never return incomplete claim markup as if it were a complete editable node. */
export function fitKnowledgeFrontierItem(
  input: Item,
  remaining: number,
  first: boolean,
): Item | null {
  const item = prioritizePending(input);
  if (JSON.stringify(item).length <= remaining) return item;
  if (!first) return null;
  const compact: Item = {
    id: item.id,
    inputFingerprint: item.inputFingerprint,
    pendingClaimIds: item.pendingClaimIds,
    pendingClaimIdsOmitted: item.pendingClaimIdsOmitted,
    pendingClaimCount: item.pendingClaimCount,
    inputVersions: {},
    inputVersionsOmitted: true,
    depth: item.depth,
    review: item.review,
    maintenanceGoal: item.maintenanceGoal,
    maintenanceTask: item.maintenanceTask,
    completionRequirements: item.completionRequirements,
    ...(item.reconciliation?.length ? { reconciliation: [...item.reconciliation] } : {}),
    ...(item.possibleReplies?.length ? { possibleReplies: item.possibleReplies } : {}),
    ...(item.recoverableNavigation
      ? {
          recoverableNavigation: {
            incomplete: true,
            candidates: [],
          },
        }
      : {}),
    fetchRequired: item.fetchRequired ?? {
      id: item.node?.id ?? item.source?.id ?? item.id,
      kind: item.node?.kind ?? "source",
      title: (item.node?.title ?? item.source?.title ?? "").slice(0, 200),
      revision: item.node?.revision ?? item.source?.sourceRevision ?? "",
      instruction:
        "Fetch the full node with knowledge_fetch(editing=true), or the source with fetch_many. Use inputReview.remaining when present. Otherwise page knowledge_maintenance_inputs for this offered id. Read new evidence before saving. Use knowledge_list for root orientation. Read the whole page for orientation or curation; settle only the listed pending claims when their list is bounded. Later frontier calls expose the remainder, and the maintenance goal never expands mutation authority.",
    },
    ...(item.source
      ? {
          source: {
            ...item.source,
            title: item.source.title.slice(0, 200),
            content: item.source.content.slice(0, 512),
            ...(item.source.content.length > 512 ? { contentTruncated: true } : {}),
          },
        }
      : {}),
  };
  // Keep routing context for long sources too. If the cap cannot fit
  // even these leads, the source and pending claim ids take precedence.
  if (compact.possibleReplies && JSON.stringify(compact).length > remaining)
    delete compact.possibleReplies;
  const fitted = fitPending(compact, remaining);
  if (!fitted) return null;
  // Pending claim IDs come first. Reserve the next place for a current
  // pointer, then admit prior links before filling with more changes.
  const past = item.recoverableNavigation;
  const limited = { ...fitted, orientation: [] as NonNullable<Item["orientation"]> };
  let left = remaining - JSON.stringify(limited).length;
  const short = (hint: NonNullable<Item["orientation"]>[number]) => ({
    ...hint,
    title: hintText(hint.title, 120),
    plainText: hintText(hint.plainText, 160),
    contentTruncated:
      hint.contentTruncated || hint.title.length > 120 || hint.plainText.length > 160,
    orientationIncomplete: true,
  });
  const hints = (item.orientation ?? []).map(short);
  const add = (row: (typeof hints)[number]) => {
    const cost = JSON.stringify(row).length + Number(limited.orientation.length > 0);
    if (cost > left) return false;
    limited.orientation.push(row);
    left -= cost;
    return true;
  };
  const firstHint = hints.findIndex(add);
  if (firstHint < 0) left = remaining - JSON.stringify(fitted).length;
  if (past && fitted.recoverableNavigation) {
    for (const row of past.candidates) {
      const cost =
        JSON.stringify(row).length + Number(fitted.recoverableNavigation.candidates.length > 0);
      if (cost > left) break;
      fitted.recoverableNavigation.candidates.push(row);
      left -= cost;
    }
    // "false" needs one character more than "true".
    if (
      !past.incomplete &&
      left > 0 &&
      fitted.recoverableNavigation.candidates.length === past.candidates.length
    ) {
      fitted.recoverableNavigation.incomplete = false;
      left--;
    }
  }
  if (firstHint < 0) return fitted;
  for (const hint of hints.slice(firstHint + 1)) add(hint);
  return limited;
}

/** Decision debt stays durable when only a bounded prefix can be presented. */
export function fitCandidateDecisions(
  frontier: KnowledgeFrontierView,
  maxChars: number,
): KnowledgeFrontierView {
  if (!frontier.candidateDecisions?.length) return frontier;
  const result = { ...frontier, candidateDecisions: [...frontier.candidateDecisions] };
  while (
    result.candidateDecisions.length &&
    JSON.stringify({ kind: "structured", resultType: "knowledge_next_frontier", data: result })
      .length > maxChars
  )
    result.candidateDecisions.pop();
  return result;
}
