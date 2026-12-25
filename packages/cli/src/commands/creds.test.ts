// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { gatewayJson, wizard } = vi.hoisted(() => ({ gatewayJson: vi.fn(), wizard: vi.fn() }));
vi.mock("../utils.js", async (original) => ({
  ...(await original<typeof import("../utils.js")>()),
  gatewayJson,
  withSpinner: (_: string, work: () => unknown) => work(),
}));
vi.mock("../credentials-wizard.js", async (original) => ({
  ...(await original<typeof import("../credentials-wizard.js")>()),
  fetchCredentialsStatus: () =>
    Promise.resolve({
      deviceId: "study",
      hostname: "study.example.com",
      items: [
        {
          fileKey: "mailco",
          providerType: "mailco",
          providerName: "Example",
          configured: true,
          spec: {
            fields: [{ name: "client_id" }, { name: "client_secret" }, { name: "sign_in_page" }],
          },
        },
      ],
    }),
  runCredentialsWizard: wizard,
}));

const { credsCommand } = await import("./creds.js");
const set = (...args: string[]) =>
  runCommand(credsCommand, { rawArgs: ["set", "mailco", ...args] });

describe("omnesis creds set --set", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    gatewayJson.mockReset().mockResolvedValue({ ok: true });
    wizard.mockReset().mockResolvedValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  test("changes the named field and leaves the rest as saved", async () => {
    await set("--set", "sign_in_page=https://sign-in.example.com/return");
    expect(gatewayJson).toHaveBeenCalledTimes(1);
    const [path, init] = gatewayJson.mock.calls[0]! as [string, RequestInit];
    expect(path).toBe("/admin/credentials/mailco");
    expect(JSON.parse(String(init.body))).toEqual({
      deviceId: "study",
      fields: { sign_in_page: "https://sign-in.example.com/return" },
      keepSaved: true,
    });
    expect(wizard).not.toHaveBeenCalled();
  });

  test("an empty value is sent on, to remove the field", async () => {
    await set("--set", "sign_in_page=");
    const [, init] = gatewayJson.mock.calls[0]! as [string, RequestInit];
    expect(JSON.parse(String(init.body)).fields).toEqual({ sign_in_page: "" });
  });

  test("a field the provider does not have is refused, naming those it has", async () => {
    await expect(set("--set", "page=x")).rejects.toThrow(
      /no field page[\s\S]*client_id, client_secret, sign_in_page/,
    );
    expect(gatewayJson).not.toHaveBeenCalled();
  });

  test("without --set the wizard runs", async () => {
    await set();
    expect(wizard).toHaveBeenCalledTimes(1);
    expect(gatewayJson).not.toHaveBeenCalled();
  });
});
