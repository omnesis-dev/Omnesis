// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";

export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const count = z.number().int().nonnegative();
export const usage = z.object({ inputTokens: count, cachedTokens: count, outputTokens: count });
