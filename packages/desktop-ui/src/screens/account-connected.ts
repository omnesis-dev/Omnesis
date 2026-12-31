// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children } from "../runtime/element.js";
import type { App } from "../app/app.js";

/** Confirms a finished account connection on the pages that follow it. */
export function accountConnectedNote({ session, words }: App): Children {
  const connected = session.accountConnected;
  return (
    connected &&
    ui.statusCard({
      name: "account-connected",
      kind: "ready",
      title: "Connected to your Omnesis account",
      message: connected.detail(words),
    })
  );
}
