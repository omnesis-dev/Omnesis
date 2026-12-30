// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Marked } from "marked";
import { parseClaimMarkup, type ParsedClaimMarkup } from "./claims.js";
import {
  KnowledgeStorageError,
  type KnowledgeClaimState,
  type SaveKnowledgeNodeInput,
} from "./types.js";

export const CONTEXTUAL_VERIFIER = "contextual-entailment-verifier-v7";

/** These kinds require placement-aware proof, including their selected-reference reads. */
export function requiresContextualProof(kind: string): boolean {
  return (
    kind === "wiki" ||
    kind === "root" ||
    kind === "loop" ||
    kind === "doc_annotation" ||
    kind === "person_annotation"
  );
}

export interface KnowledgeClaimContext {
  pageTitle: string;
  sectionPaths: string[][];
  enclosingClaims: string[];
  enclosingSemantics: Omit<KnowledgeClaimState, "verification">[];
  /** Full note is interpretation only; this span identifies the assertion being judged. */
  annotation?: { text: string; selectedSpan: { start: number; end: number } };
  /** Final outcome prose only constrains the selected assertion; it is not evidence. */
  outcome?: { text: string; selectedSpan: { start: number; end: number } };
}

type Qualifiers = Pick<
  KnowledgeClaimState,
  "attribution" | "modality" | "validFrom" | "validUntil"
>;

export function hasClaimQualifiers(state: Qualifiers): boolean {
  return (
    state.attribution != null ||
    (state.modality ?? "observation") !== "observation" ||
    state.validFrom != null ||
    state.validUntil != null
  );
}

/** A flattened paragraph cannot carry an inner assertion's narrower
 * meaning. It can still establish placement for a selected descendant.
 * Bind this same distinction to a reference's revision on save. */
export function placementOnlyClaims(
  contexts: ReadonlyMap<string, KnowledgeClaimContext>,
  states: readonly (Qualifiers &
    Pick<KnowledgeClaimState, "id" | "epistemicStatus" | "relations">)[],
) {
  const placement = new Set<string>();
  for (const child of states) {
    if (
      !hasClaimQualifiers(child) &&
      (child.epistemicStatus ?? "asserted") === "asserted" &&
      !Object.values(child.relations ?? {}).includes("contradicts")
    )
      continue;
    for (const parent of contexts.get(child.id)?.enclosingSemantics ?? []) placement.add(parent.id);
  }
  return placement;
}

/** The selected assertion's own scope belongs in both verifier inputs. Keep
 * this separate from placement, which is also hashed and returned to tools.
 * Only the four non-default qualifiers change an asserted claim's reading. */
export function knowledgeVerificationContext(context: KnowledgeClaimContext, state: Qualifiers) {
  const selectedSemantics = selectedClaimSemantics(state);
  return selectedSemantics ? { ...context, selectedSemantics } : context;
}

export function selectedClaimSemantics(state: Qualifiers) {
  if (!hasClaimQualifiers(state)) return undefined;
  return {
    attribution: state.attribution ?? null,
    modality: state.modality ?? "observation",
    validFrom: state.validFrom ?? null,
    validUntil: state.validUntil ?? null,
    ...(state.validFrom == null ? {} : { fromInclusiveUtc: new Date(state.validFrom).toJSON() }),
    ...(state.validUntil == null ? {} : { untilExclusiveUtc: new Date(state.validUntil).toJSON() }),
  };
}

/** A hidden sibling is part of its parent's assertion and every descendant's
 * interpretation. Notes expose their entire text. A heading can be authored
 * in another claim, so protect shared headings as well. */
export function privateVerificationContexts(
  contexts: ReadonlyMap<string, KnowledgeClaimContext>,
  hidden: readonly string[],
): Set<string> {
  if (!hidden.length) return new Set();
  const root = (id: string) => contexts.get(id)?.enclosingSemantics[0]?.id ?? id;
  const roots = new Set(hidden.map(root));
  const headings = new Set(hidden.flatMap((id) => contexts.get(id)?.sectionPaths.flat() ?? []));
  const blocked = new Set(hidden);
  for (const [id, context] of contexts)
    if (
      context.annotation ||
      context.outcome ||
      roots.has(root(id)) ||
      context.sectionPaths.some((path) => path.some((heading) => headings.has(heading)))
    )
      blocked.add(id);
  return blocked;
}

