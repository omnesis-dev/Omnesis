// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pins quo-calls' declared `documentEventProfile` to documents the real sync
 * path produces, and checks the rest of its descriptor's contract.
 */

import { describe, expect, test } from "vitest";
import {
  checkContractCompatibility,
  encodeSourceState,
  resolveSourceState,
  validateDocumentEventProfile,
} from "@omnesis/source-sdk";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { QuoClient } from "./client.js";
import { QuoCallsSource } from "./calls-source.js";
import { quoCallsStateSpec } from "./calls-state.js";
import {
  FAKE_API_KEY,
  FAKE_ORG_ID,
  FakeQuo,
  JAMIE,
  MAIN_LINE,
  MAYA,
  OWNER,
} from "./testing/fake-quo.js";
import quoProvider from "./index.js";
import type { DocumentMetadataFieldSpec } from "@omnesis/source-sdk";
import type { QuoCallsCursor } from "./calls-state.js";

const definition = quoProvider.sources.find((s) => s.id === "quo-calls")!;
const messages = quoProvider.sources.find((s) => s.id === "quo-messages")!;
const profile = definition.documentEventProfile!;

async function syncedDocuments() {
  const fake = new FakeQuo();
  fake.addContact({ firstName: "Maya", phones: [MAYA] });
  const answered = fake.addCall({ createdAt: "2026-10-14T09:00:00.000Z" });
  fake.setTranscript(answered.id, [
    { speaker: MAYA, text: "Hello." },
    { speaker: MAIN_LINE.phoneNumber, actorId: OWNER.id, text: "Hi there." },
  ]);
  fake.addCall({
    createdAt: "2026-10-14T10:00:00.000Z",
    status: "missed",
    answeredAt: null,
    answeredBy: null,
    duration: 0,
    summary: {
      status: "absent",
      type: null,
      summary: null,
      nextSteps: null,
      jobs: null,
      title: null,
    },
    voicemail: {
      id: "VMexample01",
      status: "completed",
      duration: 12,
      recordingUrl: null,
      transcript: "Call me back.",
    },
  });
  fake.addCall({
    createdAt: "2026-10-14T11:00:00.000Z",
    direction: "outgoing",
    answeredBy: null,
    initiatedBy: OWNER.id,
    aiHandled: "ai-agent",
    participants: [
      { phoneNumber: MAIN_LINE.phoneNumber, actorId: OWNER.id },
      { phoneNumber: MAYA, actorId: null },
      { phoneNumber: JAMIE, actorId: null },
    ],
  });
  const source = new QuoCallsSource({
    client: new QuoClient(FAKE_API_KEY, { fetchImpl: fake.fetch, minSpacingMs: 0 }),
    providerId: ProviderId(`quo:${FAKE_ORG_ID}`),
    sourceId: SourceId(`quo-calls:${FAKE_ORG_ID}`),
    organizationId: FAKE_ORG_ID,
    host: fakeSourceHost({ now: new Date("2026-10-15T00:00:00Z") }),
    historyDays: 180,
    lookbackHours: 24,
  });
  return (await source.sync(null)).documents;
}

function valueAt(metadata: object, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((acc, key) => (acc as Record<string, unknown> | undefined)?.[key], metadata);
}

