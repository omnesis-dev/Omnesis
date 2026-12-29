// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { approvePendingWatches, GatewayRequestError } from "./native-live-approvals.js";

const LIST = "/admin/privacy/subscription-approvals";
const APPROVALS = [
  { id: "first", status: "pending" },
  { id: "settled", status: "approved" },
  { id: "second", status: "pending" },
];

function gateway(refusals: Record<string, Error>) {
  const answered: Array<[string, unknown]> = [];
  const json = async <T>(path: string, body?: unknown): Promise<T> => {
    if (path === LIST) return { approvals: APPROVALS } as T;
    const refusal = refusals[path];
    if (refusal) throw refusal;
    answered.push([path, body]);
    return {} as T;
  };
  return { json, answered };
}

describe("approvePendingWatches", () => {
  it("approves only the watches that wait", async () => {
    const { json, answered } = gateway({});
    await approvePendingWatches(json);
    expect(answered).toEqual([
      [`${LIST}/first/resolve`, { decision: "approve" }],
      [`${LIST}/second/resolve`, { decision: "approve" }],
    ]);
  });

  it("goes on when the policy settled one after it was listed", async () => {
    const { json, answered } = gateway({
      [`${LIST}/first/resolve`]: new GatewayRequestError(409, "POST", "Approval already resolved."),
    });
    await approvePendingWatches(json);
    expect(answered).toEqual([[`${LIST}/second/resolve`, { decision: "approve" }]]);
  });

  it("reports any other refusal", async () => {
    const { json } = gateway({
      [`${LIST}/first/resolve`]: new GatewayRequestError(500, "POST /resolve", "broken"),
    });
    await expect(approvePendingWatches(json)).rejects.toThrow("POST /resolve: HTTP 500 broken");
  });
});
