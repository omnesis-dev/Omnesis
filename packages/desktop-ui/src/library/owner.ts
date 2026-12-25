// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  LibraryRefusal,
  type LibraryApi,
  type LibraryRequest,
  type OwnerCredential,
} from "./api.js";

type OwnerRequest = Omit<LibraryRequest, "credential">;

/**
 * Changes a library takes only from a session its owner opened, such as what an assistant may read
 * or the text of a privacy policy. This computer opens one with its own credential when the first
 * such change is made, and again once the library has forgotten it.
 */
export class OwnerApi {
  readonly #api: LibraryApi;
  #session: Promise<OwnerCredential> | undefined;

  constructor(api: LibraryApi) {
    this.#api = api;
  }

  json<T extends z.ZodType>(
    method: string,
    path: string,
    schema: T,
    options: OwnerRequest = {},
  ): Promise<z.output<T>> {
    return this.#run((credential) =>
      this.#api.json(method, path, schema, { ...options, credential }),
    );
  }

  send(method: string, path: string, options: OwnerRequest = {}): Promise<void> {
    return this.#run((credential) => this.#api.send(method, path, { ...options, credential }));
  }

  async #run<T>(work: (credential: OwnerCredential) => Promise<T>): Promise<T> {
    const session = this.#current();
    try {
      return await work(await session);
    } catch (error) {
      if (!forgotSession(error)) throw error;
      if (this.#session === session) this.#session = undefined;
    }
    return work(await this.#current());
  }

  #current(): Promise<OwnerCredential> {
    if (this.#session) return this.#session;
    const opening = this.#signIn();
    this.#session = opening;
    opening.catch(() => {
      if (this.#session === opening) this.#session = undefined;
    });
    return opening;
  }

  async #signIn(): Promise<OwnerCredential> {
    const answer = await this.#api.open("POST", "/portal/api/login", "application/json", {
      body: { token: this.#api.connection.token },
      credential: "none",
      timeoutMs: 30_000,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of answer as AsyncIterable<Buffer>) chunks.push(chunk);
    const { csrfToken } = z
      .looseObject({ csrfToken: z.string().min(1) })
      .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    const cookie = answer.headers["set-cookie"]?.[0]?.split(";", 1)[0]?.trim();
    if (!cookie || !/^[\x21-\x3a\x3c-\x7e]+=[\x21\x23-\x2b\x2d-\x3a\x3c-\x7e]+$/.test(cookie)) {
      throw new Error("Your library didn’t open a session for this change. Try again.");
    }
    return { cookie, csrfToken };
  }
}

/** A passkey that is asked for or refused has nothing to do with the session itself. */
function forgotSession(error: unknown): boolean {
  if (!(error instanceof LibraryRefusal)) return false;
  if (error.status === 401) return true;
  return error.status === 403 && !error.code?.startsWith("STEP_UP");
}