const TYPE_CHECKS: Record<DocumentMetadataFieldSpec["type"], (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  boolean: (v) => typeof v === "boolean",
  "string-array": (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
};

describe("quo-calls descriptor", () => {
  test("the profile is valid", () => {
    expect(() => validateDocumentEventProfile(profile, "provider-quo")).not.toThrow();
  });

  test("declares exactly the document types and roles the sync emits", async () => {
    const docs = await syncedDocuments();
    expect(profile.documentTypes).toEqual([...new Set(docs.map((d) => d.metadata.documentType))]);
    expect(new Set(profile.personRoles)).toEqual(
      new Set(docs.flatMap((d) => d.metadata.people!.map((p) => p.role))),
    );
  });

  test("every declared field is written with its declared type and values", async () => {
    const docs = await syncedDocuments();
    for (const field of profile.metadataFields ?? []) {
      const values = docs
        .map((d) => valueAt(d.metadata, field.path))
        .filter((v) => v !== undefined);
      expect(values.length, field.path).toBeGreaterThan(0);
      for (const value of values) expect(TYPE_CHECKS[field.type](value), field.path).toBe(true);
      if (field.allowedValues) {
        for (const value of values) expect(field.allowedValues, field.path).toContain(value);
      }
    }
  });

  test("every metadata field the sync writes is declared", async () => {
    const declared = new Set((profile.metadataFields ?? []).map((f) => f.path));
    for (const doc of await syncedDocuments()) {
      for (const key of Object.keys(doc.metadata.extra ?? {})) {
        expect(declared.has(`extra.${key}`), key).toBe(true);
      }
    }
  });

  test("is told apart from quo-messages by its profile alone", () => {
    const fields = (p: typeof profile) => new Set((p.metadataFields ?? []).map((f) => f.path));
    const own = fields(profile);
    const theirs = fields(messages.documentEventProfile!);
    expect([...own].some((f) => !theirs.has(f))).toBe(true);
    expect(profile.personRoles).not.toEqual(messages.documentEventProfile!.personRoles);
  });

  test("carries a complete icon, its own unit noun and no experimental gate", () => {
    expect(definition.icon).toEqual(
      expect.objectContaining({
        sfSymbol: "phone.fill",
        color: expect.stringMatching(/^#[0-9A-F]{6}$/i),
        bgColor: expect.stringMatching(/^#[0-9A-F]{6}$/i),
        imageDataUri: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
      }),
    );
    expect(definition.unitName).toBe("calls");
    expect(definition.experimental ?? false).toBe(false);
    expect(definition.selfIdentity).toEqual(messages.selfIdentity);
  });

  test("shares the provider's one key: no credentials or sign-in of its own", () => {
    expect(definition.credentials).toBeUndefined();
    expect(definition.authenticate).toBeUndefined();
    expect(definition.cleanupCredentials).toBeUndefined();
  });

  test("declares the host generation and capabilities it needs, and an older host refuses it", () => {
    const contract = definition.contract;
    expect(contract?.apiVersion).toBe(2);
    expect(checkContractCompatibility(contract, "quo-calls")).toBeNull();
    expect(checkContractCompatibility(contract, "quo-calls", { apiVersion: 1 })?.kind).toBe(
      "api-too-new",
    );
  });

  test("resumes settled, walking and pending cursors, and refuses a newer major version", () => {
    const settled: QuoCallsCursor = {
      v: 1,
      watermark: { at: "2026-10-01T09:00:00.000Z", ids: [] },
    };
    const pending: QuoCallsCursor = {
      v: 1,
      watermark: { at: "2026-10-01T09:00:00.000Z", ids: ["ACcall0040"] },
      walk: {
        top: { at: "2026-10-02T09:00:00.000Z", ids: ["ACcall0041"] },
        below: { at: "2026-10-01T10:00:00.000Z", ids: ["ACcall0042"] },
      },
      pending: [{ id: "ACcall0040", at: "2026-10-01T09:00:00.000Z", hash: "abc" }],
    };
    for (const cursor of [settled, pending]) {
      expect(
        resolveSourceState(quoCallsStateSpec, cursor, { sourceId: "quo-calls" }),
      ).toMatchObject({
        kind: "resume",
        state: cursor,
      });
    }
    expect(
      resolveSourceState(
        quoCallsStateSpec,
        { e: 1, v: 2, state: settled },
        { sourceId: "quo-calls" },
      ).kind,
    ).toBe("refused");
    expect(
      quoCallsStateSpec.decode({ v: 1, pending: [{ id: "AC1", at: "never", hash: "x" }] }),
    ).toBeNull();
  });

  test("a cursor holding the most pending calls fits the state ceiling", () => {
    const cursor: QuoCallsCursor = {
      v: 1,
      watermark: { at: "2026-10-01T09:00:00.000Z", ids: ["ACcall0001"] },
      pending: Array.from({ length: 2_000 }, (_, i) => ({
        id: `ACcall${String(i).padStart(20, "0")}`,
        at: "2026-10-01T09:00:00.000Z",
        hash: "f".repeat(64),
      })),
    };
    const bytes = Buffer.byteLength(JSON.stringify(encodeSourceState(quoCallsStateSpec, cursor)));
    expect(bytes).toBeLessThan(quoCallsStateSpec.maxBytes!);
  });
});
