// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const BLOCK = 512;

const invalid = (): Error =>
  new Error("The download was incomplete or damaged. No copy was saved.");

const zeros = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

/** Checks that a tar archive arrives whole, from its framing alone. */
export class TarCompletion {
  readonly #header = Buffer.alloc(BLOCK);
  #headerBytes = 0;
  #payload = 0;
  #padding = 0;
  #zeroBlocks = 0;
  #trailing = 0;

  append(bytes: Uint8Array): void {
    let rest = bytes;
    while (rest.length > 0) {
      if (this.#zeroBlocks === 2) {
        if (!zeros(rest)) throw invalid();
        this.#trailing = (this.#trailing + rest.length) % BLOCK;
        return;
      }
      let count: number;
      if (this.#payload > 0) {
        count = Math.min(this.#payload, rest.length);
        this.#payload -= count;
      } else if (this.#padding > 0) {
        count = Math.min(this.#padding, rest.length);
        if (!zeros(rest.subarray(0, count))) throw invalid();
        this.#padding -= count;
      } else {
        count = Math.min(BLOCK - this.#headerBytes, rest.length);
        this.#header.set(rest.subarray(0, count), this.#headerBytes);
        this.#headerBytes += count;
        if (this.#headerBytes === BLOCK) this.#readHeader();
      }
      rest = rest.subarray(count);
    }
  }

  /** Fails unless the archive ended where it says it does. */
  finish(): void {
    const between = this.#headerBytes === 0 && this.#payload === 0 && this.#padding === 0;
    if (this.#zeroBlocks !== 2 || !between || this.#trailing !== 0) throw invalid();
  }

  #readHeader(): void {
    this.#headerBytes = 0;
    if (zeros(this.#header)) {
      this.#zeroBlocks++;
      return;
    }
    if (this.#zeroBlocks > 0) throw invalid();
    const checksum = this.#header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 0x20 : byte),
      0,
    );
    if (octal(this.#header.subarray(148, 156)) !== checksum) throw invalid();
    this.#payload = size(this.#header.subarray(124, 136));
    this.#padding = (BLOCK - (this.#payload % BLOCK)) % BLOCK;
  }
}

function octal(field: Uint8Array): number {
  const digits = Buffer.from(field)
    .toString("latin1")
    .replace(/^[\0 ]+|[\0 ]+$/g, "");
  if (!/^[0-7]*$/.test(digits)) throw invalid();
  return digits ? parseInt(digits, 8) : 0;
}

/** A size too large for octal digits is written as a binary number, marked by its first bit. */
function size(field: Uint8Array): number {
  if ((field[0]! & 0x80) === 0) return octal(field);
  if ((field[0]! & 0x40) !== 0) throw invalid();
  const value = field.reduce(
    (sum, byte, index) => sum * 256 + (index === 0 ? byte & 0x7f : byte),
    0,
  );
  if (!Number.isSafeInteger(value)) throw invalid();
  return value;
}
