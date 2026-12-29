// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import {
  KEEPS_EVERYTHING,
  LONG_READ,
  MAY_MISS_CLOUD,
  MAY_MISS_INLINE,
  WHOLE_SOURCE,
} from "../older-content.js";
import { Work } from "./shared.js";
import type { App } from "../../app/app.js";

/** One source that holds pictures from before the library kept small copies. */
export const olderPictures = z.looseObject({
  sourceId: z.string(),
  /** Whether only its pictures are read; otherwise the whole source is. */
  narrow: z.boolean().nullish(),
  /** `offered`, `waiting`, `running`, `done` or `failed`. */
  state: z.string(),
  seen: z.number().default(0),
  added: z.number().default(0),
  /** How many could not be read. */
  failed: z.number().default(0),
  /** Of the failed ones, how many no later reading can fetch either. */
  gone: z.number().default(0),
  /** Why it stopped before the end, from a library that says so. */
  reason: z.string().nullish(),
  /** The source is paused, so nothing goes on until it is resumed. */
  paused: z.boolean().nullish(),
  note: z.string().nullish(),
});
type Pass = z.infer<typeof olderPictures>;

const ACTIVE = new Set(["waiting", "running"]);
export const isReading = (passes: readonly Pass[] | null | undefined): boolean =>
  passes?.some(({ state }) => ACTIVE.has(state)) === true;

/** Names as English lists them, each once: "a, b, and c". */
export const listed = (names: readonly string[]): string =>
  new Intl.ListFormat("en").format(new Set(names));

/** Whose it is, where the library knows more than one place to collect from. */
export function accountOf(app: App, sourceId: string): string | undefined {
  const source = app.library.sources?.find(({ id }) => id === sourceId);
  if (!source || ["local", "default", source.type].includes(source.accountId)) return undefined;
  return source.account?.label?.trim() || source.accountId;
}

/** A source named on its own, where two accounts of one type could be meant. */
export function fullName(app: App, sourceId: string): string {
  const { name } = sourceIdentity(app, sourceId);
  const account = accountOf(app, sourceId);
  return account ? `${name} (${account})` : name;
}

/**
 * Fetching the pictures that were there before a model read pictures, one source at a time. Nothing
 * starts by itself, and nothing here deletes.
 */
