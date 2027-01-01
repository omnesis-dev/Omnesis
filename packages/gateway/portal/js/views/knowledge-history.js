// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
import { useState } from "preact/hooks";
import { PrivacyPolicyDiff } from "./policies/policy.js";

/** The extra snapshot is comparison context, never a thirty-first visible entry. */
export function knowledgeHistoryComparisons(history, target = null) {
  const byRevision = new Map(history.map((revision) => [revision.revision, revision]));
  // A retained predecessor is never a substitute for a missing target.
  const visible = target == null ? history.slice(0, 30) : [byRevision.get(target)].filter(Boolean);
  return visible.map((revision) => ({
    revision,
    previous: revision.previousRevision === 0 ? null : byRevision.get(revision.previousRevision),
  }));
}

export function knowledgeRevisionText(revision) {
  return revision ? `# ${revision.title ?? ""}\n\n${revision.markdown ?? revision.plainText ?? ""}` : "";
}

export function KnowledgeHistoryRevision({ revision, previous, focused = false }) {
  const [page, setPage] = useState(0);
  const placementStatus = revision.diff?.placementAssessment?.status;
  const placementLabel = placementStatus === "integrated" ? t("brain.library.connected")
    : placementStatus === "standalone" ? t("brain.library.standalone")
      : placementStatus === "deferred" ? t("brain.library.deferred") : null;
  const before = knowledgeRevisionText(previous);
  const after = knowledgeRevisionText(revision);
  return html`<section class="kn-revision">
    <header>
      <h4>${t("brain.library.versionNumber", { value: formatNumber(revision.revision) })}</h4>
      <time>${formatDate(revision.createdAt, { dateStyle: "medium" })} ${formatTime(revision.createdAt)}</time>
    </header>
    <p class="kn-caption">
      ${t("brain.library.claimsChanged", { count: revision.diff?.changedClaimIds?.length ?? 0, value: formatNumber(revision.diff?.changedClaimIds?.length ?? 0) })}
      · ${revision.validity === "stale" ? t("brain.library.neededReview") : t("brain.library.currentWhenSaved")}
      ${placementLabel ? t("brain.library.placement", { placement: placementLabel }) : null}
    </p>
    <div class="kn-revision-diff">
      <p class="kn-caption">${previous === null ? t("brain.library.initialVersion") : t("brain.library.changesFrom", { value: formatNumber(revision.previousRevision) })}</p>
      ${previous === undefined
        ? html`<p class="kn-caption">${t("brain.library.missingPredecessor")}</p>`
        : before === after
          ? html`<p class="kn-caption">${t("brain.library.noTextChanges")}</p>`
          : html`<${PrivacyPolicyDiff}
              before=${before}
              after=${after}
              page=${page}
              onPage=${setPage}
              label=${t("brain.library.changesIn", { value: formatNumber(revision.revision) })}
            />`}
    </div>
    ${focused && html`<details open=${previous === undefined}>
      <summary>${t("brain.library.rawMarkdown")}</summary>
      <strong>${revision.title}</strong>
      <pre class="kn-code kn-raw-content"><code>${revision.markdown ?? revision.plainText ?? ""}</code></pre>
    </details>`}
  </section>`;
}
