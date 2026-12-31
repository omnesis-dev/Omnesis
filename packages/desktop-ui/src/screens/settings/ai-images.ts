// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { query } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  accountOf,
  fullName,
  isReading,
  olderPictures,
  OlderPictures,
} from "./ai-older-pictures.js";
import { pendingText, waitingWork, type PendingWork } from "./ai-pending.js";
import { modelReason } from "./ai-reason.js";
import { paced, Work } from "./shared.js";
import type { App } from "../../app/app.js";

export const IMAGE_ROLE = "image-embedder";

const SETUP_GUIDE = "https://omnesis.dev/docs/experimental#image-search";

const INDEXING_MS = 3000;
const IDLE_MS = 30_000;

const imageSearch = z.looseObject({
  /** `off`, `indexing`, `ready` or `unavailable`. */
  state: z.string(),
  images: z.number().default(0),
  embedded: z.number().default(0),
  failed: z.number().default(0),
  bytes: z.number().default(0),
  reason: z.string().nullish(),
  reasonCode: z.string().nullish(),
  model: z.string().nullish(),
  /** Who receives the small copies, when the model runs outside the library's computer. */
  recipient: z.string().nullish(),
  servingPrevious: z.boolean().nullish(),
  sources: z
    .array(z.looseObject({ sourceId: z.string(), images: z.number(), bytes: z.number() }))
    .default([]),
  /** Absent from a library that cannot read only the pictures of a source again. */
  olderPictures: z.array(olderPictures).nullish(),
});
export type ImageSearchState = z.infer<typeof imageSearch>;
/** Said wherever a service is about to read every picture. */
export const CHARGES = "A paid service charges for every picture.";
type Copies = ImageSearchState["sources"][number];

/** A model that is given the pictures: `off` while none is chosen, and who receives them elsewhere. */
export type PictureModel = Pick<ImageSearchState, "state" | "recipient">;

/** How many pictures can be found by what they show, in one line. */
export function imageProgress(app: App, state: ImageSearchState | undefined): string | undefined {
  if (state?.state === "indexing" && state.servingPrevious) {
    return `Preparing for the new model: ${app.formats.number(state.embedded)} of ${imageCount(app, state.images)}`;
  }
  if (state?.state === "indexing") {
    return `${app.formats.number(state.embedded)} of ${imageCount(app, state.images)} searchable`;
  }
  if (state?.state === "ready" && state.images === 0) return "No small copies yet";
  return state?.state === "ready" ? `${imageCount(app, state.embedded)} searchable` : undefined;
}

const imageCount = (app: App, count: number): string =>
  count === 1 ? "1 picture" : `${app.formats.number(count)} pictures`;

