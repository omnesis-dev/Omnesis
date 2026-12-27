// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { LifecycleError } from "./lifecycle.js";
import type { Formats } from "./formats.js";
import type { Preferences } from "./preferences.js";
import type { Session } from "./session.js";

const token = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.number().int().nonnegative();
const updateState = z.looseObject({
  kind: z.literal("desktopUpdate"),
  phase: z.enum([
    "idle",
    "available",
    "application-replaced",
    "application-older",
    "application-relaunch",
    "verified",
    "stopping",
    "quiesced",
    "backed-up",
    "installer-opened",
    "candidate-started",
    "complete",
    "recovery-required",
    "resumed",
  ]),
  currentVersion: z.string(),
  targetVersion: z.string().optional(),
  message: z.string(),
  confirmationId: token.optional(),
  recovery: z.enum(["snapshot", "resume", "none"]).optional(),
  codeCleanup: z
    .looseObject({
      phase: z.enum(["preview", "complete"]),
      confirmationId: token.optional(),
      reclaimableBytes: amount,
      removedBytes: amount,
      retainedEpochs: amount,
    })
    .optional(),
  installerPath: z.string().optional(),
});
export type UpdateState = z.infer<typeof updateState>;

const updateProgress = z.looseObject({
  stage: z.enum(["download", "verify", "prepare", "pause", "backup", "switch", "start", "finish"]),
  bytes: amount.optional(),
  totalBytes: amount.optional(),
});
export type UpdateProgress = z.infer<typeof updateProgress>;

const schedule = z.object({
  checks: z.boolean(),
  checkedAt: z.number().optional(),
  failedAt: z.number().optional(),
  /** The version the owner has already been told about. */
  noticed: z.string().optional(),
  relaunchedAt: z.number().optional(),
});
type Schedule = z.infer<typeof schedule>;

export type UpdateCommand =
  | "updateStatus"
  | "updateCheck"
  | "updateApply"
  | "updateApplyCurrent"
  | "updateRestore"
  | "updateFinish"
  | "updateCleanupPreview"
  | "updateCleanup";

const CONSIDER_MS = 60_000;
const CHECK_MS = 24 * 3_600_000;
const RETRY_MS = 3_600_000;
const STATUS_ATTEMPTS = 3;
/** An application that has just been opened again is not opened again by itself. */
const RELAUNCH_MS = 5 * 60_000;

/** The one step that carries an update forward, when the owner can take it. */
export function nextUpdateStep(
  update: UpdateState,
): { command: UpdateCommand; title: string; confirmation?: string } | undefined {
  const { phase, confirmationId: confirmation } = update;
  if (phase === "application-replaced") {
    return { command: "updateApplyCurrent", title: "Finish Update" };
  }
  if (update.codeCleanup || confirmation === undefined) return undefined;
  if (phase === "available") {
    const version = update.targetVersion ?? update.currentVersion;
    return { command: "updateApply", title: `Update to ${version}`, confirmation };
  }
  if (phase === "verified") return { command: "updateApply", title: "Finish Update", confirmation };
  if (phase === "candidate-started") {
    return { command: "updateFinish", title: "Finish Update", confirmation };
  }
  return undefined;
}

export function updateProgressText(progress: UpdateProgress | undefined, formats: Formats): string {
  switch (progress?.stage) {
    case undefined:
      return "Working…";
    case "download":
      if (!progress!.bytes) return "Downloading the new version…";
      return progress!.totalBytes
        ? `Downloaded ${formats.bytes(progress!.bytes)} of ${formats.bytes(progress!.totalBytes)}`
        : `Downloaded ${formats.bytes(progress!.bytes)}`;
    case "verify":
      return "Checking the new version…";
    case "prepare":
      return "Preparing the update…";
    case "pause":
      return "Pausing collection…";
    case "backup":
      return "Backing up your library…";
    case "switch":
      return "Switching to the new version…";
    case "start":
      return "Starting the new version…";
    case "finish":
      return "Finishing the update…";
  }
}

