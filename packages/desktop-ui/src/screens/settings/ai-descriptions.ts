// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { query } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { describingProgress, pictureDescriptionStatus } from "../../library/picture-work.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { CHARGES } from "./ai-images.js";
import { listed } from "./ai-older-pictures.js";
import { pendingText, waitingWork, type PendingWork } from "./ai-pending.js";
import { knownReason, modelReason } from "./ai-reason.js";
import { paced, Work } from "./shared.js";
import type { App } from "../../app/app.js";

export const CAPTION_ROLE = "image-captioner";

const WORKING_MS = 3000;
const IDLE_MS = 30_000;
const EARLIER_SERVE = "Each picture keeps its earlier description until the new one is written.";
const WRITTEN_BY_AI =
  "Descriptions are written by AI and can be wrong. They are always marked as such.";

const imageCaptions = pictureDescriptionStatus.extend({
  /** Pictures being described again, whose earlier descriptions still serve. */
  again: z.number().default(0),
  reason: z.string().nullish(),
  reasonCode: z.string().nullish(),
  model: z.string().nullish(),
  /** Who receives the small copies, when the model runs outside the library's computer. */
  recipient: z.string().nullish(),
  describeExisting: z.boolean().nullish(),
  /** The sources the pictures come from, the largest first. An older library does not say. */
  sources: z.array(z.string()).nullish(),
  /** The library can describe again only the pictures the model could not. */
  retriesFailed: z.boolean().nullish(),
});
type State = z.infer<typeof imageCaptions>;

const pictures = (app: App, count: number): string =>
  `${app.formats.number(count)} ${count === 1 ? "picture" : "pictures"}`;

/** How many of the kept copies have a description, in one line. */
export function descriptionProgress(app: App, state: State | undefined): string | undefined {
  if (state?.state === "describing") {
    const { done, total } = describingProgress(state);
    if (state.again > 0) {
      return `Describing again: ${app.formats.number(done)} of ${app.formats.number(total)} done`;
    }
    return `${app.formats.number(state.described)} of ${pictures(app, total)} described`;
  }
  if (state?.state !== "ready") return undefined;
  return state.images === 0 ? "No small copies yet" : `${pictures(app, state.described)} described`;
}