/** Finding pictures by what they show: how far it is, and the small copies it reads. */
export class ImageSearch extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  readonly #older: OlderPictures;
  readonly #arrived: () => void;
  #state: ImageSearchState | undefined;
  #reads = 0;

  /** `arrived`: pictures were added or taken away since the last read. */
  constructor(app: App, arrived: () => void) {
    super();
    this.#app = app;
    this.#arrived = arrived;
    this.#older = this.adopt(new OlderPictures(app, () => this.load()));
    this.own(app.library.followImageUnderstanding(() => void this.load()));
    this.every(
      1000,
      paced(
        () =>
          this.#state?.state === "indexing" || isReading(this.#state?.olderPictures)
            ? INDEXING_MS
            : IDLE_MS,
        () => this.load(),
      ),
    );
  }

  get state(): ImageSearchState | undefined {
    return this.#state;
  }

  async load(): Promise<void> {
    const read = ++this.#reads;
    if (!this.#app.library.imageUnderstanding) {
      this.#state = undefined;
      return;
    }
    try {
      const state = await this.#app.library.api.json("GET", "/admin/image-search", imageSearch);
      if (this.disposed || read !== this.#reads) return;
      const arrived = this.#state !== undefined && this.#state.images !== state.images;
      this.#state = state;
      this.changed();
      if (arrived) this.#arrived();
    } catch {
      // What was read before stays, and the next read follows on its own.
    }
  }

  /** The pictures from before a model read pictures. Both models read what is fetched. */
  older(descriptions: PictureModel | undefined): Children {
    const chosen = [this.#state, descriptions].filter((model) => model && model.state !== "off");
    return this.#older.render(
      this.#state?.olderPictures,
      chosen.length > 0,
      chosen.flatMap((model) => model?.recipient || []),
    );
  }

  /**
   * `keepsDescriptions`: the library writes descriptions, which outlive the copies they came from.
   * `descriptions`: how the model that writes them is doing.
   * `pending`: what waits for the model, from a library that says so for every model.
   */
  render(
    keepsDescriptions: boolean,
    descriptions: PictureModel | undefined,
    pending: PendingWork | undefined,
  ): Children {
    const state = this.#state;
    if (!state) return undefined;
    return [
      this.#work.card("image-search-problem"),
      state.state === "off" ? this.#off() : this.#progress(state, pending),
      this.#copies(state, keepsDescriptions),
      this.older(descriptions),
      !state.olderPictures &&
        ui.text({
          name: "image-search-phones",
          style: "caption",
          tone: "secondary",
          text: "Phone photos are included only after you turn on “Find photos by what they show” in the Photos source on your phone.",
        }),
    ];
  }

  #off(): UiNode {
    return ui.statusCard(
      {
        name: "image-search-state",
        kind: "off",
        title: "Your pictures are found by their text only",
        message:
          "Choose a model to also find photos and picture attachments by what they show. It needs a server running a model that understands both pictures and words, such as Qwen3-VL-Embedding. Text search works the same with or without it.",
        actions: ui.button({
          name: "image-search-guide",
          title: "Show Me How",
          onActivate: () => this.#app.run(this.#app.call("openUrl", { url: SETUP_GUIDE })),
        }),
      },
      [
        "1. Start a server with vLLM, or get a key from Jina or Voyage.",
        "2. Add its address or key below.",
        "3. Choose the model.",
      ].map((text) => ui.text({ text })),
    );
  }

  #progress(state: ImageSearchState, pending: PendingWork | undefined): UiNode {
    const again = ui.button({
      name: "image-search-reembed",
      title: "Read All Pictures Again",
      busy: this.#work.is("again"),
      disabled: this.#work.busy && !this.#work.is("again"),
      onActivate: () => void this.#readAgain(),
    });
    if (state.state === "unavailable") {
      return ui.statusCard(
        {
          name: "image-search-state",
          kind: "attention",
          title: "Pictures can’t be found by what they show right now",
          message: modelReason(state) ?? "The chosen model isn’t responding.",
        },
        pendingText(this.#app, pending),
      );
    }
    const indexing = state.state === "indexing";
    const waiting = waitingWork(this.#app, pending);
    const notes = [
      waiting?.note,
      indexing && state.servingPrevious
        ? "Search keeps using the previous model until then."
        : undefined,
      state.failed > 0
        ? `The model could not read ${imageCount(this.#app, state.failed)}. ${state.failed === 1 ? "It" : "They"} can still be found by ${state.failed === 1 ? "its" : "their"} text.`
        : undefined,
      state.images === 0
        ? state.olderPictures
          ? "New pictures get one as they sync."
          : "New pictures get a small copy as they sync. Resync a source to include older ones."
        : undefined,
      state.recipient
        ? `Your library sends the small copies to ${state.recipient}, which runs ${state.model}.`
        : undefined,
    ].filter((note) => note !== undefined);
    return ui.statusCard(
      {
        name: "image-search-state",
        kind: waiting?.kind ?? (indexing ? "working" : "ready"),
        title: waiting?.title ?? imageProgress(this.#app, state)!,
        ...(notes.length > 0 ? { message: notes.join(" ") } : {}),
        ...(state.images > 0 ? { actions: again } : {}),
      },
      waiting
        ? waiting.progress
        : indexing &&
            state.images > 0 &&
            ui.progress({ value: Math.min(1, state.embedded / state.images) }),
    );
  }

  #copies(state: ImageSearchState, keepsDescriptions: boolean): UiNode | undefined {
    if (state.sources.length === 0) return undefined;
    const { formats } = this.#app;
    return ui.group(
      {
        name: "image-search-copies",
        title: "Small copies",
        description: `Omnesis keeps one small copy of each picture, ${formats.bytes(state.bytes)} in all. Originals stay where they are.`,
      },
      state.sources.map((copies) => {
        const { name, icon } = sourceIdentity(this.#app, copies.sourceId);
        const key = `copies-${copies.sourceId}`;
        return ui.row({
          key,
          title: name,
          subtitle: [
            accountOf(this.#app, copies.sourceId),
            `${imageCount(this.#app, copies.images)}, ${formats.bytes(copies.bytes)}`,
          ]
            .filter(Boolean)
            .join(" · "),
          icon,
          trailing: ui.button({
            name: `image-copies-delete-${copies.sourceId}`,
            title: "Delete Copies…",
            busy: this.#work.is(key),
            disabled: this.#work.busy && !this.#work.is(key),
            onActivate: () => void this.#delete(copies, key, keepsDescriptions),
          }),
        });
      }),
    );
  }

  /** Whether a phone or browser sends these, and so decides about new copies. */
  #sentByDevice(sourceId: string): boolean {
    return this.#app.library.sources?.find(({ id }) => id === sourceId)?.pushBased === true;
  }

  async #readAgain(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "image-search-reembed-confirm",
      title: "Read all pictures again?",
      message: `The model reads every small copy from the beginning. Until it finishes, searches may miss pictures by what they show. Text search is unaffected.${
        this.#state?.recipient ? ` ${CHARGES}` : ""
      }`,
      action: "Read Again",
    });
    if (!agreed) return;
    await this.#work.run("again", "Omnesis couldn’t start this. Try again.", async () => {
      await this.#app.library.api.send("POST", "/admin/image-search/reembed", { body: {} });
      await this.load();
    });
  }

  async #delete({ sourceId }: Copies, key: string, keepsDescriptions: boolean): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "image-copies-delete-confirm",
      title: `Delete the small copies of ${fullName(this.#app, sourceId)}?`,
      message: `These pictures will no longer show in results or be found by what they show. Their text stays searchable. ${
        this.#sentByDevice(sourceId)
          ? "New copies are controlled on the device that sends them: for phone photos, turn off “Find photos by what they show” on the phone."
          : "New pictures still get copies while “Keep small image copies” is on. Getting deleted copies back needs a resync, which may not recover all of them."
      }${keepsDescriptions ? " Image descriptions already written stay." : ""}`,
      action: "Delete Copies",
      destructive: true,
    });
    if (!agreed) return;
    await this.#work.run(key, "The copies weren’t deleted. Try again.", async () => {
      await this.#app.library.api.send("DELETE", `/documents/previews${query({ sourceId })}`);
      await this.load();
    });
  }
}
