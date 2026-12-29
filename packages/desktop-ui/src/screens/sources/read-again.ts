// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import {
  KEEPS_EVERYTHING,
  LONG_READ,
  MAY_MISS,
  MAY_MISS_CLOUD,
  MAY_MISS_INLINE,
  WHOLE_SOURCE,
} from "../older-content.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

/** What to ask the library for. Reading only some of the content never deletes. */
export type Reading =
  { readonly mode: "in-place"; readonly content?: Content } | { readonly mode: "from-scratch" };

const contentWords = {
  pictures: {
    title: "Only pictures",
    detail: (name: string) => `Reads pictures in ${name} again and adds the ones that are missing.`,
  },
  pdfs: {
    title: "Only PDFs",
    detail: (name: string) => `Reads PDFs in ${name} again and adds the text that is missing.`,
  },
} as const;
export type Content = keyof typeof contentWords;

interface Offer {
  readonly content: Content;
  /** Only this content is read; otherwise the whole source is. */
  readonly narrow: boolean;
  /** What such a reading can leave out, in words for the owner. */
  readonly mayMiss?: string;
}

const missedWords: Readonly<Record<string, string>> = {
  "may-miss-expired": MAY_MISS,
  "may-miss-inline": MAY_MISS_INLINE,
  "may-miss-cloud-only": MAY_MISS_CLOUD,
};

/** What a source can read again on its own, as far as this version knows the words for it. */
export const contentsOf = (source: SourceRow): Offer[] =>
  source.resyncModes?.includes("in-place")
    ? (source.resyncContents ?? []).flatMap(({ content, narrow, note }) =>
        Object.hasOwn(contentWords, content)
          ? {
              content: content as Content,
              narrow: narrow !== false,
              ...(note && Object.hasOwn(missedWords, note) ? { mayMiss: missedWords[note] } : {}),
            }
          : [],
      )
    : [];

interface Question {
  readonly name: string;
  /** " on the study computer", for one device of several. */
  readonly where: string;
  readonly startsOver: boolean;
  readonly contents: readonly Offer[];
}

/** Asks how much of a source to read again. Resolves to nothing when the owner decides against it. */
export const askWhatToRead = (app: App, question: Question): Promise<Reading | undefined> =>
  new Promise((resolve) => app.nav.present(new ReadAgainDialog(app, question, resolve)));

class ReadAgainDialog extends Screen {
  readonly #app: App;
  readonly #question: Question;
  readonly #answer: (reading: Reading | undefined) => void;
  #choice = "in-place";

  constructor(app: App, question: Question, answer: (reading: Reading | undefined) => void) {
    super();
    this.#app = app;
    this.#question = question;
    this.#answer = answer;
    // However the dialog goes away without an answer, nothing was agreed to.
    this.own(() => answer(undefined));
  }

  get #reading(): Reading {
    const offer = this.#question.contents.find(({ content }) => content === this.#choice);
    if (offer) return { mode: "in-place", content: offer.content };
    return { mode: this.#choice === "from-scratch" ? "from-scratch" : "in-place" };
  }

  render(): UiNode {
    const { name, where, startsOver, contents } = this.#question;
    const deletes = this.#choice === "from-scratch";
    const cancel = (): void => this.#app.nav.leave(this);
    return ui.dialog(
      {
        name: "source-read-again",
        title: `Read ${name} again${where}?`,
        size: "small",
        onClose: cancel,
        actions: [
          ui.button({ name: "source-read-again-cancel", title: "Cancel", onActivate: cancel }),
          ui.button({
            name: "source-read-again-start",
            title: deletes ? "Delete and Start Over" : "Read Again",
            style: deletes ? "destructive" : "suggested",
            isDefault: !deletes,
            onActivate: () => {
              this.#answer(this.#reading);
              this.#app.nav.leave(this);
            },
          }),
        ],
      },
      ui.radioGroup({
        name: "source-read-again-choice",
        label: "What to read",
        value: this.#choice,
        options: [
          {
            value: "in-place",
            title: "Update what’s here",
            detail: `Reads ${name} again and updates what Omnesis already has. Nothing is deleted, and search keeps working.`,
          },
          ...contents.map(({ content, narrow, mayMiss }) => ({
            value: content,
            title: contentWords[content].title,
            detail: [
              contentWords[content].detail(name),
              KEEPS_EVERYTHING,
              ...(narrow ? [] : [WHOLE_SOURCE, LONG_READ]),
              ...(narrow && mayMiss ? [mayMiss] : []),
            ].join(" "),
          })),
          ...(startsOver
            ? [
                {
                  value: "from-scratch",
                  title: "Delete and start over",
                  detail: `Deletes what Omnesis collected from ${name}${where}, then imports it again.`,
                },
              ]
            : []),
        ],
        onChange: (value) => {
          this.#choice = value;
          this.changed();
        },
      }),
    );
  }
}
