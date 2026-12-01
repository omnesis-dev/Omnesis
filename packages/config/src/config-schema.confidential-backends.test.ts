// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { validateConfig } from "./config-schema.js";

function errors(backend: Record<string, unknown>): string[] {
  const result = validateConfig({
    inference: { allowRemoteInference: true, backends: { sealed: { type: "http", ...backend } } },
  });
  return result.ok ? [] : result.errors.map((e) => `${e.path}: ${e.message}`);
}

describe("validateConfig — confidential backends", () => {
  test("accepts Tinfoil's router and a dedicated enclave with its repository", () => {
    expect(
      errors({ url: "https://inference.tinfoil.sh", confidential: { provider: "tinfoil" } }),
    ).toEqual([]);
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: {
          provider: "tinfoil",
          enclaveUrl: "https://dedicated.example.com",
          configRepo: "example-org/enclave-config",
        },
      }),
    ).toEqual([]);
  });

  test("refuses an enclave without the repository it must match, and the reverse", () => {
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: { provider: "tinfoil", enclaveUrl: "https://dedicated.example.com" },
      }).join("\n"),
    ).toMatch(/enclaveUrl and configRepo are set together/);
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: { provider: "tinfoil", configRepo: "example-org/enclave-config" },
      }).join("\n"),
    ).toMatch(/enclaveUrl and configRepo are set together/);
  });

  test("refuses a plain-HTTP enclave, a malformed repository and an unknown provider", () => {
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: {
          provider: "tinfoil",
          enclaveUrl: "http://dedicated.example.com",
          configRepo: "example-org/enclave-config",
        },
      }).join("\n"),
    ).toMatch(/https/);
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: {
          provider: "tinfoil",
          enclaveUrl: "https://dedicated.example.com",
          configRepo: "not a repo",
        },
      }).join("\n"),
    ).toMatch(/owner\/name/);
    expect(
      errors({ url: "https://inference.tinfoil.sh", confidential: { provider: "elsewhere" } }),
    ).not.toEqual([]);
  });

  test("takes a decision API on the backend's own address, and refuses one elsewhere", () => {
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: { provider: "tinfoil" },
        decision: {
          url: "https://inference.tinfoil.sh/v1/decisions",
          protocol: "openai-decisions",
        },
      }),
    ).toEqual([]);
    expect(
      errors({
        url: "https://inference.tinfoil.sh",
        confidential: { provider: "tinfoil" },
        decision: { url: "https://decisions.example.com/v1/systemone" },
      }).join("\n"),
    ).toMatch(/decision API must be on the backend's own address/);
  });
});
