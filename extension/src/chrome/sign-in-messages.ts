// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the gateway's portal and this extension say to each other to bring a
 * provider's sign-in back from a `http://localhost` address this computer
 * cannot open. The README describes the exchange from the portal's side.
 */

/** Marks every message of the exchange, in both directions. */
export const SIGN_IN_SOURCE = "omnesis-sign-in";
export const SIGN_IN_PROTOCOL_VERSION = 1;

/** The worker's record of the sign-ins in progress, in `chrome.storage.session`. */
export const SIGN_IN_STATE_KEY = "omnesis.signIn.v1";

const MAX_ID_CHARS = 128;
const MAX_URL_CHARS = 16_384;

export type SignInOutcome = "done" | "refused" | "failed";

/** What the portal may say. */
export type PortalMessage =
  | { type: "hello"; id: string }
  | { type: "expect"; id: string; url: string }
  | { type: "finished"; id: string; outcome: SignInOutcome }
  | { type: "cancel"; id: string };

/** What the extension answers. */
export type ExtensionMessage =
  | { type: "ready"; id: string; version: number }
  | { type: "expecting"; id: string }
  | { type: "returned"; id: string; address: string };

/** The portal's message as its content script passes it to the worker, which answers a boolean. */
export interface PortalRelay {
  type: "portal-sign-in";
  message: PortalMessage;
}

/** The worker handing a returned address to the portal tab; answered `true` once it is posted. */
export interface SignInReturned {
  type: "sign-in-returned";
  id: string;
  address: string;
}

/** What the page that replaces the dead one shows, by the ticket in its address. */
export interface SignInTicket {
  ticket?: string;
  outcome?: SignInOutcome;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** The well-formed message of the portal in `value`, with nothing else it carried, or null. */
export function readPortalMessage(value: unknown): PortalMessage | null {
  const { type, id, url, outcome } = record(value) ?? {};
  if (typeof id !== "string" || !id || id.length > MAX_ID_CHARS) return null;
  if (type === "hello" || type === "cancel") return { type, id };
  if (type === "expect" && typeof url === "string" && url.length <= MAX_URL_CHARS) {
    return { type, id, url };
  }
  if (type === "finished" && (outcome === "done" || outcome === "refused" || outcome === "failed"))
    return { type, id, outcome };
  return null;
}

export function readPortalRelay(value: unknown): PortalMessage | null {
  const relay = record(value);
  return relay?.type === "portal-sign-in" ? readPortalMessage(relay.message) : null;
}

export function readSignInReturned(value: unknown): SignInReturned | null {
  const { type, id, address } = record(value) ?? {};
  return type === "sign-in-returned" && typeof id === "string" && typeof address === "string"
    ? { type, id, address }
    : null;
}
