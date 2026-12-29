// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { Model } from "../runtime/model.js";
import { continues, LibraryApi } from "../library/api.js";
import { Unsent } from "../library/conversations.js";
import { Library } from "../library/library.js";
import { failureText } from "./failures.js";
import {
  canOpenLibrary,
  isLoopback,
  isSecureUrl,
  LifecycleError,
  lifecycleState,
  needsPairingRepair,
  startsSetup,
  type Lifecycle,
  type LifecycleInteraction,
  type LifecycleState,
} from "./lifecycle.js";
import { AwakeClock } from "./awake-clock.js";
import { AccountProgress, readSetupProgress, type SetupProgress } from "./progress.js";

const STATUS_INTERVAL_MS = 5_000;
/** A library that is well can miss two checks in a row on a busy computer, each of them slow to fail. */
const OUTAGE_MS = 45_000;
/** How long the open library may take to answer once its computer is late, before the owner reads so. */
const CHECK_MS = 15_000;

/** A library out of reach comes without word on whether this computer collects for it, so the last word holds. */
const withCollecting = (state: LifecycleState, previous?: LifecycleState): LifecycleState =>
  state.mode === "joined" && previous?.mode === "joined" && state.collecting === undefined
    ? { ...state, collecting: previous.collecting }
    : state;

export interface SessionHost {
  openUrl(url: string): void;
  presentWindow(): void;
  /** Keeps the technical words of a failure for whoever investigates it. */
  record(error: unknown): void;
}

type InteractionHandler = (interaction: LifecycleInteraction) => void;

/**
 * Omnesis on this computer as the lifecycle reports it: its state, the operation under way, the
 * question it asks, and the library it opened.
 */
export class Session extends Model {
  readonly lifecycle: Lifecycle;
  readonly clock = new AwakeClock();
  readonly #host: SessionHost;
  readonly #handlers = new Map<string, InteractionHandler>();
  #state: LifecycleState | undefined;
  #library: Library | undefined;
  /** Whose library is open. */
  #owner: string | undefined;
  #outageSince: number | undefined;
  #failure: string | undefined;
  /** The failure shown is that of a routine check, which the next one that works takes back. */
  #checkFailed = false;
  /** The command of the owner that the error the state reports is the answer to. */
  #refused: string | undefined;
  #interaction: LifecycleInteraction | undefined;
  #account: AccountProgress | undefined;
  #connected: AccountProgress | undefined;
  #setup: SetupProgress | undefined;
  readonly #openedPages = new Set<string>();
  #cancelledSignIn: string | undefined;
  #unsent: { readonly owner: string; readonly questions: Unsent } | undefined;
  #running: string | undefined;
  #polling = false;
  #restored = false;

