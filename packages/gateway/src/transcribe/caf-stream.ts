// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Lay a CAF file out so a decoder that cannot seek can read it from stdin.
 *
 * - CAF permits the packet table after the audio data; ffmpeg cannot seek
 *   ahead to read it on a pipe, so the table is moved before the data.
 * - Core Audio pads its files with `free` chunks, which carry no content;
 *   ffmpeg loses its place at one on a pipe, so they are left out.
 *
 * Every other chunk and all audio bytes are preserved, and recordings stay in
 * memory. Unknown/truncated layouts go to the decoder unchanged so it owns
 * format errors.
 */
export function streamableCaf(bytes: Uint8Array): Uint8Array {
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (input.length < 8 || input.toString("ascii", 0, 4) !== "caff" || input.readUInt16BE(4) !== 1) {
    return bytes;
  }
  const chunks: { kind: string; bytes: Buffer }[] = [];
  let offset = 8;
  while (offset < input.length) {
    if (input.length - offset < 12) return bytes;
    const size = input.readBigInt64BE(offset + 4);
    if (size < 0 || size > BigInt(input.length - offset - 12)) return bytes;
    const end = offset + 12 + Number(size);
    const kind = input.toString("ascii", offset, offset + 4);
    chunks.push({ kind, bytes: input.subarray(offset, end) });
    offset = end;
  }
  const kept = chunks.filter((chunk) => chunk.kind !== "free");
  const data = kept.filter((chunk) => chunk.kind === "data");
  const tables = kept.filter((chunk) => chunk.kind === "pakt");
  if (data.length !== 1 || tables.length > 1) return bytes;
  const tableIsLate = tables.length === 1 && kept.indexOf(tables[0]) > kept.indexOf(data[0]);
  if (!tableIsLate && kept.length === chunks.length) return bytes;
  const ordered = kept.filter((chunk) => chunk !== tables[0]);
  ordered.splice(ordered.indexOf(data[0]), 0, ...tables);
  return Buffer.concat([input.subarray(0, 8), ...ordered.map((chunk) => chunk.bytes)]);
}
