// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How a gateway shows a paired browser that it is the one the browser paired
 * with, before the browser sends it a credential at an address it learned later.
 *
 * The browser posts its device id and a fresh nonce to {@link GATEWAY_PROOF_PATH}.
 * The gateway answers with the HMAC-SHA-256 of {@link gatewayProofMessage}, in
 * lowercase hex, under the lowercase hex SHA-256 of the browser's token: what the
 * gateway stores of it. Neither the token nor its hash is ever sent. A token
 * carries 128 random bits, so an answer gives nobody a way to find it.
 *
 * It tells the paired gateway from every other server, including another Omnesis
 * gateway. It does not detect a server that holds a trusted certificate for the
 * address and passes the question on to the paired gateway.
 */

export const GATEWAY_PROOF_PATH = "/devices/gateway-proof";

/** A browser's nonce: 32 random bytes in lowercase hex. */
export const GATEWAY_PROOF_NONCE = /^[0-9a-f]{64}$/;

export function gatewayProofMessage(deviceId: string, nonce: string): string {
  return `omnesis-gateway-proof-v1\n${deviceId}\n${nonce}`;
}
