// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { KEEPS_EVERYTHING, WHOLE_SOURCE } from "../older-content.js";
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
  note: z.string().nullish(),
});
type Pass = z.infer<typeof olderPictures>;

const ACTIVE = new Set(["waiting", "running"]);
export const isReading = (passes: readonly Pass[] | null | undefined): boolean =>
  passes?.some(({ state }) => ACTIVE.has(state)) === true;

/** Whose it is, where the library knows more than one place to collect from. */
export function accountOf(app: App, sourceId: string): string | undefined {
  const source = app.library.sources?.find(({ id }) => id === sourceId);
  if (!source || ["local", "default", source.type].includes(source.accountId)) return undefined;
  return source.account?.label?.trim() || source.accountId;
}

/**
 * Fetching the pictures that were there before a model read pictures, one source at a time. Nothing
 * starts by itself, and nothing here deletes.
 */
export class OlderPictures extends Model {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  readonly #reload: () => Promise<void>;

  constructor(app: App, reload: () => Promise<void>) {
    super();
    this.#app = app;
    this.#reload = reload;
  }

  /** Nothing for a library that cannot read pictures again on their own. */
  render(passes: readonly Pass[] | null | undefined): Children {
    if (!passes) return undefined;
    return ui.group(
      {
        key: "older-pictures",
        name: "older-pictures",
        title: "Older pictures",
        ...(passes.length > 0
          ? {
              description: `New pictures are covered. Pictures from before need to be fetched again from each source. ${KEEPS_EVERYTHING}`,
            }
          : {}),
      },
      this.#work.card("older-pictures-problem"),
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
    // A source read again in full goes on to the end: the library refuses to stop it.
    const wholeSource = pass.narrow === false || (!active && pass.note === "whole-source");
    const lines = [
      accountOf(this.#app, sourceId),
      this.#progress(pass),
      // What to know before starting, said again when it can be started again. That the whole
      // source is read is said while it is, since it cannot be stopped.
      state !== "done" && wholeSource && WHOLE_SOURCE,
      !active &&
        state !== "done" &&
        pass.note === "may-miss-expired" &&
        "Pictures the service no longer keeps cannot be fetched.",
      !active &&
        state !== "done" &&
        pass.note === "may-miss-inline" &&
        "Pictures placed inside the text of a message can be missed.",
    ].filter(Boolean);
    const busy = this.#work.is(sourceId);
    return ui.row({
      name: `older-pictures-${sourceId}`,
      title: name,
      ...(lines.length > 0 ? { subtitle: lines.join("\n") } : {}),
      icon,
      trailing: active
        ? !wholeSource &&
          ui.button({
            name: `older-pictures-stop-${sourceId}`,
            title: "Stop",
            tooltip: `Stop including older pictures from ${name}`,
            busy,
            onActivate: () => void this.#stop(sourceId),
          })
        : state !== "done" &&
          ui.button({
            name: `older-pictures-start-${sourceId}`,
            title: state === "failed" ? "Try Again" : "Include Older Pictures",
            tooltip: `Include older pictures from ${name}`,
            busy,
            onActivate: () => void this.#start(sourceId),
          }),
    });
  }

  #progress({ state, seen, added }: Pass): string | undefined {
    const { formats } = this.#app;
    const pictures = (count: number): string =>
      `${formats.number(count)} ${count === 1 ? "picture" : "pictures"}`;
    switch (state) {
      case "waiting":
        return "Waiting to start";
      case "running":
        return `${pictures(seen)} checked, ${formats.number(added)} added`;
      case "done":
        return `Done. ${pictures(added)} added.`;
      case "failed":
        return "It stopped before the end. What it brought stays.";
      default:
        return undefined;
    }
  }

  #start(sourceId: string): Promise<boolean> {
    return this.#work.run(sourceId, "This could not be started. Try again.", async () => {
      await this.#app.library.api.send("POST", `/admin/sources/${pathPart(sourceId)}/resync`, {
        body: { mode: "in-place", content: "pictures" },
      });
      await this.#reload();
    });
  }

  #stop(sourceId: string): Promise<boolean> {
    return this.#work.run(sourceId, "This could not be stopped. Try again.", async () => {
      const path = `/admin/sources/${pathPart(sourceId)}/content-passes/pictures/cancel`;
      await this.#app.library.api.send("POST", path);
      await this.#reload();
    });
  }
}
