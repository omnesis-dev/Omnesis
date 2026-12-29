// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A gateway request that was answered with an error status. */
export class GatewayRequestError extends Error {
  constructor(
    readonly status: number,
    what: string,
    body: string,
  ) {
    super(`${what}: HTTP ${status} ${body}`);
    this.name = "GatewayRequestError";
  }
}

type GatewayJson = <T>(path: string, body?: unknown) => Promise<T>;

/**
 * Approves, as the owner, every watch waiting for one. The gateway's policy
 * settles watches too, and may settle one between the list and the answer: the
 * gateway then refuses the answer with 409, which leaves nothing to do here.
 * The caller reads the watch again to learn how it was settled.
 */
export async function approvePendingWatches(json: GatewayJson): Promise<void> {
  const { approvals } = await json<{ approvals: Array<{ id: string; status: string }> }>(
    "/admin/privacy/subscription-approvals",
  );
  for (const { id } of approvals.filter((approval) => approval.status === "pending")) {
    try {
      await json(`/admin/privacy/subscription-approvals/${id}/resolve`, { decision: "approve" });
    } catch (error) {
      if (!(error instanceof GatewayRequestError) || error.status !== 409) throw error;
    }
  }
}
