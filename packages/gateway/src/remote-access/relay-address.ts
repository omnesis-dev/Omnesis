// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { CloudRelayManagementStatus } from "@omnesis/cloud-relay";

/**
 * The address the gateway's Omnesis account gives it, with everything its
 * status says about using it. Each reader needs a different answer, and they
 * do differ: an address can serve the gateway before its certificate is
 * trusted, and keep a trusted certificate while remote access is off.
 */
export interface RelayAddress {
  /** Its public origin, once the relay assigned one. */
  origin: string | undefined;
  /**
   * The relay is turned on and the gateway enrolled with it, whether its
   * tunnel is up, reconnecting or down at this moment.
   */
  serving: boolean;
  /** It presents a publicly trusted certificate, rather than none or the placeholder it starts with. */
  certificateTrusted: boolean;
  /**
   * Its trusted certificate is on its way: the gateway is still enrolling, or
   * holds no certificate for the name or only the placeholder, and no attempt
   * has failed.
   */
  certificatePending: boolean;
  /** Devices can use it now: it serves the gateway, answers, and its certificate is trusted. */
  ready: boolean;
}

/** The part of the relay management's status these answers come from. */
export type RelayAddressStatus = Pick<
  CloudRelayManagementStatus,
  "enabled" | "publicOrigin" | "enrollment" | "certificate" | "publicMcp"
>;

/** The one reading of the relay's status that every feature uses. */
export function relayAddress(status: RelayAddressStatus): RelayAddress {
  const { enabled, enrollment, certificate } = status;
  const serving = enabled && enrollment.state === "enrolled";
  const certificateTrusted = certificate.state === "valid" || certificate.state === "expiring";
  const awaitingFirst = certificate.state === "unconfigured" || certificate.state === "bootstrap";
  return {
    origin: status.publicOrigin,
    serving,
    certificateTrusted,
    certificatePending:
      enabled &&
      !certificate.lastError &&
      (enrollment.state === "pending" || (serving && awaitingFirst)),
    ready: serving && status.publicMcp.ready && certificateTrusted,
  };
}
