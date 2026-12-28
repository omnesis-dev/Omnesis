// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { remaining, type DevicePairing } from "./pairing.js";
import type { App } from "../../app/app.js";

/** How long the code still works, on the surface that holds it. */
export const expiry = (pairing: DevicePairing): UiNode | false =>
  pairing.code !== undefined &&
  ui.stack(
    { direction: "horizontal", gap: "tight", align: "center" },
    ui.icon({ icon: { symbol: "clock" }, size: 16 }),
    ui.text({
      name: "pairing-expiry",
      tone: "secondary",
      text: `Works for ${remaining(pairing.code)} more, once.`,
    }),
  );

/** A code before there is one: that it is being made, or why there is none and the way on. */
export function withoutCode(app: App, pairing: DevicePairing, name: string): UiNode {
  const { failure, needsAddress } = pairing;
  if (failure === undefined) {
    return ui.stack(
      { align: "center" },
      ui.progress({
        name: "phone-pairing-waiting",
        label: "Preparing your code…",
        detail: pairing.waiting,
      }),
    );
  }
  const setup = needsAddress && app.session.state?.mode === "home";
  return ui.stack(
    { align: "center" },
    ui.icon({ icon: { symbol: "error", tint: "rose" }, size: 28 }),
    ui.text({ name, text: failure, align: "center" }),
    ui.stack(
      { direction: "horizontal", justify: "center", wrap: true },
      setup &&
        ui.button({
          name: "phone-pairing-setup",
          title: "Open Setup",
          style: "suggested",
          onActivate: () => app.show("setup"),
        }),
      ui.button({
        name: "phone-pairing-create",
        title: "Try Again",
        ...(setup ? {} : { style: "suggested" as const }),
        onActivate: () => pairing.start(),
      }),
    ),
  );
}

/** The code to type and the address beside it, on whichever page needs them. */
export function codeCard(app: App, pairing: DevicePairing): UiNode {
  const { code, joined } = pairing;
  if (joined) {
    return ui.statusCard({
      name: "pairing-joined",
      kind: "ready",
      title: `${joined.name} is connected`,
    });
  }
  const copied = (name: string, label: string, text: string): UiNode =>
    ui.code({
      name,
      label,
      text,
      wrap: true,
      copyTitle: "Copy",
      onCopy: () => app.run(app.call("copyText", { text })),
    });
  return ui.card(
    { padded: true },
    code
      ? [
          copied("pairing-code", "Code", code.code),
          copied("pairing-address", "Your library’s address", code.address),
          expiry(pairing),
        ]
      : withoutCode(app, pairing, "inline-pairing-error"),
  );
}