export class OlderPictures extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  readonly #reload: () => Promise<void>;
  /** What could not be started or stopped, said in the row of the source. */
  readonly #failed = new Map<string, string>();

  constructor(app: App, reload: () => Promise<void>) {
    super();
    this.#app = app;
    this.#reload = reload;
  }

  /**
   * Nothing for a library that cannot read pictures again on their own. `read`: a model reads
   * pictures, so what arrives is dealt with by itself. `recipients`: the outside services doing so.
   */
  render(
    passes: readonly Pass[] | null | undefined,
    read: boolean,
    recipients: readonly string[],
  ): Children {
    if (!passes) return undefined;
    return ui.group(
      {
        key: "older-pictures",
        name: "older-pictures",
        title: "Older pictures",
        ...(passes.length > 0
          ? {
              description: `${
                read
                  ? "New pictures are included automatically. Pictures from before need to be fetched again from each source."
                  : "Fetching older pictures gives them a small copy. They become searchable or described once you choose a model."
              } ${KEEPS_EVERYTHING}${
                recipients.length > 0
                  ? ` Fetched pictures are sent to ${listed(recipients)}, like new ones.`
                  : ""
              }`,
            }
          : {}),
      },
      passes.map((pass) => this.#row(pass)),
      ui.text({
        name: "older-pictures-phones",
        style: "caption",
        tone: "secondary",
        text: "Phone photos catch up by themselves once “Find photos by what they show” is on, on that phone.",
      }),
    );
  }

  #row(pass: Pass): UiNode {
    const { sourceId, state } = pass;
    const { name, icon } = sourceIdentity(this.#app, sourceId);
    const active = ACTIVE.has(state);
    const gone = active ? 0 : pass.gone;
    const unread = active ? 0 : Math.max(0, pass.failed - gone);
    const finished = state === "done" && unread === 0;
    const startable = !active && !finished;
    // A source read again in full goes on to the end: the library refuses to stop it.
    const wholeSource = pass.narrow === false || (!active && pass.note === "whole-source");
    const lines = [
      accountOf(this.#app, sourceId),
      this.#progress(pass),
      unread > 0 && `${this.#pictures(unread)} could not be fetched.`,
      gone > 0 && `${this.#pictures(gone)} ${gone === 1 ? "is" : "are"} no longer available.`,
      active && wholeSource && "This source is read in one go and can’t be stopped.",
      // What to know before starting, said again when it can be started again.
      startable && wholeSource && WHOLE_SOURCE,
      startable &&
        pass.note === "may-miss-expired" &&
        "Pictures the service no longer keeps cannot be fetched.",
      startable && pass.note === "may-miss-inline" && MAY_MISS_INLINE,
      startable && pass.note === "may-miss-cloud-only" && MAY_MISS_CLOUD,
      this.#failed.get(sourceId),
    ].filter(Boolean);
    const busy = this.#work.is(sourceId);
    return ui.row({
      name: `older-pictures-row-${sourceId}`,
      title: name,
      ...(lines.length > 0 ? { subtitle: lines.join("\n") } : {}),
      icon,
      ...(active && !pass.paused ? { status: { kind: "working" as const } } : {}),
      trailing: active
        ? !wholeSource &&
          ui.button({
            name: `older-pictures-stop-${sourceId}`,
            title: "Stop",
            tooltip: `Stop including older pictures from ${name}`,
            busy,
            onActivate: () => void this.#stop(sourceId),
          })
        : startable &&
          ui.button({
            name: `older-pictures-start-${sourceId}`,
            title: state === "offered" ? "Include Older Pictures" : "Try Again",
            tooltip: `Include older pictures from ${name}`,
            busy,
            onActivate: () => void this.#start(pass),
          }),
    });
  }

  #pictures(count: number): string {
    return `${this.#app.formats.number(count)} ${count === 1 ? "picture" : "pictures"}`;
  }

  #progress({ state, seen, added, paused, reason }: Pass): string | undefined {
    if (paused && ACTIVE.has(state)) {
      return "The source is paused. This continues when you resume it.";
    }
    switch (state) {
      case "waiting":
        return "Waiting to start";
      case "running":
        return `${this.#pictures(seen)} checked, ${this.#app.formats.number(added)} added`;
      case "done":
        return `Done. ${this.#pictures(added)} added.`;
      case "failed":
        return reason
          ? `It stopped before the end: ${reason}\nThe pictures already fetched are kept.`
          : "It stopped before the end. What it brought stays.";
      default:
        return undefined;
    }
  }

  async #start({ sourceId, narrow, note }: Pass): Promise<void> {
    if (narrow === false || note === "whole-source") {
      const agreed = await this.#app.nav.confirm({
        name: "older-pictures-whole-confirm",
        title: `Read all of ${fullName(this.#app, sourceId)} again?`,
        message: `${LONG_READ} Nothing is deleted.`,
        action: "Read Again",
      });
      if (!agreed) return;
    }
    await this.#run(sourceId, "This could not be started. Try again.", () =>
      this.#app.library.api.send("POST", `/admin/sources/${pathPart(sourceId)}/resync`, {
        body: { mode: "in-place", content: "pictures" },
      }),
    );
  }

  #stop(sourceId: string): Promise<void> {
    const path = `/admin/sources/${pathPart(sourceId)}/content-passes/pictures/cancel`;
    return this.#run(sourceId, "This could not be stopped. Try again.", () =>
      this.#app.library.api.send("POST", path),
    );
  }

  async #run(sourceId: string, failure: string, change: () => Promise<unknown>): Promise<void> {
    this.#failed.delete(sourceId);
    let changed = false;
    await this.#work.run(sourceId, failure, async () => {
      try {
        await change();
        changed = true;
      } catch (error) {
        if (isAbort(error)) throw error;
        this.#failed.set(sourceId, failure);
      }
      if (changed) await this.#reload();
    });
  }
}
