// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Signing in to Beeper Server, the headless Beeper.
 *
 * Its API is Beeper Desktop's, OAuth endpoints included, but an approval waits
 * for an app window that Server does not have and times out
 * (https://github.com/beeper/cli/issues/84). The one token it accepts is the
 * session token its own setup stored, which the owner copies from the Beeper
 * CLI's file. That token can also send and change things; nothing narrower
 * exists, so the operator is told, and the client's read-only paths are what
 * keeps Omnesis to reading.
 *
 * Nothing in `/v1/info` tells the two apart (Server reports Desktop's bundle
 * id), which is why the operator is asked which one they run.
 */

import { AuthFailure, config } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { BeeperClient } from "./client.js";
import { MemoryTokens } from "./credentials.js";
import type { AuthNotice, AuthSession } from "@omnesis/source-sdk";
import type { BeeperClientOptions } from "./client.js";
import type { TokenSet } from "./oauth.js";
import type { BeeperAccount } from "./types.js";

/** Where the Beeper CLI keeps the address and token of the Server it set up. */
const TARGET_FILE = "~/.beeper/targets/server.json";

/** The Beeper CLI gives the first Server it sets up the port after Beeper Desktop's 23373. */
const DEFAULT_SERVER_ADDRESS = "http://127.0.0.1:23374";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const COPY_AGAIN = `Copy accessToken and baseURL again from ${TARGET_FILE} on the machine that runs Beeper Server.`;

const serverFields = config.object({
  address: config.string({
    label: "Beeper Server address",
    required: true,
    placeholder: DEFAULT_SERVER_ADDRESS,
    help: "The baseURL value in that file.",
    pattern: "^\\s*https?://[^\\s/?#@]+/?\\s*$",
    patternHint: "An address starting with http:// or https://, with no path",
  }),
  token: config.secret({
    label: "Beeper Server token",
    required: true,
    help: "The accessToken value in that file, without the quotes.",
    pattern: "^\\s*[A-Za-z0-9._~+/=-]+\\s*$",
    patternHint: "Paste the token alone, without quotes or spaces",
  }),
});

export const SERVER_TOKEN_NOTICE: AuthNotice = {
  title: "Beeper Server's token can do more than read.",
  detail:
    "Beeper Server has no read-only token, so the one you pasted can also send and change messages. " +
    "Omnesis never does: its client can only issue read requests. " +
    "The token is stored with the collector's other credentials.",
};

export interface ServerSignIn {
  tokens: TokenSet;
  baseUrl: string;
  accounts: BeeperAccount[];
}

/** Ask for the Server's address and token, and prove them by reading the account list. */
export async function signInToServer(
  session: AuthSession,
  storedAddress: string | undefined,
  clientOptions: BeeperClientOptions,
): Promise<ServerSignIn> {
  const answer = await session.ask({
    kind: "fields",
    title: "Connect Beeper Server",
    instructions:
      `On the machine that runs Beeper Server, open \`${TARGET_FILE}\`, where the Beeper CLI keeps ` +
      "the server's address and token. This token can also send messages, because Beeper Server " +
      "offers no read-only one; Omnesis only ever reads.",
    schema: serverFields,
    prefill: { address: storedAddress ?? DEFAULT_SERVER_ADDRESS },
  });
  const baseUrl = parseServerAddress(String(answer.address ?? ""));
  const tokens: TokenSet = { accessToken: String(answer.token ?? "").trim(), scope: "read write" };

  session.show({ kind: "wait", title: "Checking the Beeper Server token" });
  const client = new BeeperClient(new MemoryTokens(tokens), { ...clientOptions, baseUrl });
  try {
    const { accounts } = await client.listAccounts();
    return { tokens, baseUrl, accounts };
  } catch (err) {
    throw serverFailure(err, baseUrl);
  }
}

/**
 * The origin to send the token to. It can send messages, so it crosses a
 * network only over https; a Server elsewhere is reached through an https
 * proxy or a tunnel that ends on this machine.
 */
export function parseServerAddress(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw badAddress("That is not an http:// or https:// address.", COPY_AGAIN);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw badAddress(
      "Beeper Server's address is http:// or https://, a host and a port only.",
      COPY_AGAIN,
    );
  }
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw badAddress(
      `Omnesis does not send Beeper Server's token over plain http to another machine (${url.host}).`,
      "Use an https:// address, or an SSH tunnel to Beeper Server and its http://127.0.0.1 address.",
    );
  }
  return url.origin;
}

function badAddress(message: string, remedy: string): AuthFailure {
  return new AuthFailure("credential-rejected", message, { remedy });
}

function serverFailure(err: unknown, baseUrl: string): AuthFailure {
  const message = err instanceof Error ? err.message : String(err);
  if (!(err instanceof SyncError)) return new AuthFailure("unknown", message);
  switch (err.kind) {
    case "auth":
    case "permission":
      return new AuthFailure("credential-rejected", `Beeper at ${baseUrl} refused the token.`, {
        remedy: `${COPY_AGAIN} If you use Beeper Desktop, choose it instead.`,
      });
    case "network":
    case "transient":
    case "rate-limit":
      return new AuthFailure("unavailable", message, {
        remedy: `Check that Beeper Server is running and that the address is the baseURL in ${TARGET_FILE}.`,
        retryAfterMs: err.retryAfterMs,
      });
    default:
      return new AuthFailure("unknown", message, {
        remedy: `Check that the address is the baseURL in ${TARGET_FILE}.`,
      });
  }
}
