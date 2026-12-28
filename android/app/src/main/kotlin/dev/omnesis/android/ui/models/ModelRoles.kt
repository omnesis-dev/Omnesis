// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.CapabilityMeta

/*
 * The gateway names and describes what models are used for, in English only. The two picture
 * models are said in the app's own language; every other one keeps the gateway's words.
 */

/** What the use of a model is called. */
@Composable
internal fun modelRoleTitle(cap: CapabilityMeta): String = when (cap.role) {
    IMAGE_EMBEDDER_ROLE -> stringResource(R.string.model_role_image_search)
    IMAGE_CAPTIONER_ROLE -> stringResource(R.string.model_role_image_descriptions)
    else -> cap.title
}

/** What the model of [cap] is used for. */
@Composable
internal fun modelRoleDescription(cap: CapabilityMeta): String = when (cap.role) {
    IMAGE_EMBEDDER_ROLE -> stringResource(R.string.model_role_image_search_about)
    IMAGE_CAPTIONER_ROLE -> stringResource(R.string.model_role_image_descriptions_about)
    else -> cap.description
}
