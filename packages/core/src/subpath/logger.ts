// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The structured logger alone, for threads that must stay light: the logger
 * imports only Node built-ins, while the root facade evaluates the whole core
 * graph.
 */
export { createLogger, type Logger } from "../logger.js";
