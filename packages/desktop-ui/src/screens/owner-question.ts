// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { friendlyDate, midSentence } from "../app/friendly-date.js";
import { Screen } from "../app/navigator.js";
import { plainFailure } from "../app/plain-failure.js";
import { isAbort, query } from "../library/api.js";
import { typedOwner, type OwnerChoice, type OwnerQuestion } from "../library/owner-question.js";
import { ui, type Children, type UiNode } from "../runtime/element.js";
import { openPerson } from "./links.js";
import { avatar } from "./people/avatar.js";
import type { App } from "../app/app.js";

const SEARCH_DELAY_MS = 250;
const PEOPLE = 60;

const person = z.looseObject({
  id: z.string(),
  canonicalName: z.string(),
  documentCount: z.number().nullish(),
  lastSeen: z.string().nullish(),
});
type Person = z.infer<typeof person>;

/** The question on a page: is this address yours, and who are you otherwise. */
export function ownerQuestionCard(app: App, question: OwnerQuestion): Children {
  if (!question.showsCard) return undefined;
  const { state, saving } = question;
  if (state.kind === "saved") {
    return ui.statusCard({
      name: "owner-question-saved",
      kind: "ready",
      title: `Saved: you are ${state.name}`,
      message: "Your own messages now count as yours. Your page under People reads You.",
      actions: ui.button({
        name: "owner-question-open",
        title: "Open Your Page",
        onActivate: () => openPerson(app, state.personId),
      }),
    });
  }
  if (state.kind !== "asking") return undefined;
  const { candidate } = state;
  const choose = (): void => app.nav.push(new OwnerChooserScreen(app, question));
  return ui.statusCard(
    {
      name: "owner-question",
      kind: "attention",
      symbol: "person",
      title: candidate === undefined ? "Who are you in your library?" : `Is ${candidate} you?`,
      message:
        "Saying who you are lets Omnesis tell your own messages apart and answer questions about what you sent.",
      actions:
        candidate === undefined
          ? ui.button({
              name: "owner-question-choose",
              title: "Choose…",
              style: "suggested",
              disabled: saving,
              onActivate: choose,
            })
          : [
              ui.button({
                name: "owner-question-later",
                title: "Not Now",
                style: "link",
                disabled: saving,
                onActivate: () => question.defer(),
              }),
              ui.button({
                name: "owner-question-choose",
                title: "Someone Else…",
                style: "link",
                disabled: saving,
                onActivate: choose,
              }),
              ui.button({
                name: "owner-question-yes",
                title: saving ? "Saving…" : "Yes, That’s Me",
                style: "suggested",
                busy: saving,
                disabled: saving,
                onActivate: () => void question.answer({ email: candidate }),
              }),
            ],
    },
    failureText(question),
  );
}

const failureText = ({ failure }: OwnerQuestion): Children =>
  failure !== undefined && ui.text({ key: "owner-failure", text: failure, tone: "danger" });

/** Choosing who the owner is: anyone in the library, or an address or number that is theirs. */
export class OwnerChooserScreen extends Screen {
  readonly #app: App;
  readonly #question: OwnerQuestion;
  readonly #current: string | undefined;
  #typed = "";
  #query = "";
  #people: readonly Person[] | undefined;
  #failure: string | undefined;
  #timer: NodeJS.Timeout | undefined;
  #search: AbortController | undefined;

  readonly #chosen: ((personId: string) => void) | undefined;

