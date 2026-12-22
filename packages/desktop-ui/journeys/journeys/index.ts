// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setupJourneys } from "./setup.js";
import { shellJourneys } from "./shell.js";
import type { Journey } from "../journey.js";

export const journeys: readonly Journey[] = [...setupJourneys, ...shellJourneys];
