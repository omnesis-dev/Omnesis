// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import {
  appEvents,
  hello as helloShape,
  type AppEventName,
  type AppEventValue,
  type Hello,
  type HostCallName,
  type HostParams,
  type HostResult,
} from "../protocol/host.js";
import {
  PROTOCOL_VERSION,
  type FromApplication,
  type ToApplication,
} from "../protocol/messages.js";
import { schemaFor } from "../protocol/validate.js";
import { Tree } from "./tree.js";
import type { UiNode } from "./element.js";

export interface Channel {
  send(message: ToApplication): void;
}

export interface UiRuntimeOptions {
  readonly channel: Channel;
  readonly render: () => UiNode;
  readonly onError: (error: unknown) => void;
  /** Called to coalesce the changes of one burst into one patch. */
  readonly schedule?: (work: () => void) => void;
}

type AppListener = (value: unknown) => void;

const FRAME_MS = 16;
const helloSchema = schemaFor(helloShape);

/** What a request to the application ends with when the application goes first. */
export class ApplicationClosedError extends Error {
  constructor() {
    super("The application has closed.");
  }
}

/** Connects the screens to one application: renders, routes events and makes host calls. */
export class UiRuntime {
  readonly #options: UiRuntimeOptions;
  readonly #tree = new Tree();
  readonly #listeners = new Map<AppEventName, Set<AppListener>>();
  readonly #calls = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  readonly #assets = new Map<string, string>();
  #nextCall = 1;
  #seen = 0;
  #scheduled = false;
  #started = false;
  #closed = false;

  constructor(options: UiRuntimeOptions) {
    this.#options = options;
  }

  start(): void {
    this.#started = true;
    this.invalidate();
  }

  /** Renders soon. Any number of calls before then cost one render. */
  invalidate = (): void => {
    if (!this.#started || this.#scheduled || this.#closed) return;
    this.#scheduled = true;
    const schedule = this.#options.schedule ?? ((work) => void setTimeout(work, FRAME_MS));
    schedule(() => {
      this.#scheduled = false;
      if (this.#closed) return;
      try {
        const operations = this.#tree.render(this.#options.render());
        if (operations.length > 0) {
          this.#options.channel.send({ type: "patch", seen: this.#seen, operations });
        }
      } catch (error) {
        this.#options.onError(error);
      }
    });
  };

  call<N extends HostCallName>(method: N, params: HostParams<N>): Promise<HostResult<N>> {
    if (this.#closed) return Promise.reject(new ApplicationClosedError());
    const call = this.#nextCall++;
    return new Promise((resolve, reject) => {
      this.#calls.set(call, { resolve: resolve as (value: unknown) => void, reject });
      this.#options.channel.send({ type: "host", call, method, params: { ...params } });
    });
  }

  /**
   * Sends an image once and returns the identifier to draw it by. The identifier is the caller's
   * when the content never changes for it, such as an icon's address.
   */
  asset(mime: string, data: Uint8Array | string, id: string = randomUUID()): string {
    const known = this.#assets.get(id);
    if (known === undefined) {
      this.#assets.set(id, mime);
      this.#options.channel.send({
        type: "asset",
        id,
        mime,
        data: Buffer.from(data).toString("base64"),
      });
    }
    return id;
  }

  hasAsset(id: string): boolean {
    return this.#assets.has(id);
  }

  on<N extends AppEventName>(name: N, listener: (value: AppEventValue<N>) => void): () => void {
    const listeners = this.#listeners.get(name) ?? new Set();
    this.#listeners.set(name, listeners);
    listeners.add(listener as AppListener);
    return () => void listeners.delete(listener as AppListener);
  }

  receive(message: Exclude<FromApplication, { type: "hello" }>): void {
    try {
      switch (message.type) {
        case "event":
          this.#seen = Math.max(this.#seen, message.seq);
          this.#tree.dispatch(message.node, message.name, message.value);
          // The handler may have refused an edit, which only a comparison puts back.
          this.invalidate();
          return;
        case "app": {
          const definition = appEvents[message.name];
          const value = definition.value
            ? schemaFor(definition.value).parse(message.value)
            : undefined;
          for (const listener of this.#listeners.get(message.name) ?? []) listener(value);
          return;
        }
        case "hostResult":
          this.#settle(message.call)?.resolve(message.value);
          return;
        case "hostError":
          this.#settle(message.call)?.reject(new Error(message.message));
      }
    } catch (error) {
      this.#options.onError(error);
    }
  }

  close(): void {
    this.#closed = true;
    for (const pending of this.#calls.values()) {
      pending.reject(new ApplicationClosedError());
    }
    this.#calls.clear();
  }

  #settle(call: number) {
    const pending = this.#calls.get(call);
    this.#calls.delete(call);
    return pending;
  }
}

/** Checks the first message, before anything is rendered. */
export function parseHello(message: unknown): Hello {
  const value = helloSchema.parse(message) as Hello;
  if (value.protocol !== PROTOCOL_VERSION) {
    throw new Error(
      `The application speaks protocol ${value.protocol}, but this version needs ${PROTOCOL_VERSION}.`,
    );
  }
  return value;
}
