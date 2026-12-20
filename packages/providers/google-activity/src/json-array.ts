// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Splits a JSON document whose top level is an array into its elements,
 * without holding the document in memory.
 *
 * An activity export is one array of records and can run to hundreds of
 * megabytes for a long-lived account, so it is read as a stream and each
 * record is parsed on its own. Only the structure needed to find element
 * boundaries is tracked: nesting depth, and whether the reader is inside a
 * string.
 */
export class JsonArraySplitter {
  private depth = 0;
  private inString = false;
  private escaped = false;
  private started = false;
  private finished = false;
  private current: string[] = [];
  private currentLength = 0;
  private collecting = false;

  /**
   * @param onElement Receives each element's JSON text.
   * @param maxElementChars An element longer than this is dropped and counted
   *   by `onOversized` instead of being buffered without limit.
   */
  constructor(
    private readonly onElement: (json: string) => void,
    private readonly maxElementChars: number,
    private readonly onOversized: () => void,
  ) {}

  /** Whether the document's first significant character was `[`. */
  get sawArray(): boolean {
    return this.started;
  }

  write(chunk: string): void {
    if (this.finished) return;
    let segmentStart = this.collecting ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i] as string;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (!this.started) {
        if (ch === "[") this.started = true;
        else if (!/\s/u.test(ch) && ch !== "\uFEFF") {
          // Not an array: nothing in this document is an element.
          this.finished = true;
          return;
        }
        continue;
      }
      if (this.depth === 0) {
        if (ch === "]") {
          this.finished = true;
          return;
        }
        if (ch === '"') {
          // A bare string element: skipped, but its contents must not be
          // read as structure.
          this.inString = true;
          continue;
        }
        // Only objects and arrays are elements worth handing on; separators
        // and bare scalars are passed over.
        if (ch !== "{" && ch !== "[") continue;
        this.collecting = true;
        segmentStart = i;
      }
      if (ch === '"') {
        this.inString = true;
      } else if (ch === "{" || ch === "[") {
        this.depth++;
      } else if (ch === "}" || ch === "]") {
        this.depth--;
        if (this.depth === 0) {
          this.take(chunk.slice(segmentStart, i + 1));
          this.emit();
          segmentStart = -1;
        }
      }
    }
    if (this.collecting && segmentStart >= 0) this.take(chunk.slice(segmentStart));
  }

  private take(text: string): void {
    this.currentLength += text.length;
    if (this.currentLength <= this.maxElementChars) this.current.push(text);
  }

  private emit(): void {
    const oversized = this.currentLength > this.maxElementChars;
    const json = oversized ? "" : this.current.join("");
    this.current = [];
    this.currentLength = 0;
    this.collecting = false;
    if (oversized) this.onOversized();
    else this.onElement(json);
  }
}
