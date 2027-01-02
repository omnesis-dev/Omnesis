// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A decision request the server answered with an error status. */
export class DecisionHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly inputTooLarge = status === 413,
  ) {
    super(message);
    this.name = "DecisionHttpError";
  }
}

/** A token count made locally, before evaluation. */
export class DecisionContextLimitError extends Error {}

/** Never infer this from a thrown message, which may quote the input. */
export function isDecisionInputTooLarge(error: unknown): boolean {
  return (
    error instanceof DecisionContextLimitError ||
    (error instanceof DecisionHttpError && error.inputTooLarge)
  );
}
