// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.testing

/**
 * An address that refuses every connection. The port is one no test server is ever given, whereas
 * the port of a server that was shut down can be handed to another test running at the same time.
 */
const val UNREACHABLE_GATEWAY_URL = "http://127.0.0.1:1/"
