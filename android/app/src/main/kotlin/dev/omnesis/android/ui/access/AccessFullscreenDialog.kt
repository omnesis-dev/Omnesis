// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider

/** A full-window access task measured within the bounds Android gives its dialog. */
@Composable
internal fun AccessFullscreenDialog(onDismissRequest: () -> Unit, content: @Composable () -> Unit) {
    // Compose 1.7's non-platform-width path measures against the display and fixes that size on
    // every layout. Android can clamp the floating window to less space, clipping its footer.
    // Keep platform measurement and explicitly fill that window instead.
    Dialog(onDismissRequest = onDismissRequest, properties = DialogProperties(usePlatformDefaultWidth = true, decorFitsSystemWindows = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            if (window != null && (window.attributes.width != WindowManager.LayoutParams.MATCH_PARENT ||
                    window.attributes.height != WindowManager.LayoutParams.MATCH_PARENT)) {
                window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
            }
        }
        content()
    }
}
