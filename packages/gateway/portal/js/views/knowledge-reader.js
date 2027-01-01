// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
import { annotationLifecycle } from "./knowledge-annotation-state.js";
import { KnowledgeSubjectContext } from "./knowledge-subject-context.js";
import { useEffect, useState } from "preact/hooks";
import { getKnowledgeNodeDecisions } from "../api.js";
import { DecisionList } from "../components/decision-card.js";
import { Segmented } from "../components/segmented.js";
import { KnowledgeClaimReader } from "./knowledge-claim-reader.js";
import { AnswerChecks, ReviewTiming } from "./knowledge-answer-checks.js";
import {
  claimMarkupRanges,
  renderKnowledgeMarkdown,
  internalKnowledgeHref,
} from "./knowledge-claim-markdown.js";
import { KnowledgeConnections } from "./knowledge-connections.js";
import { KnowledgeStaleNotice } from "./knowledge-stale-notice.js";
import { knowledgeHistoryComparisons, KnowledgeHistoryRevision } from "./knowledge-history.js";

export const knowledgePath = (id) => `/portal/debug/brain/knowledge/${encodeURIComponent(id)}`;
export const knowledgeHistoryPath = (id, revision) =>
  knowledgePath(id) + "?tab=history" + (revision == null ? "" : `&revision=${encodeURIComponent(revision)}`);
export const knowledgeKinds = [
  ["", "brain.library.allKnowledge"],
  ["root", "brain.library.lifeOverview"],
  ["wiki", "brain.library.wikiPages"],
  ["loop", "brain.library.loops"],
  ["doc_annotation", "brain.library.documentNotes"],
  ["person_annotation", "brain.library.peopleNotes"],
  ["observation", "brain.library.observations"],
];
export const kindLabel = (kind) =>
  ({
    root: t("brain.library.lifeOverview"),
    wiki: t("brain.library.wikiPage"),
    loop: t("brain.library.loop"),
    doc_annotation: t("brain.library.documentNote"),
    person_annotation: t("brain.library.personNote"),
    observation: t("brain.library.observation"),
  })[kind] ?? t("brain.library.page");
