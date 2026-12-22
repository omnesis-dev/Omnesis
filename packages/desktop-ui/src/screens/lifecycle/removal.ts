// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { failureText } from "../../app/failures.js";
import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

const removalPlan = z.looseObject({
  available: z.literal(true),
  mode: z.enum(["keep-data", "erase-data"]),
  confirmationId: z.string().regex(/^[a-f0-9]{64}$/),
  dataKept: z.boolean(),
  keyKept: z.boolean(),
});
const removalOutcome = z.looseObject({
  status: z.enum(["not-installed", "retired", "key-cleanup-pending"]),
  data: z.enum(["absent", "retained", "erased"]),
  keyring: z.enum(["unchanged", "retained", "cleared", "pending"]),
});
export type RemovalOutcome = z.infer<typeof removalOutcome>;

/** Only an outcome that accounts for the data and its key together is a finished one. */
export const removalFinished = ({ status, data, keyring }: RemovalOutcome): boolean =>
  [
    "not-installed absent unchanged",
    "retired retained retained",
    "retired erased cleared",
  ].includes(`${status} ${data} ${keyring}`);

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
            ui.statusCard({
              kind: joined ? "info" : "attention",
              title: joined
                ? "Your library stays on the other computer"
                : `${words.ThisComputer} keeps your library`,
              message: joined
                ? undefined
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
            title: joined
              ? "Erase local data and connections"
              : `Erase my library on ${words.thisComputer}`,
            detail: joined
              ? `Deletes saved connections, local copies and the Omnesis key on ${words.thisComputer}. Your original files stay.`
              : `Deletes this library and its saved connections from ${words.thisComputer}. Your original files stay.`,
          },
        ],
        onChange: (value) => {
          this.#erase = value === "erase";
          this.changed();
        },
      }),
      ...this.#problem(),
      ui.stack(
        { direction: "horizontal", justify: "end", gap: "normal" },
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
      erased: `The Omnesis data on ${words.thisComputer} was erased. Your original information in connected apps and accounts is unchanged.`,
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
        { direction: "horizontal", justify: "end", gap: "normal" },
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
      const plan = removalPlan.safeParse(await session.request("removePreview", { eraseData }));
      const matches =
        plan.success &&
        plan.data.mode === (eraseData ? "erase-data" : "keep-data") &&
        plan.data.dataKept === !eraseData &&
        plan.data.keyKept === !eraseData;
      if (!matches) throw new Error("Omnesis couldn’t prepare the removal. Try again.");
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
      await this.#app.call("setOpenAtLogin", { enabled: false });
      const outcome = removalOutcome.parse(
        await session.request("remove", {
          eraseData,
          confirmationId: plan.data.confirmationId,
        }),
      );
      // The library closes with the removal, and the pages opened from it go too.
      this.#app.takeOver(this);
      this.#outcome = outcome;
      session.accept(await session.request("status"));
    } catch (error) {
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
        ? `This permanently erases local Omnesis data and saved connections from ${words.thisComputer}. Your library on the other computer and your original files stay intact.`
        : `Saved connections and local data stay on ${words.thisComputer}. Your library on the other computer stays intact.`;
    }
    return erase
      ? `This permanently deletes your library on ${words.thisComputer}. Your original files and accounts aren’t touched.`
      : `Your library stays on ${words.thisComputer}, so you can set Omnesis up again later.`;
  }
}
