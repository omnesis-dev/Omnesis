// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Waiting for a harness collector's command socket to come online.
 *
 * The E2E harnesses run their collector in the test process: a
 * `GatewayWsClient` that opens `/device/ws` on a gateway that has only just
 * answered `/health`. The gateway answers the collector's `hello` only after
 * two writer-thread round trips (recording the announced capabilities and
 * publishing the collector's presence), and right after boot the writer is
 * still busy with the gateway's own start-up work. On a loaded machine that
 * handshake takes seconds, so a fixed few-second deadline expires while a
 * healthy handshake is still queued.
 *
 * So this waits for the handshake itself: the client's `hello` answered and
 * the gateway listing the device online. It stops at once, naming the reason,
 * when the gateway refuses the `hello` or its process exits, and otherwise
 * gives up only at the shared gateway boot budget, reporting what it saw.
 */

import { e2eApplicationStatus } from "./e2e-owned-process.js";
import type { ChildProcess } from "node:child_process";

/**
 * What the client reported about its own socket, recorded through the
 * `GatewayWsClient` observer options this returns.
 */
export interface CollectorSocketObserver {
  /** Spread into the `GatewayWsClient` constructor options. */
  readonly clientOptions: {
    onHelloRejected: (code: string, message: string) => void;
    onSocketError: (error: unknown) => void;
  };
  /** The gateway's refusal of the hello, once it has refused one. */
  rejection(): string | null;
  /** The last socket error, for the backstop's report. */
  lastSocketError(): string | null;
}

export function observeCollectorSocket(): CollectorSocketObserver {
  let rejection: string | null = null;
  let socketError: string | null = null;
  return {
    clientOptions: {
      onHelloRejected: (_code, message) => {
        rejection ??= message;
      },
      onSocketError: (error) => {
        socketError = error instanceof Error ? error.message : String(error);
      },
    },
    rejection: () => rejection,
    lastSocketError: () => socketError,
  };
}

/** How a harness's gateway process ended, or null while it is running. */
export function gatewayProcessExit(proc: ChildProcess | null): string | null {
  if (!proc) return null;
  const status = e2eApplicationStatus(proc);
  if (status.exitCode !== null) return `the gateway process exited with code ${status.exitCode}`;
  if (status.signalCode !== null) return `the gateway process was killed by ${status.signalCode}`;
  return null;
}

export interface CollectorSocketWait {
  /** Names the collector in every message, for example its device id. */
  label: string;
  /** Whether the client's `hello` has been answered. */
  authenticated: () => boolean;
  /** Whether the gateway's `/admin/devices` lists the device online. */
  online: () => Promise<boolean>;
  observer: CollectorSocketObserver;
  /** How the gateway process ended, or null while it runs. */
  gatewayExit?: () => string | null;
  /** Backstop only: the shared gateway boot budget. */
  budgetMs: number;
  /** Appended to every failure, for example the gateway's log tail. */
  diagnostics?: () => string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Resolves once the collector's hello is answered and the gateway lists it online. */
export async function waitForCollectorSocket(options: CollectorSocketWait): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();
  const elapsed = (): number => Math.round(now() - started);
  const fail = (reason: string): Error =>
    new Error(
      `Synthetic collector ${options.label} did not come online: ${reason}` +
        (options.diagnostics?.() ?? ""),
    );
  // Each distinct state seen, with when it was first seen.
  const timeline: string[] = [];
  for (;;) {
    const exit = options.gatewayExit?.() ?? null;
    if (exit) throw fail(`${exit} after ${elapsed()}ms.`);
    const rejection = options.observer.rejection();
    if (rejection) throw fail(`the gateway refused its hello (${rejection}).`);

    const authenticated = options.authenticated();
    let state: string;
    let online = false;
    try {
      online = await options.online();
      state = `hello ${authenticated ? "answered" : "unanswered"}, gateway lists it ${online ? "online" : "offline"}`;
    } catch (error) {
      state = `hello ${authenticated ? "answered" : "unanswered"}, device list unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (authenticated && online) return;
    if (timeline.at(-1)?.endsWith(` ${state}`) !== true) timeline.push(`+${elapsed()}ms ${state}`);

    if (now() - started >= options.budgetMs) {
      const socketError = options.observer.lastSocketError();
      throw fail(
        `the harness stopped waiting after ${options.budgetMs}ms (the shared boot budget in ` +
          `scripts/lib/gateway-boot-budget.json)` +
          (socketError ? `; last socket error: ${socketError}` : "") +
          `; it saw:\n  ${timeline.join("\n  ")}`,
      );
    }
    await sleep(50);
  }
}
