// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { passkeyPrompt } from "../passkey.js";
import { expiry, sentence, Trouble } from "./shared.js";
import { RequestScreen } from "./waiting.js";
import type { App } from "../../app/app.js";
import type { DeviceRequest } from "../../library/approvals.js";
import type { Icon } from "../../protocol/shapes.js";

const kinds: { readonly [kind: string]: { title: string; icon: Icon } } = {
  ios: { title: "iPhone app", icon: { symbol: "phone" } },
  android: { title: "Android app", icon: { symbol: "phone" } },
  collector: { title: "Computer that collects sources", icon: { symbol: "computer" } },
  cli: { title: "Command line", icon: { symbol: "terminal" } },
  portal: { title: "Browser", icon: { symbol: "browser" } },
};
const signIns: { readonly [signIn: string]: { words: string; remember: string; hint: string } } = {
  apple: {
    words: "signed in with Apple",
    remember: "Remember this Apple Account",
    hint: "Next time you sign in with Apple in the iPhone app, your device connects without asking.",
  },
  google: {
    words: "signed in with Google",
    remember: "Remember this Google account",
    hint: "Next time you sign in with it in the Omnesis app, your device connects without asking.",
  },
  passkey: {
    words: "signed in with a passkey",
    remember: "Remember this passkey",
    hint: "Next time you add a device with this passkey, it connects without asking.",
  },
};

const deviceIcon = (request: DeviceRequest): Icon =>
  kinds[request.kind]?.icon ?? { symbol: "devices" };

/** A device that signed in with the owner's account and waits to be let in. */
export class DeviceRequestScreen extends RequestScreen<"device"> {
  /** The owner's choice; undefined follows what the library suggests. */
  #remember: boolean | undefined;

  protected readonly fallback = {
    approve: "This device could not be approved. It may have stopped asking.",
    deny: "This device could not be declined. Try again.",
  };

  get #canRemember(): boolean {
    return this.request.canTrustSignIn === true && this.request.otherGoogleAccount !== true;
  }

  get #remembers(): boolean {
    return this.#canRemember && (this.#remember ?? this.request.rememberByDefault === true);
  }

  protected approve(): Promise<void> {
    return this.app.library.approvals.decideDevice(
      this.request,
      true,
      passkeyPrompt(this.app),
      this.request.canTrustSignIn ? this.#remembers : undefined,
    );
  }

  protected deny(): Promise<void> {
    return this.app.library.approvals.decideDevice(this.request, false, passkeyPrompt(this.app));
  }

  protected override finished(answer: "approve" | "deny"): void {
    super.finished(answer);
    if (answer === "deny") this.app.nav.push(new DeviceDeniedScreen(this.app, this.request));
  }

  render(): UiNode {
    const request = this.request;
    const signIn = signIns[request.signIn ?? ""];
    const asked = request.createdAt ? this.app.formats.time(request.createdAt) : undefined;
    return ui.page(
      {
        name: "device-request",
        title: `${request.name} wants to use your library`,
        subtitle: [
          kinds[request.kind]?.title,
          signIn?.words,
          request.signIn === "google" ? request.signInEmail : undefined,
          asked,
        ]
          .filter(Boolean)
          .join(" · "),
        icon: deviceIcon(request),
        width: "reading",
      },
      this.trouble.render(),
      this.#question(),
    );
  }

  #question(): Children {
    const request = this.request;
    const signIn = signIns[request.signIn ?? ""];
    if (this.gone) return this.answered();
    return [
      request.revokedDevice === true &&
        ui.statusCard({
          name: "device-removed-before",
          kind: "attention",
          title: "You removed this device before. Approve only if it’s back in your hands.",
        }),
      request.companion &&
        ui.text({
          name: "device-also-collects",
          text: "Approving also lets it collect sources from that computer.",
        }),
      ui.group(
        { title: `Does ${request.name} show this code?` },
        ui.code({
          name: "device-code",
          text: request.verificationCode,
          label: "Comparison code",
          compare: true,
        }),
      ),
      ui.text({
        text: `Approve only if you are setting it up now and it shows exactly this code. It ${expiry(request.expiresAt)}.`,
        tone: "secondary",
      }),
      request.otherGoogleAccount === true &&
        ui.text({ text: "This isn’t the Google account you connected with.", tone: "warning" }),
      this.#canRemember &&
        signIn &&
        ui.checkRow({
          name: "device-remember",
          title: signIn.remember,
          subtitle: signIn.hint,
          value: this.#remembers,
          disabled: this.deciding,
          onChange: (value) => {
            this.#remember = value;
            this.changed();
          },
        }),
      request.status === "approving"
        ? ui.progress({ label: "Being approved" })
        : this.buttons({
            approve: { name: "device-request-approve", title: "Yes, Approve" },
            deny: { name: "device-request-deny", title: "No, Deny" },
          }),
    ];
  }
}

