// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StubApprovals } from "../testing/approvals-stub.js";
import { refusal } from "../testing/library-stub.js";
import { LibraryApi } from "./api.js";
import { OwnerApi } from "./owner.js";
import { PasskeyError, withPasskey, type PasskeyPrompt } from "./step-up.js";

const LEVEL = "/admin/access/levels/l1";
let library: StubApprovals;
let api: LibraryApi;

beforeEach(() => {
  library = new StubApprovals();
  api = new LibraryApi({ url: "https://library.example.com", token: "test-token" });
});
afterEach(() => {
  api.close();
  library.restore();
});

describe("a change that only the owner's session may make", () => {
  it("opens a session again once the library has forgotten it, and tries once more", async () => {
    let refused = 0;
    library.on("PATCH", LEVEL, () => {
      if (refused++ === 0) throw refusal(401);
    });
    await new OwnerApi(api).send("PATCH", LEVEL);
    expect(library.byOwner).toEqual([`PATCH ${LEVEL}`, `PATCH ${LEVEL}`]);
  });

  it("does not repeat a change that was refused for what it asks", async () => {
    library.on("PATCH", LEVEL, () => {
      throw refusal(409, "stale-level-revision");
    });
    await expect(new OwnerApi(api).send("PATCH", LEVEL)).rejects.toMatchObject({ status: 409 });
    expect(library.to("PATCH", LEVEL)).toHaveLength(1);
  });
});

describe("a change that needs the owner's passkey", () => {
  const change = { method: "POST", path: "/admin/devices/pair", body: { kind: "agent" } };
  const page = { ceremony: "c1", page: "https://library.example.com/confirm" };
  const stays: PasskeyPrompt = (_ceremony, signal) =>
    new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
  const make = (prompt: PasskeyPrompt): Promise<Readonly<Record<string, string>>> =>
    withPasskey(
      api,
      change,
      prompt,
      (headers) =>
        headers["x-omnesis-step-up"]
          ? Promise.resolve(headers)
          : Promise.reject(refusal(403, "STEP_UP_REQUIRED")),
      1,
    );

  beforeEach(() => void library.on("POST", "/admin/step-up/page", page));

  it("asks for exactly this request, and waits while the page is open", async () => {
    let asked = 0;
    library.on("POST", "/admin/step-up/page/result", () => {
      if (asked++ < 2) throw refusal(409, "STEP_UP_PENDING");
      return { stepUpId: "s1" };
    });
    await expect(make(stays)).resolves.toEqual({ "x-omnesis-step-up": "s1" });
    expect(library.to("POST", "/admin/step-up/page")[0]?.body).toMatchObject({
      method: "POST",
      path: "/admin/devices/pair",
      bodySha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
    });
  });

  it("makes no change when the owner closes the question, the page expires, or the library is locked", async () => {
    library.on("POST", "/admin/step-up/page/result", () => {
      throw refusal(409, "STEP_UP_PENDING");
    });
    await expect(make(() => Promise.resolve())).rejects.toMatchObject({ reason: "cancelled" });
    library.on("POST", "/admin/step-up/page/result", () => {
      throw refusal(409, "STEP_UP_EXPIRED");
    });
    await expect(make(stays)).rejects.toMatchObject({ reason: "expired" });
    library.on("POST", "/admin/step-up/page", () => {
      throw refusal(403, "STEP_UP_UNAVAILABLE");
    });
    await expect(make(stays)).rejects.toBeInstanceOf(PasskeyError);
  });

  it("opens no page that is not encrypted", async () => {
    library.on("POST", "/admin/step-up/page", { ...page, page: "http://library.example.com/x" });
    let opened = false;
    const prompt: PasskeyPrompt = () => {
      opened = true;
      return Promise.resolve();
    };
    await expect(make(prompt)).rejects.toThrow("invalid confirmation page");
    expect(opened).toBe(false);
  });
});
