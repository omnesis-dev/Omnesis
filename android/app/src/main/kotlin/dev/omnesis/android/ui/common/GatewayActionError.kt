// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import dev.omnesis.android.transport.GatewayException

/** Why the gateway did not do something: its own words when it gave some. */
internal fun gatewayActionError(error: Throwable): String {
    if (stepUpRefusal(error) == null) {
        (error as? GatewayException.ServerError)?.userMessage?.trim()?.takeIf(String::isNotEmpty)?.let { return it }
        gatewayErrorDetail(error)?.let { return it }
    }
    return classifyGatewayError(error)
}
