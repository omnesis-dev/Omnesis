// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../runtime/element.js";
import type { Icon } from "../protocol/shapes.js";

const BADGE_SIZE = 24;

export interface NumberedStep {
  readonly text: string;
  readonly detail?: string;
  /** Ticked instead of numbered. */
  readonly done?: boolean;
  /** What the step needs, under its words. */
  readonly content?: Children;
  /** The content takes the whole width, as text to copy does. */
  readonly fills?: boolean;
}

/** The round number of a step. */
export const stepNumber = (number: number): Icon => ({
  monogram: String(number),
  tint: "accent",
});

/** What to do, in order, on the surface that is already there. */
export const numbered = (steps: readonly (string | NumberedStep)[]): UiNode =>
  ui.stack(
    {},
    steps.flatMap((step, index) => {
      const { text, detail, done, content, fills }: NumberedStep =
        typeof step === "string" ? { text: step } : step;
      const line = ui.stack(
        { key: index, direction: "horizontal", align: "start" },
        ui.icon({
          icon: done ? { symbol: "check", tint: "mint" } : stepNumber(index + 1),
          size: BADGE_SIZE,
          description: done ? `Step ${index + 1}, done` : `Step ${index + 1}`,
        }),
        ui.stack(
          { gap: "tight", align: fills ? undefined : "start" },
          ui.text({ text }),
          detail && ui.text({ text: detail, tone: "secondary" }),
          content,
        ),
      );
      return index === 0 ? [line] : [ui.divider({ key: `before-${index}` }), line];
    }),
  );

/** What to do, in order, in a card of its own. */
export const numberedCard = (steps: readonly (string | NumberedStep)[], name?: string): UiNode =>
  ui.card({ name, padded: true }, numbered(steps));
