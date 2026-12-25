// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.watches

import android.content.Context
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.RowGroup
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filter

/** Says some watches need the owner's OK after an update, and resumes them. */
@Composable
internal fun WatchesDriftNotice(count: Int, restamp: WatchesRestampUi, onRestampAll: () -> Unit) {
    val resources = LocalContext.current.resources
    val failed = stringResource(R.string.watches_failed_restamp)
    val title = if (count == 1) stringResource(R.string.watches_drift_one) else stringResource(R.string.watches_drift_many, count)
    val caption = stringResource(R.string.watches_drift_caption)
    val resume = stringResource(if (count == 1) R.string.watch_resume else R.string.watches_resume_all)
    val warning = OmTheme.colors.warning
    RowGroup {
        if (count > 0) {
            row(hasIcon = true) { GroupedRow(title, caption, Icons.Outlined.WarningAmber, iconColor = warning) }
            action(
                resume,
                icon = Icons.Outlined.PlayArrow,
                running = restamp.running,
                modifier = Modifier.testTag("watches-restamp-all"),
                onClick = onRestampAll,
            )
        }
        restamp.report?.let { outcome(resources.watchRestampSummary(it), failed = false) }
        restamp.error?.let { outcome(resources.watchFailureText(it, failed), failed = true) }
    }
}

/** No model can turn a request into a watch; opens where one is chosen. The owner can put it away for now. */
@Composable
internal fun WatchCompilerMissingNotice(onOpenModels: () -> Unit, onClose: () -> Unit) {
    val c = OmTheme.colors
    val title = stringResource(R.string.watches_compiler_missing)
    val caption = stringResource(R.string.watches_compiler_missing_detail)
    val choose = stringResource(R.string.watches_choose_model)
    RowGroup {
        row(hasIcon = true) {
            GroupedRow(
                title,
                caption,
                Icons.Outlined.WarningAmber,
                iconColor = c.warning,
                trailing = {
                    IconButton(onClick = onClose, modifier = Modifier.testTag("watches-compiler-notice-close")) {
                        Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.access_action_close), tint = c.textSecondary)
                    }
                },
            )
        }
        link(choose, onClick = onOpenModels)
    }
}

/** The ended watch requests the owner put away on this phone. */
@Singleton
class DismissedWatchRequests @Inject constructor(@ApplicationContext context: Context) {
    private val preferences = context.getSharedPreferences("omnesis_watches", Context.MODE_PRIVATE)
    private val _ids = MutableStateFlow(stored().toSet())
    val ids: StateFlow<Set<String>> = _ids.asStateFlow()

    /** Bounded: the gateway itself stops listing a request after a while. */
    fun add(id: String) {
        val next = (stored() - id + id).takeLast(KEPT)
        preferences.edit().putString(KEY, next.joinToString("\n")).apply()
        _ids.value = next.toSet()
    }

    private fun stored(): List<String> = preferences.getString(KEY, null).orEmpty().split("\n").filter { it.isNotEmpty() }

    private companion object {
        const val KEY = "dismissed_requests"
        const val KEPT = 100
    }
}
