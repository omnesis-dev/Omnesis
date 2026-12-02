// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Worker } from "node:worker_threads";
import { createLogger, resolveWorkerEntry } from "@omnesis/core";
import type { AttachmentParseReply, AttachmentParseRequest } from "./parser-worker.js";
import type { ExtractionResult } from "./types.js";

const log = createLogger("collector:attachments:parser");
const PARSE_TIMEOUT_MS = 30_000;
const IDLE_SHUTDOWN_MS = 30_000;

interface ParserWorker {
  thread: Worker;
  failure?: Error;
}

/**
 * Complex file parsers run serially off the collector's event loop. A file
 * that exhausts its time or JavaScript heap retires only its parser. Every
 * retirement joins before the next file starts, so repeated bad files cannot
 * accumulate workers and the collector keeps answering its gateway.
 */
export class AttachmentParser {
  private current: ParserWorker | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private closed = false;

  constructor(private readonly workerEntry?: URL) {}

  parse(
    data: Uint8Array,
    mimeType: string,
    opts?: { maxTextLength?: number; timeoutMs?: number },
  ): Promise<ExtractionResult | null> {
    if (this.closed) return Promise.reject(new Error("Attachment parser is closed"));
    const run = this.queue.then(() => this.read(data, mimeType, opts));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Join all accepted files, then retire the idle parser. */
  async dispose(): Promise<void> {
    this.closed = true;
    await this.queue;
    clearTimeout(this.idleTimer);
    const handle = this.current;
    if (handle) await this.retire(handle);
  }

  private spawn(): ParserWorker {
    const entry = resolveWorkerEntry("./parser-worker.ts", import.meta.url, "../register-tsx.mjs");
    const thread = new Worker(this.workerEntry ?? entry.url, {
      execArgv: this.workerEntry ? [] : entry.execArgv,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const handle: ParserWorker = { thread };
    thread.on("error", (error) => {
      handle.failure = error;
    });
    thread.once("exit", () => {
      if (this.current === handle) this.current = undefined;
    });
    return handle;
  }

  private async retire(handle: ParserWorker): Promise<void> {
    if (this.current === handle) this.current = undefined;
    await handle.thread.terminate();
  }

  private read(
    data: Uint8Array,
    mimeType: string,
    opts?: { maxTextLength?: number; timeoutMs?: number },
  ): Promise<ExtractionResult | null> {
    clearTimeout(this.idleTimer);
    const handle = (this.current ??= this.spawn());
    handle.thread.ref();
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = async (result: ExtractionResult | null, retire = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        handle.thread.off("message", onMessage);
        handle.thread.off("exit", onExit);
        try {
          if (retire) await this.retire(handle);
          else {
            handle.thread.unref();
            this.idleTimer = setTimeout(() => {
              const retirement = this.queue.then(async () => {
                if (this.current === handle) await this.retire(handle);
              });
              this.queue = retirement.catch((error: unknown) => {
                log.warn(`Could not retire idle attachment parser: ${String(error)}`);
              });
            }, IDLE_SHUTDOWN_MS);
            this.idleTimer.unref();
          }
          resolve(result);
        } catch (error) {
          reject(error);
        }
      };
      const onMessage = (reply: AttachmentParseReply) => {
        if (reply.id !== id) return;
        if (!reply.ok)
          log.warn(`Could not parse ${mimeType} attachment (${data.byteLength} bytes)`);
        void finish(reply.ok ? reply.result : null);
      };
      const onExit = () => {
        log.warn(
          `Attachment parser exited for ${mimeType} (${data.byteLength} bytes): ${handle.failure?.message ?? "exited"}`,
        );
        void finish(null);
      };
      const timeoutMs = opts?.timeoutMs ?? PARSE_TIMEOUT_MS;
      const timer = setTimeout(() => {
        log.warn(
          `Attachment parser exceeded ${timeoutMs}ms for ${mimeType} (${data.byteLength} bytes)`,
        );
        void finish(null, true);
      }, timeoutMs);
      handle.thread.on("message", onMessage);
      handle.thread.once("exit", onExit);
      // Keep the source's bytes intact; only this copy belongs to the parser.
      const bytes = new Uint8Array(data);
      try {
        handle.thread.postMessage(
          {
            id,
            data: bytes,
            mimeType,
            maxTextLength: opts?.maxTextLength,
          } satisfies AttachmentParseRequest,
          [bytes.buffer],
        );
      } catch (error) {
        log.warn(`Could not send ${mimeType} to attachment parser: ${String(error)}`);
        void finish(null, true);
      }
    });
  }
}

const parser = new AttachmentParser();
export const parseAttachment = parser.parse.bind(parser);
