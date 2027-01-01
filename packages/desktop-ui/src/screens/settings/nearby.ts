// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import type { LifecycleState } from "../../app/lifecycle.js";
import type { Status } from "../../protocol/shapes.js";

type Nearby = NonNullable<LifecycleState["nearby"]>;

/**
 * Finding nothing is no fault: the library may be on another network, or kept on a computer that
 * does not announce it. "denied" is an answer only a Mac gives.
 */
const NEARBY: Record<Nearby, { readonly status: Status; readonly text: string }> = {
  ready: {
    status: { kind: "ready", label: "On" },
    text: "Used when your library is on the same network.",
  },
  finding: {
    status: { kind: "off", label: "Not in use" },
    text: "Omnesis connects directly when it finds your library on this network.",
  },
  denied: {
    status: { kind: "off", label: "Not available" },
    text: "Omnesis can’t look for your library on this network.",
  },
  unavailable: {
    status: { kind: "off", label: "Not available" },
    text: "Omnesis can’t look for your library on this network.",
  },
};

/** While the library this computer joined is out of reach: whether their own network leads to it. */
export function nearbyConnection(state: LifecycleState | undefined): UiNode | undefined {
  if (state?.mode !== "joined" || state.phase === "ready" || !state.nearby) return undefined;
  const { status, text } = NEARBY[state.nearby];
  return ui.row({
    name: "settings-nearby",
    title: "Nearby connection",
    subtitle: text,
    icon: { symbol: "network" },
    status,
  });
}
