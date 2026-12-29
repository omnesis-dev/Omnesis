// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { LibraryApi, LibraryRefusal, type LibraryRequest } from "../library/api.js";
import { logoAt, sourceMeta } from "./source-pictures.js";
import type { App } from "../app/app.js";
import type { LifecycleState } from "../app/lifecycle.js";

export interface StubRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

type Answer = ((request: StubRequest) => unknown) | object | string | number | boolean | null;

/** A drawn boat, so that a window the tests come to shows a picture when an application draws it. */
export const PICTURE = {
  mime: "image/png",
  data: readFileSync(new URL("picture.png", import.meta.url)),
  name: undefined,
};

/** This computer, as the library knows it. */
export const HERE = "computer-here";

/** A refusal as the library sends one. */
export const refusal = (status: number, code?: string): LibraryRefusal =>
  new LibraryRefusal(status, code, `Refused (${status}).`, {});

export const readyState: LifecycleState = {
  phase: "ready",
  mode: "home",
  encrypted: true,
  collecting: true,
  storageAdmission: { state: "ready", validUntil: Number.MAX_SAFE_INTEGER },
  remoteRoute: { state: "ready", validUntil: Number.MAX_SAFE_INTEGER },
  connection: { url: "https://library.example.com", token: "test-token", collectorDeviceId: HERE },
};

/**
 * Answers a page's requests without a network. An answer is a value, or a function of the request
 * that may throw a `refusal` or return a promise; the last one set for a path wins. Answers still
 * pass through the page's own validation. Call `restore()` after the test.
 */
export class StubLibrary {
  readonly requests: StubRequest[] = [];
  /** What the library says of Image Understanding; undefined for one that does not know it. */
  imageUnderstanding: boolean | undefined;
  #switched = 0;
  readonly #answers = new Map<string, Answer>();
  readonly #original = {
    json: LibraryApi.prototype.json,
    send: LibraryApi.prototype.send,
    file: LibraryApi.prototype.file,
  };

  constructor() {
    this.on("GET", "/admin/sources", { items: [] });
    this.on("GET", "/admin/devices", {
      items: [{ id: HERE, name: "Desk", kind: "collector", online: true, pairedAt: 1 }],
    });
    this.on("GET", "/portal/source-meta.json", sourceMeta());
    this.on("GET", "/agent/conversations", { conversations: [] });
    this.on("GET", "/admin/sync/status", { items: [] });
    this.on("GET", "/status", {});
    const answer = this.#answer.bind(this);
    LibraryApi.prototype.json = async (method, path, schema, options) =>
      schema.parse(structuredClone(await answer(method, path, options)));
    LibraryApi.prototype.send = async (method, path, options) => {
      await answer(method, path, options);
    };
    LibraryApi.prototype.file = async (path, options) => {
      const logo = this.#answers.has(`GET ${path}`) ? undefined : logoAt(path);
      return (logo ?? (await answer("GET", path, options)) ?? PICTURE) as typeof PICTURE;
    };
  }

  /** `path` is without its query. */
  on(method: string, path: string, answer: Answer): this {
    this.#answers.set(`${method} ${path}`, answer);
    return this;
  }

  /** Gives documents a small picture, and some of them a description that comes with their text. */
  pictures(documents: Readonly<Record<string, { readonly caption?: object }>>): this {
    for (const id of Object.keys(documents)) this.on("GET", `/documents/${id}/preview`, null);
    return this.on("POST", "/documents/bulk", ({ body }) => {
      const { ids, summary } = body as { ids: string[]; summary?: boolean };
      const docs = ids.flatMap((id) => {
        const found = documents[id];
        if (!found) return [];
        const preview = { url: `/documents/${id}/preview`, width: 300, height: 200 };
        return [[id, { preview, ...(summary ? {} : found) }]];
      });
      return { docs: Object.fromEntries(docs) as object };
    });
  }

  /** Turns Image Understanding on or off, and lets the application notice. */
  async switchImageUnderstanding(app: App, on: boolean): Promise<void> {
    this.imageUnderstanding = on;
    // What the library offers is read again only after a while.
    const later = Date.now() + ++this.#switched * 120_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await app.library.approvals.refresh();
    } finally {
      clock.mockRestore();
    }
  }

  /** The requests made to one path, oldest first. */
  to(method: string, path: string): StubRequest[] {
    return this.requests.filter((request) => request.method === method && request.path === path);
  }

  restore(): void {
    Object.assign(LibraryApi.prototype, this.#original);
  }

  async #answer(method: string, path: string, options: LibraryRequest = {}): Promise<unknown> {
    const url = new URL(path, "https://library.example.com");
    const request: StubRequest = {
      method,
      path: decodeURIComponent(url.pathname),
      query: url.searchParams,
      body: options.body,
      headers: options.headers ?? {},
    };
    this.requests.push(request);
    const answer = this.#answers.get(`${method} ${request.path}`);
    if (answer === undefined) throw refusal(404);
    const value: unknown = typeof answer === "function" ? await answer(request) : answer;
    options.signal?.throwIfAborted();
    if (request.path === "/status" && this.imageUnderstanding !== undefined) {
      const status = value as { lab?: object };
      return { ...status, lab: { ...status.lab, imageUnderstanding: this.imageUnderstanding } };
    }
    return value;
  }
}
