// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { basename } from "node:path";
import { z } from "zod";
import { failureText } from "../../app/failures.js";
import {
  backupFileProblem,
  readRecoveryFile,
  recoveryFileProblem,
  selectFile,
} from "../../app/files.js";
import { canOpenLibrary, LifecycleError } from "../../app/lifecycle.js";
import { Model } from "../../runtime/model.js";
import type { App } from "../../app/app.js";

const count = z.number().int().nonnegative();
const token = z.string().regex(/^[a-f0-9]{64}$/);
const importSlot = z.looseObject({
  kind: z.literal("desktopRestoreImport"),
  importId: z.uuid(),
  maxBytes: z.number().positive(),
});
const imported = z.looseObject({
  kind: z.literal("desktopRestoreImport"),
  importId: z.uuid(),
  imported: z.literal(true),
  bytes: count,
});
const preview = z.discriminatedUnion("status", [
  z.looseObject({
    kind: z.literal("desktopRestorePreview"),
    importId: z.uuid(),
    status: z.literal("needs-recovery-code"),
    needsRecoveryCode: z.literal(true),
    hasRecoveryEnvelope: z.boolean(),
  }),
  z.looseObject({
    kind: z.literal("desktopRestorePreview"),
    importId: z.uuid(),
    status: z.literal("ready"),
    needsRecoveryCode: z.literal(false),
    confirmationId: token,
    protection: z.string(),
    createdAt: z.string().optional(),
    version: z.string().optional(),
    includedData: z.array(z.string()).default([]),
    consequences: z.array(z.string()).default([]),
    summary: z.looseObject({
      documents: count.optional(),
      sources: count.optional(),
      watches: count.optional(),
      analyticsRows: count.optional(),
    }),
    // Nothing is replaced unless the plan keeps a way back and pauses what acts by itself.
    willCreateRecoveryCopy: z.literal(true),
    willPauseModelRoles: z.literal(true),
    willPauseAutomaticDeletion: z.literal(true),
  }),
]);
const committed = z.looseObject({
  kind: z.literal("desktopRestoreResult"),
  status: z.literal("committed"),
  runtimeStopped: z.literal(true),
  recoveryCopyRetained: z.literal(true),
  modelRolesPaused: z.literal(true),
  automaticDeletionPaused: z.literal(true),
  sourcesPaused: count,
  watchesPaused: count,
});
const rolledBack = z.looseObject({
  kind: z.literal("desktopRestoreResult"),
  status: z.literal("rolled-back"),
  runtimeStopped: z.literal(true),
  recoveryCopyRetained: z.boolean(),
});
const review = z.looseObject({
  version: z.literal(1),
  modelAssignments: z.record(z.string(), z.string().nullable()),
  storageRetention: z.array(z.looseObject({ sourceId: z.string(), maxAgeDays: z.number() })),
  activityRetention: z.looseObject({ maxAge: z.string().nullish() }),
});
const restoreStatus = z.looseObject({
  kind: z.literal("desktopRestoreStatus"),
  status: z.enum(["idle", "pending", "complete", "rolled-back", "recovery-required"]),
  canRecover: z.boolean(),
  recoveryCopyRetained: z.boolean().default(false),
  operationId: z.uuid().optional(),
  // Choices saved before the restore are only shown, so damaged ones never hide the status.
  review: review.optional().catch(undefined),
});

export type RestorePreview = z.infer<typeof preview>;
export type RestoreReview = z.infer<typeof review>;
type RestoreStatus = z.infer<typeof restoreStatus>;
type RestoreOutcome = z.infer<typeof committed> | z.infer<typeof rolledBack>;

export type RestoreStep =
  | "elsewhere"
  | "chooseHome"
  | "signIn"
  | "checking"
  | "select"
  | "unlock"
  | "review"
  | "applying"
  | "applied"
  | "interrupted"
  | "unverified"
  | "finished";

const WATCH_MS = 10_000;
const MAX_CODE = 512;
/** The lifecycle gives up a place nobody used within half an hour. */
const PLACE_MS = 20 * 60_000;

/**
 * Replacing the library with a backup, from choosing the file to checking the library that starts.
 * Nothing is replaced before the owner agrees to the reviewed plan, and after that nothing is called
 * finished until the lifecycle has verified the library that runs.
 */
