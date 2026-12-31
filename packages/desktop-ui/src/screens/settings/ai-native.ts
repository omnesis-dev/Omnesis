// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children } from "../../runtime/element.js";
import { copyable } from "../copyable.js";
import type { App } from "../../app/app.js";
import type { ModelsOverview, NativeRuntime } from "./ai-schema.js";

/** Who provides the models that are part of the library computer's own system. */
export const BUILT_IN = "Built into macOS";

const INSTALL_TOOLS = "xcode-select --install";

/** The models that are part of the library computer's system for this work, able to run or not. */
export const nativeRuntimes = (role: string, overview: ModelsOverview): NativeRuntime[] =>
  overview.inference.nativeRuntimes.filter((runtime) => runtime.role === role);

/** Whether this work uses a model that is part of the library computer's system. */
export function usesBuiltIn(role: string, overview: ModelsOverview): boolean {
  const used = overview.inference.assignments[role]?.nativeRuntime;
  return nativeRuntimes(role, overview).some(({ id }) => id === used);
}

const about: Readonly<Record<string, string>> = {
  "apple-vision":
    "Part of macOS on your library’s computer. Nothing is sent anywhere, and there is no model to download.",
  "apple-speech":
    "Part of macOS on your library’s computer, where the audio stays. It listens for the first three preferred languages set in macOS there. For recordings in other languages, use a Whisper model.",
};

function howToSetUp({ issue, name, reason }: NativeRuntime): string {
  switch (issue) {
    case "macos-too-old":
      return `${name} needs macOS 26 or later on your library’s computer.`;
    case "tools-missing":
      return `To use ${name}, run this in Terminal on your library’s computer. It installs Apple’s Command Line Tools:`;
    case "tools-too-old":
      return `${name} needs newer Command Line Tools. Update them in System Settings → General → Software Update on your library’s computer.`;
    default:
      return reason ?? `${name} can’t run on your library’s computer yet.`;
  }
}

/** What the selected built-in model does, and how to set up one that can't run. */
export const nativeNotes = (
  app: App,
  runtimes: readonly NativeRuntime[],
  selected: string | undefined,
): Children =>
  runtimes.map((runtime) => {
    if (runtime.available) {
      const text = about[runtime.id];
      return (
        runtime.id === selected &&
        text !== undefined &&
        ui.text({ name: `model-native-${runtime.id}`, tone: "secondary", text })
      );
    }
    return ui.stack(
      { key: `native-${runtime.id}`, gap: "tight" },
      ui.text({
        name: `model-native-setup-${runtime.id}`,
        tone: "secondary",
        text: howToSetUp(runtime),
      }),
      runtime.issue === "tools-missing" &&
        copyable(app, {
          name: `model-native-command-${runtime.id}`,
          text: INSTALL_TOOLS,
          copyTitle: "Copy Command",
        }),
    );
  });
