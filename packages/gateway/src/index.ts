// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNodeRuntimeSupported } from "@omnesis/core/runtime-node";

assertNodeRuntimeSupported();
await import("./load-env.js");
await import("./bootstrap.js");
