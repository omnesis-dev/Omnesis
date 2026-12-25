// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isRefusal, plainFailure } from "../app/plain-failure.js";
import { Model } from "../runtime/model.js";
import { isAbort } from "./api.js";
import type { App } from "../app/app.js";

const suggestion = z.looseObject({ candidate: z.looseObject({ email: z.string() }).nullish() });
const answered = z.looseObject({
  personId: z.string(),
  self: z.looseObject({
    name: z.string().nullish(),
    emails: z.array(z.string()),
    phones: z.array(z.string()),
  }),
});

const DEFERRED = "ownerQuestionDeferred";
const deferredList = z.array(z.string());

export type OwnerChoice =
  { readonly personId: string } | { readonly email: string } | { readonly phone: string };

/** What the owner typed: an address when it has an @, a number otherwise. */
export function typedOwner(text: string): OwnerChoice | undefined {
  const value = text.trim();
  if (value.includes("@")) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { email: value } : undefined;
  }
  // The library checks the numbering plan for the region.
  const digits = value.match(/\d/g)?.length ?? 0;
  return digits >= 4 && !/\p{L}/u.test(value) ? { phone: value } : undefined;
}

export type OwnerState =
  /** Not known yet, or the library could not be asked. */
  | { readonly kind: "unknown" }
  | { readonly kind: "answered" }
  /** No owner yet, with the address the library suggests when it can tell. */
  | { readonly kind: "asking"; readonly candidate: string | undefined }
  | { readonly kind: "saved"; readonly personId: string; readonly name: string };

/** Who the owner of the library is, asked while the library does not know. */
export class OwnerQuestion extends Model {
  readonly #app: App;
  #state: OwnerState = { kind: "unknown" };
  #saving = false;
  #failure: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
  }

  get state(): OwnerState {
    return this.#state;
  }

  get saving(): boolean {
    return this.#saving;
  }

  get failure(): string | undefined {
    return this.#failure;
  }

  /** Whether the question shows: the owner did not put this suggestion off, or just answered. */
  get showsCard(): boolean {
    if (this.#state.kind !== "asking") return this.#state.kind === "saved";
    return !this.#deferred.includes(this.#state.candidate ?? "");
  }

  /** The library has no owner, so a page about people offers a quiet way to say who. */
  get needsOwner(): boolean {
    return this.#state.kind === "asking";
  }

  get #deferred(): string[] {
    return this.#app.preferences.get(DEFERRED, deferredList, []);
  }

  async load(): Promise<void> {
    // The library may not have caught up with an answer it just took.
    if (this.#state.kind === "saved") return;
    const { api } = this.#app.library;
    try {
      const stats = await api.json(
        "GET",
        "/people/stats",
        z.looseObject({ selfDetected: z.boolean() }),
      );
      if (stats.selfDetected) {
        this.#state = { kind: "answered" };
      } else {
        const { candidate } = await api.json("GET", "/admin/self/candidate", suggestion);
        this.#state = { kind: "asking", candidate: candidate?.email };
      }
    } catch {
      // The question can wait until the library answers.
      return;
    }
    this.changed();
  }

  /** Says who the owner is. True once the library has it. */
  async answer(choice: OwnerChoice): Promise<boolean> {
    if (this.#saving) return false;
    this.#saving = true;
    this.#failure = undefined;
    this.changed();
    try {
      const { personId, self } = await this.#app.library.api.json("PUT", "/admin/self", answered, {
        body: choice,
      });
      const name = self.name || self.emails[0] || self.phones[0] || "you";
      this.#state = { kind: "saved", personId, name };
      return true;
    } catch (error) {
      if (!isAbort(error)) {
        this.#failure =
          "phone" in choice && isRefusal(error, 400)
            ? "Check the phone number and include the country code."
            : plainFailure(error, "That could not be saved. Try again.");
      }
      return false;
    } finally {
      this.#saving = false;
      this.changed();
    }
  }

  clearFailure(): void {
    this.#failure = undefined;
    this.changed();
  }

  /** Puts the suggestion off. A different suggestion is asked again. */
  defer(): void {
    if (this.#state.kind !== "asking") return;
    this.#app.preferences.set(DEFERRED, [...this.#deferred, this.#state.candidate ?? ""]);
    this.changed();
  }
}
