// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** What the gateway adds to a provider's setup and to a sign-in: its own addresses. */

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { serializeCredentialsSpec } from "@omnesis/core";
import { SCOPE_ADMIN, SCOPE_READ, SourceType } from "@omnesis/types";
import { AuthFlowRegistry } from "../../../auth-flows.js";
import { createDevice } from "../../../data/repositories/DeviceRepository.js";
import { createToken } from "../../../data/repositories/TokenRepository.js";
import { fixedPublicAddress } from "../../../public-address.js";
import { createServer } from "../../../server.js";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { directWriteGate } from "../../../write-gate.js";
import type { DeviceWsServer } from "../../../ws.js";

const GATEWAY = "https://gw.example.com:7600";
const GATEWAY_RETURN = `${GATEWAY}/oauth/callback`;
const LOCALHOST = "http://localhost:3000/oauth2callback";
const PAGE = "https://signin.omnesis.app/return";

const spec = serializeCredentialsSpec({
  fileKey: "files",
  required: true,
  fields: [{ name: "client_id", label: "Client ID" }],
  returnAddresses: { localhost: LOCALHOST, takes: "list" },
  wizard: {
    intro: "x",
    why: "y",
    estMinutes: 1,
    steps: [{ kind: "instruction", title: "Register", body: "{returnAddresses}" }],
  },
});
const { returnAddresses: _unknown, ...olderSpec } = spec;

let db: ReturnType<typeof createFreshTestDatabase>;
let dbPath: string;
let configDir: string;
let app: ReturnType<typeof createServer>;
let token: string;
let sendCommand: ReturnType<typeof vi.fn>;
let reported: unknown;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-return-addresses-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  configDir = mkdtempSync(join(tmpdir(), "omnesis-return-addresses-"));
  const cli = createDevice(db, { name: "Fictional CLI", kind: "cli" });
  token = createToken(db, cli.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  createDevice(db, {
    name: "Fictional collector",
    kind: "collector",
    capabilities: { hostableSourceTypes: [SourceType("files")] },
  });
  reported = spec;
  sendCommand = vi.fn(async (_device: string, type: string) => {
    if (type === "source.descriptors")
      return { descriptors: [{ id: "files", name: "Files", credentials: reported }] };
    if (type === "credentials.status")
      return {
        hostname: "host.example.com",
        entries: [
          {
            fileKey: "files",
            providerType: "files",
            providerName: "Files",
            configured: false,
            spec: reported,
          },
        ],
      };
    return { ok: true };
  });
  app = createServer(db, dbPath, {
    configDir,
    writeGate: directWriteGate(db),
    authFlows: new AuthFlowRegistry(),
    publicAddress: fixedPublicAddress(GATEWAY),
    wsServer: {
      sendCommand,
      isConnected: () => true,
      connectionEpoch: () => 1,
    } as unknown as DeviceWsServer,
  });
});

afterEach(async () => {
  await app.close();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
  rmSync(configDir, { recursive: true, force: true });
});

const request = (path: string, init: RequestInit = {}) =>
  app.request(`${GATEWAY}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      host: new URL(GATEWAY).host,
    },
  });

async function shownSpec() {
  const response = await request("/admin/credentials");
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: Array<{ spec: typeof spec }> }).items[0]!.spec;
}

async function begun(body: Record<string, unknown> = {}) {
  const response = await request("/admin/auth-flows", {
    method: "POST",
    body: JSON.stringify({ sourceType: "files", ...body }),
  });
  expect(response.status).toBe(200);
  return sendCommand.mock.calls.find(([, name]) => name === "auth.begin")![2] as Record<
    string,
    unknown
  >;
}

describe("a provider's setup", () => {
  test("lists the gateway's address between localhost and the sign-in page", async () => {
    const shown = await shownSpec();
    expect(shown.wizard.steps[0]!.body).toBe(
      [LOCALHOST, GATEWAY_RETURN, PAGE].map((one) => `\`${one}\``).join("\n"),
    );
    expect(shown.wizard.steps[0]).not.toHaveProperty("template");
    expect(shown.fields.at(-1)?.default).toBe([LOCALHOST, GATEWAY_RETURN, PAGE].join(" "));
  });

  test.each(["/admin/source-descriptors", "/admin/sources/descriptors"])(
    "reads the same in %s",
    async (path) => {
      const { items } = (await (await request(path)).json()) as {
        items: Array<{ id: string; credentials?: typeof spec }>;
      };
      expect(items.find(({ id }) => id === "files")?.credentials).toEqual(await shownSpec());
    },
  );

  test("of a collector that names no return addresses is passed on as it is", async () => {
    reported = olderSpec;
    expect(await shownSpec()).toEqual(olderSpec);
  });
});

describe("a sign-in", () => {
  test("tells the collector what the client can do and which addresses it reaches", async () => {
    const returns = { localhost: "caught", page: true, skip: ["localhost"] };
    expect((await begun({ returns })).returns).toEqual({ ...returns, gateways: [GATEWAY] });
  });

  test("on the gateway's computer is on the collector's only when they are the same", async () => {
    const returns = { localhost: "here", page: true, skip: [] };
    expect((await begun({ returns })).returns).toMatchObject({ localhost: "paste" });
    sendCommand.mockClear();
    db.prepare("UPDATE devices SET capabilities = ?").run(JSON.stringify({ hostname: hostname() }));
    expect((await begun({ returns })).returns).toMatchObject({ localhost: "here" });
  });

  test("from a client that says nothing never relies on the sign-in page", async () => {
    expect((await begun()).returns).toEqual({
      localhost: "paste",
      page: false,
      gateways: [GATEWAY],
      skip: [],
    });
  });

  test("on a collector that names no return addresses carries nothing new", async () => {
    reported = olderSpec;
    expect(await begun({ returns: { localhost: "here", page: true } })).not.toHaveProperty(
      "returns",
    );
  });
});
