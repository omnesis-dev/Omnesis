// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync, mkdirSync, symlinkSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareProbeOutput, stateEnvironment } from "../upgrade-compat/state-probe.mjs";

import {
  assertPreservedRows,
  quoteIdentifier,
  legacyWriteShapeRisks,
} from "../upgrade-compat/state-snapshot.mjs";

afterEach(() => vi.unstubAllEnvs());

const before = {
  documents: [{ id: "doc-a", content: "An invented upgrade sentinel", content_hash: "hash-a" }],
  removed_documents: [
    {
      provider_id: "maildir",
      source_id: "maildir:upgrade",
      external_id: "forgotten-sentinel",
      stream_id: "",
    },
  ],
  sync_state: [
    {
      source_id: "maildir:upgrade",
      device_id: "collector-a",
      cursor: '{"page":3}',
      minimum_gateway_version: 205,
    },
  ],
  principal_credentials: [{ id: "credential-a", revoked_at: null, grant_id: "grant-a" }],
};

test("preserves old values while admitting new columns and the declared cursor-stamp repair", () => {
  const after = structuredClone(before);
  after.documents[0].new_column = "new default";
  after.sync_state[0].minimum_gateway_version = 178;
  expect(() => assertPreservedRows(before, after, { cursorVersion: 178 })).not.toThrow();
});

for (const [label, mutate] of [
  [
    "lost permanent deletion",
    (state) => {
      state.removed_documents = [];
    },
  ],
  [
    "changed permanent-deletion key",
    (state) => {
      state.removed_documents[0].external_id = "another-item";
    },
  ],
  [
    "deleted document",
    (state) => {
      state.documents = [];
    },
  ],
  [
    "changed document content",
    (state) => {
      state.documents[0].content = "different";
    },
  ],
  [
    "replaced document id",
    (state) => {
      state.documents[0].id = "doc-b";
    },
  ],
  [
    "reset cursor",
    (state) => {
      state.sync_state[0].cursor = "{}";
    },
  ],
  [
    "revoked existing credential",
    (state) => {
      state.principal_credentials[0].revoked_at = 1;
    },
  ],
  [
    "lost credential binding",
    (state) => {
      state.principal_credentials[0].grant_id = "grant-b";
    },
  ],
])
  test(`rejects an upgrade with a ${label}`, () => {
    const after = structuredClone(before);
    mutate(after);
    expect(() => assertPreservedRows(before, after)).toThrow();
  });

test("does not apply the cursor repair to document content or forgive arbitrary version changes", () => {
  const after = structuredClone(before);
  after.sync_state[0].minimum_gateway_version = 0;
  expect(() => assertPreservedRows(before, after, { cursorVersion: 178 })).toThrow(/sync_state/);
});

test("quotes introspected SQLite identifiers without changing the identifier", () => {
  expect(quoteIdentifier('a"b')).toBe('"a""b"');
});

test("scratch output rejects existing artifacts without replacing them", () => {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-state-paths-"));
  try {
    const checkout = join(scratch, "checkout");
    const output = join(scratch, "output");
    mkdirSync(checkout);
    mkdirSync(output);
    writeFileSync(join(output, "sentinel"), "keep");
    expect(() => prepareProbeOutput(output, [checkout])).toThrow(/new or empty/);
    expect(existsSync(join(output, "sentinel"))).toBe(true);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("scratch output resolves symlink ancestors before creating a directory", () => {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-state-paths-"));
  try {
    const checkout = join(scratch, "checkout");
    mkdirSync(checkout);
    symlinkSync(checkout, join(scratch, "alias"), "dir");
    expect(() => prepareProbeOutput(join(scratch, "alias", "new-output"), [checkout])).toThrow(
      /inside a checkout/,
    );
    expect(existsSync(join(checkout, "new-output"))).toBe(false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("state subprocesses cannot inherit live Omnesis locations or endpoints", () => {
  vi.stubEnv("OMNESIS_DB_PATH", "/operator/live/store.db");
  vi.stubEnv("OMNESIS_CONFIG_DIR", "/operator/live/config");
  vi.stubEnv("OMNESIS_KEYRING_PASSWORD", "synthetic-parent-secret");
  vi.stubEnv("OMNESIS_CLOUD_RELAY_URL", "https://relay.example.org");
  vi.stubEnv("OMNESIS_INFERENCE_URL", "https://model.example.org");
  const env = stateEnvironment("/tmp/fictional-upgrade-runtime");
  expect(env.OMNESIS_DB_PATH).toBeUndefined();
  expect(env.OMNESIS_KEYRING_PASSWORD).toBeUndefined();
  expect(env.OMNESIS_CLOUD_RELAY_URL).toBeUndefined();
  expect(env.OMNESIS_INFERENCE_URL).toBeUndefined();
  expect(env.OMNESIS_CONFIG_DIR).toBe(join("/tmp/fictional-upgrade-runtime", "config"));
  expect(env.HOME).toBe("/tmp/fictional-upgrade-runtime");
  expect(env.XDG_STATE_HOME).toBe(join("/tmp/fictional-upgrade-runtime", "xdg-state"));
  expect(env.OMNESIS_RUNTIME_MODE).toBe("test");
  expect(env.OMNESIS_TELEMETRY).toBe("off");
  expect(env.OMNESIS_E2E_DISABLE_DEFAULT_RELAY).toBe("1");
  expect(process.env.OMNESIS_DB_PATH).toBe("/operator/live/store.db");
});

test("reports structural downgrade hazards without rejecting additive nullable/defaulted columns", () => {
  const before = { items: [{ name: "id", notnull: 1, dflt_value: null }] };
  expect(
    legacyWriteShapeRisks(before, {
      items: [
        ...before.items,
        { name: "nullable", notnull: 0, dflt_value: null },
        { name: "defaulted", notnull: 1, dflt_value: "0" },
      ],
    }),
  ).toEqual([]);
  expect(
    legacyWriteShapeRisks(before, {
      items: [{ name: "replacement", notnull: 1, dflt_value: null }],
    }),
  ).toEqual([
    "items.id: historical column is absent",
    "items.replacement: new required column has no default",
  ]);
  expect(legacyWriteShapeRisks(before, {})).toEqual(["items: historical table is absent"]);
});
