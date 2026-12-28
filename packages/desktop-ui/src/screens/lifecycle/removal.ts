// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { failureText } from "../../app/failures.js";
import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { removalFinished, removeReviewed, reviewRemoval, type RemovalOutcome } from "./removing.js";
import type { App } from "../../app/app.js";

export class RemovalScreen extends Screen {
  readonly #app: App;
  #erase: boolean;
  #failure: string | undefined;
  #outcome: RemovalOutcome | undefined;
  /** The computer's role before the removal, which the lifecycle no longer reports after it. */
  readonly #joined: boolean;

  constructor(app: App) {
    super();
    this.#app = app;
    const state = app.session.state;
    this.#joined = state?.mode === "joined";
    this.#erase = state?.retirement?.mode === "erase-data" && state.retirement.phase !== "complete";
    this.own(app.session.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const { words } = this.#app;
    const outcome = this.#outcome;
    return ui.page(
      {
        name: "removal",
        width: "reading",
        title: !outcome
          ? "Remove Omnesis"
          : removalFinished(outcome)
            ? `Omnesis has stopped on ${words.thisComputer}`
            : "Almost done",
        subtitle: outcome
          ? undefined
          : `Omnesis stops on ${words.thisComputer} and no longer opens when you sign in.`,
      },
      ui.stack({ gap: "loose" }, outcome ? this.#finished(outcome) : this.#choice()),
    );
  }

  #choice(): UiNode[] {
    const { words, session } = this.#app;
    const joined = this.#joined;
    const home = session.state?.mode === "home";
    return [
      ...(joined || home
        ? [
            joined
              ? ui.text({
                  name: "removal-note",
                  text: `Your library stays on the other computer. Both options affect only ${words.thisComputer}.`,
                })
              : ui.statusCard({
                  name: "removal-note",
                  kind: "attention",
                  title: `${words.ThisComputer} keeps your library`,
                  message: this.#erase
                    ? "Your other devices lose it too. Only a backup can bring it back."
                    : "Your other devices can’t search or ask until you set Omnesis up again.",
                }),
          ]
        : []),
      ui.radioGroup({
        name: "removal-choice",
        label: "What happens to your data",
        value: this.#erase ? "erase" : "keep",
        disabled: session.busy,
        options: [
          {
            value: "keep",
            title: joined ? "Keep local data and connections" : "Keep my library",
            detail: "Set Omnesis up again later and pick up where you left off.",
          },
          {
            value: "erase",
            destructive: true,
            title: joined
              ? "Erase local data and connections"
              : `Erase my library on ${words.thisComputer}`,
            detail: joined
              ? `Deletes saved connections, local copies and the Omnesis key on ${words.thisComputer}. Your original files and Omnesis’s logs stay.`
              : `Deletes this library and its saved connections from ${words.thisComputer}. Your original files and Omnesis’s logs stay.`,
          },
        ],
        onChange: (value) => {
          this.#erase = value === "erase";
          this.changed();
        },
      }),
      ...this.#problem(),
      ui.stack(
        { direction: "horizontal", justify: "fill", gap: "normal" },
        ui.button({
          name: "removal-cancel",
          title: "Cancel",
          disabled: session.busy,
          onActivate: () => this.#app.release(this),
        }),
        ui.button({
          name: "removal-confirm",
          title: this.#erase ? "Erase and Remove…" : "Remove Omnesis…",
          style: "destructive",
          busy: session.busy,
          disabled: session.busy,
          onActivate: () => void this.#remove(),
        }),
      ),
    ];
  }

  #finished(outcome: RemovalOutcome): UiNode[] {
    const { words, session } = this.#app;
    const finished = removalFinished(outcome);
    const pendingKey = outcome.status === "key-cleanup-pending" || outcome.keyring === "pending";
    const result = {
      retained: `Your Omnesis data and its encryption key are kept on ${words.thisComputer}, ready if you come back.`,
      erased: `The Omnesis data on ${words.thisComputer} was erased, except its logs. Your original information in connected apps and accounts is unchanged.`,
      absent: `There was no Omnesis library on ${words.thisComputer}.`,
    }[outcome.data];
    return [
      ui.statusCard({
        name: "removal-outcome",
        kind: finished ? "ready" : "attention",
        title: finished ? "You can now uninstall the app" : "One removal step needs attention",
        message: finished
          ? `${result} ${words.uninstallHint}`
          : pendingKey
            ? "Omnesis is stopped, but its saved encryption key is not removed yet. Try again before you uninstall the app."
            : "Omnesis has not confirmed that every removal step finished. Keep the app and try again.",
      }),
      ...this.#problem(),
      ui.stack(
        { direction: "horizontal", justify: "fill", gap: "normal" },
        ui.button({
          name: "removal-keep",
          title: "Keep the App",
          disabled: session.busy,
          onActivate: () => this.#app.release(this),
        }),
        finished
          ? ui.button({
              name: "removal-quit",
              title: "Quit Omnesis",
              style: "suggested",
              onActivate: () => this.#app.run(this.#app.call("quit", {})),
            })
          : ui.button({
              name: "removal-retry",
              title: "Try Again",
              style: "suggested",
              busy: session.busy,
              disabled: session.busy,
              onActivate: () => void this.#remove(),
            }),
      ),
    ];
  }

  #problem(): UiNode[] {
    return this.#failure === undefined
      ? []
      : [ui.statusCard({ name: "removal-error", kind: "failed", title: this.#failure })];
  }

  /** The lifecycle reviews the removal first; the owner agrees to exactly what it reviewed. */
  async #remove(): Promise<void> {
    const { session, nav, words } = this.#app;
    if (session.busy) return;
    const eraseData = this.#erase;
    this.#failure = undefined;
    this.changed();
    try {
      const confirmation = await reviewRemoval(this.#app, eraseData);
      if (confirmation === undefined) {
        throw new Error("Omnesis couldn’t prepare the removal. Try again.");
      }
      const agreed = await nav.confirm({
        name: "removal-question",
        title: !eraseData
          ? `Remove Omnesis from ${words.thisComputer}?`
          : this.#joined
            ? `Erase local Omnesis data on ${words.thisComputer}?`
            : "Erase your library and remove Omnesis?",
        message: this.#consequence(eraseData),
        action: eraseData ? "Erase and Remove" : "Remove Omnesis",
        destructive: true,
      });
      if (!agreed || this.disposed) return;
      // The library closes with the removal, even one that fails partway, and takes its pages with it.
      this.#app.takeOver(this);
      this.#outcome = await removeReviewed(this.#app, eraseData, confirmation);
      session.accept(await session.request("status"));
    } catch (error) {
      session.record(error);
      this.#failure = failureText(
        error,
        "Omnesis couldn’t confirm the removal. Keep the app and try again.",
      );
    }
    this.changed();
  }

  #consequence(erase: boolean): string {
    const { words } = this.#app;
    if (this.#joined) {
      return erase
        ? `This permanently erases local Omnesis data and saved connections from ${words.thisComputer}. Your library on the other computer and your original files stay intact. ${words.ThisComputer} stays in your library’s Devices list until you remove it there.`
        : `Saved connections and local data stay on ${words.thisComputer}. Your library on the other computer stays intact.`;
    }
    return erase
      ? `This permanently deletes your library on ${words.thisComputer}. Your original files and accounts aren’t touched.`
      : `Your library stays on ${words.thisComputer}, so you can set Omnesis up again later.`;
  }
}
