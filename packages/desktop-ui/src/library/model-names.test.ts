// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { notResponding, plainName, providerName } from "./model-names.js";

it("names a service the way its owner knows it", () => {
  expect(providerName("Codex (ChatGPT)")).toBe("ChatGPT");
  expect(providerName("Local")).toBe("Private model");
  expect(providerName("HTTP")).toBe("Your own server");
  expect(providerName("Example (API)")).toBe("Example");
});

it("leaves out what a model's name says about its service", () => {
  expect(plainName("Example Large (API)")).toBe("Example Large");
  expect(plainName("(unnamed)")).toBe("(unnamed)");
});

it("says which chosen model does not respond", () => {
  const model = { modelName: "Larch 2 (fast)", providerLabel: "Example AI" };
  expect(notResponding(model)).toBe("Larch 2 from Example AI isn’t responding.");
  expect(notResponding({ ...model, providerLabel: "http" })).toBe("Larch 2 isn’t responding.");
  expect(notResponding({ ...model, modelName: "" })).toBe("Example AI isn’t responding.");
});
