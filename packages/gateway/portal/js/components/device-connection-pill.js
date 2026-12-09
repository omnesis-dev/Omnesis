// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** A device-reported route observation, separate from authorization and TLS trust. */
export function DeviceConnectionPill({ path, revoked = false }) {
  if (revoked || !["local", "relay", "reconnecting"].includes(path)) return null;
  const labels = { local: t("access.pill.local"), relay: t("access.pill.relay"), reconnecting: t("access.pill.reconnecting") };
  return html`<span class=${`device-connection-pill device-connection-${path}`} title=${t("access.pill.title")}>${labels[path]}</span>`;
}
