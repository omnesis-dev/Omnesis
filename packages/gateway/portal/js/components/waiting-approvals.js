// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Says on any page that something waits for the owner's decision. Beside a
// sidebar that is always in view, its "Approvals waiting" row already shows it,
// so this is only announced to a screen reader; on a narrow screen, where that
// row is behind the menu button, a strip above the page says it too.

import { html } from "htm/preact";
import { waitingKinds, waitingSummary } from "../lib/attention.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { WaitingStrip } from "./waiting-strip.js";

/** Whether the page on screen already shows what waits of this kind. */
function isShown({ kind, topic }, route, watchId) {
  if (route.view === "approvals") return true;
  switch (topic) {
    case "devices":
    case "access":
      return route.view === "settings" && route.tab === topic;
    case "answers":
      return route.view === "privacy" &&
        !(route.conversationId || route.directSessionId || route.watchReviewId || route.auditWatchId);
    default:
      return route.view === "watches" && !route.watchFiringId && !route.watchCompileId &&
        (!route.watchId || (route.watchId === watchId && (kind !== "tasks" || route.watchTab === "delivery")));
  }
}

export function WaitingApprovals({ attention, route }) {
  const waiting = waitingSummary(waitingKinds(attention));
  const elsewhere = waitingSummary(
    waitingKinds(attention).filter((item) => !isShown(item, route, attention.watches.watchId)),
  );
  return html`
    <p class="sr-only" aria-live="polite">${waiting?.text ?? ""}</p>
    ${elsewhere && html`<${WaitingStrip}
      className="approvals-strip"
      label=${t("shell.nav.approvals")}
      items=${[{
        key: "approvals",
        text: elsewhere.text,
        actionLabel: t("access.approvals.review"),
        onAction: () => navigate(elsewhere.href),
      }]}
    />`}
  `;
}
