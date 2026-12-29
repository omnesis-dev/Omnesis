// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createInterface } from "node:readline";
import { App } from "./app/app.js";
import { recordUnexplained } from "./app/plain-failure.js";
import { parseFromApplication } from "./protocol/validate.js";
import { ui, type UiNode } from "./runtime/element.js";
import { ApplicationClosedError, parseHello, UiRuntime } from "./runtime/runtime.js";
import type { Hello } from "./protocol/host.js";
import type { Lifecycle } from "./app/lifecycle.js";
import type { Readable, Writable } from "node:stream";

interface Program {
  render(): UiNode;
  start(): void;
  close(): Promise<void>;
}

export interface ServeOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly onError: (error: unknown) => void;
  /** A line about what the application did, free of the owner's content, for diagnosing it. */
  readonly onNote?: ((line: string) => void) | undefined;
}

export interface ServeAppOptions extends ServeOptions {
  /** Where choices about the window are kept. */
  readonly preferencesPath?: string | undefined;
  /** Where what the owner is writing waits while the application opens itself again. */
  readonly handoverPath?: string | undefined;
}

/** Talks to one application over a pair of streams until it closes its side. */
export async function serve(
  options: ServeOptions,
  create: (runtime: UiRuntime, hello: Hello) => Program,
): Promise<void> {
  const lines = createInterface({ input: options.input, crlfDelay: Infinity });
  let program: Program | undefined;
  const runtime = new UiRuntime({
    channel: { send: (message) => void options.output.write(`${JSON.stringify(message)}\n`) },
    render: () => program?.render() ?? ui.divider({}),
    onError: options.onError,
    onNote: options.onNote,
  });
  options.output.on("error", () => lines.close());
  try {
    for await (const line of lines) {
      if (line === "") continue;
      if (!program) {
        program = create(runtime, parseHello(JSON.parse(line)));
        program.start();
        continue;
      }
      try {
        runtime.receive(parseFromApplication(JSON.parse(line)));
      } catch (error) {
        options.onError(error);
      }
    }
  } finally {
    await program?.close();
  }
}

/** Runs the whole application interface over the given lifecycle. */
export const serveApp = (options: ServeAppOptions, lifecycle: Lifecycle): Promise<void> => {
  const reported: ServeAppOptions = {
    ...options,
    onError: (error) => {
      // Quitting leaves requests unanswered, which is no fault.
      if (!(error instanceof ApplicationClosedError)) options.onError(error);
    },
  };
  recordUnexplained(reported.onError);
  return serve(reported, (runtime, hello) => new App(runtime, hello, lifecycle, reported));
};
