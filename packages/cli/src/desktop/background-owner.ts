// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  assertManagedDesktopBackgroundOwner,
  createLogger,
  managedDesktopBackgroundRequired,
  verifyManagedDesktopBackgroundOwner,
} from "@omnesis/core";
import { runDesktopDaemon } from "./daemon.js";
import { runningDesktopEpoch, watchInstalledRuntime } from "./installed-runtime.js";
import { installDesktopParentLifetime } from "./parent-lifetime.js";
import { desktopPlatform } from "./platform/index.js";
import type { Readable, Writable } from "node:stream";
import type { DesktopProfile } from "./environment.js";
import type { DesktopRestoreActivation } from "./restore-start-arguments.js";

const log = createLogger("cli:desktop:daemon");

interface Operations {
  required: typeof managedDesktopBackgroundRequired;
  verify: typeof verifyManagedDesktopBackgroundOwner;
  assert: typeof assertManagedDesktopBackgroundOwner;
  run: typeof runDesktopDaemon;
  epoch: typeof runningDesktopEpoch;
  watchInstalled: typeof watchInstalledRuntime;
  input: Readable;
  output: Writable;
}
/**
 * The selector is never authority. Native signed-parent verification precedes all daemon admission.
 * "replaced" means an installer put other code in place and the service must start again from it.
 */
export async function runDesktopDaemonEntry(
  profile: DesktopProfile,
  options: {
    backgroundOwner: boolean;
    restoreActivation?: DesktopRestoreActivation;
    signal?: AbortSignal;
  },
  dependencies: Partial<Operations> = {},
): Promise<"stopped" | "replaced"> {
  const ops: Operations = {
    required: managedDesktopBackgroundRequired,
    verify: verifyManagedDesktopBackgroundOwner,
    assert: assertManagedDesktopBackgroundOwner,
    run: runDesktopDaemon,
    epoch: runningDesktopEpoch,
    watchInstalled: watchInstalledRuntime,
    input: process.stdin,
    output: process.stdout,
    ...dependencies,
  };
  const native = options.backgroundOwner || ops.required(import.meta.url);
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  const signal = options.signal
    ? AbortSignal.any([options.signal, lifetime.signal])
    : lifetime.signal;
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  if (native) {
    ops.input.once("end", abort);
    ops.input.once("close", abort);
    ops.input.once("error", abort);
    ops.input.on("data", abort); // Lifetime only: no commands or input data are accepted.
    ops.input.resume();
    if (ops.input.readableEnded || ops.input.destroyed) abort();
  }
  // A keeper asks over its channel, and its disappearance ends this service too.
  const releaseKeeper = native ? undefined : installDesktopParentLifetime();
  let replaced = false;
  if (desktopPlatform.codeOwner === "installer" && ops.epoch() !== null)
    void ops.watchInstalled(signal).then(
      (change) => {
        replaced = change === "replaced";
        log.info(`The installed application was ${change}; stopping`);
        abort();
      },
      () => {}, // Stopping for another reason ends the watch.
    );
  try {
    signal.throwIfAborted();
    const owner = native ? ops.verify(profile) : undefined;
    signal.throwIfAborted();
    let announced = false;
    await ops.run(profile, {
      signal,
      restoreActivation: options.restoreActivation,
      ...(owner
        ? {
            onOwned: async () => {
              signal.throwIfAborted();
              if (announced) throw new Error("Background ownership was already announced");
              const current = ops.assert(profile);
              if (JSON.stringify(current) !== JSON.stringify(owner))
                throw new Error("Background ownership changed before admission");
              const frame =
                JSON.stringify({
                  version: 1,
                  kind: "desktop-daemon-ready",
                  nonce: owner.nonce,
                  pid: process.pid,
                  epoch: owner.epoch,
                  scope: owner.scope,
                }) + "\n";
              if (Buffer.byteLength(frame) > 4096)
                throw new Error("The background ownership frame is too large");
              announced = true;
              await new Promise<void>((resolve, reject) =>
                ops.output.write(frame, (error) =>
                  error
                    ? reject(new Error("Background ownership could not be announced"))
                    : resolve(),
                ),
              );
              signal.throwIfAborted();
            },
          }
        : {}),
    });
    return replaced ? "replaced" : "stopped";
  } catch (error) {
    // The native helper discards this process's output; the private log keeps the cause.
    if (!signal.aborted)
      log.error(
        `Background service stopped: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
    throw error;
  } finally {
    abort();
    releaseKeeper?.();
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    if (native) {
      ops.input.off("end", abort);
      ops.input.off("close", abort);
      ops.input.off("error", abort);
      ops.input.off("data", abort);
      ops.input.pause();
    }
  }
}
