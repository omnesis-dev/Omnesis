// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { compareProductVersions, parseProductVersion } from "@omnesis/core/client-version";
import { et } from "../i18n/index.js";
import { minimumGatewayVersionFor } from "../push/pairing.js";
import type { CaptureStatus } from "./status.js";

/**
 * A version-skew notice, or "" when the two versions are compatible or one is
 * unknown. Optional features use capability discovery; the capture contract has a fixed
 * compatibility floor independent of the extension product minor.
 */
export function gatewayVersionNotice(
  gatewayVersion: string | null,
  extensionVersion: string | null,
): string {
  if (!gatewayVersion || !extensionVersion) return "";
  const gateway = parseProductVersion(gatewayVersion);
  const extension = parseProductVersion(extensionVersion);
  if (!gateway || !extension) return "";
  const floor = minimumGatewayVersionFor(extensionVersion);
  const order = floor ? compareProductVersions(gatewayVersion, floor) : null;
  return order !== null && order < 0
    ? et("chrome.warn.gatewayVersion", { gatewayVersion, floor })
    : "";
}

/** The single most important actionable warning, followed by historical loss notices. */
export function warningFor(status: CaptureStatus): string {
  // Every warning below describes something wrong with an existing pairing, and
  // a browser that has none is not faulty. Its state is carried by the summary
  // rather than by a warning.
  if (!status.paired) return "";
  if (status.health && !status.health.ok) {
    return et("chrome.warn.rejected", {
      reason: status.health.reason ?? et("chrome.warn.missingWriteScope"),
    });
  }
  if (!status.scopeOk) {
    return et("chrome.warn.badScope");
  }
  if (!status.hostPermissionOk) {
    return et("chrome.warn.missingHost");
  }
  if (status.handoffFailure) {
    return et("chrome.warn.handoffDelayed");
  }
  if (status.serverState) {
    return status.serverState.state === "paused"
      ? et("chrome.warn.serverPaused")
      : et("chrome.warn.serverRemoved");
  }
  if (status.retry) {
    return et(
      status.retry.kind === "document" ? "chrome.warn.retryDoc" : "chrome.warn.retryVisit",
      { reason: status.retry.reason },
    );
  }
  if (status.connectivity && !status.connectivity.reachable) {
    return et("chrome.warn.unreachable");
  }
  if (status.connectivity?.degraded) {
    return et("chrome.warn.degraded", {
      reason: status.connectivity.reason ? ` (${status.connectivity.reason})` : "",
    });
  }
  if (status.paired && !status.policyLoaded) {
    return et("chrome.warn.waitingPolicy");
  }
  if (status.queueCorruption) {
    const count = status.queueCorruption.discarded;
    return count === null
      ? et("chrome.warn.queueCorruptionUnknown")
      : et("chrome.warn.queueCorruptionCount", { count });
  }
  if (status.queueOverflow) {
    const { discardedDocuments, discardedVisits } = status.queueOverflow;
    return et("chrome.warn.queueOverflow", {
      docs: et("chrome.warn.queueOverflowDocs", { count: discardedDocuments }),
      visits: et("chrome.warn.queueOverflowVisits", { count: discardedVisits }),
    });
  }
  if (status.failure) {
    return et(
      status.failure.kind === "document" ? "chrome.warn.failureDoc" : "chrome.warn.failureVisit",
      { count: status.failure.count, reason: status.failure.reason },
    );
  }
  return gatewayVersionNotice(status.gatewayVersion, status.extensionVersion);
}

/** Historical loss notices do not mean current capture is still broken. */
export function hasActiveFailure(status: CaptureStatus): boolean {
  // Every condition below is a property of a pairing, so a browser without one
  // is not failing at any of them. Guarding once here rather than per clause
  // keeps the next condition added from having to remember it, and keeps this
  // answer consistent with `warningFor`.
  if (!status.paired) return false;
  return Boolean(
    (status.health && !status.health.ok) ||
    status.handoffFailure ||
    status.retry ||
    status.serverState ||
    !status.scopeOk ||
    !status.hostPermissionOk ||
    !status.policyLoaded ||
    (status.connectivity && (!status.connectivity.reachable || status.connectivity.degraded)),
  );
}
