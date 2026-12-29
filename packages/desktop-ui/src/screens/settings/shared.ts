// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { failureText } from "../../app/failures.js";
import { writeProblem } from "../../app/files.js";
import { LifecycleError } from "../../app/lifecycle.js";
import { LibraryRefusal } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { HostCallError } from "../../runtime/runtime.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

/** One tab of Settings: its state, and what it draws on the page. */
export abstract class Panel extends Model {
  abstract render(): Children;

  /** The tab was opened, or its page came back to the front. */
  shown(): void {}
}

export const keepsLibraryHere = (app: App): boolean => app.session.state?.mode === "home";

/** The computer that keeps the library, as the middle of a sentence names it. */
export function libraryComputer(app: App): string {
  if (keepsLibraryHere(app)) return app.words.thisComputer;
  return app.session.state?.homeName ?? "your library’s computer";
}

/** Why something failed, in words for the owner. */
function explain(error: unknown): string {
  if (error instanceof LibraryRefusal) {
    return failureText(error, "Your library didn’t accept this change.");
  }
  if (error instanceof LifecycleError || error instanceof HostCallError) {
    return failureText(error, "Omnesis couldn’t finish this step.");
  }
  const unwritten = writeProblem(error);
  if (unwritten) return unwritten;
  return failureText(error, "Omnesis couldn’t reach your library.");
}

interface Problem {
  readonly title: string;
  readonly details: string | undefined;
}

interface WorkOptions {
  /** What was sent is secret, so an answer that may repeat it is not shown. */
  readonly secret?: boolean;
}

/**
 * The changes a page makes: which are under way, so only their own control waits, and what the
 * last failure means.
 */
export class Work extends Model {
  readonly #running = new Set<string>();
  #problem: Problem | undefined;
  #expanded = false;

  is(key: string): boolean {
    return this.#running.has(key);
  }

  get busy(): boolean {
    return this.#running.size > 0;
  }

  /** Runs a change once at a time. Resolves to whether it succeeded. */
  async run(
    key: string,
    failure: string | ((error: unknown) => string),
    work: () => Promise<unknown>,
    options: WorkOptions = {},
  ): Promise<boolean> {
    if (this.#running.has(key)) return false;
    this.#running.add(key);
    this.#problem = undefined;
    this.changed();
    try {
      await work();
      return !this.disposed;
    } catch (error) {
      const stopped = error instanceof Error && error.name === "AbortError";
      if (!stopped && !this.disposed) {
        this.fail(typeof failure === "string" ? failure : failure(error), error, options);
      }
      return false;
    } finally {
      this.#running.delete(key);
      this.changed();
    }
  }

  fail(title: string, error?: unknown, options: WorkOptions = {}): void {
    const reason = error === undefined || options.secret ? undefined : explain(error);
    const details = reason !== undefined && title.includes(reason) ? undefined : reason;
    this.#problem = { title, details };
    this.#expanded = false;
    this.changed();
  }

  /** What the last failure means, for a page that shows it in place of `card`. */
  get problem(): Problem | undefined {
    return this.#problem;
  }

  clear(): void {
    if (!this.#problem) return;
    this.#problem = undefined;
    this.changed();
  }

  card(name = "settings-problem"): UiNode | undefined {
    const problem = this.#problem;
    if (!problem) return undefined;
    return ui.statusCard({
      name,
      kind: "failed",
      title: problem.title,
      reveal: true,
      ...(problem.details
        ? {
            detailsTitle: "Details",
            expanded: this.#expanded,
            onToggle: (expanded: boolean) => {
              this.#expanded = expanded;
              this.changed();
            },
            details: ui.text({ text: problem.details, style: "caption", selectable: true }),
          }
        : {}),
      onClose: () => this.clear(),
    });
  }
}

/**
 * Lets a repeated check run often while something is under way and rarely otherwise. The interval
 * is read at every turn, so work that starts between two rare checks is followed at once.
 */
export function paced(interval: () => number, work: () => Promise<void>): () => Promise<void> {
  let finished = Number.NEGATIVE_INFINITY;
  return async () => {
    if (Date.now() < finished + interval()) return;
    await work();
    finished = Date.now();
  };
}

/** A card for something that could not be read, while Omnesis keeps trying. */
export const unavailable = (name: string, title: string): UiNode =>
  ui.statusCard({ name, kind: "attention", title });
