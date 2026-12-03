// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  assertNodeRuntimeSupported as assertStartupNode,
  SUPPORTED_NODE_RANGE as STARTUP_NODE_RANGE,
} from "@omnesis/core/runtime-node";
import { describe, expect, test } from "vitest";
import { createRequire } from "node:module";
import {
  assertNodeRuntimeSupported,
  assertNativeRuntimeSupported,
  SUPPORTED_NODE_RANGE,
} from "../native-runtime-preflight.mjs";

const require = createRequire(new URL("../../packages/cli/package.json", import.meta.url));
const { satisfies } = require("semver");

describe("native runtime preflight", () => {
  test("rejects glibc below the native binding floor", () => {
    expect(() => assertNativeRuntimeSupported({ platform: "linux", glibcVersion: "2.34" })).toThrow(
      /glibc 2\.34 is too old/,
    );
  });

  test("accepts the boundary, newer glibc, macOS, and musl", () => {
    expect(() =>
      assertNativeRuntimeSupported({ platform: "linux", glibcVersion: "2.35" }),
    ).not.toThrow();
    expect(() =>
      assertNativeRuntimeSupported({ platform: "linux", glibcVersion: "3.0" }),
    ).not.toThrow();
    expect(() =>
      assertNativeRuntimeSupported({ platform: "darwin", glibcVersion: undefined }),
    ).not.toThrow();
    expect(() =>
      assertNativeRuntimeSupported({ platform: "linux", glibcVersion: undefined }),
    ).not.toThrow();
  });

  test("rejects a malformed glibc report", () => {
    expect(() => assertNativeRuntimeSupported({ platform: "linux", glibcVersion: "2." })).toThrow(
      /Could not read the host glibc version/,
    );
  });
});

describe("Node runtime preinstall", () => {
  test("startup and installation share the supported runtime contract", () => {
    expect(SUPPORTED_NODE_RANGE).toBe(STARTUP_NODE_RANGE);
    for (const version of [
      "24.21.0",
      "24.22.0",
      "24.22.1",
      "24.23.0",
      "25.0.0",
      "26.12.0",
      "26.12.1",
      "27.0.0",
    ]) {
      const accepted = (check) => {
        try {
          check(version);
          return true;
        } catch {
          return false;
        }
      };
      const expected = satisfies(version, SUPPORTED_NODE_RANGE);
      expect(accepted(assertNodeRuntimeSupported)).toBe(expected);
      expect(accepted(assertStartupNode)).toBe(expected);
    }
  });
  test.each(["24.0.0", "24.21.0", "24.22.0", "25.0.0", "26.12.0", "24.22.1-rc.1", "garbage"])(
    "refuses unsupported Node %s without dependency imports",
    (version) => {
      expect(() => assertNodeRuntimeSupported(version)).toThrow(
        `requires Node ${SUPPORTED_NODE_RANGE}`,
      );
    },
  );
  test.each(["24.22.1", "24.23.0", "26.12.1", "26.13.0", "27.0.0"])(
    "accepts qualified Node %s",
    (version) => {
      expect(() => assertNodeRuntimeSupported(version)).not.toThrow();
    },
  );
});
