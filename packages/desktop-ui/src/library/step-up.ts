// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { LibraryRefusal, type LibraryRequest } from "./api.js";
import { OwnerError } from "./failure.js";
import type { App } from "../app/app.js";

const target = z.object({ method: z.string(), path: z.string(), bodySha256: z.string() });
const opened = z.object({ ceremony: z.string(), page: z.string(), expiresAt: z.number() });

const POLL_MS = 1_500;
/** The page can answer one confirmation while the library asks for the next. */
const MAX_CONFIRMATIONS = 2;

export const isStepUpRequired = (error: unknown): boolean =>
  error instanceof LibraryRefusal && error.code === "STEP_UP_REQUIRED";

/**
 * Makes a change that the library may ask the owner to confirm with their passkey. The library's
 * own page opens in the browser; the change goes through once the passkey confirmed it there.
 * `waiting` tells the caller while the browser has the owner's attention.
 */
export async function confirmedJson<T extends z.ZodType>(
  app: App,
  method: string,
  path: string,
  schema: T,
  options: LibraryRequest & { readonly waiting?: (waits: boolean) => void } = {},
): Promise<z.output<T>> {
  const { waiting, ...request } = options;
  const { api } = app.library;
  let headers = request.headers;
  for (let attempt = 0; ; attempt++) {
    try {
      return await api.json(method, path, schema, { ...request, ...(headers ? { headers } : {}) });
    } catch (error) {
      if (error instanceof LibraryRefusal && error.code === "STEP_UP_UNAVAILABLE") {
        throw new OwnerError(
          "Your library’s security lock is on. Make this change on the computer that keeps your library.",
        );
      }
      if (!isStepUpRequired(error) || attempt === MAX_CONFIRMATIONS) throw error;
      const asked = target.safeParse(
        ((error as LibraryRefusal).body as { detail?: unknown } | undefined)?.detail,
      );
      if (!asked.success) throw error;
      waiting?.(true);
      try {
        headers = {
          ...request.headers,
          "x-omnesis-step-up": await confirm(app, asked.data, request.signal),
        };
      } finally {
        waiting?.(false);
      }
    }
  }
}

async function confirm(
  app: App,
  request: z.infer<typeof target>,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { api } = app.library;
  const pass = signal ? { signal } : {};
  const ceremony = await api.json("POST", "/admin/step-up/page", opened, {
    body: request,
    ...pass,
  });
  if (URL.parse(ceremony.page)?.protocol !== "https:") {
    throw new OwnerError("Omnesis received an invalid page address. Try again.");
  }
  await app.call("openUrl", { url: ceremony.page });
  const stop = signal ? AbortSignal.any([signal, api.signal]) : api.signal;
  while (Date.now() < ceremony.expiresAt) {
    await delay(POLL_MS, undefined, { signal: stop });
    try {
      const answer = await api.json(
        "POST",
        "/admin/step-up/page/result",
        z.object({ stepUpId: z.string().min(1) }),
        { body: { ceremony: ceremony.ceremony }, ...pass },
      );
      app.run(app.call("presentWindow", {}));
      return answer.stepUpId;
    } catch (error) {
      if (!(error instanceof LibraryRefusal && error.code === "STEP_UP_PENDING")) throw error;
    }
  }
  throw new OwnerError("Your passkey is needed for this. Try again to confirm it’s you.");
}
