// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.NativeRuntimeStatus
import dev.omnesis.android.ui.common.GroupedConfirmButton
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheetPage
import dev.omnesis.android.ui.common.SheetConfirm
import dev.omnesis.android.ui.settings.gateway.CopyRow
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

private const val INSTALL_TOOLS_COMMAND = "xcode-select --install"

/** A model built into the gateway's Mac: what it does, then a button to use it, or what to set up there first. */
@Composable
internal fun NativeRuntimePage(runtime: NativeRuntimeStatus, busy: Boolean, onBack: () -> Unit, onUse: () -> Unit) {
    GroupedSheetPage(runtime.name, detail = aboutText(runtime), onBack = onBack) {
        if (runtime.available) {
            GroupedConfirmButton(
                SheetConfirm(stringResource(R.string.models_native_use, runtime.name), enabled = !busy, onConfirm = onUse),
                Modifier.fillMaxWidth(),
            )
        } else {
            GroupedSection {
                NoteRow(setupText(runtime), Tone.WARNING)
                if (runtime.issue == "tools-missing") CopyRow(INSTALL_TOOLS_COMMAND)
            }
        }
    }
}

@Composable
private fun aboutText(runtime: NativeRuntimeStatus): String? = when (runtime.id) {
    "apple-vision" -> stringResource(R.string.models_native_about_vision)
    "apple-speech" -> stringResource(R.string.models_native_about_speech)
    else -> null
}

@Composable
private fun setupText(runtime: NativeRuntimeStatus): String = when (runtime.issue) {
    "macos-too-old" -> stringResource(R.string.models_native_macos_too_old, runtime.name)
    "tools-missing" -> stringResource(R.string.models_native_tools_missing, runtime.name)
    "tools-too-old" -> stringResource(R.string.models_native_tools_too_old, runtime.name)
    else -> runtime.reason ?: stringResource(R.string.models_native_cannot_run, runtime.name)
}
