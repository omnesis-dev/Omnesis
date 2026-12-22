// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { choosePerson, peopleSearch, type PersonSummary } from "./person-row.js";
import type { App } from "../../app/app.js";
import type { PagedSearch } from "./paged-search.js";

const DEFERRED = "people.ownerQuestionDeferred";
const deferredSchema = z.array(z.string());

export const peopleStats = z.looseObject({
  totalPeople: z.number(),
  selfDetected: z.boolean(),
  pendingMergeCandidates: z.number().nullish(),
});
export type PeopleStats = z.infer<typeof peopleStats>;

const suggestion = z.object({ candidate: z.looseObject({ email: z.string() }).nullish() });
const saved = z.looseObject({
  personId: z.string(),
  self: z.looseObject({
    name: z.string().nullish(),
    emails: z.array(z.string()).nullish(),
    phones: z.array(z.string()).nullish(),
  }),
});

export type OwnerChoice =
  { readonly personId: string } | { readonly email: string } | { readonly phone: string };

/** What the owner typed: an address when it has an @, a number otherwise. */
export function typedOwner(text: string): OwnerChoice | undefined {
  const value = text.trim();
  if (value.includes("@")) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? { email: value } : undefined;
  }
  // The library knows the numbering plans; here it only has to look like a number.
  const digits = value.replace(/\D/g, "").length;
  return digits >= 4 && !/\p{L}/u.test(value) ? { phone: value } : undefined;
}

type OwnerState =
  | { readonly kind: "unknown" | "answered" }
  | { readonly kind: "asking"; readonly candidate: string | undefined }
  | { readonly kind: "saved"; readonly personId: string; readonly name: string };

/** Who the owner is, asked while the library does not know, and changed when they say so. */
export class OwnerQuestion extends Model {
  #state: OwnerState = { kind: "unknown" };
  #saving = false;
  #failure: string | undefined;

  constructor(private readonly app: App) {
    super();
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

  get #deferred(): string[] {
    return this.app.preferences.get(DEFERRED, deferredSchema, []);
  }

  /** The owner put the suggestion off, so only a quiet way to answer is left. */
  get isDeferred(): boolean {
    return this.#state.kind === "asking" && this.#deferred.includes(this.#state.candidate ?? "");
  }

