// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FindInPage
import androidx.compose.material.icons.outlined.GppMaybe
import androidx.compose.material.icons.outlined.PersonSearch
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.GatewayException

/** Why a page has nothing to show, where asking the gateway again would not change it. */
enum class PageUnavailable(val icon: ImageVector, @StringRes val title: Int, @StringRes val detail: Int) {
    PersonGone(Icons.Outlined.PersonSearch, R.string.page_unavailable_person_title, R.string.page_unavailable_person_detail),
    DocumentGone(Icons.Outlined.FindInPage, R.string.page_unavailable_document_title, R.string.page_unavailable_document_detail),
    OwnerOnly(Icons.Outlined.GppMaybe, R.string.page_unavailable_owner_title, R.string.page_unavailable_owner_detail),
    ;

    companion object {
        /** Null when reading the person failed for a reason that another try may get past. */
        fun readingPerson(error: Throwable): PageUnavailable? = if (error is GatewayException.NotFound) PersonGone else null

        /** Null when reading who can read a document failed for a reason that another try may get past. */
        fun readingDocumentAccess(error: Throwable): PageUnavailable? = when (error) {
            is GatewayException.NotFound -> DocumentGone
            is GatewayException.Forbidden -> OwnerOnly
            else -> null
        }
    }
}

/** Shown in place of a page that has nothing to show, with the way back. */
@Composable
fun PageUnavailableView(reason: PageUnavailable, onBack: () -> Unit, modifier: Modifier = Modifier) {
    val c = OmTheme.colors
    Column(
        modifier = modifier.fillMaxWidth().heightIn(min = 360.dp).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(reason.icon, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(42.dp))
        Text(
            stringResource(reason.title),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { heading() },
        )
        Text(
            stringResource(reason.detail),
            style = MaterialTheme.typography.bodySmall,
            color = c.textSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = OmSpacing.lg),
        )
        Button(
            onClick = onBack,
            colors = ButtonDefaults.buttonColors(containerColor = c.accent),
            modifier = Modifier.padding(top = OmSpacing.sm),
        ) { Text(stringResource(R.string.access_action_back)) }
    }
}
