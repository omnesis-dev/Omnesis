// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Gallery } from "../src/gallery/gallery.js";
import { serve } from "../src/serve.js";

// Speaks the application protocol on standard input and output, with no library behind it.
await serve(
  {
    input: process.stdin,
    output: process.stdout,
    onError: (error) => process.stderr.write(`${error instanceof Error ? error.stack : error}\n`),
  },
  (runtime) => new Gallery(runtime),
);
