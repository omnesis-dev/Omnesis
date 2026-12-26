// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { deviceInSentence, sourceName, thisCollector } from "./identity.js";
import type { App } from "../../app/app.js";

const POLL_MS = 3_000;
/** A collector that has just started cannot be asked about a source until it loaded it. */
const LOADING_MS = 15_000;

const observation = z.looseObject({
  status: z.string(),
  requirements: z
    .array(
      z.looseObject({
        kind: z.string(),
        summary: z.string(),
        blocking: z.boolean(),
      }),
    )
    .nullish(),
  publicationGuard: z.string().nullish(),
});
type Observation = z.infer<typeof observation>;

export interface AccessTarget {
  readonly deviceId: string;
  readonly descriptorId: string;
  readonly sourceId?: string | undefined;
  readonly accountId?: string | undefined;
  readonly params?: Readonly<Record<string, string>> | undefined;
}

export type AccessState = "checking" | "allowed" | "denied" | "unavailable" | "unsupported";

/**
 * Whether the computer that collects a source can read it. While it cannot, the check repeats, so
 * the page moves on by itself once the owner gave access.
 */
export class AccessCheck extends Model {
  readonly #app: App;
  readonly target: AccessTarget;
  readonly #onAllowed: () => void;
  #observation: Observation | undefined;
  #state: AccessState = "checking";
  /** The owner chose to go on although the access could not be checked first. */
  #tried = false;
  /** Until when a source this computer already collects may still be loading. */
  #loadingUntil = 0;

  constructor(app: App, target: AccessTarget, onAllowed: () => void) {
    super();
    this.#app = app;
    this.target = target;
    this.#onAllowed = onAllowed;
    if (this.#local && target.sourceId !== undefined) {
      this.#loadingUntil = Date.now() + LOADING_MS;
    }
  }

  get state(): AccessState {
    return this.#state;
  }

  get allows(): boolean {
    return this.#state === "allowed" || this.#tried;
  }

  /** Checks once, and keeps checking while there is no access. Resolves to the first answer. */
  async start(): Promise<boolean> {
    await this.#check();
    if (!this.allows && !this.disposed) {
      let first = true;
      this.every(POLL_MS, async () => {
        // `every` runs at once; the check above has just answered.
        if (first) first = false;
        else if (!this.allows) await this.#check(true);
      });
    }
    return this.allows;
  }

  get #local(): boolean {
    return this.target.deviceId === thisCollector(this.#app);
  }

  get #wantsFolder(): boolean {
    return this.#observation?.requirements?.some(({ kind }) => kind === "selected-folder") === true;
  }

  async #check(announces = false): Promise<void> {
    let state: AccessState = "unavailable";
    try {
      const { deviceId, descriptorId, sourceId, accountId, params } = this.target;
      const seen = await this.#app.library.api.json(
        "POST",
        "/admin/sources/permissions",
        observation,
        {
          body: {
            deviceId,
            descriptorId,
            ...(sourceId === undefined ? {} : { sourceId }),
            ...(accountId === undefined ? {} : { accountId }),
            ...(params && Object.keys(params).length > 0 ? { params } : {}),
          },
        },
      );
      this.#observation = seen;
      const declares = (seen.requirements?.length ?? 0) > 0;
      if (seen.status === "denied") state = "denied";
      else if (seen.status === "readable" && declares) state = "allowed";
      else if (seen.status === "not-required" && !declares) state = "allowed";
      else if (seen.status === "unsupported") {
        // A computer that declares nothing to allow has nothing to ask the owner for.
        state = declares ? "unsupported" : "allowed";
      }
    } catch (error) {
      if (isAbort(error)) return;
      // A lost answer says nothing about access, so a known refusal stays on screen.
      if (this.#state === "denied") state = "denied";
    }
    if (this.disposed) return;
    if (state !== "unavailable") this.#loadingUntil = 0;
    else if (Date.now() < this.#loadingUntil) state = "checking";
    this.#state = state;
    this.changed();
    if (announces && state === "allowed") this.#onAllowed();
  }

  /** What the owner can do about it, or nothing once there is access. */
  render(actions: { readonly chooseFolder?: () => void } = {}): UiNode | undefined {
    const app = this.#app;
    const { deviceId, descriptorId, accountId } = this.target;
    const name = sourceName(app, { type: descriptorId, accountId: accountId ?? "" });
    const where = deviceInSentence(app, deviceId);
    const needs = (this.#observation?.requirements ?? [])
      .filter(({ blocking }) => blocking)
      .map(({ summary }) => summary);
    switch (this.#state) {
      case "allowed":
        return undefined;
      case "checking":
        return ui.statusCard({
          name: "collection-access-checking",
          kind: "working",
          title: `Checking access to ${name}…`,
        });
      case "denied":
        if (this.#wantsFolder) {
          return ui.statusCard({
            name: "collection-access-denied",
            kind: "attention",
            title: `Omnesis can’t open the folder chosen for ${name}`,
            message: `Choose a folder that your user account on ${where} can read.`,
            actions:
              actions.chooseFolder &&
              ui.button({
                name: "collection-access-folder",
                title: "Choose Another Folder",
                style: "suggested",
                onActivate: actions.chooseFolder,
              }),
          });
        }
        return ui.statusCard(
          {
            name: this.#local ? "collection-access-denied" : "collection-access-remote",
            kind: "attention",
            title: `Allow Omnesis to read ${name} on ${where}`,
            message: this.#local
              ? "This page moves on by itself once Omnesis can read it."
              : "Give access on that computer. This page moves on by itself.",
          },
          needs.length > 0 &&
            ui.stack(
              { key: "needs", gap: "tight" },
              ui.text({ text: "What Omnesis needs", style: "caption", tone: "secondary" }),
              needs.map((summary) => ui.text({ key: summary, text: `${summary}.` })),
            ),
          ui.progress({ name: "collection-access-waiting", label: "Waiting for access…" }),
        );
      case "unavailable":
        return ui.statusCard({
          name: "collection-access-unavailable",
          kind: "info",
          title: `Can’t check access to ${name}`,
          message: this.#local
            ? `Omnesis keeps checking access on ${where}.`
            : `Make sure ${where} is on and awake. Omnesis keeps checking.`,
          actions: [
            this.#local &&
              ui.button({
                name: "collection-access-retry",
                title: "Check Again",
                style: "suggested",
                onActivate: () => void this.#check(true),
              }),
            this.#tryButton("normal"),
          ],
        });
      case "unsupported":
        return ui.statusCard({
          name: "collection-access-unsupported",
          kind: "info",
          title: "Omnesis can’t check this access in advance",
          message: this.#mayTry()
            ? "Continue, and Omnesis tells you if it can’t read something."
            : `Update Omnesis on ${where} to continue.`,
          actions: this.#tryButton(),
        });
    }
  }

  /** Trying is safe only where nothing is stored before the access is proven. */
  #mayTry(): boolean {
    return (
      this.#local &&
      this.#observation?.publicationGuard === "managed-v1" &&
      this.#observation.requirements?.some(({ blocking }) => blocking) === true
    );
  }

  #tryButton(style: "suggested" | "normal" = "suggested"): UiNode | false {
    return (
      this.#mayTry() &&
      ui.button({
        name: "collection-access-try",
        title: "Continue Anyway",
        style,
        onActivate: () => {
          this.#tried = true;
          this.changed();
          this.#onAllowed();
        },
      })
    );
  }
}
