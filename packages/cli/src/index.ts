#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNodeRuntimeSupported } from "@omnesis/core/runtime-node";

assertNodeRuntimeSupported();
// Load configuration/transport before any CLI module can capture URLs.
await import("./load-env.js");
await import("./main.js");