  async load(stats: PeopleStats): Promise<void> {
    // The library may not have caught up with an answer it just took.
    if (this.#state.kind === "saved") return;
    if (stats.selfDetected) {
      this.#state = { kind: "answered" };
      return this.changed();
    }
    try {
      const { candidate } = await this.app.library.api.json(
        "GET",
        "/admin/self/candidate",
        suggestion,
      );
      if (this.disposed || this.#saving) return;
      this.#state = { kind: "asking", candidate: candidate?.email };
      this.changed();
    } catch {
      // The page is complete without the question, and asks the next time it is opened.
    }
  }

  defer(): void {
    if (this.#state.kind !== "asking") return;
    this.app.preferences.set(DEFERRED, [...this.#deferred, this.#state.candidate ?? ""]);
    this.changed();
  }

  clearFailure(): void {
    if (!this.#failure) return;
    this.#failure = undefined;
    this.changed();
  }

  /** Resolves to the owner's own person once saved. */
  async answer(choice: OwnerChoice): Promise<string | undefined> {
    if (this.#saving) return undefined;
    this.#saving = true;
    this.#failure = undefined;
    this.changed();
    try {
      const { personId, self } = await this.app.library.api.json("PUT", "/admin/self", saved, {
        body: choice,
      });
      if (this.disposed) return undefined;
      this.#state = {
        kind: "saved",
        personId,
        name: self.name || self.emails?.[0] || self.phones?.[0] || "you",
      };
      return personId;
    } catch (error) {
      if (isAbort(error) || this.disposed) return undefined;
      this.#failure =
        "phone" in choice && isRefusal(error, 400)
          ? "Check the phone number and include the country code."
          : plainFailure(error, "That could not be saved. Try again.");
      return undefined;
    } finally {
      this.#saving = false;
      if (!this.disposed) this.changed();
    }
  }
}

/** The question itself, and what became of the answer. */
export function ownerCard(
  question: OwnerQuestion,
  actions: {
    readonly choose: () => void;
    readonly answer: (choice: OwnerChoice) => void;
    readonly open: (personId: string) => void;
  },
): Children {
  const { state, saving } = question;
  if (state.kind === "saved") {
    return ui.statusCard({
      key: "owner-saved",
      name: "owner-question-saved",
      kind: "ready",
      title: `Saved: you are ${state.name}`,
      message: "Your own messages now count as yours.",
      actions: ui.button({
        name: "owner-question-open",
        title: "Open Your Page",
        onActivate: () => actions.open(state.personId),
      }),
    });
  }
  if (state.kind !== "asking" || question.isDeferred) return null;
  const { candidate } = state;
  return [
    ui.statusCard({
      key: "owner",
      name: "owner-question",
      kind: "attention",
      title: candidate ? `Is ${candidate} you?` : "Who are you in your library?",
      message:
        "Saying who you are lets Omnesis tell your own messages apart and answer questions about what you sent.",
      actions: [
        ui.button({
          name: "owner-question-later",
          title: "Not Now",
          disabled: saving,
          onActivate: () => question.defer(),
        }),
        ui.button({
          name: "owner-question-choose",
          title: candidate ? "Someone Else…" : "Choose…",
          style: candidate ? "normal" : "suggested",
          disabled: saving,
          onActivate: actions.choose,
        }),
        candidate &&
          ui.button({
            name: "owner-question-yes",
            title: "Yes, That’s Me",
            style: "suggested",
            busy: saving,
            onActivate: () => actions.answer({ email: candidate }),
          }),
      ],
    }),
    question.failure &&
      ui.statusCard({
        key: "owner-failed",
        name: "owner-question-failed",
        kind: "failed",
        title: question.failure,
      }),
  ];
}

/** Choosing who the owner is: anyone in the library, or an address or number that is theirs. */
export class OwnerChooser extends Screen {
  readonly #app: App;
  readonly #people: PagedSearch<PersonSummary>;
  #typed = "";

  constructor(
    app: App,
    private readonly question: OwnerQuestion,
    /** The person the owner is now, when they are changing their answer. */
    private readonly current: string | undefined,
    /** Called with the owner's own person once the answer is saved. */
    private readonly chosen: (personId: string) => void,
  ) {
    super();
    this.#app = app;
    question.clearFailure();
    this.own(question.subscribe(() => this.changed()));
    this.#people = this.adopt(peopleSearch(app));
    this.own(app.library.subscribe(() => this.changed()));
    void this.#people.reload();
  }

  async #save(choice: OwnerChoice): Promise<void> {
    const personId = await this.question.answer(choice);
    if (personId === undefined) return;
    this.#app.nav.leave(this);
    this.chosen(personId);
  }

  async #choose(person: PersonSummary): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "owner-confirm",
      title: `Are you ${person.canonicalName}?`,
      message: "Your own messages will count as yours. You can change this later on your page.",
      action: "Yes, That’s Me",
    });
    if (agreed && !this.disposed) await this.#save({ personId: person.id });
  }

  #useTyped(): void {
    const choice = typedOwner(this.#typed);
    if (choice) this.#app.run(this.#save(choice));
  }

  render(): UiNode {
    const { saving, failure } = this.question;
    const incomplete = this.#typed.trim() !== "" && !typedOwner(this.#typed);
    return ui.page(
      {
        title: "Who are you?",
        subtitle: "Choose yourself, or enter an email address or phone number that’s yours.",
        onReachEnd: () => void this.#people.more(),
      },
      failure &&
        ui.statusCard({ key: "failed", name: "owner-failed", kind: "failed", title: failure }),
      ui.group(
        { key: "typed" },
        ui.textRow({
          name: "owner-typed",
          label: "Your email address or phone number",
          placeholder: "you@example.com or +1 555 010 0100",
          help: incomplete
            ? "Enter a complete email address or a phone number with its country code."
            : undefined,
          value: this.#typed,
          disabled: saving,
          onChange: (value) => {
            this.#typed = value;
            this.question.clearFailure();
            this.changed();
          },
          onSubmit: () => this.#useTyped(),
          trailing: ui.button({
            name: "owner-typed-use",
            title: "Use This",
            style: "suggested",
            busy: saving,
            disabled: !typedOwner(this.#typed),
            onActivate: () => this.#useTyped(),
          }),
        }),
      ),
      ui.text({ key: "or", style: "heading", text: "Or choose yourself" }),
      ui.searchField({
        name: "owner-search",
        value: this.#people.query,
        placeholder: "Search people",
        onChange: (value) => this.#people.type(value),
      }),
      choosePerson(this.#app, this.#people, {
        name: "owner-choice",
        except: this.current,
        nobody: {
          title: "No one matches",
          message: "Try part of a name, an email address or a phone number, or enter yours above.",
        },
        onChoose: (person) => {
          if (!saving) this.#app.run(this.#choose(person));
        },
      }),
    );
  }
}
