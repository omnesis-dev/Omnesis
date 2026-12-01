// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { commitQueries, commitSelection, parseAuthors, selectionKey } from "./commit-selection.js";

describe("parseAuthors", () => {
  it("reads logins and emails without duplicates, keeping an email's case", () => {
    expect(
      parseAuthors("Maya-Reeves, Maya@example.org, maya-reeves, maya@EXAMPLE.org", undefined),
    ).toEqual(["Maya@example.org", "maya-reeves"]);
    expect(parseAuthors(["jlopez-dev"], undefined)).toEqual(["jlopez-dev"]);
    expect(parseAuthors("", undefined)).toBeUndefined();
    expect(parseAuthors(undefined, undefined)).toBeUndefined();
  });

  it("resolves `me` to this account's login", () => {
    expect(parseAuthors("me", "Maya-Reeves")).toEqual(["maya-reeves"]);
    expect(parseAuthors("ME, jamie@example.org", "maya-reeves")).toEqual([
      "jamie@example.org",
      "maya-reeves",
    ]);
  });

  it("refuses a filter that parses to nothing instead of widening to every author", () => {
    expect(() => parseAuthors("-bad-, two words", undefined)).toThrow(/no valid login or email/);
    expect(() => parseAuthors("me", undefined)).toThrow(/no valid login or email/);
    expect(parseAuthors("-bad-, jlopez-dev", undefined)).toEqual(["jlopez-dev"]);
  });
});

describe("commitSelection", () => {
  it("reads nested params or a flat config, and defaults to every commit on the default branch", () => {
    expect(commitSelection(undefined, "maya-reeves")).toEqual({});
    expect(commitSelection({ params: { branches: "default" } }, undefined)).toEqual({});
    expect(commitSelection({ params: { authors: "me", branches: "all" } }, "maya-reeves")).toEqual({
      authors: ["maya-reeves"],
      allBranches: true,
    });
    expect(commitSelection({ authors: "jlopez-dev" }, undefined)).toEqual({
      authors: ["jlopez-dev"],
    });
  });

  it("keys the default selection as empty, so an unset cursor matches it", () => {
    expect(selectionKey(undefined)).toBe("");
    expect(selectionKey({})).toBe("");
    expect(selectionKey({ authors: ["a"] })).not.toBe(selectionKey({ authors: ["b"] }));
    expect(selectionKey({ allBranches: true })).not.toBe("");
  });
});

describe("commitQueries", () => {
  it("crosses each branch with each author", () => {
    expect(commitQueries(undefined, undefined)).toEqual([{}]);
    expect(commitQueries({ authors: ["a", "b"] }, undefined)).toEqual([
      { author: "a" },
      { author: "b" },
    ]);
    expect(commitQueries({ authors: ["a"] }, ["main", "topic"])).toEqual([
      { branch: "main", author: "a" },
      { branch: "topic", author: "a" },
    ]);
    // A repository with no branches has nothing to list.
    expect(commitQueries({ allBranches: true }, [])).toEqual([]);
  });
});
