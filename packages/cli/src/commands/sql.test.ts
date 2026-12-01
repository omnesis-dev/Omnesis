// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@omnesis/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnesis/core")>();
  return { ...actual, resolveToken: () => "omn_fictional_sql_test_token" };
});

vi.mock("../utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils.js")>();
  return {
    ...actual,
    withSpinner: vi.fn((_label: string, fn: () => unknown) => fn()),
  };
});

import { CliError, EXIT_GATEWAY_ERROR, EXIT_USER_ERROR } from "../utils.js";
import { DEFAULT_REQUEST_TIMEOUT_S, parseRequestTimeoutMs, sqlCommand } from "./sql.js";

const fetchMock = vi.fn<typeof fetch>();

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function run(args: Record<string, unknown>) {
  return (sqlCommand.run as (ctx: { args: Record<string, unknown> }) => Promise<void>)({
    args: { db: "duckdb", ...args },
  });
}

async function failure(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(CliError);
  return error as CliError;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => {});
  fetchMock.mockImplementation(async () =>
    response(200, { columns: ["n"], rows: [[1]], rowCount: 1, timing: 3, columnTypes: [null] }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseRequestTimeoutMs (--timeout)", () => {
  it("defaults to 65 seconds, just past the gateway's 60-second ceiling", () => {
    expect(DEFAULT_REQUEST_TIMEOUT_S).toBe(65);
    expect(parseRequestTimeoutMs(undefined)).toBe(65_000);
    expect(parseRequestTimeoutMs("")).toBe(65_000);
  });

  it("reads seconds, decimals included, as Number() reads them", () => {
    expect(parseRequestTimeoutMs("30")).toBe(30_000);
    expect(parseRequestTimeoutMs("2.5")).toBe(2_500);
    expect(parseRequestTimeoutMs("0.0015")).toBe(2);
    expect(parseRequestTimeoutMs("1e1")).toBe(10_000);
    expect(parseRequestTimeoutMs(" 5 ")).toBe(5_000);
    expect(parseRequestTimeoutMs("120")).toBe(120_000);
  });

  it.each(["0", "-1", "-0.5", "abc", "10s", "Infinity", "NaN", "   "])(
    "refuses %j as a user error",
    (raw) => {
      let error: unknown;
      try {
        parseRequestTimeoutMs(raw);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(EXIT_USER_ERROR);
      expect((error as CliError).message).toContain(
        "--timeout must be a positive number of seconds",
      );
    },
  );
});

describe("omnesis sql", () => {
  it("queries analytics by default and the document database with --db sqlite", async () => {
    await run({ query: "SELECT 1" });
    await run({ query: "SELECT 1", db: "sqlite" });
    const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
    expect(urls).toEqual(["/analytics/sql", "/sql"]);
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body))).toEqual({
      sql: "SELECT 1",
    });
  });

  it("bounds the wait with --timeout, 65 s unless given", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await run({ query: "SELECT 1" });
    await run({ query: "SELECT 1", timeout: "2.5" });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([65_000, 2_500]);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("refuses a bad --timeout before asking the gateway", async () => {
    const error = await failure(run({ query: "SELECT 1", timeout: "soon" }));
    expect(error.exitCode).toBe(EXIT_USER_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says its own wait ran out, without claiming the gateway stopped the query", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const error = await failure(run({ query: "SELECT 1", timeout: "2.5" }));
    expect(error.exitCode).toBe(EXIT_GATEWAY_ERROR);
    expect(error.message).toContain(
      "No response from the gateway within 2.5s. Narrow the query or raise --timeout.",
    );
    expect(error.message).not.toMatch(/limit|stopped/);
  });

  it("reports the gateway's 504 with its hint, as a gateway error", async () => {
    fetchMock.mockResolvedValue(
      response(504, {
        error:
          "SQL query stopped at the 15000 ms limit. Narrow the query: filter on an indexed column.",
        code: "GATEWAY_TIMEOUT",
        detail: { timeoutMs: 15_000 },
      }),
    );
    const error = await failure(run({ query: "SELECT 1", db: "sqlite" }));
    expect(error.exitCode).toBe(EXIT_GATEWAY_ERROR);
    expect(error.message).toContain("SQL query stopped at the 15000 ms limit");
  });

  it("passes any other transport failure through unchanged", async () => {
    const refused = new TypeError("fetch failed");
    fetchMock.mockRejectedValue(refused);
    await expect(run({ query: "SELECT 1" })).rejects.toBe(refused);
  });
});
