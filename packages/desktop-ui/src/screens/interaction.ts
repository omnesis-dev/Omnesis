// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children } from "../runtime/element.js";
import type { LifecycleInteraction } from "../app/lifecycle.js";
import type { Session } from "../app/session.js";

export function interactionTitle(interaction: LifecycleInteraction): string {
  switch (interaction.kind) {
    case "chooseGateway":
      if (interaction.choices?.length !== 1) return "Choose your library";
      return interaction.choices[0]!.online === false
        ? "Your library is offline"
        : "We found your library";
    case "compareCode":
      return "Check that the codes match";
    default:
      return "Omnesis needs your answer";
  }
}

/** A question from an operation under way, with its answers at the side its container uses. */
export function interactionContent(
  session: Session,
  interaction: LifecycleInteraction,
  answers: "start" | "end",
): Children {
  const choices = interaction.choices ?? [];
  const compares = interaction.kind === "compareCode";
  return ui.stack(
    { gap: "loose" },
    interaction.message && ui.text({ name: "runtime-prompt-message", text: interaction.message }),
    choices.some((choice) => choice.online === false) &&
      ui.text({
        text: "To use an offline library, wake the computer that keeps it and sign in again.",
      }),
    choices.length > 0 &&
      ui.group(
        {},
        choices.map((choice) =>
          ui.row({
            name: `runtime-prompt-choice-${choice.id}`,
            title: choice.name,
            icon: { symbol: "library" },
            ...(choice.online === false
              ? { value: "Offline", disabled: true }
              : choices.length === 1
                ? { value: "Connect" }
                : {}),
            onActivate: () => session.answer(interaction, choice.id),
          }),
        ),
      ),
    interaction.kind === "chooseGateway" &&
      interaction.canCreateSeparate === true &&
      ui.button({
        name: "create-separate-library",
        title: "Create a Separate Library Instead…",
        style: "link",
        onActivate: () => session.answer(interaction, "createSeparate"),
      }),
    compares &&
      interaction.code !== undefined && [
        ui.code({
          name: "comparison-code",
          text: interaction.code,
          label: "Comparison code",
          compare: true,
        }),
        ui.text({
          tone: "secondary",
          text: "Approve only if your other device shows the same code.",
        }),
      ],
    ui.stack(
      { direction: "horizontal", gap: "normal", justify: answers },
      ui.button({
        name: "runtime-prompt-cancel",
        title: "Cancel",
        onActivate: () => session.refuse(interaction),
      }),
      compares &&
        ui.button({
          name: "runtime-prompt-approve",
          title: "The Codes Match",
          style: "suggested",
          onActivate: () => session.answer(interaction, "approve"),
        }),
    ),
  );
}
