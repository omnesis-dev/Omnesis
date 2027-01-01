// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The transcript Notes stores with an audio recording.
 *
 * Notes keeps it on the recording's own row, in `ZMERGEABLEDATA1`, as a
 * protobuf of objects that refer to each other by position. The root holds the
 * objects (field 3), the names of their keys (4) and the names of their types
 * (5). The recording lists its takes, each take holds a set of segments, and a
 * segment is one recognised word with its time. Apple publishes none of this,
 * so anything unexpected reads as no transcript.
 */

import { gunzipSync } from "node:zlib";
import { createLogger, toErrorMessage } from "@omnesis/core";
import {
  getAllLengthFields,
  getDoubleField,
  getNestedMessage,
  getStringField,
  getVarintField,
} from "./protobuf.js";

const log = createLogger("apple-notes:transcript");

const RECORDING_TYPE = "com.apple.notes.ICTTAudioRecording";
const MAX_BLOB_BYTES = 64 * 1024 * 1024;

/** The objects of one blob, and the ways one refers to another. */
class ObjectTable {
  private readonly objects: Buffer[];
  private readonly keys: string[];
  private readonly types: string[];

  constructor(root: Buffer) {
    this.objects = getAllLengthFields(root, 3);
    this.keys = getAllLengthFields(root, 4).map((name) => name.toString("utf-8"));
    this.types = getAllLengthFields(root, 5).map((name) => name.toString("utf-8"));
  }

  ofType(type: string): Map<string, Buffer>[] {
    return this.objects
      .filter((object) => this.typeOf(object) === type)
      .map((object) => this.fieldsOf(object));
  }

  /** The object a reference points at. */
  follow(reference: Buffer | null | undefined): Buffer | null {
    const index = reference ? getVarintField(reference, 6) : null;
    return index === null ? null : (this.objects[index] ?? null);
  }

  /** An object's named values. */
  fieldsOf(object: Buffer | null): Map<string, Buffer> {
    const fields = new Map<string, Buffer>();
    const map = object && getNestedMessage(object, [13]);
    if (!map) return fields;
    for (const item of getAllLengthFields(map, 3)) {
      const key = this.keys[getVarintField(item, 1) ?? 0];
      const value = getNestedMessage(item, [2]);
      if (key !== undefined && value) fields.set(key, value);
    }
    return fields;
  }

  /** The value a register holds: a wrapped string or number. */
  register(reference: Buffer | undefined): Map<string, Buffer> {
    const register = this.follow(reference);
    const latest = register && getNestedMessage(register, [1, 2]);
    return this.fieldsOf(this.follow(latest));
  }

  private typeOf(object: Buffer): string | undefined {
    const map = getNestedMessage(object, [13]);
    return map ? this.types[getVarintField(map, 1) ?? 0] : undefined;
  }
}

/** The spoken text of a recording, one paragraph per take; null when none can be read. */
export function decodeNoteTranscript(blob: Buffer): string | null {
  try {
    const gzipped = blob[0] === 0x1f && blob[1] === 0x8b;
    const table = new ObjectTable(
      gzipped ? gunzipSync(blob, { maxOutputLength: MAX_BLOB_BYTES }) : blob,
    );
    const [recording] = table.ofType(RECORDING_TYPE);
    const takes = table.follow(recording?.get("fragments"));
    const list = takes && getNestedMessage(takes, [5]);
    if (!list) return null;
    const paragraphs = getAllLengthFields(list, 1).map((item) =>
      takeText(table, table.fieldsOf(table.follow(getNestedMessage(item, [2])))),
    );
    return paragraphs.filter((text) => text !== "").join("\n\n") || null;
  } catch (err) {
    log.debug(`A stored transcript could not be read: ${toErrorMessage(err)}`);
    return null;
  }
}

/** One take's words in the order they were said. The set itself is stored in no useful order. */
function takeText(table: ObjectTable, take: Map<string, Buffer>): string {
  const set = table.follow(take.get("transcript"));
  const members = set && getNestedMessage(set, [15, 2]);
  if (!members) return "";
  const words = getAllLengthFields(members, 1).map((member) => {
    const segment = table.fieldsOf(table.follow(getNestedMessage(member, [2])));
    const text = table.register(segment.get("text")).get("self");
    const time = table.register(segment.get("timestamp")).get("doubleValue");
    const at = time ? getDoubleField(time, 3) : null;
    if (!text || at === null) throw new Error("a segment without its text or time");
    return { text: getStringField(text, 4) ?? "", at };
  });
  return joinWords(words.sort((a, b) => a.at - b.at).map((word) => word.text));
}

/** Words usually carry their own leading space; one that does not gets it, unless it is punctuation. */
function joinWords(words: string[]): string {
  let text = "";
  for (const word of words) {
    const spaced = text === "" || /\s$/u.test(text) || /^[\s.,!?;:%)\]}…'’]/u.test(word);
    text += spaced ? word : ` ${word}`;
  }
  return text.trim();
}
