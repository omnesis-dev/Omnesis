// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * Observes what [HomeScaffold] composed for the waiting-decision offer and what the effect that
 * opens it saw when it last ran. Only tests provide one; the app never does, so in the app
 * each call site is a single null check. It receives values the shell has already read and
 * reads no state of its own, so providing one changes nothing the shell recomposes on.
 */
internal interface PendingOfferProbe {
    /** One composition of the shell body, with the gate values that composition read. */
    fun composed(offer: PendingDecisionOffer?, setupPresenting: Boolean, isSettingUpSource: Boolean, route: String?)

    /** One run of the offer effect, with its keys and whether it went on to take the offer. */
    fun effectRan(offer: PendingDecisionOffer?, setupPresenting: Boolean, isSettingUpSource: Boolean, route: String?, took: Boolean)
}

internal val LocalPendingOfferProbe = staticCompositionLocalOf<PendingOfferProbe?> { null }