export class RestoreFlow extends Model {
  readonly #app: App;
  /** Takes over the window before the library closes under the page. */
  onReplacing: () => void = () => {};
  /** Gives the window back: the library was not touched after all. */
  onUntouched: () => void = () => {};
  #slot: z.infer<typeof importSlot> | undefined;
  #file: { name: string; bytes: number } | undefined;
  #imported = false;
  /** Whether the place kept for a backup has taken one, which it does only once. */
  #used = false;
  #keptAt = 0;
  #preview: RestorePreview | undefined;
  #outcome: RestoreOutcome | undefined;
  #status: RestoreStatus | undefined;
  #envelope: { name: string; content: Record<string, unknown> } | undefined;
  #replacing = false;
  /** The restore on record before the one this page asked for. */
  #earlier: string | undefined;
  #started = false;
  #verified = false;
  #busy = false;
  #cancelling = false;
  #failure: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.session.subscribe(() => this.#follow()));
    this.every(WATCH_MS, () => this.#watch());
  }

  get step(): RestoreStep {
    const status = this.#status?.status;
    if (this.#app.session.state?.mode === "joined") return "elsewhere";
    if (this.#verified) return "finished";
    if (this.#outcome) return "applied";
    if (this.#replacing) return this.#busy ? "applying" : "unverified";
    if (status === "pending" || status === "recovery-required") return "interrupted";
    if (this.#preview) return this.#preview.needsRecoveryCode ? "unlock" : "review";
    if (this.#slot) return "select";
    const { state } = this.#app.session;
    // The library a backup replaces runs only once it is linked to its owner's account.
    if (state?.phase === "accountRequired") return "signIn";
    if (state?.mode === "home") return "checking";
    return "chooseHome";
  }

  get busy(): boolean {
    return this.#busy || this.#cancelling;
  }

  get cancelling(): boolean {
    return this.#cancelling;
  }

  get failure(): string | undefined {
    return this.#failure;
  }

  get file(): { readonly name: string; readonly bytes: number } | undefined {
    return this.#file;
  }

  get recoveryFile(): string | undefined {
    return this.#envelope?.name;
  }

  get preview(): RestorePreview | undefined {
    return this.#preview;
  }

  get outcome(): RestoreOutcome | undefined {
    return this.#outcome;
  }

  get savedChoices(): RestoreReview | undefined {
    return this.#status?.review;
  }

  get canStart(): boolean {
    return this.#outcome !== undefined || this.#status?.status === "pending";
  }

  get canGoBack(): boolean {
    return this.#status?.canRecover === true && this.#status.operationId !== undefined;
  }

  /** Whether leaving now would drop a library that is being replaced. */
  get holdsLibrary(): boolean {
    return this.#replacing && !this.#verified;
  }

  /** Reads what an earlier restore left, and reserves room for a backup when nothing is left. */
  begin(): Promise<void> {
    return this.#run(async () => {
      await this.#turn();
      this.#status = await this.#currentStatus();
      if (["pending", "recovery-required"].includes(this.#status.status)) return;
      if (this.#app.session.state?.mode !== "home") return;
      await this.#turn();
      await this.#keep();
    }, "Omnesis couldn’t reserve room for your backup. Free some space and try again.");
  }

  /** Makes this computer the one that keeps the library, so a backup has somewhere to go. */
  async prepareHome(): Promise<void> {
    await this.#run(async () => {
      this.#app.session.accept(await this.#request("prepare", { mode: "home" }));
    }, `Omnesis couldn’t prepare ${this.#app.words.thisComputer}. Try again.`);
    this.#follow();
  }

  async chooseBackup(): Promise<void> {
    if (!this.#slot || this.busy) return;
    const [path] = await this.#app.call("pickFiles", {
      title: "Choose a saved Omnesis backup",
      extensions: ["tar"],
    });
    if (path === undefined || this.disposed) return;
    await this.#run(async () => {
      const slot = await this.#place();
      const selection = await selectFile(path, slot.maxBytes).catch((error: unknown) => {
        // How much fits is measured again next time: space may have been freed by then.
        this.#keptAt = 0;
        throw new Error(backupFileProblem(error));
      });
      this.#file = { name: basename(path), bytes: selection.bytes };
      this.changed();
      const { importId } = slot;
      this.#used = true;
      const result = imported.parse(await this.#request("restoreImport", { importId, selection }));
      if (result.importId !== importId || result.bytes !== selection.bytes) {
        throw new Error("Omnesis couldn’t check that backup. Choose the original file again.");
      }
      this.#imported = true;
      await this.#review();
    }, "That file isn’t a complete Omnesis backup. Choose another one.");
    if (!this.#imported && !this.disposed) {
      this.#file = undefined;
      this.changed();
    }
  }

  /** Where the next backup is read to: a new place after one was refused or waited too long. */
  async #place(): Promise<z.infer<typeof importSlot>> {
    const slot = this.#slot!;
    if (!this.#used && Date.now() - this.#keptAt < PLACE_MS) return slot;
    this.#imported = false;
    this.#file = undefined;
    // A refused backup may already have given its place up.
    await this.#request("restoreImportCancel", { importId: slot.importId }).catch(() => undefined);
    return this.#keep();
  }

  async #keep(): Promise<z.infer<typeof importSlot>> {
    const slot = importSlot.parse(await this.#request("restorePrepareImport"));
    this.#slot = slot;
    this.#used = false;
    this.#keptAt = Date.now();
    return slot;
  }

  /** Drops the backup that was read and makes room for another one. */
  async chooseAnother(): Promise<void> {
    if (this.busy || this.#replacing) return;
    await this.stop();
  }

  /** Stops what is running and makes room for a backup again. */
  async stop(): Promise<void> {
    await this.cancel();
    if (this.step === "checking" && !this.disposed) await this.begin();
  }

  async chooseRecoveryFile(): Promise<void> {
    const [path] = await this.#app.call("pickFiles", {
      title: "Choose the recovery file for this backup",
      extensions: ["json"],
    });
    if (path === undefined || this.disposed) return;
    try {
      this.#envelope = { name: basename(path), content: await readRecoveryFile(path) };
      this.#failure = undefined;
    } catch (error) {
      this.#failure = recoveryFileProblem(error);
    }
    this.changed();
  }

  unlock(recoveryCode: string): Promise<void> {
    if (!this.#imported || recoveryCode === "") return Promise.resolve();
    return this.#run(() => {
      if (recoveryCode.length > MAX_CODE) throw new Error("That isn’t a recovery code.");
      return this.#review(recoveryCode);
    }, "That code didn’t open this backup. Check that it was saved with it.");
  }

  apply(): Promise<void> {
    const plan = this.#preview;
    if (this.#replacing || !plan || plan.needsRecoveryCode) return Promise.resolve();
    this.#replacing = true;
    this.#earlier = this.#status?.operationId;
    this.#envelope = undefined;
    this.onReplacing();
    return this.#run(async () => {
      const { confirmationId } = plan;
      this.#outcome = committed.parse(await this.#request("restoreApply", { confirmationId }));
      this.#status = await this.#currentStatus();
    }, "Omnesis couldn’t confirm that the backup was applied. Check its status before you continue.");
  }

