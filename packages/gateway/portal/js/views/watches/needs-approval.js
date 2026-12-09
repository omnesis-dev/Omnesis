// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The mark a Watches row wears while it waits for the owner: a new watch an
 * agent asked for, or a change to one. It is the sidebar's attention mark with
 * its words beside it, so the row and the Watches item in the sidebar say the
 * same thing in the same colour.
 */

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { AttentionIcon } from "../../components/attention-icon.js";

export function WatchNeedsApprovalMark({ change = false }) {
  const label = change ? t("watches.needsApproval.change") : t("watches.needsApproval.watch");
  return html`<span class="watch-needs-approval">
    <${AttentionIcon} label=${label} />
    <span aria-hidden="true">${t("watches.needsApproval.short")}</span>
  </span>`;
}
