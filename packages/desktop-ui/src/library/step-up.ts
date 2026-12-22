// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { LibraryRefusal, type LibraryApi } from "./api.js";

const ceremony = z.object({ ceremony: z.string(), page: z.string() });
export type PasskeyCeremony = z.infer<typeof ceremony>;

const POLL_MS = 1_000;
/** How long the library keeps the page open. Its own clock may differ from this one. */
const LIFETIME_MS = 5 * 60_000;

/** Why a change that needs the owner's passkey was not made, in words for the owner. */
export class PasskeyError extends Error {
  constructor(readonly reason: "cancelled" | "expired" | "locked") {
    super(
      {
        cancelled: "Your passkey is needed for this change. Nothing was changed.",
        expired: "The confirmation page expired before your passkey was used. Nothing was changed.",
        locked:
          "Your library’s security lock is on. Make this change on the computer that keeps your library.",
      }[reason],
    );
  }
}

/** Shows the page that asks for the passkey until the signal aborts. */
export type PasskeyPrompt = (ceremony: PasskeyCeremony, signal: AbortSignal) => Promise<void>;

export interface GuardedChange {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/**
 * Makes one change, and once more with the owner's passkey when the library asks for it. The
 * confirmation holds for exactly this request, once, for a minute, and only this computer's own
 * credential can collect it, so a page that was opened somewhere else confirms nothing here.
 */
export async function withPasskey<T>(
  api: LibraryApi,
  change: GuardedChange,
  prompt: PasskeyPrompt,
  send: (headers: Readonly<Record<string, string>>) => Promise<T>,
  pollMs = POLL_MS,
): Promise<T> {
  try {
    return await send({});
  } catch (error) {
    if (isLocked(error)) throw new PasskeyError("locked");
    if (!(error instanceof LibraryRefusal) || error.code !== "STEP_UP_REQUIRED") throw error;
  }
  const url = new URL(change.path, api.connection.url);
  const opened = await api
    .json("POST", "/admin/step-up/page", ceremony, {
      body: {
        method: change.method,
        path: url.pathname + url.search,
        bodySha256: createHash("sha256").update(JSON.stringify(change.body)).digest("hex"),
      },
    })
    .catch((error: unknown) => {
      if (isLocked(error)) throw new PasskeyError("locked");
      throw error;
    });
  if (URL.parse(opened.page)?.protocol !== "https:") {
    throw new Error("Omnesis received an invalid confirmation page. Try again.");
  }
  const finished = new AbortController();
  const dismissed = prompt(opened, finished.signal).then(() => {
    if (!finished.signal.aborted) throw new PasskeyError("cancelled");
    return "";
  });
  try {
    const id = await Promise.race([collect(api, opened, pollMs, finished.signal), dismissed]);
    return await send({ "x-omnesis-step-up": id });
  } finally {
    finished.abort();
    dismissed.catch(() => {});
  }
}

const isLocked = (error: unknown): boolean =>
  error instanceof LibraryRefusal && error.code === "STEP_UP_UNAVAILABLE";

async function collect(
  api: LibraryApi,
  { ceremony: id }: PasskeyCeremony,
  pollMs: number,
  signal: AbortSignal,
): Promise<string> {
  const until = Date.now() + LIFETIME_MS;
  while (!signal.aborted && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    try {
      const { stepUpId } = await api.json(
        "POST",
        "/admin/step-up/page/result",
        z.object({ stepUpId: z.string() }),
        { body: { ceremony: id }, signal },
      );
      return stepUpId;
    } catch (error) {
      if (!(error instanceof LibraryRefusal)) {
        // A dropped connection says nothing about the passkey; the next attempt asks again.
        if (api.signal.aborted || signal.aborted) throw error;
        continue;
      }
      if (error.code === "STEP_UP_PENDING") continue;
      if (error.code === "STEP_UP_EXPIRED") break;
      throw error;
    }
  }
  throw new PasskeyError("expired");
}
