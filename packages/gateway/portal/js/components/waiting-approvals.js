// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { attentionText, WAITING_ACCESS_PATH } from "../lib/attention.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { WATCHES_PATH, watchPageHref } from "../lib/watch-paths.js";

// Keep an announcement region mounted even when the sidebar is collapsed.
// A single watch opens its decision card, including a proposed instruction change.
export function WaitingApprovals({ attention, route }) {
  const watchId = attention.watches.watchId;
  const taskOnly = attention.watches.taskOnly && watchId;
  const onWatches = route.view === "watches";
  const destinations = [
    ["access", WAITING_ACCESS_PATH, route.view === "settings" && route.tab === "access"],
    ["answers", "/portal/audit", route.view === "privacy" && !route.conversationId && !route.directSessionId && !route.watchReviewId && !route.auditWatchId],
    ["watches", watchId ? watchPageHref(watchId, taskOnly ? "delivery" : "activity") : WATCHES_PATH,
      onWatches && !route.watchFiringId && !route.watchCompileId && (!route.watchId || route.watchId === watchId)],
  ];
  const pending = destinations.filter(([topic, , reviewing]) => !reviewing && attention[topic].count > 0);
  return html`<div aria-live="polite" class="waiting-approvals">
    ${pending.map(([topic, href]) => html`<div class="access-pending" key=${topic}>
      <span>${topic === "watches" && taskOnly ? t("content.watches.approval.pendingTask") : attentionText(topic, attention[topic].count)}</span>
      <button type="button" class="btn-primary access-pending-review" onClick=${() => navigate(href)}>
        ${topic === "watches" && taskOnly ? t("content.watches.approval.reviewDelivery") : t(`access.attention.review.${topic}`)}
      </button>
    </div>`)}
  </div>`;
}