export interface UpdatesHost {
  /** Hands a downloaded and verified installer to the operating system. */
  openInstaller(path: string): Promise<void>;
  /** Opens the application again, on the files that are installed now. */
  relaunch(): Promise<void>;
  /** Whether the owner is looking at the window, when a check would hold up what they do. */
  inUse(): boolean;
}

/** New versions of Omnesis for this computer: finding them, installing them and finishing. */
export class Updates extends Model {
  readonly #session: Session;
  readonly #preferences: Preferences;
  readonly #host: UpdatesHost;
  #update: UpdateState | undefined;
  #unread: string | undefined;
  #progress: UpdateProgress | undefined;
  #releaseChecked = false;
  #running: UpdateCommand | undefined;
  #statusAttempts = 0;
  #relaunching = false;
  #finished: string | undefined;
  #unopenedInstaller: string | undefined;

  constructor(session: Session, preferences: Preferences, host: UpdatesHost) {
    super();
    this.#session = session;
    this.#preferences = preferences;
    this.#host = host;
    this.own(
      session.handle("desktopUpdateProgress", (interaction) => {
        // A report that names no known stage leaves the last one showing.
        this.#progress = updateProgress.safeParse(interaction).data ?? this.#progress;
        session.answer(interaction, "continue");
        this.changed();
      }),
    );
  }

