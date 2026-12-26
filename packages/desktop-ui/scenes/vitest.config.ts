// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import shared from "../../../vitest.config.js";

// Runs the interface's tests and records every window they draw into OMNESIS_SCENES.
const config = mergeConfig(shared, defineConfig({}));
export default {
  ...config,
  test: {
    ...config.test,
    root: join(import.meta.dirname, "..", "..", ".."),
    include: ["packages/desktop-ui/src/**/*.test.ts"],
    setupFiles: [join(import.meta.dirname, "record.ts")],
  },
};
