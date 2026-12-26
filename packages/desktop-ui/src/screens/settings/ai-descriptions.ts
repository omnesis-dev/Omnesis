// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isAbort, LibraryRefusal } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { paced, Work } from "./shared.js";
import type { App } from "../../app/app.js";

export const CAPTION_ROLE = "image-captioner";

const WORKING_MS = 3000;
const IDLE_MS = 30_000;
const WRITTEN_BY_AI =
  "Descriptions are written by AI and can be wrong. They are always marked as such.";

const imageCaptions = z.looseObject({
  /** `off`, `describing`, `ready` or `unavailable`. */
  state: z.string(),
  images: z.number().default(0),
  described: z.number().default(0),
  /** Pictures the model had nothing to say about. */
  nothing: z.number().default(0),
  failed: z.number().default(0),
  waiting: z.number().default(0),
  /** Pictures being described again, whose earlier descriptions still serve. */
  again: z.number().default(0),
  reason: z.string().nullish(),
  model: z.string().nullish(),
  /** Who receives the small copies, when the model runs outside the library's computer. */
  recipient: z.string().nullish(),
  describeExisting: z.boolean().nullish(),
});
type State = z.infer<typeof imageCaptions>;

const pictures = (app: App, count: number, one: string): string =>
  `${app.formats.number(count)} ${count === 1 ? one : `${one}s`}`;

/**
 * How far describing is. Every picture the model answered or failed on is done, so this ends also
 * when some got no description. While only new pictures are described, the others are left out.
 */
function progressOf({ described, nothing, failed, waiting, images }: State) {
  const done = described + nothing + failed;
  return { done, total: waiting > 0 ? done + waiting : images };
}

/** How many of the kept copies have a description, in one line. */
export function descriptionProgress(app: App, state: State | undefined): string | undefined {
  if (state?.state === "describing") {
    const { done, total } = progressOf(state);
    if (state.again > 0) {
      return `Describing again: ${app.formats.number(done)} of ${app.formats.number(total)} done`;
    }
    return `${app.formats.number(state.described)} of ${pictures(app, total, "image")} described`;
  }
  if (state?.state !== "ready") return undefined;
  return state.images === 0
    ? "No small copies yet"
    : `${pictures(app, state.described, "image")} described`;
}

/** The descriptions a model writes of pictures: how far it is, and doing them again. */
export class ImageDescriptions extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #state: State | undefined;
  /** The library is of a version without image descriptions. */
  #missing = false;
  #reads = 0;

  constructor(app: App) {
    super();
    this.#app = app;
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
    if (this.#missing) return;
    const read = ++this.#reads;
    try {
      const state = await this.#app.library.api.json("GET", "/admin/image-captions", imageCaptions);
      if (this.disposed || read !== this.#reads) return;
      this.#state = state;
      this.changed();
    } catch (error) {
      if (isAbort(error)) return;
      // What was read before stays, and the next read follows on its own.
      this.#missing = error instanceof LibraryRefusal && error.status === 404;
    }
  }

  render(): Children {
    const state = this.#state;
    if (!state) return undefined;
    return [
      this.#work.card("image-descriptions-problem"),
      state.state === "off" ? this.#off(state) : this.#progress(state),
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
          text: `${keptPictures(this.#app, images)} You choose whether they are described too when you choose a model.`,
        }),
    );
  }

  #progress(state: State): UiNode {
    if (state.state === "unavailable") {
      return ui.statusCard({
        name: "image-descriptions-state",
        kind: "attention",
        title: "Pictures can’t be described right now",
        message: state.reason ?? "The chosen model isn’t responding.",
      });
    }
    const describing = state.state === "describing";
    const { done, total } = progressOf(state);
    const newOnly = state.describeExisting === false;
    const notes = [
      state.again > 0 && "Each picture keeps its earlier description until the new one is written.",
      state.images === 0 && "New pictures get one as they sync.",
      newOnly && "Only pictures that arrived after you chose a model are described.",
      state.nothing > 0 &&
        `The model had nothing to say about ${pictures(this.#app, state.nothing, "image")}.`,
      state.failed > 0 &&
        `The model could not describe ${pictures(this.#app, state.failed, "image")}.`,
      state.recipient &&
        state.model &&
        `Your library sends the small copies to ${state.recipient}, which runs ${state.model}.`,
      WRITTEN_BY_AI,
    ].filter(Boolean);
    return ui.statusCard(
      {
        name: "image-descriptions-state",
        kind: describing ? "working" : "ready",
        title: descriptionProgress(this.#app, state)!,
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
      describing && total > 0 && ui.progress({ value: Math.min(1, done / total) }),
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

const keptPictures = (app: App, images: number): string =>
  `Your library already keeps ${pictures(app, images, "picture")}.`;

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
          { key: "existing", description: keptPictures(this.#app, images) },
          ui.checkRow({
            name: "image-descriptions-describe-existing",
            title: "Describe existing pictures too",
            subtitle: "Without this, only new pictures are described.",
            value: this.#existing,
            onChange: (value) => {
              this.#existing = value;
              this.changed();
            },
          }),
        ),
    );
  }
}