  start(): void {
    this.every(CONSIDER_MS, () => this.consider());
    this.own(
      this.#session.subscribe(() => {
        this.#followReplacement();
        void this.consider();
      }),
    );
  }

  get update(): UpdateState | undefined {
    return this.#update;
  }

  /** Why nothing is known about updates yet, when asking failed. */
  get unread(): string | undefined {
    return this.#unread;
  }

  get progress(): UpdateProgress | undefined {
    return this.#progress;
  }

  /** The update command that is running. */
  get running(): UpdateCommand | undefined {
    return this.#running;
  }

  /** Whether a command is running that changes the installed version. */
  get installing(): boolean {
    return this.#running !== undefined && !["updateStatus", "updateCheck"].includes(this.#running);
  }

  /** A downloaded installer the operating system did not open when the owner last asked. */
  get unopenedInstaller(): string | undefined {
    return this.#unopenedInstaller;
  }

  /** Whether the official releases were read since the application started. */
  get releaseChecked(): boolean {
    return this.#releaseChecked;
  }

  /** Until the switch starts, stopping leaves everything as it was. */
  get canCancel(): boolean {
    const stage = this.#progress?.stage;
    return stage === undefined || stage === "download" || stage === "verify" || stage === "prepare";
  }

  get checksAutomatically(): boolean {
    return this.#schedule.checks;
  }

  set checksAutomatically(checks: boolean) {
    this.#save({ checks });
  }

  get checkedAt(): number | undefined {
    return this.#schedule.checkedAt;
  }

  get checkFailed(): boolean {
    return this.#schedule.failedAt !== undefined;
  }

  /** A new version the owner has not been told about. */
  get notice(): string | undefined {
    const update = this.#update;
    const version = update?.phase === "available" ? update.targetVersion : undefined;
    return this.#schedule.checks && version !== this.#schedule.noticed ? version : undefined;
  }

  acknowledge(): void {
    if (this.notice !== undefined) this.#save({ noticed: this.notice });
  }

  /** Runs a step the owner asked for and tells them when it fails. */
  async run(command: UpdateCommand, confirmation?: string): Promise<void> {
    if (this.#session.busy) return;
    this.#session.dismissFailure();
    this.#unopenedInstaller = undefined;
    this.#unread = undefined;
    try {
      const { installerPath } = await this.#request(command, confirmation);
      if (installerPath && command === "updateApply") await this.#open(installerPath);
    } catch (error) {
      if (command === "updateApply" || command === "updateApplyCurrent") {
        // The switch may have changed the journal before failing. Never reuse the old action.
        this.#update = undefined;
        this.#statusAttempts = 0;
        try {
          await this.#request("updateStatus");
        } catch {
          // Keep the original failure. The next idle check will retry the read.
        }
      }
      if (error instanceof LifecycleError && error.code === "CANCELLED") return;
      if (this.#update) {
        this.#session.fail(error);
        return;
      }
      this.#unread = this.#session.explain(error);
      this.changed();
    }
  }

  async #open(installer: string): Promise<void> {
    try {
      await this.#host.openInstaller(installer);
    } catch {
      // The page of updates offers the other ways to install it.
      this.#unopenedInstaller = installer;
      this.changed();
    }
  }

  /** Opens the application again on the version that replaced it. */
  async relaunch(): Promise<void> {
    this.#save({ relaunchedAt: Date.now() });
    try {
      await this.#host.relaunch();
    } catch (error) {
      this.#session.fail(error);
    }
  }

  /**
   * The library already runs on the files that replaced this application, which can do nothing
   * more until it is opened again.
   */
  #followReplacement(): void {
    if (this.#session.state?.pending !== "relaunch" || this.#relaunching) return;
    this.#relaunching = true;
    const { relaunchedAt } = this.#schedule;
    const since = relaunchedAt === undefined ? Infinity : Date.now() - relaunchedAt;
    if (since < 0 || since >= RELAUNCH_MS) void this.relaunch();
  }

  /** Does whatever is due without being asked: reading the state, a daily check, the last step. */
  async consider(now = Date.now()): Promise<void> {
    const { state, library, busy, interaction, account } = this.#session;
    if (busy || interaction || account || this.disposed) return;
    // Every change of the session comes here, also while an answer is on its way.
    if (this.#running !== undefined) return;
    const held = state?.pending !== undefined && !["restore", "relaunch"].includes(state.pending);
    if (!library && !held) return;
    try {
      if (!this.#update) {
        if (this.#statusAttempts >= STATUS_ATTEMPTS) return;
        this.#statusAttempts++;
        await this.#request("updateStatus");
        return;
      }
      if (!library) return;
      const { phase, confirmationId } = this.#update;
      if (phase === "candidate-started" && confirmationId && confirmationId !== this.#finished) {
        this.#finished = confirmationId;
        await this.run("updateFinish", confirmationId);
        return;
      }
      if (this.#due(now) && !this.#host.inUse()) await this.#request("updateCheck");
    } catch {
      // The page of updates shows the last state and offers to try again.
    }
  }

  #due(now: number): boolean {
    const { checks, checkedAt, failedAt } = this.#schedule;
    if (!checks || !["idle", "available", "complete", "resumed"].includes(this.#update!.phase))
      return false;
    const passed = (since: number, interval: number) => now < since || now - since >= interval;
    if (failedAt !== undefined) return passed(failedAt, RETRY_MS);
    return checkedAt === undefined || passed(checkedAt, CHECK_MS);
  }

  async #request(command: UpdateCommand, confirmation?: string): Promise<UpdateState> {
    this.#running = command;
    this.#progress = undefined;
    try {
      const answer = updateState.safeParse(
        await this.#session.request(
          command,
          confirmation === undefined ? undefined : { confirmationId: confirmation },
        ),
      );
      if (!answer.success) throw new Error("Omnesis couldn’t check for updates. Try again.");
      this.#update = answer.data;
      this.#unread = undefined;
      if (command === "updateCheck") {
        this.#releaseChecked = true;
        this.#save({ checkedAt: Date.now(), failedAt: undefined });
      }
      return answer.data;
    } catch (error) {
      if (command === "updateCheck") this.#save({ failedAt: Date.now() });
      throw error;
    } finally {
      this.#running = undefined;
      this.#progress = undefined;
      this.changed();
    }
  }

  get #schedule(): Schedule {
    return this.#preferences.get("updates", schedule, { checks: true });
  }

  #save(change: Partial<Schedule>): void {
    this.#preferences.set("updates", { ...this.#schedule, ...change });
    this.changed();
  }
}
