// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Preload for worker threads that run from source on Node's own type
// stripping. It maps the relative `.js` specifiers of a `.ts` file to the
// `.ts` files they name, which is all such a worker needs from a loader; tsx
// would add tens of megabytes to every thread.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fromSource = /^\.{1,2}\/.*\.js$/.test(specifier) && context.parentURL?.endsWith(".ts");
    return nextResolve(fromSource ? specifier.replace(/\.js$/, ".ts") : specifier, context);
  },
});
