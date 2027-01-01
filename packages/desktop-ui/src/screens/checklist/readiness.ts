// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { usesLibraryOnly } from "../../app/lifecycle.js";
import { Model } from "../../runtime/model.js";
import { collectorRefused } from "../devices/kinds.js";
import { needsAttention, problemKind, reports } from "../sources/health.js";
import { policyOf } from "../sources/actions.js";
import type { App } from "../../app/app.js";
import type { LifecycleState } from "../../app/lifecycle.js";
import type { Library } from "../../library/library.js";
import type { Readiness } from "../library-status.js";
import type { ComputerState } from "../../protocol/host.js";

const COMPUTER_MS = 30_000;
/** Evidence is renewed every few seconds; a computer that just woke up gets a moment for it. */
const RENEWAL_MS = 15_000;
/** How long the background part of this computer may be away before it counts as disconnected. */
const OFFLINE_MS = 60_000;
/** The same for one not heard from since the library opened: it starts after the library does. */
const START_MS = 180_000;
/** How often to look for it meanwhile: it is usually back within seconds of a start. */
const RETURN_MS = 3_000;

/** How long the way in from elsewhere may be closed: a library that just started has to open it. */
const ROUTE_MS = 30_000;

/** What can keep this computer from doing its part, the one to put right first at the top. */
const order = [
  "power",
  "startup",
  "storage",
  "route",
  "connection",
  "access",
  "sources",
  "devices",
] as const;
export type RequirementId = (typeof order)[number];
const fromLibrary: readonly RequirementId[] = ["access", "sources", "devices"];

export interface Requirement {
  readonly id: RequirementId;
  readonly state: "checking" | "attention";
  /** What the owner has to do, or what is being checked. */
  readonly title: string;
  readonly detail?: string;
}

/** Something this computer needs that is in place, because the system or the library said so. */
export interface Assurance {
  readonly id: RequirementId | "library";
  readonly title: string;
}

type Finding =
  | { readonly state: "ready" | "checking" }
  | { readonly state: "attention"; readonly title: string; readonly detail?: string };

const READY: Finding = { state: "ready" };
/** The commands that close the library because its owner asked for it. */
const CLOSING: ReadonlySet<string | undefined> = new Set(["stop", "remove"]);

const CHECKING: Finding = { state: "checking" };

/**
 * Whether this computer is set up to do its part. It lives as long as the application, so the
 * Setup page, the sidebar, the tray and the strip above pages always say the same.
 */
