// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Audit — what external agents asked of Omnesis, and what left this machine.
 *
 * Tabs over one record. Answer holds the privacy-reviewed releases
 * (including anything waiting on a decision); Direct holds the raw,
 * unreviewed reads; Watches, while that Lab feature is on, holds what
 * connected agents did with watches and what Omnesis sent their webhooks. The rules that govern a release — who may ask, over
 * what, under which policy — are configuration and live on Settings →
 * Access; this page is the record of what those rules actually did.
 *
 * The surfaces themselves live in `./privacy/`; this file only routes between
 * the feed, the two details that open on their own, and the Direct tab.
 */

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";

import { getPrivacyReviewerHealth } from "../api.js";
import { AttentionIcon } from "../components/attention-icon.js";
import { TabBar } from "../components/tab-bar.js";
import { attentionText } from "../lib/attention.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { PrivacyActivityPane, PrivacyApprovalRoute } from "./audit/activity.js";
import { DirectAuditPane, DirectSessionDetailRoute } from "./audit/direct.js";
import { WatchAuditPane, WatchReviewRoute } from "./audit/watches.js";
import { PrivacyExchangeDetailRoute } from "./audit/exchange-detail.js";
import { PrivacyHealthBanner } from "./audit/shared.js";

const AUDIT_TAB_PATHS = {
  answer: "/portal/audit",
  direct: "/portal/audit/direct",
  watches: "/portal/audit/watches",
};

function AuditDashboard({ directTab, watchesTab, watchesAvailable, waitingAnswers }) {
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

  // Route links preserve the selected audit and normal browser history.
  const tab = watchesTab && watchesAvailable ? "watches" : directTab ? "direct" : "answer";
  const switchTab = (next) => {
    if (next === tab) return;
    navigate(AUDIT_TAB_PATHS[next] ?? "/portal/audit");
  };

  return html`
    <div class="privacy-view">
      <header class="privacy-page-header">
        <div><h1>${t("access.audit.title")}</h1></div>
        <p class="privacy-page-lede">
          ${t("access.audit.lede")}
        </p>
      </header>
      <${PrivacyHealthBanner} health=${reviewerHealth} />
      <${TabBar}
        tabs=${[
          {
            key: "answer",
            href: "/portal/audit",
            label: waitingAnswers > 0
              ? html`${t("access.audit.tabAnswer")} <${AttentionIcon} label=${attentionText("answers", waitingAnswers)} />`
              : t("access.audit.tabAnswer"),
          },
          { key: "direct", label: t("access.audit.tabDirect"), href: "/portal/audit/direct" },
          ...(watchesAvailable ? [{ key: "watches", label: t("access.audit.tabWatches"), href: "/portal/audit/watches" }] : []),
        ]}
        active=${tab}
        onSelect=${switchTab}
      />
      ${tab === "answer"
        ? html`<${PrivacyActivityPane} />`
        : tab === "watches"
          ? html`<${WatchAuditPane} />`
          : html`<${DirectAuditPane} />`}
    </div>
  `;
}

export function PrivacyView({
  approvalId = null,
  conversationId = null,
  taskId = null,
  directTab = false,
  // The Watches tab exists only while the Watches Lab feature is on.
  watchesTab = false,
  watchesAvailable = false,
  directSessionId = null,
  // One watch review, shown while the Watches Lab feature is on.
  watchReviewId = null,
  // How many answers wait for review (`useAttention`), marked on the Answer tab.
  waitingAnswers = 0,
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
  />`;
}
