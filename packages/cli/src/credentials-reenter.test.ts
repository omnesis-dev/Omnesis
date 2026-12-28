// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Entering an application credential again after the provider refused it. */

import { stripVTControlCharacters } from "node:util";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { guideText, reenterCredentials } from "./credentials-wizard.js";

const mocks = vi.hoisted(() => ({
  gatewayJson: vi.fn(),
  confirm: vi.fn(),
  select: vi.fn(),
  text: vi.fn(),
  password: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  select: mocks.select,
  text: mocks.text,
  password: mocks.password,
  isCancel: () => false,
  cancel: vi.fn(),
}));

vi.mock("./utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils.js")>()),
  gatewayJson: mocks.gatewayJson,
  withSpinner: (_label: string, operation: () => unknown) => operation(),
}));

const spec = {
  wizard: {
    intro: "Long introduction",
    why: "Because",
    estMinutes: 5,
    steps: [
      {
        title: "Register an app",
        body: "Click **Create**",
        kind: "instruction",
        choose: "address",
      },
    ],
  },
  fields: [
    {
      name: "address",
      label: "Address",
      hidden: true,
      options: [
        { value: "one", label: "One" },
        { value: "two", label: "Two" },
      ],
      default: "one",
    },
    { name: "listed", label: "Listed", hidden: true, default: "http://localhost:1/cb" },
    { name: "client_id", label: "Client ID" },
    { name: "client_secret", label: "Client secret", secret: true },
  ],
};

const serve = (perAccount: boolean) =>
  mocks.gatewayJson.mockImplementation((path: string) =>
    Promise.resolve(
      path.startsWith("/admin/credentials?")
        ? {
            hostname: "studio.example.com",
            items: [{ fileKey: "example", providerName: "Example", spec: { ...spec, perAccount } }],
          }
        : {},
    ),
  );
const saved = () =>
  mocks.gatewayJson.mock.calls.filter(([path]) => path === "/admin/credentials/example");

describe("reenterCredentials", () => {
  let printed: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.resetAllMocks();
    printed = vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.confirm.mockResolvedValue(true);
    mocks.select.mockResolvedValue("two");
    mocks.text.mockResolvedValue("new-id");
    mocks.password.mockResolvedValue("new-secret");
  });

  test("asks for the values and the choice alone, and saves nothing the steps had registered", async () => {
    serve(false);
    await expect(reenterCredentials("dev-1", "example")).resolves.toBe(true);
    expect(JSON.parse(String((saved()[0]![1] as RequestInit).body))).toEqual({
      deviceId: "dev-1",
      fields: { address: "two", client_id: "new-id", client_secret: "new-secret" },
    });
    const text = printed.mock.calls.flat().join("\n");
    expect(text).not.toContain("Long introduction");
    expect(text).not.toContain("Register an app");
  });

  test("saves nothing when the user would rather not", async () => {
    serve(false);
    mocks.confirm.mockResolvedValue(false);
    await expect(reenterCredentials("dev-1", "example")).resolves.toBe(false);
    expect(saved()).toEqual([]);
  });

  test("leaves a credential that belongs to one account to its own sign-in", async () => {
    serve(true);
    await expect(reenterCredentials("dev-1", "example")).resolves.toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});

test("a guide's Markdown reads as plain words in a terminal", () => {
  expect(
    stripVTControlCharacters(guideText("**Name**\n`Omnesis`\n\nClick **Create** then *wait*.")),
  ).toBe("Name\nOmnesis\n\nClick Create then *wait*.");
});