  constructor(lifecycle: Lifecycle, host: SessionHost) {
    super();
    this.lifecycle = lifecycle;
    this.#host = host;
    this.own(lifecycle.onInteraction((interaction) => this.#receive(interaction)));
    this.own(() => this.#library?.dispose());
    this.own(() => this.clock.dispose());
  }

  /** What the owner has not sent, and the library it was written for. */
  get unsent(): { readonly owner: string; readonly questions: Unsent } | undefined {
    return this.#unsent;
  }

  /** Goes on with what was being written before the application was opened again. */
  resume(owner: string, questions: Unsent): void {
    this.#unsent = { owner, questions };
  }

  start(): void {
    this.clock.start();
    this.every(STATUS_INTERVAL_MS, () => this.#poll());
  }

  /** Undefined until the first report, when nothing is known yet. */
  get state(): LifecycleState | undefined {
    return this.#state;
  }

  get library(): Library | undefined {
    return this.#library;
  }

  /** The last failure, in words for the owner. */
  get failure(): string | undefined {
    return this.#failure;
  }

  /** The command the owner started that is still running. */
  get running(): string | undefined {
    return this.#running;
  }

  get busy(): boolean {
    return this.#running !== undefined;
  }

  get interaction(): LifecycleInteraction | undefined {
    return this.#interaction;
  }

  get account(): AccountProgress | undefined {
    return this.#account;
  }

  /** The account connection that finished since the application started. */
  get accountConnected(): AccountProgress | undefined {
    return this.#connected;
  }

  get setup(): SetupProgress | undefined {
    return this.#setup;
  }

  /** Whether the open library was restored from a backup since the application started. */
  get restored(): boolean {
    return this.#restored;
  }

  /** A restore finished and its library has been checked. */
  noteRestored(): void {
    this.#restored = true;
    this.changed();
  }

  dismissFailure(): void {
    this.#failure = undefined;
    this.#checkFailed = false;
    this.changed();
  }

  fail(error: unknown): void {
    this.#failure = this.explain(error);
    this.#checkFailed = false;
    this.changed();
  }

  /** Records a failure for a page that shows it itself, and says it in words. */
  explain(error: unknown): string {
    this.record(error);
    return failureText(error);
  }

  /** Keeps a failure's technical words, for a page that says it in words of its own. */
  record(error: unknown): void {
    this.#host.record(error);
  }

  /** Lets one part of the application answer interactions of a kind, such as those of an update. */
  handle(kind: string, handler: InteractionHandler): () => void {
    this.#handlers.set(kind, handler);
    return () => void this.#handlers.delete(kind);
  }

  /** Runs a command whose answer is the new state, reporting a failure to the owner. */
  async command(name: string, params?: Record<string, unknown>): Promise<void> {
    if (this.#running !== undefined) return;
    this.#failure = undefined;
    try {
      this.#apply(await this.#run(name, params), false, name);
      // The state behind a refused step takes the owner back to the page they started it from.
      if (this.#refused !== undefined) await this.#poll();
    } catch (error) {
      const cancelled = error instanceof LifecycleError && error.code === "CANCELLED";
      // What was done before it was cancelled may already have changed the page to show.
      if (cancelled) await this.#poll();
      else this.fail(error);
    }
  }

  /** Runs a command for a page that presents the answer and the failure itself. */
  async request(name: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.#running !== undefined) {
      throw new Error("Wait for the current operation to finish, then try again.");
    }
    return this.#run(name, params);
  }

  /** Applies a state that another command returned. */
  accept(state: unknown): void {
    this.#apply(state);
  }

  /** Repeats a command while a page waits. It does nothing when anything else is going on. */
  async retry(name: string): Promise<void> {
    if (this.#running !== undefined || this.#polling || this.#interaction) return;
    this.#polling = true;
    try {
      this.#apply(await this.lifecycle.request(name));
    } catch {
      // The page keeps waiting and asks again.
    } finally {
      this.#polling = false;
    }
  }

  answer(interaction: LifecycleInteraction, value: unknown): void {
    if (this.#interaction?.id === interaction.id) this.#interaction = undefined;
    this.changed();
    this.lifecycle
      .request("respond", { interactionId: interaction.id, value })
      .catch((error: unknown) => this.fail(error));
  }

  refuse(interaction: LifecycleInteraction): void {
    if (this.#interaction?.id === interaction.id) this.#interaction = undefined;
    this.changed();
    this.lifecycle
      .request("cancel", { interactionId: interaction.id })
      .catch((error: unknown) => this.fail(error));
  }

  /** Stops the command that is running. */
  cancel(): void {
    this.#interaction = undefined;
    this.changed();
    this.lifecycle.request("cancel").catch((error: unknown) => this.fail(error));
  }

  cancelAccount(): void {
    if (!this.#account || this.#account.finished) return;
    this.#cancelledSignIn = this.#account.id;
    this.#account = undefined;
    this.cancel();
  }

  /** Opens the current sign-in page again, for a tab closed too early. */
  reopenAccountPage(): void {
    const url = this.#account?.browserUrl;
    if (url) this.#host.openUrl(url);
  }

  async #run(name: string, params?: Record<string, unknown>): Promise<unknown> {
    this.#running = name;
    this.changed();
    try {
      return await this.lifecycle.request(name, params);
    } finally {
      this.#running = undefined;
      this.changed();
    }
  }

  async #poll(): Promise<void> {
    if (this.#running !== undefined || this.#interaction || this.#polling) return;
    this.#polling = true;
    try {
      const state = await this.lifecycle.request("status");
      if (this.#checkFailed) this.#failure = undefined;
      this.#checkFailed = false;
      this.#apply(state, true);
    } catch (error) {
      // What the owner did and has not read about yet stays above a check that failed.
      if (this.disposed || (this.#failure !== undefined && !this.#checkFailed)) return;
      this.fail(error);
      this.#checkFailed = true;
    } finally {
      this.#polling = false;
    }
  }

  /** `polled` marks a routine check, as opposed to the outcome of something the owner did. */
  #apply(value: unknown, polled = false, command = ""): void {
    if (this.disposed) return;
    const parsed = lifecycleState.safeParse(value);
    if (!parsed.success) {
      this.fail(new Error("Omnesis received an answer it does not understand. Restart Omnesis."));
      return;
    }
    const previous = this.#state;
    const state = withCollecting(parsed.data, previous);
    this.#state = state;
    if (this.#account?.finished && state.phase !== "accountRequired") this.#account = undefined;
    // Setup's page explains this phase from the state itself, so it is no failure to repeat.
    if (state.phase === "error" && previous?.phase !== "error" && state.message) {
      this.#host.record(state.message);
    }
    if (state.phase !== "error" && previous?.phase === "error") {
      // A sign-in that is still to be finished keeps the reason the last attempt ended, and so does
      // the page a refused step was started from.
      // An Omnesis that did not stop goes on as if nothing had been asked, so that needs saying too.
      const answered =
        polled &&
        this.#refused !== undefined &&
        (startsSetup(state) || (state.phase === "ready" && this.#refused === "stop"));
      const keeps = state.pendingSignIn || answered;
      if (!keeps) this.#failure = undefined;
      else if (previous.message) this.#failure ??= failureText(previous.message);
    }
    // Signing in again was refused: the page that offers it says why.
    if (
      this.#refused !== undefined &&
      needsPairingRepair(state) &&
      previous?.message &&
      !needsPairingRepair(previous)
    ) {
      this.#failure ??= failureText(previous.message);
    }
    if (state.phase !== "error") this.#refused = undefined;
    else if (!polled) this.#refused = command;
    if (!(polled && this.#outlasts(state))) this.#follow(state);
    this.changed();
  }

  /** Whether the open library stays, with every page as it is, while its computer answers late. */
  #outlasts(state: LifecycleState): boolean {
    // A network that answers in the library's place, as a hotel's does, is as passing as silence.
    const late =
      (state.phase === "waiting" || (state.phase === "error" && state.mode === "joined")) &&
      !needsPairingRepair(state) &&
      !state.stopped &&
      !state.retired &&
      !state.pending &&
      !state.pendingSignIn;
    if (!late || !this.#library) return false;
    if (this.#outageSince === undefined) {
      this.#outageSince = this.clock.now();
      void this.#library.check(CHECK_MS);
    }
    return this.clock.now() - this.#outageSince < OUTAGE_MS;
  }

  /** Opens the library the state names, replacing one at another address or on another installation. */
  #follow(state: LifecycleState): void {
    const wasLate = this.#outageSince !== undefined;
    this.#outageSince = undefined;
    const owner = `${state.mode} ${state.installationId}`;
    const connection = canOpenLibrary(state) ? state.connection : undefined;
    const current = this.#library?.api.connection;
    const same =
      connection !== undefined &&
      current !== undefined &&
      continues(current, connection) &&
      this.#owner === owner;
    if (same) {
      // A new library gives the application its own credential soon after setup, while it is in use.
      if (!isDeepStrictEqual(current, connection)) this.#library?.renew(connection);
      else if (wasLate) void this.#library?.refresh();
      return;
    }
    this.#library?.dispose();
    this.#library = undefined;
    if (!connection) return;
    if (this.#owner !== owner) this.#restored = false;
    // A library that comes back after an outage still has what the owner was writing.
    this.#owner = owner;
    if (this.#unsent?.owner !== owner) this.#unsent = { owner, questions: new Unsent() };
    this.#library = this.#open(
      new Library(
        new LibraryApi(connection, (to, signal) => this.lifecycle.reach(to, signal)),
        this.#unsent.questions,
      ),
    );
  }

  #open(library: Library): Library {
    library.subscribe(() => {
      if (this.#library === library) this.changed();
    });
    library.start();
    return library;
  }

  #receive(interaction: LifecycleInteraction): void {
    const handler = this.#handlers.get(interaction.kind);
    if (handler) {
      handler(interaction);
      return;
    }
    switch (interaction.kind) {
      case "ended":
        // A finished connection stays up until setup moves past the account step.
        if (this.#account?.id === interaction.id && !this.#account.finished) {
          this.#account = undefined;
        }
        if (this.#interaction?.id === interaction.id) this.#interaction = undefined;
        if (this.#setup?.id === interaction.id) this.#setup = undefined;
        break;
      case "setupProgress":
        // A malformed report leaves the last one showing.
        this.#setup = readSetupProgress(interaction) ?? this.#setup;
        break;
      case "accountConnect":
        this.#receiveAccount(interaction);
        break;
      case "openBrowser":
        // A page to look at, not a question: open it and let the operation go on.
        if (interaction.url && isBrowsable(interaction.url)) {
          this.#host.openUrl(interaction.url);
          this.answer(interaction, "continue");
        } else {
          this.refuse(interaction);
          this.fail(new Error("Omnesis received an invalid link. Try again."));
        }
        break;
      default:
        this.#interaction = interaction;
        this.#host.presentWindow();
    }
    this.changed();
  }

  #receiveAccount(interaction: LifecycleInteraction): void {
    // A report already on its way must not reopen a sign-in the owner dismissed.
    if (this.#cancelledSignIn === interaction.id) return;
    const progress = AccountProgress.read(interaction, this.#account);
    if (!progress) {
      this.cancel();
      this.fail(new Error("Omnesis received an invalid sign-in step. Try connecting again."));
      return;
    }
    const leftBrowser = this.#account?.browserUrl !== undefined && !progress.browserUrl;
    if (this.#account?.id !== progress.id) this.#openedPages.clear();
    this.#account = progress;
    const url = progress.browserUrl;
    if (url && !this.#openedPages.has(url)) {
      this.#openedPages.add(url);
      this.#host.openUrl(url);
    }
    if (progress.finished) this.#connected = progress;
    if (leftBrowser) this.#host.presentWindow();
  }
}

/** HTTPS, or plain HTTP to this computer, and never with a credential in the address. */
export function isBrowsable(text: string): boolean {
  if (isSecureUrl(text)) return true;
  const url = URL.parse(text);
  return url?.protocol === "http:" && isLoopback(url.hostname) && !url.username && !url.password;
}
