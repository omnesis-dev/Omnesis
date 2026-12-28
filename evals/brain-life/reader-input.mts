// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

export const readerStages = ["answer", "verify", "ordered", "timeline", "scope", "cases"] as const;
export type ReaderStage = (typeof readerStages)[number];
export function isReaderStage(stage: string): stage is ReaderStage {
  return readerStages.some((s) => s === stage);
}
type Input = { id: string; packet: string[][] };

/** Compare two presentations of exactly the same originals. A label stays
 * with its source so all quote, proof and cost checks can run unchanged.
 * Leave a mixed or undated packet in search order. */
export function orderByRecord<T extends Input>(input: T) {
  const times = input.packet.map((row) => Date.parse(row[1] ?? ""));
  if (!times.every(Number.isFinite)) return input;
  const positions = input.packet.map((_, i) => i).sort((a, b) => times[a]! - times[b]!);
  return { ...input, packet: positions.map((i) => input.packet[i]!) };
}

/** One presentation rule for sending, replaying and comparing. Evidence
 * labels are never renumbered. The judge sees original packet order. */
export function readerInput<T extends Input>(stage: ReaderStage, input: T) {
  return stage === "answer" || stage === "verify" ? input : orderByRecord(input);
}

/** This receipt binds a run to both the submission and the exact inputs.
 * Equality across runs is measured on the presented JSON, not this digest. */
export function readerBinding(
  stage: ReaderStage,
  packetSha256: string,
  answerSha256: string,
  packets: readonly { input: Input }[],
) {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([stage, packetSha256, answerSha256]));
  for (const { input } of packets) hash.update("\n" + JSON.stringify(readerInput(stage, input)));
  return { stage, answerSha256, bindingSha256: hash.digest("hex") };
}
export type ReaderBinding = ReturnType<typeof readerBinding>;
