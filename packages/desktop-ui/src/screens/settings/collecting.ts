// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { LibraryRefusal, pathPart, query } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { passkeyPrompt } from "../passkey.js";
import { libraryComputer, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const forgetImpact = z.looseObject({
  fingerprint: z.string(),
  sources: z.array(
    z.looseObject({ id: z.string(), type: z.string(), otherDeviceCount: z.number() }),
  ),
});
type ForgetImpact = z.infer<typeof forgetImpact>;
type Keep = "keep" | "delete";

/** Whether a computer connected to a library elsewhere adds its own information to it. */
export class CollectingScreen extends Screen {
  readonly #app: App;
  readonly #work = this.adopt(new Work());

  constructor(app: App) {
    super();
    this.#app = app;
  }

  render(): UiNode {
    const { words, session } = this.#app;
    const collects = session.state?.collecting !== false;
    return ui.page(
      { title: `Collecting on ${words.thisComputer}`, icon: { symbol: "collection" } },
      this.#work.card(),
      session.account && session.running === "setCollecting"
        ? this.#signIn()
        : collects
          ? this.#collecting()
          : this.#usesOnly(),
    );
  }

  #collecting(): Children {
    const { words, nav } = this.#app;
    return ui.group(
      {},
      ui.row({
        name: "collecting-on",
        title: `${words.ThisComputer} collects for your library`,
        subtitle: `What you add here goes to your library on ${libraryComputer(this.#app)}.`,
        icon: { symbol: "collection" },
        trailing: ui.button({
          name: "collecting-stop",
          title: "Stop Collecting…",
          onActivate: () => nav.push(new StopCollectingScreen(this.#app)),
        }),
      }),
    );
  }

  #usesOnly(): Children {
    const { words, session } = this.#app;
    return ui.group(
      {},
      ui.row({
        name: "collecting-off",
        title: `${words.ThisComputer} only uses your library`,
        subtitle: `Ask and search work here. Nothing on ${words.thisComputer} is added to your library.`,
        icon: { symbol: "search" },
        trailing: ui.button({
          name: "collecting-start",
          title: `Collect from ${words.thisComputer}`,
          style: "suggested",
          busy: this.#work.is("start"),
          disabled: session.busy && !this.#work.is("start"),
          onActivate: () => this.#start(),
        }),
      }),
    );
  }

  #signIn(): Children {
    const { session, words } = this.#app;
    const progress = session.account!;
    return ui.card(
      {},
      ui.steps({ name: "collecting-steps", items: progress.steps(words) }),
      ui.text({ text: progress.detail(words) }),
      ui.stack(
        { direction: "horizontal" },
        ui.button({
          name: "collecting-cancel",
          title: "Cancel",
          onActivate: () => session.cancelAccount(),
        }),
        progress.browserUrl &&
          ui.button({
            name: "collecting-reopen",
            title: "Open the page again",
            onActivate: () => session.reopenAccountPage(),
          }),
      ),
    );
  }

  #start(): void {
    const { session, words } = this.#app;
    void this.#work.run(
      "start",
      `${words.ThisComputer} couldn’t start collecting. Try again.`,
      async () => session.accept(await session.request("setCollecting", { collect: true })),
    );
  }
}

