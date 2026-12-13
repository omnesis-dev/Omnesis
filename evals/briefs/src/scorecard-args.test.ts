// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { FROZEN_ARC_SEED } from "../../../packages/collector/src/e2e/briefs-arcs.js";
import { parseScorecardArgs } from "./scorecard-args.js";

describe("parseScorecardArgs", () => {
  test("defaults: scripted backend, perfect script, frozen seed", () => {
    expect(parseScorecardArgs([])).toEqual({
      backend: "scripted",
      script: "perfect",
      seed: FROZEN_ARC_SEED,
      iter: "-",
      out: "evals/briefs/scorecard.json",
      model: null,
      url: null,
    });
  });

  test("parses every flag", () => {
    expect(
      parseScorecardArgs([
        "--backend",
        "scripted",
        "--script",
        "saboteur",
        "--seed",
        "42",
        "--iter",
        "13",
        "--out",
        "custom.json",
      ]),
    ).toMatchObject({
      backend: "scripted",
      script: "saboteur",
      seed: 42,
      iter: "13",
      out: "custom.json",
    });
    expect(parseScorecardArgs(["--backend", "deepseek", "--model", "some-model"])).toMatchObject({
      backend: "deepseek",
      model: "some-model",
      url: null,
    });
    expect(
      parseScorecardArgs([
        "--backend",
        "http",
        "--url",
        "http://127.0.0.1:8080/v1",
        "--model",
        "qwen3-8b",
      ]),
    ).toMatchObject({
      backend: "http",
      url: "http://127.0.0.1:8080/v1",
      model: "qwen3-8b",
    });
  });

  test("rejects unknown flags, bad values, missing values, and invalid lane combinations", () => {
    expect(() => parseScorecardArgs(["--bogus"])).toThrow(/unknown argument/);
    expect(() => parseScorecardArgs(["--backend", "local"])).toThrow(/scripted, deepseek, or http/);
    expect(() => parseScorecardArgs(["--script", "chaotic"])).toThrow(/perfect or saboteur/);
    expect(() => parseScorecardArgs(["--seed", "many"])).toThrow(/integer/);
    expect(() => parseScorecardArgs(["--iter"])).toThrow(/requires a value/);
    expect(() => parseScorecardArgs(["--backend", "deepseek", "--script", "perfect"])).toThrow(
      /scripted-lane switch/,
    );
    expect(() =>
      parseScorecardArgs([
        "--backend",
        "http",
        "--url",
        "http://127.0.0.1:8080/v1",
        "--model",
        "qwen3-8b",
        "--script",
        "perfect",
      ]),
    ).toThrow(/scripted-lane switch/);
    expect(() =>
      parseScorecardArgs(["--backend", "scripted", "--url", "http://127.0.0.1:8080/v1"]),
    ).toThrow(/only valid with --backend http/);
    expect(() => parseScorecardArgs(["--backend", "http", "--model", "qwen3-8b"])).toThrow(
      /requires --url/,
    );
    expect(() =>
      parseScorecardArgs(["--backend", "http", "--url", "http://127.0.0.1:8080/v1"]),
    ).toThrow(/requires --model/);
    expect(() =>
      parseScorecardArgs(["--backend", "http", "--url", "not-a-url", "--model", "qwen3-8b"]),
    ).toThrow(/valid http\(s\) URL/);
    expect(() =>
      parseScorecardArgs([
        "--backend",
        "http",
        "--url",
        "ftp://127.0.0.1/v1",
        "--model",
        "qwen3-8b",
      ]),
    ).toThrow(/http or https/);
  });
});
