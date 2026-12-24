// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { usesLibraryOnly } from "../app/lifecycle.js";
import { ui, type UiNode } from "../runtime/element.js";
import { openCollecting, showAddSource } from "./links.js";
import type { App } from "../app/app.js";

/** Pages that need something to look through say so until the library has its first source. */
export interface FirstSource {
  readonly message: string;
  readonly action: UiNode;
}

const usesOnly = ({ session: { state } }: App): boolean =>
  state !== undefined && usesLibraryOnly(state);

/** What a page offers while the library has no source, or undefined once it has one. */
export function firstSource(app: App, message: string): FirstSource | undefined {
  if (app.library.sources?.length !== 0) return undefined;
  const useOnly = usesOnly(app);
  return {
    message: useOnly
      ? `Add sources on the computer that keeps your library, or choose to collect from ${app.words.thisComputer} too.`
      : message,
    action: ui.button({
      name: "library-source-setup",
      title: useOnly ? `Collect from ${app.words.thisComputerTitle}` : "Add a Source",
      style: "suggested",
      onActivate: () => (useOnly ? openCollecting(app) : showAddSource(app)),
    }),
  };
}
