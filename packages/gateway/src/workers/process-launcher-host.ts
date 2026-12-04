// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway's process launcher: a small Node process, forked once at boot
 * before the gateway opens its stores and models, that starts external
 * programs on the gateway's behalf.
 *
 * Starting a program forks the process that asks for it, and the fork copies
 * that process's memory mappings synchronously on its event loop. For the
 * gateway, with gigabytes of database caches, worker heaps and models mapped,
 * that copy takes hundreds of milliseconds to over a second per program, and
 * every request waits for it. Forking from this process costs a few
 * milliseconds instead.
 *
 * The host lives exactly as long as its IPC channel to the gateway. It ignores
 * SIGINT and SIGTERM, which a terminal or service manager sends to the whole
 * process group when the gateway stops, so programs keep running while the
 * gateway drains; when the gateway disconnects or dies, the host kills every
 * program it started and exits.
 *
 * Protocol, over the IPC channel with advanced serialization (byte arrays
 * travel without encoding):
 *   gateway → host  `{ type: "run", id, command, args, opts }`, `{ type: "kill", id }`
 *   host → gateway  `{ type: "ready" }`, `{ type: "started", id, pid }`, `{ type: "result", id, result }`
 */

import {
  killProcessGroup,
  runChild,
  type ProcessResult,
  type RunProcessOptions,
} from "../process-launcher/run-child.js";

export type LauncherRequest =
  | {
      type: "run";
      id: number;
      command: string;
      args: string[];
      opts: Omit<RunProcessOptions, "signal" | "onStdout">;
      streamStdout?: boolean;
    }
  | { type: "kill"; id: number }
  | { type: "stdout-ack"; id: number; sequence: number };

export type LauncherReply =
  | { type: "ready" }
  | { type: "started"; id: number; pid: number }
  | { type: "stdout"; id: number; sequence: number; bytes: Uint8Array }
  | { type: "result"; id: number; result: ProcessResult };

interface Running {
  abort: AbortController;
  pid?: number;
  sequence: number;
  acknowledgement?: { sequence: number; resolve: () => void; reject: (error: Error) => void };
}
const running = new Map<number, Running>();

/**
 * A reply can meet a channel the gateway has already closed but whose
 * disconnect this process has not seen yet. The write error is dropped: the
 * disconnect follows and stops the programs, and an unhandled error would
 * instead end the host before it can.
 */
function send(reply: LauncherReply): void {
  if (process.connected) process.send?.(reply, undefined, undefined, () => {});
}

process.on("message", (message: LauncherRequest) => {
  if (message.type === "kill" || message.type === "stdout-ack") {
    const entry = running.get(message.id);
    if (!entry) return;
    if (message.type === "kill") entry.abort.abort();
    else if (entry.acknowledgement?.sequence === message.sequence) {
      const acknowledgement = entry.acknowledgement;
      entry.acknowledgement = undefined;
      acknowledgement.resolve();
    } else entry.abort.abort(new Error("Invalid process stdout acknowledgement"));
    return;
  }
  const entry: Running = { abort: new AbortController(), sequence: 0 };
  entry.abort.signal.addEventListener(
    "abort",
    () => {
      entry.acknowledgement?.reject(new Error("Process stdout delivery aborted"));
      entry.acknowledgement = undefined;
    },
    { once: true },
  );
  running.set(message.id, entry);
  void runChild(
    message.command,
    message.args,
    {
      ...message.opts,
      signal: entry.abort.signal,
      ...(message.streamStdout
        ? {
            onStdout: (bytes: Uint8Array) =>
              new Promise<void>((resolve, reject) => {
                if (entry.abort.signal.aborted) {
                  reject(new Error("Process stdout delivery aborted"));
                  return;
                }
                const sequence = entry.sequence++;
                entry.acknowledgement = { sequence, resolve, reject };
                // Advanced serialization carries a view's backing buffer.
                // Copy only this bounded piece, never a larger pooled view.
                send({ type: "stdout", id: message.id, sequence, bytes: Uint8Array.from(bytes) });
              }),
          }
        : {}),
    },
    (pid) => {
      entry.pid = pid;
      send({ type: "started", id: message.id, pid });
    },
  ).then((result) => {
    running.delete(message.id);
    send({ type: "result", id: message.id, result });
  });
});

process.on("SIGINT", () => {});
process.on("SIGTERM", () => {});

// However the host ends, nobody will read these programs' output. The gateway
// kills only the programs it was told about, so a program started just before
// the host ended would otherwise outlive both.
process.on("exit", () => {
  for (const { pid } of running.values()) if (pid !== undefined) killProcessGroup(pid);
});

process.on("disconnect", () => process.exit(0));

send({ type: "ready" });