/** The descriptions a model writes of pictures: how far it is, and doing them again. */
export class ImageDescriptions extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #state: State | undefined;
  #reads = 0;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.library.followImageUnderstanding(() => void this.load()));
    this.every(
      1000,
      paced(
        () => (this.#state?.state === "describing" ? WORKING_MS : IDLE_MS),
        () => this.load(),
      ),
    );
  }

  /** Nothing while the library has not said, or cannot describe pictures. */
  get state(): State | undefined {
    return this.#state;
  }

  async load(): Promise<void> {
    const read = ++this.#reads;
    if (!this.#app.library.imageUnderstanding) {
      this.#state = undefined;
      return;
    }
    try {
      const state = await this.#app.library.api.json("GET", "/admin/image-captions", imageCaptions);
      if (this.disposed || read !== this.#reads) return;
      this.#state = state;
      this.changed();
    } catch {
      // What was read before stays, and the next read follows on its own.
    }
  }

  /** `pending`: what waits for the model, from a library that says so for every model. */
  render(pending: PendingWork | undefined): Children {
    const state = this.#state;
    if (!state) return undefined;
    return [
      this.#work.card("image-descriptions-problem"),
      state.state === "off" ? this.#off(state) : this.#progress(state, pending),
    ];
  }

  #off({ images }: State): UiNode {
    return ui.statusCard(
      {
        name: "image-descriptions-state",
        kind: "off",
        title: "Image descriptions are off",
        message:
          "Turning this on writes a short description of each photo and picture attachment, so searching by words and the assistant can use what it shows. The model reads the small copy your library keeps of each picture. Originals stay where they are.",
      },
      ui.text({
        key: "needs",
        text: "It needs a chat model that can read pictures. Omnesis checks this with a test picture before using a model.",
      }),
      ui.text({ key: "ai", text: WRITTEN_BY_AI }),
      images > 0 &&
        ui.text({
          key: "existing",
          name: "image-descriptions-existing",
          text: `Your library already keeps ${pictures(this.#app, images)}. You choose whether they are described too when you choose a model.`,
        }),
    );
  }

  #progress(state: State, pending: PendingWork | undefined): UiNode {
    if (state.state === "unavailable") {
      const needed = knownReason(state);
      return ui.statusCard(
        {
          name: "image-descriptions-state",
          kind: "attention",
          title: "Pictures can’t be described right now",
          message: [
            needed ?? "Your library will try again by itself.",
            state.described > 0 && `${pictures(this.#app, state.described)} described.`,
            state.again > 0 && EARLIER_SERVE,
          ]
            .filter(Boolean)
            .join(" "),
        },
        pendingText(this.#app, pending),
        needed === undefined &&
          ui.text({
            key: "reason",
            name: "image-descriptions-reason",
            style: "caption",
            tone: "secondary",
            text: modelReason(state) ?? "The chosen model isn’t responding.",
          }),
      );
    }
    const describing = state.state === "describing";
    const waiting = waitingWork(this.#app, pending);
    const { done, total } = describingProgress(state);
    const newOnly = state.describeExisting === false;
    const notes = [
      waiting?.note,
      state.again > 0 && EARLIER_SERVE,
      state.images === 0 && "New pictures get one as they sync.",
      newOnly && "Only pictures that arrived after you chose a model are described.",
      state.nothing > 0 &&
        `The model had nothing to say about ${pictures(this.#app, state.nothing)}.`,
      state.failed > 0 && `The model could not describe ${pictures(this.#app, state.failed)}.`,
      state.recipient &&
        state.model &&
        `Your library sends the small copies to ${state.recipient}, which runs ${state.model}.`,
      WRITTEN_BY_AI,
    ].filter(Boolean);
    return ui.statusCard(
      {
        name: "image-descriptions-state",
        kind: waiting?.kind ?? (describing ? "working" : "ready"),
        title: waiting?.title ?? descriptionProgress(this.#app, state)!,
        message: notes.join(" "),
        actions: [
          newOnly &&
            ui.button({
              name: "image-descriptions-include-existing",
              title: "Describe Existing Pictures Too",
              busy: this.#work.is("existing"),
              disabled: this.#work.busy && !this.#work.is("existing"),
              onActivate: () => void this.#describeExisting(),
            }),
          !describing &&
            state.failed > 0 &&
            state.retriesFailed === true &&
            ui.button({
              name: "image-descriptions-retry-failed",
              title: "Try These Again",
              tooltip: "Try the pictures the model could not describe again",
              busy: this.#work.is("failed"),
              disabled: this.#work.busy && !this.#work.is("failed"),
              onActivate: () => void this.#retryFailed(),
            }),
          !describing &&
            state.images > 0 &&
            ui.button({
              name: "image-descriptions-again",
              title: "Describe All Again",
              busy: this.#work.is("again"),
              disabled: this.#work.busy && !this.#work.is("again"),
              onActivate: () => void this.#again(),
            }),
        ],
      },
      waiting
        ? waiting.progress
        : describing && total > 0 && ui.progress({ value: Math.min(1, done / total) }),
    );
  }

  async #describeExisting(): Promise<void> {
    await this.#work.run("existing", "This could not be changed. Try again.", async () => {
      await this.#app.library.api.send("PATCH", "/admin/config", {
        body: { inference: { imageCaptions: { describeExisting: true } } },
      });
      await this.load();
    });
  }

  async #retryFailed(): Promise<void> {
    await this.#work.run("failed", "Omnesis couldn’t start this. Try again.", async () => {
      const path = `/admin/image-captions/redescribe${query({ only: "failed" })}`;
      await this.#app.library.api.send("POST", path);
      await this.load();
    });
  }

  async #again(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "image-descriptions-again-confirm",
      title: "Describe all pictures again?",
      message:
        "The model reads every kept picture and writes a new description of each. This can take a while, and a paid service charges for every picture.",
      action: "Describe Again",
    });
    if (!agreed) return;
    await this.#work.run("again", "Omnesis couldn’t start this. Try again.", async () => {
      await this.#app.library.api.send("POST", "/admin/image-captions/redescribe", { body: {} });
      await this.load();
    });
  }
}

