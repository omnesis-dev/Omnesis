// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.common

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/**
 * The layout of a page made of groups of rows: Settings, and every page that manages one thing.
 *
 * The page has one background. What it is about stands directly on that background in a [PageHeader]; everything else
 * is a [RowGroup] on the raised surface. A group draws a hairline between its rows, from a row's text to the group's
 * inset, and none after the last. What cannot be undone is alone in the last group.
 */
@Composable
internal fun PageHeader(
    title: String,
    modifier: Modifier = Modifier,
    detail: String? = null,
    /** A small symbol right after the title. */
    mark: (@Composable () -> Unit)? = null,
    status: @Composable () -> Unit = {},
) {
    val c = OmTheme.colors
    Column(modifier.fillMaxWidth().padding(horizontal = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Marked(mark) {
            Text(
                title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                color = c.textPrimary,
                modifier = it.semantics { heading() },
            )
        }
        status()
        detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary) }
    }
}

/** How the thing on the page is doing: a dot and a word in the same colour. */
@Composable
internal fun StatusLine(text: String, color: Color) {
    val style = MaterialTheme.typography.bodyMedium
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // Beside the first line, however many lines there are.
        Box(Modifier.height(with(LocalDensity.current) { style.lineHeight.toDp() }), contentAlignment = Alignment.Center) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(color))
        }
        Text(text, style = style, fontWeight = FontWeight.Medium, color = color)
    }
}

/** The body of a grouped page: one background, one scroll, and even space between the groups. */
@Composable
internal fun GroupedPage(modifier: Modifier = Modifier, scroll: ScrollState = rememberScrollState(), content: @Composable ColumnScope.() -> Unit) =
    Column(
        modifier
            .fillMaxSize()
            .background(OmTheme.colors.bgPrimary)
            .verticalScroll(scroll)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md)
            .padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
        content = content,
    )

/** A group's heading with how many rows it holds. */
internal fun countedHeading(title: String, count: Int): String = "$title · $count"

/** The rows of a [RowGroup]. Each call adds one row, and the group puts the hairlines between them. */
internal class RowGroupScope(private val resources: Resources) {
    internal val rows = mutableListOf<@Composable () -> Unit>()

    /** A string to name a row with; the rows are described outside composition. */
    fun text(@StringRes id: Int, vararg args: Any): String = resources.getString(id, *args)

    /**
     * Any content on the group's own insets. [hasIcon] says that its text starts after an icon, and [leading] is the
     * width of whatever else its text starts after.
     */
    fun row(hasIcon: Boolean = false, leading: Dp = if (hasIcon) RowIconSize else 0.dp, content: @Composable () -> Unit) {
        val hairline = if (leading > 0.dp) Modifier.hairlineFrom(OmSpacing.lg + leading + OmSpacing.md) else Modifier
        rows += { Column(hairline) { content() } }
    }

    /** A row that opens another page. */
    fun link(
        title: String,
        caption: String? = null,
        icon: ImageVector? = null,
        value: String? = null,
        modifier: Modifier = Modifier,
        onClick: () -> Unit,
    ) {
        rows += { GroupedRow(title, caption, icon, value, modifier, opensPage = true, onClick = onClick) }
    }

    /** See [ActionRow]. */
    fun action(
        title: String,
        caption: String? = null,
        icon: ImageVector? = null,
        danger: Boolean = false,
        enabled: Boolean = true,
        value: String? = null,
        running: Boolean = false,
        modifier: Modifier = Modifier,
        onClick: () -> Unit,
    ) {
        rows += { ActionRow(title, caption, icon, enabled, danger, running, value, modifier, onClick) }
    }

    /** How something the owner just asked for went, under the row that did it. */
    fun outcome(text: String, failed: Boolean) {
        rows += { GroupedContent(Modifier.joinedAbove()) { GroupedOutcome(text, failed) } }
    }

    /** A row that opens in place, for a page that decides itself whether it is open. */
    fun details(
        title: String,
        open: Boolean,
        modifier: Modifier = Modifier,
        icon: ImageVector? = Icons.Outlined.Info,
        onToggle: () -> Unit,
    ) {
        rows += { DisclosureHead(title, open, modifier, icon = icon, onToggle = onToggle) }
    }

    /** One of several answers. [note] is a caution under the caption. */
    fun choice(title: String, selected: Boolean, caption: String? = null, note: String? = null, onSelect: () -> Unit) {
        rows += { PickRow(title, selected, caption = caption, note = note, onPick = onSelect) }
    }

    /** A fact: what it is, and its value at the end of the row. */
    fun value(title: String, value: String, caption: String? = null) {
        rows += { ValueRow(title, value, caption) }
    }

    /** A sentence on its own, where there are no rows to show. */
    fun note(text: String) {
        rows += { GroupedContent { Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.textSecondary) } }
    }

    fun toggle(title: String, checked: Boolean, caption: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
        rows += { ToggleRow(title, checked, enabled, caption, onChange) }
    }
}

/** A [GroupedSection] whose rows are listed rather than composed; it shows nothing when there are none. */
@Composable
internal fun RowGroup(
    modifier: Modifier = Modifier,
    header: String? = null,
    footer: String? = null,
    /** What the group's last action did, or why it failed. */
    outcome: ActionOutcome? = null,
    rows: RowGroupScope.() -> Unit,
) {
    val entries = RowGroupScope(LocalContext.current.resources).apply(rows).rows
    if (entries.isNotEmpty()) GroupedSection(header, footer, modifier, outcome) { entries.forEach { it() } }
}
