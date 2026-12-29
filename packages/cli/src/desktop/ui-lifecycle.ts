// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createLogger } from "@omnesis/core";
import {
  lifecycleInteraction,
  LifecycleError,
  type LibraryLocation,
  type LibraryConnection,
  type Lifecycle,
  type LifecycleInteraction,
} from "@omnesis/desktop-ui";
import { desktopLogDirectory } from "./environment.js";
import { desktopFailureReason } from "./failure-reason.js";
import {
  desktopLibraryLocation,
  leaveMissingDesktopLibrary,
  selectDesktopLibraryLocation,
  resolveDesktopLibraryParent,
} from "./library-location.js";
import type { Duplex } from "node:stream";

const log = createLogger("cli:desktop:ui");
/** How long the helper may take to end its work before it is stopped. */
const CLOSE_TIMEOUT_MS = 10_000;
/** The helper refuses requests past 65,536; an idle one is replaced well before that. */
const MAX_HELPER_REQUESTS = 50_000;

interface Pending {
  readonly helper: ChildProcess;
  readonly command: string;
  readonly params: Record<string, unknown> | undefined;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export interface BridgeCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/** This program again, as the helper that owns the lifecycle. */
export const bridgeCommand = (): BridgeCommand => ({
  file: process.execPath,
  args: [...process.execArgv, process.argv[1]!, "desktop", "bridge"],
});

/**
 * The lifecycle over a helper process running `omnesis desktop bridge`. A process of its own keeps
 * the interface responsive during long checks, and starts again for a library in another folder,
 * whose location every module reads when it loads.
 */
export class BridgeLifecycle implements Lifecycle {
  readonly #command: BridgeCommand;
  readonly #listeners = new Set<(interaction: LifecycleInteraction) => void>();
  readonly #pending = new Map<string, Pending>();
  #helper: ChildProcess | undefined;
  #folder: string | undefined;
  readonly #maxRequests: number;
  #sent = 0;
  #answered = false;
  #ownerStopped = false;
  #closed = false;

  constructor(command: BridgeCommand = bridgeCommand(), maxRequests = MAX_HELPER_REQUESTS) {
    this.#command = command;
    this.#maxRequests = maxRequests;
  }

