// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createLogger, resolveSubprocessEntry } from "@omnesis/core";
import type { AttachmentParseReply, AttachmentParseRequest } from "./parser-worker.js";
import type { ExtractionResult } from "./types.js";

const log = createLogger("collector:attachments:parser");
const PARSE_TIMEOUT_MS = 30_000;
const IDLE_SHUTDOWN_MS = 30_000;

interface ParserProcess {
  child: ChildProcess;
  joined: Promise<void>;
  failure?: Error;
}

/** A managed desktop launcher consumes the lease and --node selector before
 * Node sees any heap flags. An ordinary Node invocation has no prefix. */
export function parserArguments(args: readonly string[], override?: URL): string[] {
  const start = args.indexOf("--node") + 1;
  const script = !override
    ? args.slice(start)
    : override.protocol === "data:"
      ? [
          "--input-type=module",
          "--eval",
          decodeURIComponent(override.href.split(",").slice(1).join(",")),
        ]
      : [fileURLToPath(override)];
  return [
    ...args.slice(0, start),
    "--max-old-space-size=256",
    "--max-semi-space-size=8",
    ...script,
  ];
}

/**
 * Complex file parsers run serially outside the owning process. Explicit
 * Node CLI heap limits take precedence over inherited NODE_OPTIONS. A file
 * that exhausts its time or heap retires only its parser; every retirement
 * joins before the next file starts, so bad files cannot accumulate parsers.
 */
export class AttachmentParser {
  private current: ParserProcess | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private closed = false;
  private disposal: Promise<void> | undefined;

  constructor(private readonly parserEntry?: URL) {}

  parse(
    data: Uint8Array,
    mimeType: string,
    opts?: { maxTextLength?: number; timeoutMs?: number; scheduleOnly?: boolean },
  ): Promise<ExtractionResult | null> {
    if (this.closed) return Promise.reject(new Error("Attachment parser is closed"));
    const run = this.queue.then(() => this.read(data, mimeType, opts));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Join all accepted files, then retire the idle parser. */
  dispose(): Promise<void> {
    this.closed = true;
    return (this.disposal ??= this.finishDisposal());
  }

  private async finishDisposal(): Promise<void> {
    await this.queue;
    clearTimeout(this.idleTimer);
    const handle = this.current;
    if (handle) await this.retire(handle);
  }

  private spawn(): ParserProcess {
    const entry = resolveSubprocessEntry("./parser-worker.ts", import.meta.url);
    const child = spawn(entry.command, parserArguments(entry.args, this.parserEntry), {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      windowsHide: true,
      serialization: "advanced",
      env: { ...process.env, OMNESIS_ATTACHMENT_PARSER_OWNER_PID: String(process.pid) },
    });
    const handle: ParserProcess = {
      child,
      joined: new Promise((resolve) => child.once("close", () => resolve())),
    };
    child.on("error", (error) => {
      handle.failure = error;
    });
    child.once("close", () => {
      if (this.current === handle) this.current = undefined;
    });
    return handle;
  }

  private async retire(handle: ParserProcess): Promise<void> {
    if (this.current === handle) this.current = undefined;
    handle.child.ref();
    handle.child.channel?.ref();
    if (handle.child.exitCode === null && handle.child.signalCode === null) {
      handle.child.kill("SIGKILL");
    }
    await handle.joined;
  }

  private read(
    data: Uint8Array,
    mimeType: string,
    opts?: { maxTextLength?: number; timeoutMs?: number; scheduleOnly?: boolean },
  ): Promise<ExtractionResult | null> {
    clearTimeout(this.idleTimer);
    const handle = (this.current ??= this.spawn());
    handle.child.ref();
    handle.child.channel?.ref();
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = async (result: ExtractionResult | null, retire = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        handle.child.off("message", onMessage);
        handle.child.off("close", onClose);
        try {
          if (retire) await this.retire(handle);
          else {
            handle.child.unref();
            handle.child.channel?.unref();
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
      const onClose = () => {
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
      handle.child.on("message", onMessage);
      handle.child.once("close", onClose);
      try {
        // Advanced IPC serialization copies typed arrays without detaching the
        // source's bytes, which may still be needed for another extraction.
        handle.child.send(
          {
            id,
            data,
            mimeType,
            maxTextLength: opts?.maxTextLength,
            scheduleOnly: opts?.scheduleOnly,
          } satisfies AttachmentParseRequest,
          (error) => {
            if (error) {
              log.warn(`Could not send ${mimeType} to attachment parser: ${String(error)}`);
              void finish(null, true);
            }
          },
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
