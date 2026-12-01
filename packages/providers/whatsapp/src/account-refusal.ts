// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DisconnectReason } from "@whiskeysockets/baileys";

/**
 * A close in which WhatsApp refused this account or this link, as opposed to a
 * close that a later attempt can get past. Retrying a refusal can never
 * succeed and only repeats the login WhatsApp just turned away, so the
 * provider stops connecting and says why.
 *
 * `persistent` refusals hold until the device is linked again, across a
 * restart or a re-enabled source. The others hold until the source is turned
 * off and on again or the collector restarts.
 */
export interface AccountRefusal {
  statusCode: number;
  message: string;
  persistent: boolean;
}

interface RefusalRule {
  persistent: boolean;
  message(relink: string): string;
}

/**
 * The refusals, by close status code. Only codes WhatsApp sends about the
 * account or the link belong here. 405 (outdated client) and every 5xx are
 * left out: 405 clears with a newer advertised version, and Baileys reports
 * 500 for any stream error it does not recognise.
 */
const REFUSALS: ReadonlyMap<number, RefusalRule> = new Map<number, RefusalRule>([
  [
    DisconnectReason.loggedOut,
    {
      persistent: true,
      message: (relink) => `WhatsApp logged out — device was unlinked. ${relink}`,
    },
  ],
  [
    DisconnectReason.forbidden,
    {
      persistent: true,
      message: (relink) =>
        "WhatsApp refused this account (403 forbidden); it may be banned or restricted. " +
        "Omnesis stopped connecting and will not try again until the device is linked again. " +
        `Check the WhatsApp app on the phone first. ${relink}`,
    },
  ],
  [
    DisconnectReason.connectionReplaced,
    {
      persistent: false,
      message: () =>
        "Another connection took over this WhatsApp link (440 connection replaced). " +
        "Omnesis stopped connecting so the two do not keep displacing each other. " +
        "Make sure only one collector uses this account, then turn the source off and on again.",
    },
  ],
]);

function relinkHint(account: string): string {
  return `Run 'omnesis sources reauth whatsapp:${account}' and scan a new QR code to link it again.`;
}

/**
 * The refusal a close carries, or null when the close may be retried.
 *
 * A device that has not finished pairing (`linked` false) is never refused:
 * Baileys closes a pairing socket with these codes on its way to a fresh QR.
 */
export function classifyAccountRefusal(
  statusCode: number | undefined,
  linked: boolean,
  account: string,
): AccountRefusal | null {
  if (!linked || statusCode === undefined) return null;
  const rule = REFUSALS.get(statusCode);
  if (!rule) return null;
  return { statusCode, persistent: rule.persistent, message: rule.message(relinkHint(account)) };
}

/**
 * The message for a refusal persisted with the device's unlink marker. A
 * marker without a recorded persistent code is a logout.
 */
export function persistedRefusalMessage(statusCode: number | null, account: string): string {
  const recorded = statusCode === null ? undefined : REFUSALS.get(statusCode);
  const rule = recorded?.persistent ? recorded : REFUSALS.get(DisconnectReason.loggedOut)!;
  return rule.message(relinkHint(account));
}
