// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// `@omnesis/core` and this package load each other. A program that starts with
// core evaluates this package while core's own exports are not set yet, so
// nothing here may read one while its module loads.
import { AUDIO_TOO_LARGE } from "@omnesis/core";
import { expect, test } from "vitest";
import { ChatFileReader } from "./reader.js";

test("the reader loads in a program that starts with core", () => {
  expect(ChatFileReader).toBeTypeOf("function");
  expect(AUDIO_TOO_LARGE).toBeTypeOf("string");
});
