// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Reading an enrolment clip — someone reading a passage aloud — into the one
 * voice it holds. Shared by the owner's voice and the voices of others the
 * owner enrols: the clip is separated like a recording's chunk, its main voice
 * is summarised into one mean vector, and nothing else of it is kept.
 */

import { createLogger } from "@omnesis/core";
import { meanVoice } from "./voices/voices.js";
import type { SeparatedVoices, VoiceSeparator } from "./voices/voices.js";

const log = createLogger("gateway:recordings");

/** Whether enrolled voices are recognised; `off` also deletes them. */
export type VoiceSetting = "off" | "match";

/** The least speech an enrolment clip must hold. */
export const MIN_ENROLMENT_SPEECH_MS = 20_000;
/** The share of a clip's speech its main voice must hold to be enrolled. */
const ENROLMENT_MAIN_VOICE_SHARE = 0.8;

/** Why a clip cannot be enrolled. */
export type ClipRefusal =
  /** No voice separator is ready, or it failed to group the clip. */
  | { kind: "unavailable" }
  /** The audio could not be read. */
  | { kind: "unreadable" }
  /** Too little speech; `speechMs` is what the clip held. */
  | { kind: "too-short"; speechMs: number }
  /** No one voice holds most of the clip. */
  | { kind: "several-voices" };

/**
 * Read an enrolment clip into one voice: the mean vector of its main voice and
 * how long that voice speaks. A stray window of someone else, or of noise, is
 * left out; a clip whose main voice holds less than
 * `ENROLMENT_MAIN_VOICE_SHARE` of its speech, or less than
 * `MIN_ENROLMENT_SPEECH_MS`, is refused. `stillCurrent` is asked after each
 * slow step; once it answers false the clip is `unavailable` and nothing more
 * is read.
 */
export async function readEnrolmentClip(
  separator: VoiceSeparator,
  audio: Uint8Array,
  mimeType: string,
  stillCurrent: () => boolean = () => true,
): Promise<{ kind: "voice"; vector: Float32Array; speechMs: number } | ClipRefusal> {
  let separated: SeparatedVoices;
  try {
    separated = await separator.separate(audio, mimeType);
  } catch (err) {
    log.warn(`Voice enrolment not read: ${err instanceof Error ? err.message : String(err)}`);
    return { kind: "unreadable" };
  }
  if (!stillCurrent()) return { kind: "unavailable" };
  const durations = separated.windows.map((w) => w.endMs - w.startMs);
  const total = durations.reduce((sum, d) => sum + d, 0);
  if (total < MIN_ENROLMENT_SPEECH_MS) return { kind: "too-short", speechMs: total };
  let labels: number[];
  try {
    labels = await separator.group(separated.vectors, durations);
  } catch (err) {
    log.warn(`Voice enrolment not grouped: ${err instanceof Error ? err.message : String(err)}`);
    return { kind: "unavailable" };
  }
  if (!stillCurrent()) return { kind: "unavailable" };
  const talk = new Map<number, number>();
  labels.forEach((l, i) => talk.set(l, (talk.get(l) ?? 0) + durations[i]!));
  const [main, mainMs] = [...talk].reduce((a, b) => (b[1] > a[1] ? b : a));
  if (mainMs < total * ENROLMENT_MAIN_VOICE_SHARE) return { kind: "several-voices" };
  if (mainMs < MIN_ENROLMENT_SPEECH_MS) return { kind: "too-short", speechMs: mainMs };
  return {
    kind: "voice",
    vector: meanVoice(separated.vectors.filter((_, i) => labels[i] === main)),
    speechMs: mainMs,
  };
}