/** Keep attribution visible when an exact claim is read as supporting prose. */
export function contextualKnowledgeClaim(text: string, context?: KnowledgeClaimContext): string {
  if (!context) return text;
  return JSON.stringify({
    claim: text,
    context,
    contextRole:
      "Interpretation constraints on this claim, not independently established assertions. Do not extract additional facts from placement context alone.",
  });
}

/** One bounded Markdown parse per page; quoted/fenced headings are not page scope. */
export function knowledgeClaimContexts(
  input: Pick<SaveKnowledgeNodeInput, "kind" | "title" | "markdown" | "claims">,
  parsed: ParsedClaimMarkup = parseClaimMarkup(input.markdown),
): Map<string, KnowledgeClaimContext> {
  const contexts = new Map<string, KnowledgeClaimContext>();
  const annotation = input.kind === "doc_annotation" || input.kind === "person_annotation";
  if (!requiresContextualProof(input.kind)) return contexts;
  // Marked normalizes line endings. Keep a single offset map for claim boundaries.
  const positions = new Uint32Array(parsed.text.length + 1);
  let normalized = "";
  for (let index = 0; index < parsed.text.length; index++) {
    positions[index] = normalized.length;
    if (parsed.text[index] === "\r") {
      normalized += "\n";
      if (parsed.text[index + 1] === "\n") positions[++index] = normalized.length - 1;
    } else normalized += parsed.text[index];
  }
  positions[parsed.text.length] = normalized.length;
  const headings: { start: number; path: string[] }[] = [];
  const stack: { depth: number; text: string }[] = [];
  let offset = 0;
  for (const token of new Marked().lexer(normalized)) {
    if (token.type === "heading") {
      while (stack.length && stack.at(-1)!.depth >= token.depth) stack.pop();
      stack.push({ depth: token.depth, text: token.text });
      headings.push({ start: offset, path: stack.map((entry) => entry.text) });
    }
    offset += token.raw.length;
  }
  const claims = new Map(parsed.claims.map((claim) => [claim.id, claim]));
  const states = new Map(input.claims?.map((state) => [state.id, state]));
  for (const claim of parsed.claims) {
    const start =
      positions[claim.textSpan.start]! +
      (claim.text.match(/^\s*/)?.[0].replace(/\r\n|\r/g, "\n").length ?? 0);
    const end = positions[claim.textSpan.end]!;
    const paths: string[][] = [];
    let initial: string[] = [];
    let low = 0;
    let high = headings.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (headings[middle]!.start <= start) low = middle + 1;
      else high = middle;
    }
    if (low > 0) initial = headings[low - 1]!.path;
    for (let index = low; index < headings.length && headings[index]!.start < end; index++)
      paths.push(headings[index]!.path);
    const enclosingClaims: string[] = [];
    const enclosingSemantics: KnowledgeClaimContext["enclosingSemantics"] = [];
    let parent = claim.parentId ? claims.get(claim.parentId) : undefined;
    while (parent) {
      const state = states.get(parent.id);
      enclosingSemantics.unshift({
        id: parent.id,
        relations: Object.fromEntries(
          [...parent.refs]
            .sort((a, b) => a.raw.localeCompare(b.raw))
            .map((ref) => [ref.raw, state?.relations?.[ref.raw] ?? "supports"]),
        ),
        supportLogic: state?.supportLogic ?? "all",
        validFrom: state?.validFrom ?? null,
        validUntil: state?.validUntil ?? null,
        attribution: state?.attribution ?? null,
        modality: state?.modality ?? "observation",
        epistemicStatus: state?.epistemicStatus ?? "asserted",
      });
      enclosingClaims.unshift(
        parsed.text.slice(parent.textSpan.start, claim.textSpan.start) +
          "[selected claim]" +
          parsed.text.slice(claim.textSpan.end, parent.textSpan.end),
      );
      parent = parent.parentId ? claims.get(parent.parentId) : undefined;
    }
    const context = {
      pageTitle: annotation ? "" : input.title,
      sectionPaths: [initial, ...paths],
      enclosingClaims,
      enclosingSemantics,
      ...(annotation ? { annotation: { text: parsed.text, selectedSpan: claim.textSpan } } : {}),
      ...(input.kind === "loop"
        ? { outcome: { text: parsed.text, selectedSpan: claim.textSpan } }
        : {}),
    };
    if (JSON.stringify(context).length > 16_384)
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Claim placement context exceeds 16384 characters; split the claim or simplify its enclosing structure",
      );
    contexts.set(claim.id, context);
  }
  return contexts;
}
