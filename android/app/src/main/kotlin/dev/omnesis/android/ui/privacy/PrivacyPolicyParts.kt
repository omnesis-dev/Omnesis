// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.ui.common.gatewayErrorKind
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MarkdownText
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.settings.gateway.BarAction
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.Tone

/** The bar's text button; a spinner while its work is under way. */
@Composable
internal fun PolicyBarAction(label: String, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    if (busy) OmSpinner(Modifier.padding(horizontal = OmSpacing.lg).size(20.dp), color = OmTheme.colors.accent, strokeWidth = 2.dp)
    else BarAction(label, enabled, onClick)
}

/** How the last change to a policy went. */
@Composable
internal fun PolicyNoticeGroup(notice: PolicyNotice) = GroupedSection {
    NoteRow(notice.message.text(), if (notice.failed) Tone.DANGER else Tone.SUCCESS)
}

/** The page still shows what was read before, because reading it again failed. */
@Composable
internal fun RefreshFailedGroup(error: Throwable) = GroupedSection {
    NoteRow(stringResource(R.string.refresh_failed, gatewayErrorKind(error).title()), Tone.WARNING)
}

/** One of two views of the same thing, side by side. */
@Composable
internal fun <T> PolicyChoice(options: List<Pair<T, Int>>, selected: T, onSelect: (T) -> Unit) {
    val c = OmTheme.colors
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { index, (value, label) ->
            SegmentedButton(
                selected = value == selected,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                colors = SegmentedButtonDefaults.colors(
                    activeContainerColor = c.bgSecondary,
                    activeContentColor = c.textPrimary,
                    activeBorderColor = c.border,
                    inactiveContainerColor = Color.Transparent,
                    inactiveContentColor = c.textSecondary,
                    inactiveBorderColor = c.border,
                ),
                icon = {},
            ) { Text(stringResource(label)) }
        }
    }
}

/** One policy text, rendered, as the row of a group. */
@Composable
internal fun PrivacyPolicyText(text: String) = GroupedContent {
    MarkdownText(markdown = text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textPrimary, fitTables = true)
}

/** [text] without its first heading where that only repeats [title], which the page already shows above it. */
internal fun policyTextUnderTitle(text: String, title: String): String {
    val body = text.trimStart()
    val first = body.lineSequence().first()
    val repeats = first.startsWith("# ") && first.removePrefix("# ").trim().equals(title.trim(), ignoreCase = true)
    return if (repeats) body.removePrefix(first).trimStart() else text
}
