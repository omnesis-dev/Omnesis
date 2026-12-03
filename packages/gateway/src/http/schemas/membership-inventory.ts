// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { z } from "zod";
export const reconcileMembershipInventoryBody = z.object({
  id: z.string().uuid(),
  pendingPageId: z.string().uuid(),
  writeEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