/** Stopping asks what happens to what this computer already collected. */
class StopCollectingScreen extends Screen {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #impact: ForgetImpact | "nothing" | undefined;
  #unreadable = false;
  #moved = false;
  #choice: Keep = "keep";

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.library.subscribe(() => this.changed()));
    this.#review();
  }

  get #device(): string | undefined {
    return this.#app.library.api.connection.collectorDeviceId;
  }

  #review(): void {
    void this.#load().catch(() => {
      if (this.disposed) return;
      this.#unreadable = true;
      this.changed();
    });
  }

  async #load(): Promise<void> {
    this.#unreadable = false;
    if (this.#device === undefined) {
      this.#impact = "nothing";
      return;
    }
    try {
      this.#impact = await this.#app.library.api.json(
        "GET",
        `/admin/devices/${pathPart(this.#device)}/forget-impact`,
        forgetImpact,
      );
    } catch (error) {
      if (!(error instanceof LibraryRefusal && error.status === 404)) throw error;
      this.#impact = "nothing";
    }
    this.changed();
  }

  get #hasSources(): boolean {
    return typeof this.#impact === "object" && this.#impact.sources.length > 0;
  }

  render(): UiNode {
    const { words } = this.#app;
    const deletes = this.#hasSources && this.#choice === "delete";
    return ui.page(
      {
        title: "Stop collecting?",
        subtitle: `Your other computers keep collecting. The original mail, messages and files on ${words.thisComputer} are not touched.`,
        footer: ui.button({
          name: "collecting-confirm-stop",
          title: deletes ? "Stop and Delete…" : "Stop Collecting",
          style: deletes ? "destructive" : "suggested",
          disabled: this.#impact === undefined,
          busy: this.#work.is("stop"),
          onActivate: () => void this.#confirm(),
        }),
      },
      this.#work.card(),
      this.#moved &&
        unavailable(
          "collecting-changed",
          `The sources on ${words.thisComputer} changed. Review them and choose again.`,
        ),
      this.#unreadable
        ? ui.statusCard({
            name: "collecting-unreadable",
            kind: "attention",
            title: `Omnesis couldn’t check what ${words.thisComputer} collects.`,
            actions: ui.button({
              name: "collecting-retry",
              title: "Try Again",
              onActivate: () => this.#review(),
            }),
          })
        : this.#sources(),
    );
  }

  #sources(): Children {
    const { words } = this.#app;
    const impact = this.#impact;
    if (!impact) return ui.skeleton({ shape: "rows", count: 3 });
    if (impact === "nothing" || impact.sources.length === 0) {
      return ui.text({
        name: "collecting-no-sources",
        text: `${words.ThisComputer} doesn’t collect any sources right now.`,
      });
    }
    return [
      ui.group(
        { title: `Sources ${words.thisComputer} collects` },
        impact.sources.map((source) =>
          ui.row({
            key: source.id,
            title: sourceIdentity(this.#app, source.id).name,
            ...(source.otherDeviceCount > 0
              ? { subtitle: "Your other computers keep collecting it." }
              : {}),
            icon: sourceIdentity(this.#app, source.id).icon,
          }),
        ),
      ),
      ui.radioGroup({
        name: "collecting-data",
        label: "What happens to what it collected?",
        value: this.#choice,
        options: [
          {
            value: "keep",
            title: "Keep it",
            detail: `Keep what ${words.thisComputer} already collected searchable.`,
          },
          {
            value: "delete",
            title: "Delete it",
            detail: `Remove what only ${words.thisComputer} collected from your library.`,
          },
        ],
        onChange: (value) => {
          this.#choice = value as Keep;
          this.changed();
        },
      }),
    ];
  }

  async #confirm(): Promise<void> {
    const { nav, words, session } = this.#app;
    if (this.#hasSources && this.#choice === "delete") {
      const agreed = await nav.confirm({
        name: "collecting-delete-confirm",
        title: `Stop collecting and delete what ${words.thisComputer} collected?`,
        message: `What only ${words.thisComputer} collected is removed from your library. Your original mail, messages and files are not touched.`,
        action: "Stop and Delete",
        destructive: true,
      });
      if (!agreed || this.disposed) return;
    }
    await this.#work.run(
      "stop",
      `${words.ThisComputer} couldn’t stop collecting. Try again.`,
      async () => {
        if (await this.#forget()) {
          session.accept(await session.request("setCollecting", { collect: false }));
        }
      },
    );
  }

  /** Settles what happens to the history first. False when it has to be reviewed again. */
  async #forget(): Promise<boolean> {
    this.#moved = false;
    const impact = this.#impact;
    if (typeof impact !== "object" || this.#device === undefined) return true;
    const options = {
      forget: true,
      ...(this.#hasSources ? { data: this.#choice, impactFingerprint: impact.fingerprint } : {}),
    };
    try {
      const path = `/admin/devices/${pathPart(this.#device)}${query(options)}`;
      const { api } = this.#app.library;
      await withPasskey(
        api,
        { method: "DELETE", path, body: {} },
        passkeyPrompt(this.#app),
        (headers) => api.send("DELETE", path, { body: {}, headers }),
      );
      this.#impact = "nothing";
      return true;
    } catch (error) {
      if (!(error instanceof LibraryRefusal)) throw error;
      if (error.status === 404) return true;
      if (error.code !== "DEVICE_FORGET_IMPACT_CHANGED") throw error;
      this.#impact = undefined;
      this.#moved = true;
      this.#review();
      return false;
    }
  }
}
