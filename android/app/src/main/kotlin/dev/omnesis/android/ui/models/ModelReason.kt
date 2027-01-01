// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R

/**
 * The app's own words for a reason the gateway names, which say what the owner must do first; null
 * for one this build does not know.
 */
@StringRes
internal fun modelReasonRes(code: String?): Int? = when (code) {
    "service_removed" -> R.string.model_reason_service_removed
    "api_key_missing" -> R.string.model_reason_key_missing
    "model_not_downloaded" -> R.string.model_reason_not_downloaded
    "remote_inference_disabled" -> R.string.model_reason_outside_off
    else -> null
}

/** Why a model cannot be used. Without a code known here, as from an older gateway, it is [reason] as it came. */
@Composable
internal fun modelReason(reason: String?, code: String?): String? =
    modelReasonRes(code)?.let { stringResource(it) } ?: reason?.takeIf { it.isNotBlank() }
