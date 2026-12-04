// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { NodeReviewDetails } from "./knowledge-decision-context.js";
import { html } from "htm/preact";
import { annotationLifecycle } from "./knowledge-annotation-state.js";
import { KnowledgeSubjectContext } from "./knowledge-subject-context.js";
import { useState } from "preact/hooks";
import { Segmented } from "../components/segmented.js";
import { KnowledgeClaimReader } from "./knowledge-claim-reader.js";
import {
  claimMarkupRanges,
  renderKnowledgeMarkdown,
  internalKnowledgeHref,
} from "./knowledge-claim-markdown.js";
import { KnowledgeConnections } from "./knowledge-connections.js";
import { KnowledgeStaleNotice } from "./knowledge-stale-notice.js";
import { knowledgeHistoryComparisons, KnowledgeHistoryRevision } from "./knowledge-history.js";
import { t } from "../lib/i18n.js";

export const knowledgePath = (id) => `/portal/debug/brain/knowledge/${encodeURIComponent(id)}`;
export const knowledgeKinds = [
  ["", { toString() { return t("content.knowledge.kindAll"); } }],
  ["root", { toString() { return t("content.knowledge.kindRoot"); } }],
  ["wiki", { toString() { return t("content.knowledge.kindWikiPlural"); } }],
  ["loop", { toString() { return t("content.knowledge.kindLoopPlural"); } }],
  ["doc_annotation", { toString() { return t("content.knowledge.kindDocNotePlural"); } }],
  ["person_annotation", { toString() { return t("content.knowledge.kindPersonNotePlural"); } }],
  ["observation", { toString() { return t("content.knowledge.kindObsPlural"); } }],
];
export const kindLabel = (kind) =>
  ({
    root: t("content.knowledge.kindRoot"),
    wiki: t("content.knowledge.kindWiki"),
    loop: t("content.knowledge.kindLoop"),
    doc_annotation: t("content.knowledge.kindDocNote"),
    person_annotation: t("content.knowledge.kindPersonNote"),
    observation: t("content.knowledge.kindObs"),
  })[kind] ?? t("content.knowledge.kindPage");
export const readable = (value) => String(value ?? "").replaceAll("_", " ");
export const dateLabel = (value) =>
  value == null
    ? t("content.knowledge.dateUnavailable")
    : new Date(value).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
