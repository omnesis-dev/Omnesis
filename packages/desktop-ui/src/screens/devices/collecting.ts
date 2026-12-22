// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { usesLibraryOnly } from "../../app/lifecycle.js";
import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { sourceIdentity } from "../../library/catalog.js";
import { isAbort, pathPart, query } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { signInCode } from "../setup/sign-in-code.js";
import { needsReconnecting } from "./kinds.js";
import type { App } from "../../app/app.js";
import type { AccountProgress } from "../../app/progress.js";

const impact = z.looseObject({
  fingerprint: z.string(),
  sources: z.array(
    z.looseObject({ id: z.string(), type: z.string(), otherDeviceCount: z.number() }),
  ),
});
type Impact = z.infer<typeof impact>;

type Keep = "keep" | "delete";

/** Whether this computer adds its own items to a library kept on another one. */
export class CollectingScreen extends Screen {
  readonly #app: App;
  /** What stopping would affect, while the owner decides. Null when the library forgot already. */
  #review: Impact | null | undefined;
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
    return ui.statusCard({
      name: "collecting-on",
      kind: "ready",
      title: `${words.ThisComputer} collects for your library`,
      message: home
        ? "Your library is kept here too."
        : `What you add here goes to your library on ${state?.homeName ?? "your other computer"}.`,
      actions:
        !home &&
        ui.button({
          name: "collecting-stop",
          title: "Stop collecting…",
          busy: this.#working,
          disabled: this.#working || session.busy,
          onActivate: () => void this.#ask(),
        }),
    });
  }

  /** The library no longer accepts what this computer collects. */
  #disconnected(): boolean {
    const { devices, api } = this.#app.library;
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
            title: `Collect from ${words.thisComputer}`,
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
              title: "Open the page again",
              symbol: "external",
              onActivate: () => session.reopenAccountPage(),
            }),
        ),
      signInCode(this.#app, account),
    );
  }

  #reviewing(review: Impact | null): Children {
    const app = this.#app;
    const { words } = app;
    const sources = review?.sources ?? [];
    const deletes = this.#data === "delete" && sources.length > 0;
    return [
      sources.length > 0
        ? [
            ui.group(
              { title: `Sources ${words.thisComputer} collects` },
              sources.map(({ id, otherDeviceCount }) => {
                const { name, icon } = sourceIdentity(app, id);
                return ui.row({
                  key: id,
                  title: name,
                  icon,
                  subtitle:
                    otherDeviceCount > 0 ? "Your other computers keep collecting it" : undefined,
                });
              }),
            ),
            ui.group(
              {
                title: "What happens to what it collected?",
                description:
                  "Your other computers keep collecting. Your original mail, messages and files are not touched.",
              },
              ui.radioGroup({
                name: "collecting-data",
                label: "What happens to what it collected?",
                value: this.#data,
                disabled: this.#working,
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
                  this.#data = value === "delete" ? "delete" : "keep";
                  this.changed();
                },
              }),
            ),
          ]
        : ui.statusCard({
            name: "collecting-nothing",
            kind: "info",
            title: "Nothing to move",
            message: `${words.ThisComputer} doesn’t collect any sources right now.`,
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
          title: deletes ? "Stop and delete…" : "Stop collecting",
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
    const { api } = this.#app.library;
    const { collectorDeviceId } = api.connection;
    this.#data = "keep";
    if (collectorDeviceId === undefined) {
      this.#review = null;
      return;
    }
    try {
      const path = `/admin/devices/${pathPart(collectorDeviceId)}/forget-impact`;
      this.#review = await api.json("GET", path, impact);
    } catch (error) {
      if (!isRefusal(error, 404)) throw error;
      this.#review = null;
    }
  }

  async #stop(deletes: boolean): Promise<void> {
    const { words, nav, session, library } = this.#app;
    if (this.#working) return;
    if (deletes) {
      const agreed = await nav.confirm({
        name: "collecting-delete",
        title: `Stop collecting and delete what ${words.thisComputer} collected?`,
        message: `What only ${words.thisComputer} collected is removed from your library. Your original mail, messages and files are not touched.`,
        action: "Stop and delete",
        destructive: true,
      });
      if (!agreed || this.disposed) return;
    }
    this.#begin();
    try {
      const { collectorDeviceId } = library.api.connection;
      if (collectorDeviceId !== undefined && this.#review) {
        await this.#forget(collectorDeviceId, this.#review.fingerprint, deletes);
      }
      // The library opens again with what this computer is now, which ends this page.
      session.accept(await session.request("setCollecting", { collect: false }));
      this.#review = undefined;
    } catch (error) {
      if (isRefusal(error, 409, "DEVICE_FORGET_IMPACT_CHANGED")) {
        await this.#readImpact().catch(() => (this.#review = undefined));
        this.#failure = `The sources on ${words.thisComputer} changed. Review them and choose again.`;
      } else {
        this.#fail(error, `${words.ThisComputer} couldn’t stop collecting. Try again.`);
      }
    } finally {
      this.#end();
    }
  }

  /** Settles the library's record of this computer, unless an earlier attempt already did. */
  async #forget(id: string, impactFingerprint: string, deletes: boolean): Promise<void> {
    const choice = query({ forget: true, data: deletes ? "delete" : "keep", impactFingerprint });
    try {
      await this.#app.library.api.send("DELETE", `/admin/devices/${pathPart(id)}${choice}`);
    } catch (error) {
      if (!isRefusal(error, 404)) throw error;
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
    if (!cancelled && !isAbort(error)) this.#failure = plainFailure(error, fallback);
  }
}
