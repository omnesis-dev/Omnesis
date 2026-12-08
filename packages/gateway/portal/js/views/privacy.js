// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Audit combines privacy-reviewed answers, unreviewed Direct reads and watch activity. */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { getPrivacyReviewerHealth } from "../api.js";
import { AttentionIcon } from "../components/attention-icon.js";
import { attentionText } from "../lib/attention.js";
import { PrivacyApprovalRoute } from "./audit/activity.js";
import { DirectSessionDetailRoute } from "./audit/direct.js";
import { WatchReviewRoute } from "./audit/watches.js";
import { PrivacyExchangeDetailRoute } from "./audit/exchange-detail.js";
import { PrivacyHealthBanner } from "./audit/shared.js";
import { AuditTimeline } from "./audit/timeline.js";
import { t } from "../lib/i18n.js";

function AuditDashboard({ directTab, watchesTab, watchesAvailable, waitingAnswers, auditWatchId = null }) {
  const [reviewerHealth, setReviewerHealth] = useState(null);

  useEffect(() => {
    let cancelled = false;
    getPrivacyReviewerHealth()
      .then((health) => {
        if (!cancelled) setReviewerHealth(health);
      })
      .catch(() => {
        // The aggregate is advisory. Individual answers still fail closed.
      });
    return () => { cancelled = true; };
  }, []);

  const initialKind = watchesTab && watchesAvailable ? "watches" : directTab ? "direct" : "all";

  return html`
    <div class="privacy-view">
      <header class="privacy-page-header">
        <div><h1>${t("access.audit.title")} ${waitingAnswers > 0 ? html`<${AttentionIcon} label=${attentionText("answers", waitingAnswers)} />` : null}</h1></div>
        <p class="privacy-page-lede">
          ${t("access.audit.lede")}
        </p>
      </header>
      <${PrivacyHealthBanner} health=${reviewerHealth} />
      <${AuditTimeline} key=${`${initialKind}:${auditWatchId ?? ""}`} initialKind=${initialKind} watchesAvailable=${watchesAvailable} watchId=${watchesAvailable ? auditWatchId : null} />
    </div>
  `;
}

export function PrivacyView({
  approvalId = null,
  conversationId = null,
  taskId = null,
  directTab = false,
  // Legacy Watches links select the Watches kind while its Lab feature is on.
  watchesTab = false,
  watchesAvailable = false,
  directSessionId = null,
  // One watch review, shown while the Watches Lab feature is on.
  watchReviewId = null,
  // Pending answer attention stays visible alongside the shared timeline.
  waitingAnswers = 0,
  // One watch the timeline is narrowed to (`/portal/audit/watches?watch=<id>`).
  auditWatchId = null,
}) {
  if (approvalId) return html`<${PrivacyApprovalRoute} key=${approvalId} approvalId=${approvalId} />`;
  if (conversationId) {
    return html`<${PrivacyExchangeDetailRoute}
      key=${`${conversationId}:${taskId ?? "all"}`}
      conversationId=${conversationId}
      taskId=${taskId}
    />`;
  }
  if (watchReviewId && watchesAvailable) {
    return html`<${WatchReviewRoute} key=${watchReviewId} approvalId=${watchReviewId} />`;
  }
  if (directSessionId) {
    return html`<${DirectSessionDetailRoute} key=${directSessionId} sessionId=${directSessionId} />`;
  }
  return html`<${AuditDashboard}
    directTab=${directTab}
    watchesTab=${watchesTab}
    watchesAvailable=${watchesAvailable}
    waitingAnswers=${waitingAnswers}
    auditWatchId=${auditWatchId}
  />`;
}