export class ChecklistReadiness extends Model implements Readiness {
  readonly #app: App;
  #computer: ComputerState | undefined;
  /** The last answer to each question, shown while it is asked again. */
  readonly #known = new Map<RequirementId, Finding>();
  #installation: string | undefined;
  #offlineSince: number | undefined;
  /** The open library that has already heard from the background part of this computer. */
  #heardBy: Library | undefined;
  #closedSince: number | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
  }

  start(): void {
    this.every(COMPUTER_MS, () => this.refreshComputer());
    this.every(RETURN_MS, async () => {
      if (this.#closedSince !== undefined) this.changed();
      if (this.#offlineSince === undefined || this.state !== "checking") return;
      await this.#app.session.library?.refresh();
    });
    this.own(this.#app.runtime.on("focus", (focused) => focused && void this.refreshComputer()));
  }

  get state(): "checking" | "ready" | "attention" {
    if (!this.#app.session.library) return "checking";
    const states = this.requirements.map(({ state }) => state);
    if (states.includes("attention")) return "attention";
    return states.length > 0 ? "checking" : "ready";
  }

  /** What the owner has to put right first. */
  get title(): string | undefined {
    return this.first?.title;
  }

  get first(): Requirement | undefined {
    return this.requirements.find(({ state }) => state === "attention");
  }

  /** The library, kept on another computer, does not answer. Nothing here can put that right. */
  get awaitsOtherComputer(): boolean {
    return (
      this.#app.session.state?.mode === "joined" &&
      this.requirements.some(({ id, state }) => id === "connection" && state === "attention")
    );
  }

  /** Everything that is not in place, in the order to put it right. */
  get requirements(): readonly Requirement[] {
    const missing = [...this.#findings()].flatMap(([id, found]): Requirement[] =>
      found.state === "ready"
        ? []
        : [
            found.state === "attention"
              ? { id, ...found }
              : { id, state: "checking", title: this.#checking(id) },
          ],
    );
    // Several questions about the sources are one check to their owner.
    return missing.filter(
      ({ title }, index) => missing.findIndex((other) => other.title === title) === index,
    );
  }

  /** What is in place. What does not apply to this computer, or was not reported, is left out. */
  get inPlace(): readonly Assurance[] {
    const { state } = this.#app.session;
    const findings = this.#findings();
    if (!state || findings.size === 0) return [];
    const ready = (id: RequirementId): boolean => findings.get(id)?.state === "ready";
    const home = state.mode === "home";
    const collected = this.#collected(state);
    const found: readonly (Assurance | false)[] = [
      ready("connection") &&
        this.#app.library.failure === undefined && {
          id: "library",
          title: "Library connected and protected",
        },
      this.opensAtLogin === true && { id: "startup", title: "Opens when you sign in" },
      home &&
        this.#computer?.sleeps === false && { id: "power", title: "Stays awake when plugged in" },
      home && ready("storage") && { id: "storage", title: "Enough free space" },
      home && ready("route") && { id: "route", title: "Access away from home" },
      collected !== undefined &&
        ready("access") && {
          id: "access",
          title: collected === 0 ? "No permissions needed yet" : "Permissions granted",
        },
      collected !== undefined &&
        collected > 0 &&
        ready("sources") &&
        ready("devices") && { id: "sources", title: "Sources connected" },
    ];
    return found.filter((one) => one !== false);
  }

  /** The answer to every question, or the last one while it is asked again. */
  #findings(): ReadonlyMap<RequirementId, Finding> {
    const { state, library } = this.#app.session;
    if (!state || !library) return new Map();
    if (this.#installation !== state.installationId) {
      this.#installation = state.installationId;
      this.#known.clear();
      this.#closedSince = undefined;
    }
    const unreachable = this.#find("connection", state).state === "attention";
    return new Map(
      order
        // The rest comes from the library, so what it last said waits until it answers again.
        .filter((id) => !unreachable || !fromLibrary.includes(id))
        .map((id) => {
          const found = this.#find(id, state);
          if (found.state !== "checking") this.#known.set(id, found);
          return [id, found.state === "checking" ? (this.#known.get(id) ?? found) : found];
        }),
    );
  }

  /** How many sources this computer collects, once each of them has reported. */
  #collected(state: LifecycleState): number | undefined {
    const { sources, health, api } = this.#app.library;
    const local = api.connection.collectorDeviceId;
    if (usesLibraryOnly(state) || !sources || local === undefined) return undefined;
    const own = this.#own(local);
    return own.every(({ id }) => health.get(id) !== undefined) ? own.length : undefined;
  }

  /** This computer pauses with its lid, and with it a library that is kept here. */
  get pausesWhileAsleep(): boolean {
    return this.#app.session.state?.mode === "home" && this.#computer?.portable === true;
  }

  /** What the system says about this computer sleeping by itself while plugged in. */
  get sleep(): "checking" | "unknown" | "awake" | "sleeps" {
    if (!this.#computer) return "checking";
    const { sleeps } = this.#computer;
    return sleeps === undefined ? "unknown" : sleeps ? "sleeps" : "awake";
  }

  /** Whether it runs from a battery. Undefined until the system says. */
  get portable(): boolean | undefined {
    return this.#computer?.portable;
  }

  /** Whether it draws from its battery right now. Undefined until the system says. */
  get onBattery(): boolean | undefined {
    return this.#computer?.onBattery;
  }

  /** Whether the application opens when its owner signs in. Undefined until the system says. */
  get opensAtLogin(): boolean | undefined {
    return this.#computer?.openAtLogin;
  }

  /** Whether the owner turned off, in the system's settings, what starts at sign-in by itself. */
  get backgroundStartOff(): boolean {
    return this.#computer?.backgroundAtLogin === false;
  }

  /** Whether the system shows the application's notifications. Undefined until it says. */
  get notifies(): boolean | undefined {
    return this.#computer?.notifications;
  }

  /** Reads what the system says about this computer again. */
  async refreshComputer(): Promise<void> {
    let read: ComputerState;
    try {
      read = (await this.#app.call("readComputer", {})) ?? {};
    } catch {
      // A system that does not say leaves nothing for the owner to change.
      read = this.#computer ?? {};
    }
    if (this.disposed) return;
    this.#computer = read;
    this.changed();
  }

  #find(id: RequirementId, state: LifecycleState): Finding {
    const { words } = this.#app;
    const home = state.mode === "home";
    switch (id) {
      case "power":
        if (!home) return READY;
        if (!this.#computer) return CHECKING;
        return this.#computer.sleeps === true && this.#computer.portable !== true
          ? {
              state: "attention",
              title: `Keep ${words.thisComputer} awake`,
              detail: `Your library is kept here, so your other devices can’t reach it while ${words.thisComputer} sleeps.`,
            }
          : READY;
      case "startup":
        // The application starts it too, so one of the two is enough.
        if (usesLibraryOnly(state) || !this.backgroundStartOff || this.opensAtLogin === true) {
          return READY;
        }
        return {
          state: "attention",
          title: home
            ? "Your library doesn’t start by itself"
            : "Collection doesn’t start by itself",
          detail: `“Omnesis library” is turned off in the list of apps that start when you sign in. After a restart, ${
            home
              ? "your other devices can’t reach your library"
              : `${words.thisComputer} collects nothing`
          } until you open Omnesis.`,
        };
      case "storage": {
        const answer = home ? admission(state.storageAdmission) : "ready";
        if (answer === "ready" || answer === "checking") return { state: answer };
        return {
          state: "attention",
          title:
            answer === "blocked"
              ? "Collection is paused to protect storage"
              : "Free space couldn’t be checked",
          detail:
            answer === "blocked"
              ? "Free up space or change your limits. Everything already in your library stays available."
              : "Collection is paused. Everything already in your library stays available.",
        };
      }
      case "route": {
        const answer = home ? admission(state.remoteRoute) : "ready";
        if (answer === "ready") this.#closedSince = undefined;
        // Every attempt to open it reads as a check, so that alone does not start the wait again.
        if (answer === "ready" || answer === "checking") return { state: answer };
        const now = this.#app.session.clock.now();
        this.#closedSince ??= now;
        if (answer === "unavailable" && now - this.#closedSince < ROUTE_MS) return CHECKING;
        return {
          state: "attention",
          title: "Check remote access",
          detail: `Keep ${words.thisComputer} online for access away from home. You can still use your library here.`,
        };
      }
      case "connection":
        // Its owner is closing the library, so its silence is no news.
        if (CLOSING.has(this.#app.session.running)) return CHECKING;
        if (this.#answers(state)) return READY;
        if (state.mode === "joined") {
          return {
            state: "attention",
            title: `Can’t reach ${state.homeName ?? "the computer that keeps your library"}`,
            detail: "Make sure it’s on, awake and online. Omnesis keeps trying.",
          };
        }
        return {
          state: "attention",
          title: "Couldn’t check your sources",
          detail: "Check your connection to the library. Omnesis keeps trying.",
        };
      case "access":
      case "sources":
        return this.#collection(id, state);
      case "devices":
        return this.#connected(state);
    }
  }

  /** Whether the library answers questions about the sources this computer collects. */
  #answers(state: LifecycleState): boolean {
    const { failure, health, api } = this.#app.library;
    if (usesLibraryOnly(state)) return true;
    if (failure !== undefined) return false;
    const local = api.connection.collectorDeviceId;
    return local === undefined || !health.unanswered || this.#own(local).length === 0;
  }

  /** The sources this computer collects, by what stops them. */
  #collection(id: "access" | "sources", state: LifecycleState): Finding {
    const app = this.#app;
    const { sources, health, api, devices } = app.library;
    if (usesLibraryOnly(state)) return READY;
    if (!sources || !devices) return CHECKING;
    const local = api.connection.collectorDeviceId;
    if (sources.length === 0) return READY;
    // Without a collector of its own this computer has no source to check.
    if (local === undefined) return READY;
    if (!health.loaded || health.failed) return CHECKING;
    const own = this.#own(local).map((source) => {
      const report = health.get(source.id);
      const alone = policyOf(app, source).members.length === 1;
      return (report ? reports(report) : []).filter(
        ({ deviceId }) => deviceId === local || (deviceId == null && alone),
      );
    });
    if (id === "access") {
      return own.flat().some((report) => problemKind(report) === "access")
        ? {
            state: "attention",
            title: "Omnesis needs your permission",
            detail: `Some sources can’t be read on ${app.words.thisComputer}.`,
          }
        : READY;
    }
    const needing = own.filter((source) =>
      source.some((report) => needsAttention(report) && problemKind(report) !== "access"),
    ).length;
    if (needing === 0) return READY;
    return {
      state: "attention",
      title: needing === 1 ? "A source needs you" : `${needing} sources need you`,
    };
  }

  /** Whether the library still hears from the part of Omnesis that collects here. */
  #connected(state: LifecycleState): Finding {
    const { library } = this.#app;
    const { sources, devices, api } = library;
    if (usesLibraryOnly(state)) return READY;
    if (!sources || !devices) return CHECKING;
    const local = api.connection.collectorDeviceId;
    const removed = collectorRefused(this.#app);
    const idle = local !== undefined && this.#own(local).length === 0;
    if (idle && !removed) {
      this.#offlineSince = undefined;
      return READY;
    }
    const device = devices.find(({ id }) => id === local);
    // Its collector gets an identity soon after it starts, so a missing one gets the same moment.
    const refused =
      local !== undefined && (!device || device.revokedAt != null || device.needsPairing === true);
    if (device && !refused && device.online !== false) {
      this.#offlineSince = undefined;
      this.#heardBy = library;
      return READY;
    }
    const now = this.#app.session.clock.now();
    this.#offlineSince ??= now;
    const allowed = this.#heardBy === library ? OFFLINE_MS : START_MS;
    if (!refused && now - this.#offlineSince < allowed) return CHECKING;
    return {
      state: "attention",
      title: `${this.#app.words.ThisComputer} needs to reconnect`,
      detail: idle
        ? "Your library no longer accepts what it collects."
        : "Its sources stay as they are until it does.",
    };
  }

  #own(local: string) {
    const app = this.#app;
    return (app.library.sources ?? []).filter(
      (source) => source.enabled && policyOf(app, source).members.includes(local),
    );
  }

  #checking(id: RequirementId): string {
    switch (id) {
      case "power":
        return "Checking sleep settings…";
      case "startup":
        return "Checking what starts when you sign in…";
      case "storage":
        return "Checking free space…";
      case "route":
        return "Checking remote access…";
      case "connection":
      case "access":
      case "sources":
      case "devices":
        return "Checking your sources…";
    }
  }
}

/** What the runtime last found out, for as long as it vouches for it. */
export function admission(
  evidence: LifecycleState["storageAdmission"],
): "ready" | "checking" | "blocked" | "unavailable" {
  if (!evidence || evidence.state === "checking") return "checking";
  const { state, validUntil } = evidence;
  if (state !== "ready" && state !== "blocked") return "unavailable";
  return validUntil !== undefined && Date.now() < validUntil + RENEWAL_MS ? state : "unavailable";
}