export const knowledgeReferenceHref = internalKnowledgeHref;
export function KnowledgeBadge({ value }) {
  const label =
    {
      current: t("content.knowledge.badgeCurrent"),
      stale: t("content.knowledge.badgeStale"),
      verified: t("content.knowledge.badgeVerified"),
      unverified: t("content.knowledge.badgeUnverified"),
      rejected: t("content.knowledge.badgeRejected"),
      disputed: t("content.knowledge.badgeDisputed"),
      unsupported: t("content.knowledge.badgeUnsupported"),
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
  return html`<div class="kn-content-mode" role="group" aria-label=${t("content.knowledge.contentDisplayAria")}>
      <${Segmented}
        options=${[{ value: "markdown", label: t("content.knowledge.modeMarkdown") }, { value: "raw", label: t("content.knowledge.modeRaw") }]}
        value=${mode}
        onChange=${setMode}
      />
    </div>
    ${selectedClaim && !claims.some((claim) => claim.id === selectedClaim) && html`<p class="kn-claim-missing" role="status">${t("content.knowledge.claimMissing")}</p>`}
    ${mode === "raw"
      ? html`<pre class="kn-code kn-raw-content" aria-label=${t("content.knowledge.rawMarkdownAria")}><code>${node.markdown ?? ""}</code></pre>`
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
            <h3>${t("content.knowledge.emptySynthesisTitle")}</h3>
            <p>${t("content.knowledge.emptySynthesisBody")}</p>
          </div>`}`;
}
export function KnowledgeDetail({
  node,
  history = [],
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
}) {
  const lifecycle = annotationLifecycle(node);
  const claims = node.claims ?? [],
    verified = claims.filter((claim) => claim.verification === "verified").length;
  const selectedField =
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("field");
  const tabs = [
    ["overview", t("content.knowledge.tabOverview")],
    ["connections", t("content.knowledge.tabConnections")],
    ["history", t("content.knowledge.tabHistory")],
    ["advanced", t("content.knowledge.tabAdvanced")],
  ];
  return html`<article class="kn-reader">
    <header class="kn-reader-header">
      <div class="kn-eyebrow">
        ${kindLabel(node.kind)} ${lifecycle.length ? lifecycle.map((label) => html`<span class="kn-badge">${label}</span>`) : html`<${KnowledgeBadge} value=${node.validity} />`}
      </div>
      ${!hideTitle && html`<h2>${node.title}</h2>`}
      <${KnowledgeSubjectContext} node=${node} />
      ${headerContent}
      ${["wiki", "root", "loop"].includes(node.kind) && html`<div class="kn-review-context"><span>${node.metadata?.nextReviewAt == null ? t("content.knowledge.reviewTimingAuto") : t("content.knowledge.nextReviewAt", { date: new Date(node.metadata.nextReviewAt).toLocaleString() })}</span><${NodeReviewDetails} node=${node} /></div>`}
      <p class="kn-caption">
        ${t("content.knowledge.updatedAt", { date: dateLabel(node.updatedAt) })}${claims.length && !lifecycle.length
          ? t("content.knowledge.claimsVerifiedCount", { verified, total: claims.length })
          : ""}
      </p>
    </header>
    <div class="kn-tabs" aria-label=${t("content.knowledge.pageSectionsAria")}>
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
      ${activeTab === "overview" &&
      html`${node.validity === "stale" &&
      html`<${KnowledgeStaleNotice} causes=${node.staleCauses} />`}${node.kind === "root" &&
      html`<p class="kn-root-note">
        ${t("content.knowledge.rootNote")}
      </p>`}${overviewRenderer ? overviewRenderer(html`<${KnowledgeContent}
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
          <h3>${t("content.knowledge.historyHeading")}</h3>
          <p>
            ${t("content.knowledge.historyIntro")}
          </p>
        </div>
        ${!history.length &&
        !historyLoading &&
        !historyError &&
        html`<div class="kn-empty">
          <h3>${t("content.knowledge.noHistoryTitle")}</h3>
          <p>${t("content.knowledge.noHistoryBody")}</p>
        </div>`}
        <div class="kn-timeline">
          ${knowledgeHistoryComparisons(history).map(
            ({ revision, previous }) => html`<${KnowledgeHistoryRevision}
              key=${`${node.id}:${revision.revision}`}
              revision=${revision}
              previous=${previous}
            />`,
          )}
        </div>`}
      ${activeTab === "advanced" &&
      html`<div class="kn-section-intro">
          <h3>${t("content.knowledge.advancedHeading")}</h3>
          <p>${t("content.knowledge.advancedIntro")}</p>
        </div>
        ${selectedField &&
        html`<section class="kn-field-target" aria-label=${t("content.knowledge.referencedFieldAria")}>
          <h4>${t("content.knowledge.referencedFieldTitle", { field: selectedField })}</h4>
          <pre class="kn-code">
${JSON.stringify(
              node.canonicalFields?.[selectedField] ??
                t("content.knowledge.fieldUnavailable"),
              null,
              2,
            )}</pre
          >
        </section>`}
        <dl class="kn-facts">
          <dt>${t("content.knowledge.factIdentity")}</dt>
          <dd>${node.id}</dd>
          <dt>${t("content.knowledge.factRevision")}</dt>
          <dd>${t("content.knowledge.revisionValue", { revision: node.revision, meaning: node.meaningRevision })}</dd>
          ${!["wiki", "root", "loop"].includes(node.kind) && html`<dt>${t("content.knowledge.factNextReview")}</dt>
          <dd>
            ${node.metadata?.nextReviewAt == null
              ? t("content.knowledge.noExplicitReviewDate")
              : new Date(node.metadata.nextReviewAt).toLocaleString()}
          </dd>`}
        </dl>
        <section>
          <h4>${t("content.knowledge.canonicalFieldsHeading")}</h4>
          <pre class="kn-code">
${JSON.stringify({ fields: node.canonicalFields, review: node.metadata }, null, 2)}</pre
          >
        </section>
        <section>
          <h4>${t("content.knowledge.exactDependenciesHeading")}</h4>
          <pre class="kn-code">
${JSON.stringify({ claims, dependencies: node.dependencies ?? [] }, null, 2)}</pre
          >
        </section>`}
    </div>
  </article>`;
}