export const readable = (value) => String(value ?? "").replaceAll("_", " ");
export const dateLabel = (value) =>
  value == null
    ? t("brain.library.dateUnavailable")
    : formatDate(value, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
export const knowledgeReferenceHref = internalKnowledgeHref;
export function annotationLifecycleLabels(node) {
  const keys = {"Superseded": "brain.library.annotation.superseded", "Invalidated": "brain.library.annotation.invalidated", "Withdrawn": "brain.library.annotation.withdrawn"};
  return annotationLifecycle(node).map((label) => keys[label] ? t(keys[label]) : label);
}
export function KnowledgeBadge({ value }) {
  const label =
    {
      current: t("brain.library.currentEvidence"),
      stale: t("brain.library.needsReview"),
      verified: t("brain.library.verified"),
      unverified: t("brain.library.notVerified"),
      rejected: t("brain.library.notSupported"),
      disputed: t("brain.library.disputed"),
      unsupported: t("brain.library.unsupported"),
    }[value] ?? readable(value);
  return html`<span
    class=${`kn-badge kn-badge--${["verified"].includes(value) ? "good" : ["stale", "rejected", "disputed"].includes(value) ? "review" : "neutral"}`}
    >${label}</span
  >`;
}
export function KnowledgeProse({ text, references = {} }) {
  // The shared renderer sanitizes Markdown; remote images are blocked for privacy.
  return html`<div
    class="kn-prose"
    dangerouslySetInnerHTML=${{ __html: renderKnowledgeMarkdown(text ?? "", [], references).html }}
  />`;
}
export function KnowledgeContent({ node, references, onClaim, selectedClaim }) {
  const [mode, setMode] = useState("markdown");
  const claims = node.claims ?? [];
  return html`<section class="kn-document" aria-label=${t("brain.library.documentContent")}><div class="kn-content-mode brain-inspector-sections" role="group" aria-label=${t("brain.library.contentDisplay")}>
      <${Segmented}
        options=${[{ value: "markdown", label: t("brain.library.markdown") }, { value: "raw", label: t("brain.library.raw") }]}
        value=${mode}
        onChange=${setMode}
      />
    </div>
    ${selectedClaim && !claims.some((claim) => claim.id === selectedClaim) && html`<p class="kn-claim-missing" role="status">${t("brain.library.missingClaim")}</p>`}
    ${mode === "raw"
      ? html`<pre class="kn-code kn-raw-content" aria-label=${t("brain.library.rawMarkdown")}><code>${node.markdown ?? ""}</code></pre>`
      : node.plainText
        ? claimMarkupRanges(node.markdown ?? "", claims).length
          ? html`<${KnowledgeClaimReader}
              node=${node}
              references=${references}
              onClaim=${onClaim}
              selectedClaim=${selectedClaim}
            />`
          : html`<${KnowledgeProse} text=${node.plainText} references=${references} />`
        : html`<div class="kn-empty">
            <h3>${t("brain.library.pageTakingShape")}</h3>
            <p>${t("brain.library.noFirstSynthesis")}</p>
          </div>`}</section>`;
}
export function KnowledgeReviewDecisions({ node }) {
  const [state, setState] = useState({ loading: true });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    getKnowledgeNodeDecisions(node.id).then(
      (data) => { if (alive) setState({ data }); },
      (error) => { if (alive) setState({ error: error?.message ?? String(error) }); },
    );
    return () => { alive = false; };
  }, [node.id, node.revision, node.metadata?.nextReviewAt, refresh]);
  return html`<section class="kn-review-decisions" aria-label=${t("brain.library.reviewDecisions")}>
    <h3>${t("brain.library.reviewDecisions")}</h3>
    <p class="kn-caption">${t("brain.library.historicalJudgements")}</p>
    ${state.loading ? html`<${Loading} variant="compact" label=${t("brain.library.loadingReviewDecisions")} />` : state.error ? html`<p role="alert">${t("brain.library.reviewDecisionsError", { error: state.error })}<button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.library.retryReviewDecisions")}</button></p>` : html`<${DecisionList} decisions=${state.data?.items ?? []} layout="full" showSubject=${false} emptyText=${t("brain.library.noReviewJudgements")} />${state.data?.truncated && html`<p class="kn-caption">${t("brain.library.additionalChecks")}</p>`}`}
  </section>`;
}

export function KnowledgeDetail({
  node,
  history = [],
  historyRevision = null,
  references = {},
  activeTab = "overview",
  onTab = () => {},
  historyLoading = false,
  historyError = false,
  hideTitle = false,
  headerContent = null,
  overviewContent = null,
  overviewRenderer = null,
  selectedClaim = null,
  onClaim = () => {},
  onReload = () => {},
}) {
  const page = ["wiki", "root"].includes(node.kind);
  if (!page && activeTab === "checks") activeTab = "overview";
  const comparisons = activeTab === "history"
    ? knowledgeHistoryComparisons(history, historyRevision) : [];
  const lifecycle = annotationLifecycleLabels(node);
  const claims = node.claims ?? [],
    verified = claims.filter((claim) => claim.verification === "verified").length;
  const selectedField =
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("field");
  const tabs = [
    ["overview", t("brain.library.overview")],
    ...(page ? [["checks", t("brain.inspect.tab")]] : []),
    ["connections", t("brain.library.connections")],
    ["history", t("brain.library.history")],
    ["advanced", t("brain.library.advanced")],
  ];
  return html`<article class="kn-reader">
    <header class="kn-reader-header">
      ${headerContent}
      ${!hideTitle && html`<h2>${node.title}</h2>`}
      <div class="kn-reader-meta">
        <span>${kindLabel(node.kind)}</span> ${lifecycle.length ? lifecycle.map((label) => html`<span class="kn-badge">${label}</span>`) : page && node.validity === "current" ? html`<span class="kn-badge">${t("brain.library.currentWhenSaved")}</span>` : html`<${KnowledgeBadge} value=${node.validity} />`}
      </div>
      <${KnowledgeSubjectContext} node=${node} />
      ${["wiki", "root", "loop"].includes(node.kind) && html`<div class="kn-review-context"><span>${node.metadata?.nextReviewAt == null ? t("brain.library.reviewAutomatic") : t("brain.library.nextReviewAt", { date: `${formatDate(node.metadata.nextReviewAt, { dateStyle: "medium" })} ${formatTime(node.metadata.nextReviewAt)}` })}</span></div>`}
      <p class="kn-caption">
        ${claims.length && !lifecycle.length ? page
          ? html`${t("brain.library.updatedAt", { date: dateLabel(node.updatedAt) })} · ${t("brain.inspect.saved", {verified: formatNumber(verified), total: formatNumber(claims.length)})}`
          : t("brain.library.updatedVerified", { date: dateLabel(node.updatedAt), count: claims.length, verified: formatNumber(verified), value: formatNumber(claims.length) }) : t("brain.library.updatedAt", { date: dateLabel(node.updatedAt) })}
      </p>
    </header>
    <div class="kn-tabs brain-inspector-sections" aria-label=${t("brain.library.pageSections")}>
      ${tabs.map(
        ([value, label]) =>
          html`<button
            type="button"
            key=${value}
            aria-pressed=${activeTab === value}
            class=${activeTab === value ? "is-active" : ""}
            onClick=${() => onTab(value)}
          >
            ${label}
          </button>`,
      )}
    </div>
    <div class="kn-reader-body">
      ${activeTab === "checks" && page && html`<${AnswerChecks} key=${node.id+":"+node.revision} node=${node} onClaim=${onClaim} reload=${onReload} onOverview=${() => onTab("overview")} />`}
      ${activeTab === "overview" &&
      html`${node.validity === "stale" &&
      html`<${KnowledgeStaleNotice} causes=${node.staleCauses} />`}${node.kind === "root" &&
      html`<p class="kn-root-note">${t("brain.library.rootPurpose")}</p>`}${overviewRenderer ? overviewRenderer(html`<${KnowledgeContent}
        key=${node.id} node=${node} references=${references} onClaim=${onClaim} selectedClaim=${selectedClaim}
      />`) : html`<${KnowledgeContent}
        key=${node.id} node=${node} references=${references} onClaim=${onClaim} selectedClaim=${selectedClaim}
      />`}${overviewContent} `}
      ${activeTab === "connections" &&
      html`<${KnowledgeConnections}
        node=${node}
        references=${references}
      />`}
      ${activeTab === "history" &&
      html`<div class="kn-section-intro">
          <h3>${t("brain.library.pageEvolved")}</h3>
          ${historyRevision == null
            ? html`<p>${t("brain.library.historyPurpose")}</p>`
            : html`<a href=${knowledgeHistoryPath(node.id)}>${t("brain.questions.history")}</a>`}
        </div>
        ${!comparisons.length &&
        !historyLoading &&
        !historyError &&
        (historyRevision != null ? html`<div class="kn-empty" role="status">
          ${historyRevision > 0 && html`<h3>${t("brain.library.versionNumber", { value: formatNumber(historyRevision) })}</h3>`}
          <p>${t("brain.questions.revisionUnavailable")}</p>
        </div>` : html`<div class="kn-empty">
          <h3>${t("brain.library.noPreviousVersions")}</h3>
          <p>${t("brain.library.revisionsWillAppear")}</p>
        </div>`)}
        <div class="kn-timeline">
          ${comparisons.map(
            ({ revision, previous }) => html`<${KnowledgeHistoryRevision}
              key=${`${node.id}:${revision.revision}`}
              revision=${revision}
              previous=${previous}
              focused=${historyRevision != null}
            />`,
          )}
        </div>`}
      ${activeTab === "advanced" && page && html`<${ReviewTiming} node=${node} />`}
      ${activeTab === "advanced" &&
      html`<div class="kn-section-intro">
          <h3>${t("brain.library.underHood")}</h3>
          <p>${t("brain.library.exactMetadata")}</p>
        </div>
        ${selectedField &&
        html`<section class="kn-field-target" aria-label=${t("brain.library.referencedField")}>
          <h4>${t("brain.library.referencedFieldName", { field: selectedField })}</h4>
          <pre class="kn-code">
${JSON.stringify(
              node.canonicalFields?.[selectedField] ??
                t("brain.library.fieldUnavailable"),
              null,
              2,
            )}</pre
          >
        </section>`}
        <dl class="kn-facts">
          <dt>${t("brain.library.identity")}</dt>
          <dd>${node.id}</dd>
          <dt>${t("brain.library.revision")}</dt>
          <dd>${t("brain.library.revisionMeaning", { edit: formatNumber(node.revision), meaning: formatNumber(node.meaningRevision) })}</dd>
          ${!["wiki", "root", "loop"].includes(node.kind) && html`<dt>${t("brain.library.nextReview")}</dt>
          <dd>
            ${node.metadata?.nextReviewAt == null
              ? t("brain.library.noExplicitReview")
              : `${formatDate(node.metadata.nextReviewAt, { dateStyle: "medium" })} ${formatTime(node.metadata.nextReviewAt)}`}
          </dd>`}
        </dl>
        ${["wiki", "root", "loop"].includes(node.kind) && html`<${KnowledgeReviewDecisions} key=${node.id} node=${node} />`}
        <section>
          <h4>${t("brain.library.fieldsReview")}</h4>
          <pre class="kn-code">
${JSON.stringify({ fields: node.canonicalFields, review: node.metadata }, null, 2)}</pre
          >
        </section>
        <section>
          <h4>${t("brain.library.claimDependencies")}</h4>
          <pre class="kn-code">
${JSON.stringify({ claims, dependencies: node.dependencies ?? [] }, null, 2)}</pre
          >
        </section>`}
    </div>
  </article>`;
}
