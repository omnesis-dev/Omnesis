// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import javax.inject.Inject

/** Says some watches stopped because what they read changed, and resumes them. */
@Composable
internal fun WatchesDriftNotice(count: Int, restamp: WatchesRestampUi, onRestampAll: () -> Unit) {
    val c = OmTheme.colors
    val resources = LocalContext.current.resources
    NoticeCard(if (count > 0) c.warning else c.textSecondary) {
        if (count > 0) {
            Text(
                if (count == 1) stringResource(R.string.watches_drift_one) else stringResource(R.string.watches_drift_many, count),
                style = MaterialTheme.typography.bodyMedium,
                color = c.textPrimary,
            )
            OutlinedButton(onClick = onRestampAll, enabled = !restamp.running, modifier = Modifier.testTag("watches-restamp-all")) {
                Text(stringResource(if (restamp.running) R.string.watches_restamping else R.string.watches_restamp_all))
            }
        }
        restamp.report?.let {
            Text(resources.watchRestampSummary(it), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
        }
        restamp.error?.let {
            Text(
                resources.watchFailureText(it, stringResource(R.string.watches_failed_restamp)),
                style = MaterialTheme.typography.bodySmall,
                color = c.danger,
            )
        }
    }
}

/** No model can compile a new watch; opens where one is assigned. */
@Composable
internal fun WatchCompilerMissingNotice(onOpenModels: () -> Unit) {
    val c = OmTheme.colors
    NoticeCard(c.warning) {
        Text(stringResource(R.string.watches_compiler_missing), style = MaterialTheme.typography.bodyMedium, color = c.textPrimary)
        OutlinedButton(onClick = onOpenModels) { Text(stringResource(R.string.watches_assign_model)) }
    }
}

@Composable
private fun NoticeCard(tint: Color, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(vertical = OmSpacing.sm)
            .background(tint.copy(alpha = 0.12f), RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.md),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        content = content,
    )
}

/** The ended watch requests the owner put away on this phone, newest last. */
class DismissedWatchRequests @Inject constructor(@ApplicationContext context: Context) {
    private val preferences = context.getSharedPreferences("omnesis_watches", Context.MODE_PRIVATE)

    fun ids(): Set<String> = stored().toSet()

    /** Bounded: the gateway itself stops listing a request after a while. */
    fun add(id: String): Set<String> {
        val next = (stored() - id + id).takeLast(KEPT)
        preferences.edit().putString(KEY, next.joinToString("\n")).apply()
        return next.toSet()
    }

    private fun stored(): List<String> = preferences.getString(KEY, null).orEmpty().split("\n").filter { it.isNotEmpty() }

    private companion object {
        const val KEY = "dismissed_requests"
        const val KEPT = 100
    }
}