/** A refused device may be someone else's, which deserves a word. */
export class DeviceDeniedScreen extends Screen {
  readonly #strict = this.adopt(new Trouble("ask-always-failure"));
  #askAlways: "offered" | "saving" | "saved" = "offered";

  constructor(
    private readonly app: App,
    private readonly request: DeviceRequest,
  ) {
    super();
  }

  render(): UiNode {
    const { name, signIn } = this.request;
    return ui.page(
      {
        name: "device-denied-page",
        title: `${name} was not let in`,
        icon: deviceIcon(this.request),
        width: "reading",
      },
      ui.statusCard({
        name: "device-denied",
        kind: "off",
        title: "It can use nothing from your library.",
        message:
          signIn === "google"
            ? "If you didn’t try to connect a device, someone may know your Google password."
            : "If you didn’t try to connect a device, someone may be signed in to your Omnesis account.",
      }),
      this.#strict.render(),
      this.#askAlways === "saved" &&
        ui.text({
          name: "ask-always-saved",
          text: "New devices will now always wait for your OK.",
        }),
      ui.stack(
        { direction: "horizontal", justify: "end", gap: "normal" },
        this.#askAlways !== "saved" &&
          ui.button({
            name: "ask-always",
            title: "Make New Devices Always Ask Me",
            busy: this.#askAlways === "saving",
            onActivate: () => void this.#alwaysAsk(),
          }),
        ui.button({
          name: "device-denied-done",
          title: "Done",
          style: "suggested",
          onActivate: () => this.app.nav.leave(this),
        }),
      ),
    );
  }

  async #alwaysAsk(): Promise<void> {
    if (this.#askAlways !== "offered") return;
    this.#askAlways = "saving";
    this.#strict.clear();
    this.changed();
    try {
      await this.app.library.api.send("PUT", "/admin/cloud-relay/enrollment", {
        body: { policy: "ask" },
      });
      this.#askAlways = "saved";
    } catch (error) {
      this.#askAlways = "offered";
      this.#strict.show(error, "This could not be changed. Try again in Settings.");
    }
    this.changed();
  }
}

/** A computer on the owner's Tailscale network that asks to collect for the library. */
export class JoinRequestScreen extends RequestScreen<"join"> {
  protected readonly fallback = {
    approve: "This computer could not be approved. It may have stopped asking.",
    deny: "This computer could not be declined. Try again.",
  };

  protected approve(): Promise<void> {
    return this.app.library.approvals.decideJoin(this.request, true, passkeyPrompt(this.app));
  }

  protected deny(): Promise<void> {
    return this.app.library.approvals.decideJoin(this.request, false, passkeyPrompt(this.app));
  }

  render(): UiNode {
    const { name, machine, os, login } = this.request;
    return ui.page(
      {
        name: "join-request",
        title: `${name} wants to collect for your library`,
        subtitle: "Approve only if you are setting it up now.",
        icon: { symbol: "computer" },
        width: "reading",
      },
      this.trouble.render(),
      ui.card(
        { padded: true },
        ui.facts({
          items: [
            { label: "Computer", value: os ? `${machine} (${os})` : machine },
            { label: "Asks through Tailscale as", value: login },
          ],
        }),
      ),
      !this.gone &&
        this.item.expiresAt !== undefined &&
        ui.text({
          text: `${sentence(expiry(this.item.expiresAt))}.`,
          style: "caption",
          tone: "secondary",
        }),
      this.buttons({
        approve: { name: "tailscale-join-approve", title: "Approve" },
        deny: { name: "tailscale-join-deny", title: "Deny" },
      }),
    );
  }
}
