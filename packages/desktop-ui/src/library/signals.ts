// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isAbort, type LibraryApi } from "./api.js";

/** What the library says changed. It carries nothing else: the list itself is read again. */
export const topics = ["answers", "access", "devices", "watches"] as const;
export type Topic = (typeof topics)[number];

/** The library sends a beat every 25 seconds, so silence this long means the stream is gone. */
const STALE_MS = 60_000;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 60_000;

export interface SignalListener {
  /** The stream opened: anything may have changed while it was closed. */
  ready(): void;
  changed(topic: Topic): void;
  /** Whether changes are being reported now. */
  health(healthy: boolean): void;
}

/** Listens to what changes in the library until the signal aborts, opening the stream again. */
export async function followSignals(
  api: LibraryApi,
  listener: SignalListener,
  signal: AbortSignal,
): Promise<void> {
  let attempt = 0;
  while (!signal.aborted && !api.signal.aborted) {
    const silence = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const heard = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), STALE_MS);
    };
    try {
      heard();
      const stream = api.events("GET", "/portal/api/signals", {
        signal: AbortSignal.any([signal, silence.signal]),
      });
      for await (const { event, data } of stream) {
        heard();
        if (event === "ready") {
          attempt = 0;
          listener.health(true);
          listener.ready();
        } else if (event === "changed") {
          const topic = topicOf(data);
          if (topic) listener.changed(topic);
        }
      }
    } catch (error) {
      if (isAbort(error) && (signal.aborted || api.signal.aborted)) break;
      // Whatever ended it, the stream is opened again below.
    } finally {
      clearTimeout(timer);
    }
    if (signal.aborted) break;
    listener.health(false);
    const ceiling = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(attempt++, 16));
    await pause(ceiling / 2 + (Math.random() * ceiling) / 2, signal);
  }
}

function topicOf(data: string): Topic | undefined {
  try {
    const { topic } = JSON.parse(data) as { topic?: unknown };
    return topics.find((known) => known === topic);
  } catch {
    return undefined;
  }
}

/** Waits, or returns early when there is nothing left to wait for. */
export function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}
