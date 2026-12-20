// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// RemediationBanner — the surface for a sync failure the operator has to act
// on, on the Sources page. A source whose collector reported a structured
// remedy with its error (an access grant the host keys on the collector's
// executable, say) gets one card per device and remedy, listing every source
// that grant frees, the steps, the executable to list, and the restart.
// Devices needing pairing also link to their repair and forget flows.

import { html } from "htm/preact";
import { useMemo } from "preact/hooks";
import { sourceIcon, sourceIconUrl, sourceLabel } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { groupRemediationsByDevice } from "./remediation-grouping.js";

/**
 * One remedy for one device, rendered without hooks so it can be tested as a
 * plain function. `deviceName` is resolved by the caller.
 */
export function RemediationCard({ group, deviceName, device }) {
  const { remediation, affectedSourceIds } = group;
  // Several accounts can share one remedy and the same artwork. Keep every
  // source in the expanded list but show each distinct icon only once.
  const icons = new Map();
  for (const id of affectedSourceIds) {
    const url = sourceIconUrl(id);
    if (!icons.has(url)) icons.set(url, id);
  }
  const needsPairing = device?.revokedAt && device?.needsPairing;
  const devicePath = `/portal/settings/devices?device=${encodeURIComponent(group.deviceId)}`;
  const steps = [...remediation.steps];
  if (remediation.restartRequired) steps.push(t("content.remediation.restartCollector"));
  return html`
    <details class="sources-banner-v2 needs-access">
      <summary>
        ${[...icons.values()].map((id) => html`
          <span key=${id} class="source-icon-wrap" aria-hidden="true" title=${sourceLabel(id)}>${sourceIcon(id)}</span>
        `)}
        <strong>${t("content.remediation.summaryOnDevice", { summary: remediation.summary, device: deviceName })}</strong>
      </summary>
      <div class="reauth-banner-text">
        <div class="reauth-banner-sources">
          ${t("content.remediation.sourcesWaiting", { count: affectedSourceIds.length, noun: t(affectedSourceIds.length === 1 ? "content.reauth.sourceSingular" : "content.reauth.sourcePlural") })}${" "}
          ${affectedSourceIds.map((id, i) => html`
            <span class="reauth-banner-src" key=${id}>
              ${i > 0 ? ", " : ""}${sourceLabel(id)}
            </span>
          `)}
        </div>
        <ol class="remediation-steps">
          ${steps.map((step, i) => html`<li key=${i}>${step}</li>`)}
        </ol>
        ${needsPairing && html`
          <div class="remediation-actions">
            ${device.kind !== "portal" && html`<a class="btn-primary" href=${`${devicePath}&deviceAction=repair`}>${t("content.remediation.pairAgain")}</a>`}
            <a class="btn-secondary" href=${`${devicePath}&deviceAction=forget`}>${t("content.remediation.forgetDevice")}</a>
          </div>
        `}
        ${remediation.executable && html`
          <div class="remediation-executable">
            <span class="remediation-executable-label">${t("content.remediation.executableLabel")}</span>
            <code title=${t("content.remediation.executableTitle")}>${remediation.executable}</code>
          </div>
        `}
      </div>
    </details>
  `;
}

/**
 * Renders one card per (device, remedy) with at least one source in `error`
 * carrying a structured remediation. `deviceById` is the page's device map,
 * which names a group its source row could not — a member of a multi-device
 * source, whose row names the owning device rather than the member.
 */
export function RemediationBanner({ sources, deviceById }) {
  const groups = useMemo(() => groupRemediationsByDevice(sources), [sources]);
  if (groups.length === 0) return null;

  const deviceNameOf = (g) =>
    g.deviceName ??
    deviceById?.get(g.deviceId)?.name ??
    (typeof g.deviceId === "string" ? g.deviceId.slice(0, 8) : t("content.remediation.itsCollector"));

  return html`
    <div class="reauth-banner-stack" role="status">
      ${groups.map((g) => html`
        <${RemediationCard}
          key=${`${g.deviceId ?? ""}:${g.remediation.summary}:${g.remediation.executable ?? ""}`}
          group=${g}
          deviceName=${deviceNameOf(g)}
          device=${deviceById?.get(g.deviceId)}
        />
      `)}
    </div>
  `;
}
