// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setFlagsFromString } from "node:v8";

/**
 * Compiles JavaScript on the main thread, so that `process.exit()` always ends this process.
 *
 * `process.exit()` waits for V8's worker threads. A worker that is compiling can itself be waiting
 * for a garbage collection, which only the main thread can run, and then neither ever ends
 * (nodejs/node#67596). Node 24 has this defect, and Node 26 up to 26.15.0.
 *
 * Call this before loading the rest of a program that does one thing and exits. A service keeps
 * background compilation, which spares its main thread. This module may import only Node builtins.
 */
export function compileOnMainThread(setFlag: (flag: string) => void = setFlagsFromString): void {
  setFlag("--no-concurrent-sparkplug");
  // Maglev and TurboFan.
  setFlag("--no-concurrent-recompilation");
}
