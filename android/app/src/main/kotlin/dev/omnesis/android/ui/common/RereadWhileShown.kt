// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay

private const val REREAD_PAUSE_MS = 10_000L

/**
 * Reads what a page shows again while it stays in front and [enabled] holds, so a decision made in another of
 * the owner's apps is seen here: at once on coming back to it, and after each [pause]. The page's own first read
 * is not this one's business.
 */
@Composable
internal fun RereadWhileShown(enabled: Boolean = true, pause: Long = REREAD_PAUSE_MS, read: suspend () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val latest by rememberUpdatedState(read)
    LaunchedEffect(lifecycle, enabled) {
        if (!enabled) return@LaunchedEffect
        var away = false
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            if (away) latest()
            away = true
            while (true) {
                delay(pause)
                latest()
            }
        }
    }
}