  /** Starts the library that was put in place. Its checks finish the restore. */
  start(): Promise<void> {
    if (!this.canStart) return Promise.resolve();
    this.#started = true;
    this.onReplacing();
    return this.#run(async () => {
      const { session } = this.#app;
      session.accept(await this.#request("connect"));
      // A start that was refused is answered with a state that says why.
      if (session.state?.phase === "error") throw new Error(session.state.message);
      await this.#verify();
    }, "Your library didn’t finish its startup checks. The recovery copy is still there.");
  }

  goBack(): Promise<void> {
    const operationId = this.#status?.operationId;
    if (!this.canGoBack || operationId === undefined) return Promise.resolve();
    this.#replacing = true;
    this.#earlier = undefined;
    this.#started = false;
    this.onReplacing();
    return this.#run(async () => {
      this.#outcome = rolledBack.parse(await this.#request("restoreRecover", { operationId }));
      this.#status = await this.#currentStatus();
    }, "Omnesis couldn’t confirm that your previous library is back. Its recovery copy is kept.");
  }

  check(): Promise<void> {
    return this.#run(() => this.#settle(), "Omnesis couldn’t check the restore. Try again.");
  }

  /** Goes on from where a replacement that gave no clear answer really stands. */
  async #settle(): Promise<void> {
    const status = await this.#currentStatus();
    this.#status = status;
    if (!this.#replacing || this.#verified) return;
    const answered = status.operationId !== this.#earlier;
    if (answered && status.status === "rolled-back") {
      this.#outcome = {
        kind: "desktopRestoreResult",
        status: "rolled-back",
        runtimeStopped: true,
        recoveryCopyRetained: status.recoveryCopyRetained,
      };
    } else if (this.#outcome) {
      return;
    } else if (status.status === "pending" || status.status === "recovery-required") {
      this.#replacing = false;
    } else if (!answered) {
      await this.#untouched();
    } else if (status.status === "complete") {
      this.#verified = true;
    }
  }

  /** The library stayed as it was. Its backup has to be reviewed again, so room is made for it. */
  async #untouched(): Promise<void> {
    const importId = this.#slot?.importId;
    this.#slot = undefined;
    this.#file = undefined;
    this.#imported = false;
    this.#preview = undefined;
    this.#replacing = false;
    this.onUntouched();
    // The lifecycle has usually dropped the copy already.
    if (importId) await this.#request("restoreImportCancel", { importId }).catch(() => undefined);
    await this.#app.session.retry("status");
    await this.#keep();
  }

  /** Stops what is running and drops the imported copy, unless the library was already replaced. */
  async cancel(): Promise<void> {
    if (this.#cancelling) return;
    this.#cancelling = true;
    this.#envelope = undefined;
    this.changed();
    if (this.#busy) this.#app.session.cancel();
    while (this.#busy) await new Promise((resolve) => setTimeout(resolve, 50));
    try {
      this.#status = await this.#currentStatus();
      // An apply acknowledged after the cancellation is still a real one.
      const unfinished = ["pending", "recovery-required"].includes(this.#status.status);
      const untouched = !this.#outcome && !unfinished;
      if (untouched && this.#slot) {
        await this.#request("restoreImportCancel", { importId: this.#slot.importId });
        this.#slot = undefined;
        this.#file = undefined;
        this.#imported = false;
        this.#preview = undefined;
        this.#replacing = false;
      }
    } catch (error) {
      this.#failure = failureText(
        error,
        "Omnesis couldn’t check what the cancellation left. Keep your backup and check again.",
      );
    }
    this.#cancelling = false;
    this.changed();
  }

  async #review(recoveryCode?: string): Promise<void> {
    const importId = this.#slot!.importId;
    const recoveryEnvelope = this.#envelope?.content;
    const result = preview.parse(
      await this.#request("restorePreview", {
        importId,
        ...(recoveryCode === undefined ? {} : { recoveryCode }),
        ...(recoveryEnvelope === undefined ? {} : { recoveryEnvelope }),
      }),
    );
    if (result.importId !== importId) throw new Error("Omnesis reviewed another backup.");
    this.#preview = result;
  }

  async #verify(): Promise<void> {
    const state = this.#app.session.state;
    if (!state || !canOpenLibrary(state)) return;
    this.#status = await this.#currentStatus();
    const expected = this.#outcome?.status === "rolled-back" ? "rolled-back" : "complete";
    if (this.#status.status !== expected) {
      throw new Error("Your library started, but Omnesis has not finished checking the restore.");
    }
    this.#verified = true;
    if (expected === "complete") this.#app.session.noteRestored();
  }

  /** Reads where the restore stands, once there is something to read. */
  open(): void {
    this.#follow();
  }

  /** Continues by itself when the sign-in or the home a step waited for is there. */
  #follow(): void {
    this.changed();
    const { state, busy } = this.#app.session;
    if (this.busy || busy || !state || state.phase === "accountRequired") return;
    if (this.#started && !this.#verified && canOpenLibrary(state)) {
      void this.#run(() => this.#verify(), "Omnesis couldn’t check the restore. Try again.");
    } else if (
      (state.mode === "home" || state.pending === "restore") &&
      this.#status === undefined &&
      !this.#failure
    ) {
      void this.begin();
    }
  }

  async #watch(): Promise<void> {
    if (this.busy || this.#app.session.busy) return;
    if (this.step !== "applied" && this.step !== "interrupted") return;
    this.#status = await this.#currentStatus().catch(() => this.#status);
    this.changed();
  }

  async #currentStatus(): Promise<RestoreStatus> {
    return restoreStatus.parse(await this.#request("restoreStatus"));
  }

  /** Lets a check of the application's own finish first, such as the one for updates at its start. */
  async #turn(): Promise<void> {
    while (this.#app.session.busy && !this.disposed) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  #request(command: string, params?: Record<string, unknown>): Promise<unknown> {
    return this.#app.session.request(command, params);
  }

  async #run(work: () => Promise<void>, otherwise: string): Promise<void> {
    if (this.busy) return;
    this.#busy = true;
    this.#failure = undefined;
    this.changed();
    try {
      await work();
    } catch (error) {
      const cancelled = error instanceof LifecycleError && error.code === "CANCELLED";
      if (!cancelled) this.#failure = failureText(error, otherwise);
      // A lost answer can follow a library that really was replaced.
      if (this.#replacing && !this.#cancelling) {
        await this.#settle().catch(() => undefined);
      }
    }
    this.#busy = false;
    this.changed();
  }
}
