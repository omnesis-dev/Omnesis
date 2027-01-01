// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Reads protobuf fields by number, for the messages Notes stores without a published schema. */

/**
 * Protobuf wire types
 */
const WIRE_VARINT = 0;
const WIRE_64BIT = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_32BIT = 5;

interface ProtoField {
  fieldNumber: number;
  wireType: number;
  value: Buffer | number | bigint;
}

/**
 * Parse a protobuf varint from the buffer at the given offset.
 * Returns [value, bytesRead]. Only the low 32 bits of a longer value are kept.
 */
function readVarint(buf: Buffer, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let bytesRead = 0;

  while (offset < buf.length) {
    const byte = buf[offset++];
    bytesRead++;
    if (shift < 32) result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 63) throw new Error("Varint too long");
  }

  return [result >>> 0, bytesRead];
}

/**
 * Parse all top-level fields from a protobuf message buffer.
 */
function parseProtoFields(buf: Buffer): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;

  while (offset < buf.length) {
    const [tag, tagBytes] = readVarint(buf, offset);
    offset += tagBytes;

    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x7;

    if (fieldNumber === 0) break;

    switch (wireType) {
      case WIRE_VARINT: {
        const [value, valueBytes] = readVarint(buf, offset);
        offset += valueBytes;
        fields.push({ fieldNumber, wireType, value });
        break;
      }
      case WIRE_64BIT: {
        const value = buf.subarray(offset, offset + 8);
        offset += 8;
        fields.push({ fieldNumber, wireType, value: Buffer.from(value) });
        break;
      }
      case WIRE_LENGTH_DELIMITED: {
        const [length, lengthBytes] = readVarint(buf, offset);
        offset += lengthBytes;
        const value = buf.subarray(offset, offset + length);
        offset += length;
        fields.push({ fieldNumber, wireType, value: Buffer.from(value) });
        break;
      }
      case WIRE_32BIT: {
        const value = buf.subarray(offset, offset + 4);
        offset += 4;
        fields.push({ fieldNumber, wireType, value: Buffer.from(value) });
        break;
      }
      default:
        // Unknown wire type — can't continue parsing
        return fields;
    }
  }

  return fields;
}

/**
 * Get a nested submessage by following a path of field numbers.
 * e.g., getNestedMessage(buf, [2, 3]) gets field 2 then field 3 within it.
 */
export function getNestedMessage(buf: Buffer, path: number[]): Buffer | null {
  let current = buf;

  for (const fieldNum of path) {
    const fields = parseProtoFields(current);
    const field = fields.find(
      (f) => f.fieldNumber === fieldNum && f.wireType === WIRE_LENGTH_DELIMITED,
    );
    if (!field || !(field.value instanceof Buffer)) return null;
    current = field.value;
  }

  return current;
}

/**
 * Get a varint field value from a protobuf buffer.
 */
export function getVarintField(buf: Buffer, fieldNumber: number): number | null {
  const fields = parseProtoFields(buf);
  const field = fields.find((f) => f.fieldNumber === fieldNumber && f.wireType === WIRE_VARINT);
  return field ? (field.value as number) : null;
}

/**
 * Get a string field from a protobuf buffer.
 */
export function getStringField(buf: Buffer, fieldNumber: number): string | null {
  const fields = parseProtoFields(buf);
  const field = fields.find(
    (f) => f.fieldNumber === fieldNumber && f.wireType === WIRE_LENGTH_DELIMITED,
  );
  if (!field || !(field.value instanceof Buffer)) return null;
  return field.value.toString("utf-8");
}

/**
 * Get all length-delimited fields with a given field number.
 */
export function getAllLengthFields(buf: Buffer, fieldNumber: number): Buffer[] {
  const fields = parseProtoFields(buf);
  return fields
    .filter(
      (f) =>
        f.fieldNumber === fieldNumber &&
        f.wireType === WIRE_LENGTH_DELIMITED &&
        f.value instanceof Buffer,
    )
    .map((f) => f.value as Buffer);
}

/**
 * Get a double stored as a 64-bit field.
 */
export function getDoubleField(buf: Buffer, fieldNumber: number): number | null {
  const field = parseProtoFields(buf).find(
    (f) => f.fieldNumber === fieldNumber && f.wireType === WIRE_64BIT,
  );
  return field && field.value instanceof Buffer && field.value.length === 8
    ? field.value.readDoubleLE(0)
    : null;
}
