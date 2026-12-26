// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { forgetOpenAtLogin } from "../../app/desktop-choices.js";
import type { App } from "../../app/app.js";

const confirmationId = z.string().regex(/^[a-f0-9]{64}$/);
const removalPlan = z.looseObject({
  available: z.literal(true),
  mode: z.enum(["keep-data", "erase-data"]),
  confirmationId,
  dataKept: z.boolean(),
  keyKept: z.boolean(),
});
const removalOutcome = z.looseObject({
  status: z.enum(["not-installed", "retired", "key-cleanup-pending"]),
  data: z.enum(["absent", "retained", "erased"]),
  keyring: z.enum(["unchanged", "retained", "cleared", "pending"]),
});
export type RemovalOutcome = z.infer<typeof removalOutcome>;

/** Only an outcome that accounts for the data and its key together is a finished one. */
export const removalFinished = ({ status, data, keyring }: RemovalOutcome): boolean =>
  [
    "not-installed absent unchanged",
    "retired retained retained",
    "retired erased cleared",
  ].includes(`${status} ${data} ${keyring}`);

/** Has the lifecycle review a removal. Undefined unless its plan is exactly the one asked for. */
export async function reviewRemoval(app: App, eraseData: boolean): Promise<string | undefined> {
  const plan = removalPlan.safeParse(await app.session.request("removePreview", { eraseData }));
  const matches =
    plan.success &&
    plan.data.mode === (eraseData ? "erase-data" : "keep-data") &&
    plan.data.dataKept === !eraseData &&
    plan.data.keyKept === !eraseData;
  return matches ? plan.data.confirmationId : undefined;
}

/** Carries out the removal its owner agreed to, which `reviewRemoval` named. */
export async function removeReviewed(
  app: App,
  eraseData: boolean,
  confirmation: string,
): Promise<RemovalOutcome> {
  await forgetOpenAtLogin(app);
  return removalOutcome.parse(
    await app.session.request("remove", { eraseData, confirmationId: confirmation }),
  );
}

const freshPreview = z.looseObject({
  kind: z.literal("desktopFreshInstallPreview"),
  available: z.literal(true),
  relaunchRequired: z.literal(true),
  confirmationId,
});
const freshResult = z.looseObject({
  kind: z.literal("desktopFreshInstallResult"),
  status: z.literal("ready-for-relaunch"),
});

/** Starts over after an erase. The application opens again, on the first page of setup. */
export async function startFresh(app: App): Promise<void> {
  const { session } = app;
  const reviewed = freshPreview.parse(await session.request("freshInstallPreview"));
  freshResult.parse(
    await session.request("freshInstall", { confirmationId: reviewed.confirmationId }),
  );
  await app.call("relaunch", {});
}