  /**
   * `current` is the person the owner is now, when they change their answer.
   * `chosen` is called with their person once this page has closed.
   */
  constructor(
    app: App,
    question: OwnerQuestion,
    current?: string,
    chosen?: (personId: string) => void,
  ) {
    super();
    this.#app = app;
    this.#question = question;
    this.#current = current;
    this.#chosen = chosen;
    this.own(question.subscribe(() => this.changed()));
    this.own(() => {
      clearTimeout(this.#timer);
      this.#search?.abort();
    });
    void this.#load();
  }

  render(): UiNode {
    const { saving } = this.#question;
    const choice = typedOwner(this.#typed);
    return ui.page(
      {
        title: "Who are you?",
        subtitle: "Choose yourself, or enter an email address or phone number that’s yours.",
      },
      failureText(this.#question),
      ui.textRow({
        name: "owner-typed",
        label: "Your email address or phone number",
        value: this.#typed,
        placeholder: "you@example.com or +1 555 010 0100",
        ...(this.#typed.trim() && !choice
          ? { help: "Enter a complete email address or a phone number with its country code." }
          : {}),
        disabled: saving,
        onChange: (text) => this.#type(text),
        onSubmit: (text) => this.#save(typedOwner(text)),
        trailing: ui.button({
          name: "owner-typed-use",
          title: saving ? "Saving…" : "Use This",
          style: "suggested",
          disabled: saving || !choice,
          onActivate: () => this.#save(choice),
        }),
      }),
      ui.group(
        { title: "Or choose yourself" },
        ui.searchField({
          name: "owner-search",
          value: this.#query,
          placeholder: "Search people",
          compact: true,
          onChange: (text) => this.#find(text),
        }),
        this.#results(),
      ),
    );
  }

  #results(): Children {
    if (this.#failure !== undefined) {
      return ui.statusCard({
        key: "people-failure",
        kind: "failed",
        title: this.#failure,
        actions: ui.button({
          name: "owner-people-retry",
          title: "Try Again",
          onActivate: () => this.#find(this.#query),
        }),
      });
    }
    if (!this.#people) return ui.skeleton({ shape: "rows", count: 5 });
    const people = this.#people.filter(({ id }) => id !== this.#current);
    if (people.length === 0) {
      return ui.empty({
        title: "No one matches",
        message: "Try part of a name, an email address or a phone number, or enter yours above.",
        symbol: "person",
      });
    }
    const { formats } = this.#app;
    return people.map((candidate) => {
      const seen = friendlyDate(formats, candidate.lastSeen);
      const count = candidate.documentCount ?? 0;
      return ui.row({
        name: `owner-choice-${candidate.id}`,
        title: candidate.canonicalName,
        subtitle: [
          count === 1 ? "1 document" : `${formats.number(count)} documents`,
          seen && `last seen ${midSentence(seen)}`,
        ]
          .filter(Boolean)
          .join(" · "),
        icon: avatar(candidate.canonicalName),
        disabled: this.#question.saving,
        onActivate: () => this.#app.run(this.#choose(candidate)),
      });
    });
  }

  #type(text: string): void {
    this.#typed = text;
    this.#question.clearFailure();
    this.changed();
  }

  async #choose({ id, canonicalName }: Person): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      title: `Are you ${canonicalName}?`,
      message:
        "Your own messages will count as yours. You can change this later on your page under People.",
      action: "Yes, That’s Me",
      name: "owner-confirm",
    });
    if (agreed) this.#save({ personId: id });
  }

  #save(choice: OwnerChoice | undefined): void {
    if (!choice) return;
    void this.#question.answer(choice).then((saved) => {
      if (!saved || this.disposed) return;
      this.#app.nav.leave(this);
      const { state } = this.#question;
      if (state.kind === "saved") this.#chosen?.(state.personId);
    });
  }

  #find(text: string): void {
    this.#query = text;
    this.#people = undefined;
    this.#failure = undefined;
    this.changed();
    clearTimeout(this.#timer);
    this.#search?.abort();
    this.#timer = setTimeout(() => void this.#load(), text.trim() ? SEARCH_DELAY_MS : 0);
  }

  async #load(): Promise<void> {
    const search = new AbortController();
    this.#search = search;
    const q = this.#query.trim();
    try {
      const { items } = await this.#app.library.api.json(
        "GET",
        `/people${query({ limit: PEOPLE, q: q || undefined })}`,
        z.object({ items: z.array(person) }),
        { signal: search.signal },
      );
      if (search.signal.aborted) return;
      this.#people = items;
    } catch (error) {
      if (search.signal.aborted || isAbort(error)) return;
      this.#failure = plainFailure(error, "People could not be loaded.");
    }
    this.changed();
  }
}
