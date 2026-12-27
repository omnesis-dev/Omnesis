// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { copyable } from "../copyable.js";
import { remaining, type DevicePairing } from "./pairing.js";
import type { App } from "../../app/app.js";

export const expiry = (pairing: DevicePairing): UiNode | false =>
  pairing.code !== undefined &&
  ui.text({
    name: "pairing-expiry",
    tone: "secondary",
    text: `Works once, for ${remaining(pairing.code)} more.`,
  });

/** Why there is no code, with the way on. */
export function pairingTrouble(app: App, pairing: DevicePairing, name: string): UiNode | false {
  const { failure } = pairing;
  if (failure === undefined) return false;
  const here = app.session.state?.mode === "home";
  return ui.statusCard({
    name,
    kind: pairing.needsAddress ? "attention" : "failed",
    title: "No code yet",
    message: failure,
    actions: [
      pairing.needsAddress &&
        here &&
        ui.button({
          name: "phone-pairing-setup",
          title: "Open Setup",
          style: "suggested",
          onActivate: () => app.show("setup"),
        }),
      ui.button({
        name: "phone-pairing-create",
        title: "Try Again",
        ...(pairing.needsAddress && here ? {} : { style: "suggested" as const }),
        onActivate: () => pairing.start(),
      }),
    ],
  });
}

export const pairingWait = (pairing: DevicePairing): UiNode =>
  ui.card(
    { padded: true },
    ui.progress({
      name: "phone-pairing-waiting",
      label: "Preparing your code…",
      detail: pairing.waiting,
    }),
  );

/** The code to type and the address beside it, on whichever page needs them. */
export function codeCard(app: App, pairing: DevicePairing): Children {
  const { code } = pairing;
  if (!code) return withoutCode(app, pairing);
  return ui.group(
    {},
    ui.code({
      name: "pairing-code",
      label: "Code",
      text: code.code,
      compare: true,
      copyable: true,
      onCopy: () => app.run(app.call("copyText", { text: code.code })),
    }),
    copyable(app, {
      name: "pairing-address",
      label: "Your library’s address",
      text: code.address,
      wrap: true,
    }),
    expiry(pairing),
  );
}

/** Before there is a code, and once a device used it. */
export function withoutCode(app: App, pairing: DevicePairing): UiNode {
  const { joined } = pairing;
  if (!joined) return pairingTrouble(app, pairing, "inline-pairing-error") || pairingWait(pairing);
  return ui.statusCard({
    name: "pairing-joined",
    kind: "ready",
    title: `${joined.name} is connected`,
  });
}
