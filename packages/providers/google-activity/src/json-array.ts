// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A member name longer than this is cut; only short, known names are matched. */
const MAX_KEY_CHARS = 200;
/** How many arrays are remembered by name; an export's file holds a handful. */
const MAX_ARRAY_KEYS = 64;

/**
 * Splits a JSON document into the elements of its arrays, without holding the
 * document in memory.
 *
 * Two layouts are read: a document that is one array of records, and a
 * document that is one object whose members hold arrays of records (a GeoJSON
 * `features` list, a browser history under a named member). Each element is
 * handed on with the name of the member it was under, or `null` for a
 * top-level array.
 *
 * An export can run to hundreds of megabytes for a long-lived account, so it
 * is read as a stream and each record is parsed on its own. Only the structure
 * needed to find element boundaries is tracked: nesting depth, and whether the
 * reader is inside a string.
 */
export class JsonArraySplitter {
  private root: "none" | "array" | "object" = "none";
  private inArray = false;
  private readonly keys = new Set<string | null>();
  /** Depth inside the element being collected. */
  private depth = 0;
  /** Depth inside a top-level member that is an object, which is passed over. */
  private skipDepth = 0;
  private inString = false;
  private escaped = false;
  private finished = false;
  private capturingKey = false;
  private keyBuffer = "";
  private lastString: string | null = null;
  private key: string | null = null;
  private current: string[] = [];
  private currentLength = 0;
  private collecting = false;

  /**
   * @param onElement Receives each element's JSON text and the member it was under.
   * @param maxElementChars An element longer than this is dropped and counted
   *   by `onOversized` instead of being buffered without limit.
   */
  constructor(
    private readonly onElement: (json: string, key: string | null) => void,
    private readonly maxElementChars: number,
    private readonly onOversized: () => void,
  ) {}

  /**
   * The member each array of the document sat under, `null` for a document
   * that is itself one. Empty when it held no array to read elements from.
   */
  get arrayKeys(): ReadonlySet<string | null> {
    return this.keys;
  }

  write(chunk: string): void {
    if (this.finished) return;
    let segmentStart = this.collecting ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i] as string;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') {
          this.inString = false;
          if (this.capturingKey) {
            this.capturingKey = false;
            this.lastString = this.keyBuffer;
          }
          continue;
        }
        if (this.capturingKey && this.keyBuffer.length < MAX_KEY_CHARS) this.keyBuffer += ch;
        continue;
      }
      if (this.root === "none") {
        if (ch === "[") {
          this.root = "array";
          this.inArray = true;
          this.keys.add(null);
        } else if (ch === "{") {
          this.root = "object";
        } else if (!/\s/u.test(ch) && ch !== "\uFEFF") {
          // Neither an array nor an object: nothing here is an element.
          this.finished = true;
          return;
        }
        continue;
      }
      if (!this.inArray) {
        // Between the members of the top-level object.
        if (this.skipDepth > 0) {
          if (ch === '"') this.inString = true;
          else if (ch === "{" || ch === "[") this.skipDepth++;
          else if (ch === "}" || ch === "]") this.skipDepth--;
        } else if (ch === '"') {
          // A member's name, or a string value; the last one read before an
          // array opens is that array's name.
          this.inString = true;
          this.capturingKey = true;
          this.keyBuffer = "";
        } else if (ch === "[") {
          this.inArray = true;
          this.key = this.lastString;
          if (this.keys.size < MAX_ARRAY_KEYS) this.keys.add(this.key);
        } else if (ch === "{") {
          this.skipDepth = 1;
        } else if (ch === "}") {
          this.finished = true;
          return;
        }
        continue;
      }
      if (this.depth === 0) {
        if (ch === "]") {
          if (this.root === "array") {
            this.finished = true;
            return;
          }
          this.inArray = false;
          continue;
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
    else this.onElement(json, this.root === "array" ? null : this.key);
  }
}
