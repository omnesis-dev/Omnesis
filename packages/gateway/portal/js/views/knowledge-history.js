// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { PrivacyPolicyDiff } from "./policies/policy.js";
import { t } from "../lib/i18n.js";

/** The extra snapshot is comparison context, never a thirty-first visible entry. */
export function knowledgeHistoryComparisons(history) {
  const byRevision = new Map(history.map((revision) => [revision.revision, revision]));
  return history.slice(0, 30).map((revision) => ({
    revision,
    previous: revision.previousRevision === 0 ? null : byRevision.get(revision.previousRevision),
  }));
}

export function knowledgeRevisionText(revision) {
  return revision ? `# ${revision.title ?? ""}\n\n${revision.markdown ?? revision.plainText ?? ""}` : "";
}

export function KnowledgeHistoryRevision({ revision, previous }) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const placementStatus = revision.diff?.placementAssessment?.status;
  const placementLabel = placementStatus === "integrated" ? t("content.knowledge.placementConnected")
    : placementStatus === "standalone" ? t("content.knowledge.placementStandalone")
      : placementStatus === "deferred" ? t("content.knowledge.placementDeferred") : null;
  const before = knowledgeRevisionText(previous);
  const after = knowledgeRevisionText(revision);
  return html`<section class="kn-revision">
    <header>
      <h4>${t("content.knowledge.versionHeading", { revision: revision.revision })}</h4>
      <time>${new Date(revision.createdAt).toLocaleString()}</time>
    </header>
    <p class="kn-caption">
      ${t("content.knowledge.claimsChangedCount", { count: revision.diff?.changedClaimIds?.length ?? 0, noun: t((revision.diff?.changedClaimIds?.length ?? 0) === 1 ? "content.knowledge.claimSingular" : "content.knowledge.claimPlural") })}
      · ${revision.validity === "stale" ? t("content.knowledge.neededReview") : t("content.knowledge.currentWhenSaved")}
      ${placementLabel ? t("content.knowledge.placementSuffix", { label: placementLabel }) : null}
    </p>
    <details onToggle=${(event) => setExpanded(event.currentTarget.open)}>
      <summary>${previous === null ? t("content.knowledge.initialVersion") : t("content.knowledge.changesFromVersion", { revision: revision.previousRevision })}</summary>
      ${expanded && (previous === undefined
        ? html`<p class="kn-caption">${t("content.knowledge.precedingUnavailable")}</p>`
        : before === after
          ? html`<p class="kn-caption">${t("content.knowledge.noChangesInVersion")}</p>`
          : html`<${PrivacyPolicyDiff}
              before=${before}
              after=${after}
              page=${page}
              onPage=${setPage}
              label=${t("content.knowledge.changesInVersion", { revision: revision.revision })}
            />`)}
    </details>
  </section>`;
}
