// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The real Apple Speech program on a real Mac. Opt-in, because it needs
 * macOS 26 with its command line tools and may download a language model:
 *
 *   OMNESIS_APPLE_SPEECH_TEST=1 npm run test:unit:vitest -- \
 *     packages/gateway/src/transcribe/apple-speech.integration.test.ts
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { AppleSpeechTranscriber, appleSpeechProblem } from "./apple-speech-transcriber.js";

const run = process.env.OMNESIS_APPLE_SPEECH_TEST === "1" ? test : test.skip;

const PEOPLE = ["The gardener", "My neighbour", "The train driver", "Our teacher", "The baker"];
const ACTIONS = ["repaired", "painted", "described", "borrowed", "photographed", "cleaned"];
const THINGS = ["the wooden bridge", "a blue bicycle", "the kitchen window", "an enormous map"];
const TIMES = ["on Monday morning", "after lunch", "during the winter", "near the river"];

const words = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];

run(
  "hears nearly every word of a recording several minutes long",
  async () => {
    expect(await appleSpeechProblem()).toBeNull();
    const text = Array.from(
      { length: 60 },
      (_, i) =>
        `${PEOPLE[i % 5]} ${ACTIONS[(i * 5) % 6]} ${THINGS[(i * 3) % 4]} ${TIMES[(i >> 2) % 4]}.`,
    ).join(" ");
    const dir = mkdtempSync(join(tmpdir(), "omnesis-apple-speech-test-"));
    const speech = new AppleSpeechTranscriber();
    try {
      const file = join(dir, "speech.wav");
      execFileSync("say", ["-v", "Samantha", "-o", file, "--data-format=LEI16@16000", text]);
      const result = await speech.transcribe(readFileSync(file), "audio/wav", { language: "en" });
      expect(result.durationSec).toBeGreaterThan(120);
      expect(result.language).toBe("en");
      expect(words(result.text).length).toBeGreaterThan(words(text).length * 0.9);
      expect(result.segments!.length).toBeGreaterThan(10);
    } finally {
      await speech.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120_000,
);
