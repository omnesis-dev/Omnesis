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
  /** A line about what the application did, free of the owner's content, for diagnosing it. */
  readonly onNote?: ((line: string) => void) | undefined;
  /** Called to coalesce the changes of one burst into one patch. */
  readonly schedule?: (work: () => void) => void;
}

type AppListener = (value: unknown) => void;

const FRAME_MS = 16;
/** How much of the pictures that can be loaded again the application keeps. */
const PICTURE_BYTES = 64 * 1024 * 1024;
const helloSchema = schemaFor(helloShape);

/** What a request to the application ends with when the application goes first. */
/** What the application answers when it could not do what it was asked. Its words are not for the owner. */
export class HostCallError extends Error {}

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
  readonly #assets = new Set<string>();
  /** The sizes of the pictures that can be loaded again, the oldest first. */
  readonly #pictures = new Map<string, number>();
  #pictureBytes = 0;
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
        this.#releasePictures();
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
    if (!this.#assets.has(id)) {
      this.#assets.add(id);
      this.#options.channel.send({
        type: "asset",
        id,
        mime,
        data: Buffer.from(data).toString("base64"),
      });
    }
    return id;
  }

  /** An image that is dropped once many others were shown, and has to be sent again after that. */
  picture(mime: string, data: Uint8Array, id: string): void {
    if (this.#assets.has(id)) return;
    this.asset(mime, data, id);
    this.#pictures.set(id, data.length);
    this.#pictureBytes += data.length;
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
          // A node the interface no longer shows, or one without the handler, drops the event.
          if (!this.#tree.dispatch(message.node, message.name, message.value))
            this.#options.onNote?.(`event ${message.name} reached no handler`);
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
          this.#settle(message.call)?.reject(new HostCallError(message.message));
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

  #releasePictures(): void {
    if (this.#pictureBytes <= PICTURE_BYTES) return;
    const shown = this.#tree.strings();
    const ids: string[] = [];
    for (const [id, bytes] of this.#pictures) {
      if (this.#pictureBytes <= PICTURE_BYTES) break;
      if (shown.has(id)) continue;
      ids.push(id);
      this.#pictures.delete(id);
      this.#assets.delete(id);
      this.#pictureBytes -= bytes;
    }
    if (ids.length > 0) this.#options.channel.send({ type: "release", ids });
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