  async request(command: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.#closed) throw new LifecycleError("CLOSED", "Omnesis is closing.");
    if (command === "prepare" && params?.mode === "home") {
      if (this.#folder !== undefined) await this.#moveTo(this.#folder);
      return this.#send(command, { name: hostname(), ...params });
    }
    // Only between operations: a helper remembers what the owner reviewed for the next request.
    if (command === "status" && this.#sent >= this.#maxRequests && this.#pending.size === 0) {
      void this.#stop();
      // Only the helper knows that the owner stopped Omnesis, so the next one is told.
      if (this.#ownerStopped) return this.#send("stop");
    }
    const answer = await this.#send(command, params);
    if (typeof answer === "object" && answer !== null && "phase" in answer)
      this.#ownerStopped = "stopped" in answer && answer.stopped === true;
    return answer;
  }

  onInteraction(listener: (interaction: LifecycleInteraction) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  location(): Promise<LibraryLocation> {
    return desktopLibraryLocation(this.#folder);
  }

  async setLocation(folder: string | null): Promise<LibraryLocation> {
    this.#folder = folder === null ? undefined : await resolveDesktopLibraryParent(folder);
    return this.location();
  }

  async leaveMissingLibrary(): Promise<void> {
    // Its helper holds on to the library it was started for.
    await this.#stop();
    await leaveMissingDesktopLibrary();
  }

  async reach(connection: LibraryConnection, signal: AbortSignal): Promise<Duplex> {
    const route = connection.capture;
    if (!route?.fingerprint || !route.url.startsWith("https:")) {
      throw new LifecycleError(
        "NO_ROUTE",
        "Omnesis can’t check who answers at your library’s address.",
      );
    }
    const { connectPreferredGateway } = await import("@omnesis/cloud-relay");
    return connectPreferredGateway({
      origin: new URL(route.url),
      certificate: connection.certificatePEM,
      fingerprint: route.fingerprint,
      tlsSpkiFingerprint: route.spkiFingerprint,
      candidates: route.directCandidates ?? [],
      signal,
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#stop();
  }

  /** The folder is recorded only now, when the owner creates the library in it. */
  async #moveTo(folder: string): Promise<void> {
    await this.#stop();
    await selectDesktopLibraryLocation(folder).catch((error: unknown) => {
      const reason = desktopFailureReason(error);
      throw reason === undefined ? error : new LifecycleError("LIBRARY_LOCATION", reason);
    });
    this.#folder = undefined;
  }

  #send(command: string, params?: Record<string, unknown>): Promise<unknown> {
    const helper = (this.#helper ??= this.#start());
    const id = randomUUID();
    this.#sent++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { helper, command, params, resolve, reject });
      helper.stdin!.write(
        `${JSON.stringify({ version: 1, id, command, ...(params ? { params } : {}) })}\n`,
      );
    });
  }

  #start(): ChildProcess {
    this.#sent = 0;
    this.#answered = false;
    const helper = spawn(this.#command.file, this.#command.args, {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
      env: { ...process.env, OMNESIS_LOG_FILE: join(desktopLogDirectory(), "bridge.log") },
    });
    const ended = (reason: string) => {
      const expected = this.#helper !== helper;
      // One that could not start leaves in good order once it could, for another to answer.
      const handsOver = !expected && !this.#closed && this.#answered && reason === "code 0";
      if (!expected) this.#helper = undefined;
      for (const [id, pending] of this.#pending) {
        if (pending.helper !== helper) continue;
        this.#pending.delete(id);
        if (handsOver && pending.command === "status") {
          this.#send(pending.command, pending.params).then(pending.resolve, pending.reject);
          continue;
        }
        pending.reject(new LifecycleError("ENDED", "Omnesis stopped unexpectedly. Try again."));
      }
      if (!expected) log.warn(`The lifecycle helper ended: ${reason}`);
    };
    helper.once("error", (error) => ended(error.message));
    helper.once("close", (code, signal) => ended(signal ?? `code ${code}`));
    // A helper that has ended is reported by its close event.
    helper.stdin!.on("error", () => {});
    createInterface({ input: helper.stdout!, crlfDelay: Infinity }).on("line", (line) =>
      this.#receive(helper, line),
    );
    return helper;
  }

  #receive(helper: ChildProcess, line: string): void {
    if (helper === this.#helper) this.#answered = true;
    let message: {
      id?: string | null;
      ok?: boolean;
      result?: unknown;
      error?: { code: string; message: string };
      event?: string;
      interaction?: unknown;
    };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      log.warn("The lifecycle helper sent a line that is not JSON");
      return;
    }
    if (message.event === "interaction") {
      const interaction = lifecycleInteraction.safeParse(message.interaction);
      if (!interaction.success) {
        log.warn("The lifecycle helper sent a malformed interaction");
        return;
      }
      for (const listener of this.#listeners) listener(interaction.data);
      return;
    }
    // A request the helper could not read is refused without its id, so nothing waiting is certain.
    const settled =
      message.id === null
        ? [...this.#pending].filter(([, pending]) => pending.helper === helper)
        : [...this.#pending].filter(([id]) => id === message.id);
    for (const [id, pending] of settled) {
      this.#pending.delete(id);
      if (message.ok) pending.resolve(message.result);
      else {
        pending.reject(
          new LifecycleError(
            message.error?.code ?? "UNKNOWN",
            message.error?.message ?? "Omnesis could not finish this step.",
          ),
        );
      }
    }
  }

  /** Closing its input lets the helper finish what it must and leave. */
  async #stop(): Promise<void> {
    const helper = this.#helper;
    if (!helper) return;
    this.#helper = undefined;
    if (helper.exitCode !== null || helper.signalCode !== null) return;
    const closed = new Promise<void>((resolve) => helper.once("close", () => resolve()));
    helper.stdin!.end();
    const timer = setTimeout(() => helper.kill("SIGKILL"), CLOSE_TIMEOUT_MS);
    await closed;
    clearTimeout(timer);
  }
}