export interface DescriptionsAnswer {
  /** Whether pictures the library already has are described too. Absent when it has none. */
  readonly describeExisting?: boolean;
}

interface DescriptionsQuestion {
  readonly model: string;
  /** Who receives the small copies; absent for a model on the library's own computer. */
  readonly recipient: string | undefined;
  readonly state: State | undefined;
}

/**
 * Asks before a model is given the pictures: who receives them, and whether those already here are
 * described too. Resolves to nothing when the owner decides against it.
 */
export const askToDescribe = (
  app: App,
  question: DescriptionsQuestion,
): Promise<DescriptionsAnswer | undefined> =>
  new Promise((resolve) => app.nav.present(new DescribeDialog(app, question, resolve)));

class DescribeDialog extends Screen {
  readonly #app: App;
  readonly #question: DescriptionsQuestion;
  readonly #answer: (answer: DescriptionsAnswer | undefined) => void;
  #existing: boolean;

  constructor(
    app: App,
    question: DescriptionsQuestion,
    answer: (answer: DescriptionsAnswer | undefined) => void,
  ) {
    super();
    this.#app = app;
    this.#question = question;
    this.#answer = answer;
    this.#existing = question.state?.describeExisting ?? true;
    // However the dialog goes away without an answer, nothing was agreed to.
    this.own(() => answer(undefined));
  }

  #agree(): void {
    const images = this.#question.state?.images ?? 0;
    this.#answer(images > 0 ? { describeExisting: this.#existing } : {});
    this.#app.nav.leave(this);
  }

  render(): UiNode {
    const { model, recipient, state } = this.#question;
    const images = state?.images ?? 0;
    const sources = (state?.sources ?? []).map((id) => sourceIdentity(this.#app, id).name);
    const cancel = (): void => this.#app.nav.leave(this);
    return ui.dialog(
      {
        name: "image-descriptions-confirm",
        title: recipient
          ? `Send small copies of your pictures to ${recipient}?`
          : `Use ${model} for image descriptions?`,
        size: "small",
        onClose: cancel,
        actions: [
          ui.button({ name: "image-descriptions-cancel", title: "Cancel", onActivate: cancel }),
          ui.button({
            name: "image-descriptions-use",
            title: recipient ? "Send Copies and Use" : "Use This Model",
            style: "suggested",
            isDefault: true,
            onActivate: () => this.#agree(),
          }),
        ],
      },
      recipient &&
        ui.text({
          key: "recipient",
          text: `${recipient} will receive the small copies of your pictures, including phone photos and pictures from messages, email and files. Originals are not sent. Other models you chose outside your library’s computer may also receive information.`,
        }),
      ui.text({
        key: "written",
        text: `A description of each picture is written and kept in your library. ${WRITTEN_BY_AI}`,
      }),
      images > 0 &&
        ui.group(
          { key: "existing" },
          ui.checkRow({
            name: "image-descriptions-describe-existing",
            title: `Describe the ${this.#app.formats.number(images)} existing ${images === 1 ? "picture" : "pictures"} too`,
            subtitle: [
              sources.length > 0 && `They come from ${listed(sources)}.`,
              "Without this, only new pictures are described.",
            ]
              .filter(Boolean)
              .join("\n"),
            value: this.#existing,
            onChange: (value) => {
              this.#existing = value;
              this.changed();
            },
          }),
        ),
      recipient && ui.text({ key: "charges", text: CHARGES }),
    );
  }
}
