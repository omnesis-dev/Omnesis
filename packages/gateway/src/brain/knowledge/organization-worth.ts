// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { cognitionBudgetVerdict } from "../cognition/budget.js";
import { prepareDecisionPayloadErasureReader } from "../decision-payload.js";
import { excludedDocumentIds } from "../source-exclusion.js";
import { knowledgeSelectionReads } from "./selection-reads.js";
import { discoveryDecisionState, judgeKnowledge, knowledgeRubricVersion } from "./decision.js";
import { knowledgeHash } from "./storage-validation.js";
import type { KnowledgeEngineDeps } from "./engine.js";
import type { ReplyTicket } from "./reply-links.js";

export interface OrganizationWorthSource {
  title: string;
  content: string;
  sourceRevision: string;
  sourceCreatedAt: string | null;
  sourceUpdatedAt: string | null;
}

/** Use the same visibility rules for every target lookup behind one negative decision. */
export function captureDiscoveryScope(deps: KnowledgeEngineDeps) {
  const readGeneration = prepareDecisionPayloadErasureReader(deps.db);
  const payloadGeneration = readGeneration();
  const excluded = [...deps.getSettings().excludedSources];
  const tasks = deps.service?.tasksEnabled() ?? true;
  const current = () => {
    const live = deps.getSettings().excludedSources;
    return (
      payloadGeneration === readGeneration() &&
      tasks === (deps.service?.tasksEnabled() ?? true) &&
      excluded.length === live.length &&
      excluded.every((source, index) => source === live[index])
    );
  };
  const replyTickets = new Map<string, ReplyTicket>();
  const matchChanges = async (id: string, revision: string) => {
    const { matches, replyTicket } = await knowledgeSelectionReads(deps).knowledgeMatchChanges({
      id,
      revision,
      excluded,
      tasks,
    });
    if (replyTicket === null) replyTickets.delete(id);
    else replyTickets.set(id, replyTicket);
    return matches;
  };
  return { excluded, tasks, payloadGeneration, current, matchChanges, replyTickets };
}

/**
 * A source's discovery worth verdict under the current rubric, or undefined
 * when none was recorded. Verdicts are matched by the exact decision input,
 * so an edited source or a changed rubric has no current verdict.
 */
export function currentDiscoveryVerdict(
  db: KnowledgeEngineDeps["db"],
  sourceId: string,
  source: OrganizationWorthSource,
): number | undefined {
  const row = db
    .prepare<[string, string, string], { score: number }>(
      `SELECT score FROM knowledge_decisions WHERE node_id=? AND purpose='discovery'
      AND rubric_version=? AND input_fingerprint=? AND score IS NOT NULL
      ORDER BY created_at DESC,id DESC LIMIT 1`,
    )
    .get(
      `source:${sourceId}`,
      knowledgeRubricVersion("discovery"),
      knowledgeHash(discoveryDecisionState(source)),
    );
  return row?.score;
}

/**
 * The cohort members whose current discovery worth is low. Organization
 * regroups evidence that was interpreted earlier, often under an older
 * rubric; a member admitted then may now read as low-information (another
 * routine status notification, say) and must not feed a page again. A member
 * without a verdict under the current rubric is judged once, through the same
 * gate and ledger as new evidence; a recorded verdict is reused. Without a
 * decision model, or once the budget is spent, members are kept: the gate
 * fails open, as discovery admission does.
 */
export async function lowWorthOrganizationSources(
  deps: KnowledgeEngineDeps,
  sourceVersions: Record<string, string>,
  source: (id: string) => OrganizationWorthSource | null,
  scope = captureDiscoveryScope(deps),
): Promise<Record<string, string>> {
  const low: Record<string, string> = {};
  for (const [id, revision] of Object.entries(sourceVersions)) {
    const current = source(id);
    if (!current || current.sourceRevision !== revision) continue;
    const threshold = deps.getSettings().thresholds.discovery;
    let score: number | null | undefined = currentDiscoveryVerdict(deps.db, id, current);
    if (score === undefined) {
      if (!deps.decisions.getDecision?.()) continue;
      if (cognitionBudgetVerdict(deps.db, deps.getSettings().budget, deps.clock()).exhausted) break;
      const payloadCapture = await knowledgeSelectionReads(deps).knowledgeDecisionPayloadSubjects(
        { sourceIds: [id], nodeIds: [] },
        scope.payloadGeneration,
      );
      if (
        !scope.current() ||
        excludedDocumentIds(deps.db, deps.getSettings().excludedSources, [id]).size
      )
        continue;
      score = await judgeKnowledge(deps.decisions, "discovery", discoveryDecisionState(current), {
        nodeId: `source:${id}`,
        threshold,
        payloadCapture: payloadCapture ?? undefined,
      });
    }
    // The owner may briefly hide a target while one member is judged, then
    // restore it before the last member. Keep that member eligible.
    if (
      score !== null &&
      score < threshold &&
      scope.current() &&
      !(await scope.matchChanges(id, revision)).some((m) => m.reason !== "possible_reply")
    )
      low[id] = revision;
  }
  return low;
}
