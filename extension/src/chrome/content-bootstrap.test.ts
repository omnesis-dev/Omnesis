// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { expect, it, vi } from "vitest";
import { bootstrapContent } from "./content-bootstrap.js";
it("does not create duplicate controllers even during first bootstrap", () => {
  const host = {};
  const duplicate = vi.fn();
  const start = vi.fn(() => bootstrapContent(host, { id: "current-runtime" }, duplicate));
  bootstrapContent(host, { id: "current-runtime" }, start);
  bootstrapContent(host, { id: "current-runtime" }, duplicate);
  expect(start).toHaveBeenCalledTimes(1);
  expect(duplicate).not.toHaveBeenCalled();
});
it.each([false, "throw"])("replaces an invalid previous generation: %s", (invalid) => {
  const host = {
    __omnesisCaptureAliveV1: () => {
      if (invalid === "throw") throw new Error("Extension context invalidated");
      return false;
    },
  };
  const start = vi.fn();
  bootstrapContent(host, { id: "current-runtime" }, start);
  expect(start).toHaveBeenCalledTimes(1);
});
it("does not prevent retry after failed startup", () => {
  const host = {};
  expect(() =>
    bootstrapContent(host, { id: "current-runtime" }, () => {
      throw new Error("startup failed");
    }),
  ).toThrow();
  const retry = vi.fn();
  bootstrapContent(host, { id: "current-runtime" }, retry);
  expect(retry).toHaveBeenCalledTimes(1);
});

it("keeps the exact previous runtime binding when a new bundle is injected", () => {
  const host = {};
  const oldRuntime: { id?: string } = { id: "previous" };
  const oldStart = vi.fn();
  const nextStart = vi.fn();
  bootstrapContent(host, oldRuntime, oldStart);
  oldRuntime.id = undefined;
  bootstrapContent(host, { id: "current" }, nextStart);
  bootstrapContent(host, { id: "current" }, nextStart);
  expect(oldStart).toHaveBeenCalledTimes(1);
  expect(nextStart).toHaveBeenCalledTimes(1);
});

it("runs two controllers with different markers side by side", () => {
  const host = {};
  const capture = vi.fn();
  const portal = vi.fn();
  bootstrapContent(host, { id: "current" }, capture);
  bootstrapContent(host, { id: "current" }, portal, "__omnesisPortalAliveV1");
  expect(capture).toHaveBeenCalledTimes(1);
  expect(portal).toHaveBeenCalledTimes(1);
});
