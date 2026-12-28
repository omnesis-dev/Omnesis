// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { failureText } from "../../app/failures.js";
import { LifecycleError, usesLibraryOnly } from "../../app/lifecycle.js";
import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { signInCode } from "../setup/sign-in-code.js";
import {
  historyChoice,
  impactChanged,
  leaveLibrary,
  leavingImpact,
  type Keep,
  type LeavingImpact,
} from "./history.js";
import { needsReconnecting } from "./kinds.js";
import type { App } from "../../app/app.js";
import type { AccountProgress } from "../../app/progress.js";

/** Whether this computer adds its own items to a library kept on another one. */
export class CollectingScreen extends Screen {
  readonly #app: App;
  /** What stopping would affect, while the owner decides. Null when the library forgot already. */
  #review: LeavingImpact | null | undefined;
  #data: Keep = "keep";
  #working = false;
  #failure: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
  }

  render(): UiNode {
    const { words, session } = this.#app;
    const { state } = session;
    return ui.page(
      {
        name: "collecting",
        title: `Collecting on ${words.thisComputer}`,
        subtitle: `Choose whether ${words.thisComputer} adds its own mail, messages and files to your library.`,
        width: "reading",
      },
      this.#failure !== undefined &&
        ui.statusCard({ name: "collecting-failure", kind: "failed", title: this.#failure }),
      state && usesLibraryOnly(state)
        ? this.#off()
        : this.#review === undefined
          ? this.#on()
          : this.#reviewing(this.#review),
    );
  }

  #on(): Children {
    const { words, session } = this.#app;
    const { state } = session;
    // The library lives here, so there is nothing to switch off.
    const home = state?.mode === "home";
    if (!home && this.#disconnected()) return this.#reconnecting();
    // The library settles what happens to the sources, so it has to answer first.
    const reachable = session.library !== undefined;
    return ui.statusCard({
      name: "collecting-on",
      kind: "ready",
      title: `${words.ThisComputer} collects for your library`,
      message: home
        ? "Your library is kept here too."
        : `What you add here goes to your library on ${state?.homeName ?? "your other computer"}.${
            reachable ? "" : " You can stop collecting once that computer is on and online again."
          }`,
      actions:
        !home &&
        reachable &&
        ui.button({
          name: "collecting-stop",
          title: "Stop Collecting…",
          busy: this.#working,
          disabled: this.#working || session.busy,
          onActivate: () => void this.#ask(),
        }),
    });
  }

  /** The library no longer accepts what this computer collects. */
  #disconnected(): boolean {
    const { library } = this.#app.session;
    if (!library) return false;
    const { devices, api } = library;
    const id = api.connection.collectorDeviceId;
    return devices?.some((device) => device.id === id && needsReconnecting(device)) === true;
  }

  #reconnecting(): Children {
    const { words, session } = this.#app;
    const { account } = session;
    return [
      ui.statusCard({
        name: "collecting-disconnected",
        kind: "attention",
        title: `${words.ThisComputer} needs to reconnect`,
        message: "Sign in again to go on collecting. Its sources and what they collected stay.",
        actions:
          !account &&
          ui.button({
            name: "collecting-reconnect",
            title: "Reconnect",
            style: "suggested",
            busy: this.#working,
            disabled: this.#working || session.busy,
            onActivate: () => void this.#start(true),
          }),
      }),
      account && this.#approval(account),
    ];
  }

  #off(): Children {
    const { words, session } = this.#app;
    const { account } = session;
    return [
      ui.statusCard({
        name: "collecting-off",
        kind: "off",
        title: `${words.ThisComputer} only uses your library`,
        message: `Ask and search work here. Nothing on ${words.thisComputer} is added to your library.`,
        actions:
          !account &&
          ui.button({
            name: "collecting-start",
            title: `Collect from ${words.thisComputerTitle}`,
            style: "suggested",
            busy: this.#working,
            disabled: this.#working || session.busy,
            onActivate: () => void this.#start(),
          }),
      }),
      account && this.#approval(account),
    ];
  }

  /** Collecting needs an approval of its own, given in the browser. */
  #approval(account: AccountProgress): UiNode {
    const { words, session } = this.#app;
    return ui.group(
      { title: account.finished ? "Almost done" : `Approve collection from ${words.thisComputer}` },
      ui.steps({ name: "collecting-steps", items: account.steps(words) }),
      signInCode(this.#app, account),
      ui.text({ text: account.detail(words), tone: "secondary" }),
      !account.finished &&
        ui.stack(
          { direction: "horizontal", gap: "normal" },
          ui.button({
            name: "collecting-cancel",
            title: "Cancel",
            onActivate: () => session.cancelAccount(),
          }),
          account.browserUrl !== undefined &&
            ui.button({
              name: "collecting-reopen",
              title: "Open the Page Again",
              symbol: "external",
              onActivate: () => session.reopenAccountPage(),
            }),
        ),
    );
  }

  #reviewing(review: LeavingImpact | null): Children {
    const app = this.#app;
    const { words } = app;
    const sources = review?.sources ?? [];
    const deletes = this.#data === "delete" && sources.length > 0;
    return [
      sources.length > 0
        ? historyChoice(app, {
            name: "collecting-data",
            device: words.thisComputer,
            sources,
            value: this.#data,
            disabled: this.#working,
            onChange: (value) => {
              this.#data = value;
              this.changed();
            },
          })
        : ui.statusCard({
            name: "collecting-nothing",
            kind: "off",
            title: "Nothing to move",
            message: `${words.ThisComputer} doesn’t collect any sources right now.`,
          }),
      ui.text({
        name: "collecting-return",
        tone: "secondary",
        text: `You can collect from ${words.thisComputer} again later. You then approve it once more and set its sources up again.`,
      }),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "end" },
        ui.button({
          name: "collecting-keep",
          title: "Cancel",
          disabled: this.#working,
          onActivate: () => {
            this.#review = undefined;
            this.#failure = undefined;
            this.changed();
          },
        }),
        ui.button({
          name: "collecting-confirm-stop",
          title: deletes ? "Stop and Delete…" : "Stop Collecting",
          style: deletes ? "destructive" : "suggested",
          busy: this.#working,
          disabled: this.#working,
          onActivate: () => app.run(this.#stop(deletes)),
        }),
      ),
    ];
  }

  async #ask(): Promise<void> {
    if (this.#working) return;
    this.#begin();
    try {
      await this.#readImpact();
    } catch (error) {
      this.#fail(error, `Omnesis couldn’t check what ${this.#app.words.thisComputer} collects.`);
    } finally {
      this.#end();
    }
  }

  async #readImpact(): Promise<void> {
    const { collectorDeviceId } = this.#app.library.api.connection;
    this.#data = "keep";
    this.#review =
      collectorDeviceId === undefined ? null : await leavingImpact(this.#app, collectorDeviceId);
  }

  async #stop(deletes: boolean): Promise<void> {
    const { words, nav, session, library } = this.#app;
    if (this.#working) return;
    if (deletes) {
      const agreed = await nav.confirm({
        name: "collecting-delete",
        title: `Stop collecting and delete what ${words.thisComputer} collected?`,
        message: `What only ${words.thisComputer} collected is removed from your library. Your original mail, messages and files are not touched.`,
        action: "Stop and Delete",
        destructive: true,
      });
      if (!agreed || this.disposed) return;
    }
    this.#begin();
    try {
      const { collectorDeviceId } = library.api.connection;
      if (collectorDeviceId !== undefined && this.#review) {
        const data = deletes ? "delete" : "keep";
        await leaveLibrary(this.#app, collectorDeviceId, this.#review, data);
      }
      // The library opens again with what this computer is now, which ends this page.
      session.accept(await session.request("setCollecting", { collect: false }));
      this.#review = undefined;
    } catch (error) {
      if (impactChanged(error)) {
        await this.#readImpact().catch(() => (this.#review = undefined));
        this.#failure = `The sources on ${words.thisComputer} changed. Review them and choose again.`;
      } else {
        this.#fail(error, `${words.ThisComputer} couldn’t stop collecting. Try again.`);
      }
    } finally {
      this.#end();
    }
  }

  async #start(reconnect = false): Promise<void> {
    if (this.#working) return;
    const { session, words } = this.#app;
    this.#begin();
    try {
      session.accept(
        await session.request("setCollecting", {
          collect: true,
          ...(reconnect ? { reconnect } : {}),
        }),
      );
      if (!this.disposed) await this.#app.library.refresh();
    } catch (error) {
      this.#fail(
        error,
        `${words.ThisComputer} couldn’t ${reconnect ? "reconnect" : "start collecting"}. Try again.`,
      );
    } finally {
      this.#end();
    }
  }

  #begin(): void {
    this.#working = true;
    this.#failure = undefined;
    this.changed();
  }

  #end(): void {
    this.#working = false;
    if (!this.disposed) this.changed();
  }

  #fail(error: unknown, fallback: string): void {
    const cancelled = (error as { code?: unknown } | undefined)?.code === "CANCELLED";
    if (cancelled || isAbort(error)) return;
    const explained = error instanceof LifecycleError && error.code === "EXPLAINED";
    this.#failure = explained ? failureText(error, fallback) : plainFailure(error, fallback);
  }
}
