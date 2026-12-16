// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Heap for one TypeScript compiler process. The largest programs (a package's
 * suite config that pulls in the whole gateway) need more than Node's default
 * limit, which on a CI runner is about 4 GiB.
 */
export const COMPILER_HEAP_MB = 8192;

/** The Node arguments that start a compiler with {@link COMPILER_HEAP_MB}. */
export function compilerNodeArgs() {
  return [`--max-old-space-size=${COMPILER_HEAP_MB}`];
}
