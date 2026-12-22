// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LibraryApi, type LibraryEvent } from "../library/api.js";
import { StubLibrary } from "./library-stub.js";
import type { Topic } from "../library/signals.js";

/** A stubbed library that also opens owner sessions and says what changed when a test asks. */
export class StubApprovals extends StubLibrary {
  /** Requests sent with an owner session, as "METHOD path". */
  readonly byOwner: string[] = [];
  readonly #streams = new Set<(event: LibraryEvent) => void>();
  readonly #before = {
    open: LibraryApi.prototype.open,
    events: LibraryApi.prototype.events,
    json: LibraryApi.prototype.json,
    send: LibraryApi.prototype.send,
  };

  constructor() {
    super();
    const { json, send } = LibraryApi.prototype;
    const { byOwner } = this;
    const streams = this.#streams;
    LibraryApi.prototype.json = function (method, path, schema, options) {
      if (options?.credential) byOwner.push(`${method} ${path}`);
      return json.call(this, method, path, schema, options) as never;
    };
    LibraryApi.prototype.send = function (method, path, options) {
      if (options?.credential) byOwner.push(`${method} ${path}`);
      return send.call(this, method, path, options);
    };
    LibraryApi.prototype.open = () =>
      Promise.resolve(
        Object.assign(
          (async function* () {
            yield Buffer.from(JSON.stringify({ csrfToken: "csrf" }));
          })(),
          { headers: { "set-cookie": ["session=abc; Path=/; HttpOnly"] } },
        ) as never,
      );
    LibraryApi.prototype.events = async function* (_method, _path, options) {
      const waiting: LibraryEvent[] = [{ event: "ready", data: "{}" }];
      let wake = (): void => {};
      const push = (event: LibraryEvent): void => {
        waiting.push(event);
        wake();
      };
      options?.signal?.addEventListener("abort", () => wake());
      this.signal.addEventListener("abort", () => wake());
      streams.add(push);
      try {
        while (!options?.signal?.aborted && !this.signal.aborted) {
          const next = waiting.shift();
          if (next) yield next;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      } finally {
        streams.delete(push);
      }
    };
    this.on("GET", "/admin/privacy/approvals", { approvals: [] });
    this.on("GET", "/portal/api/access/pending", { pendingRequests: [] });
    this.on("GET", "/admin/cloud-pairing/requests", { items: [] });
    this.on("GET", "/admin/tailscale/join-requests", { requests: [] });
    this.on("GET", "/admin/privacy/subscription-approvals", { approvals: [] });
    this.on("GET", "/admin/watch/pending-decisions", { instructionChanges: 0, watchIds: [] });
  }

  /** Tells every open window that a list changed. */
  signal(topic: Topic): void {
    for (const push of this.#streams) push({ event: "changed", data: JSON.stringify({ topic }) });
  }

  override restore(): void {
    Object.assign(LibraryApi.prototype, this.#before);
    super.restore();
  }
}
