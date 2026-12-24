// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PersonDetail

/**
 * What the help's examples are built from: the user's own busiest person and source. A part that
 * is null drops the examples that need it, so the help never names anybody or any source the
 * corpus does not hold.
 */
data class SearchAnchors(
    val personName: String? = null,
    val personEmail: String? = null,
    /** The account-bearing source with the most documents, `<type>:<account>`. */
    val sourceId: String? = null,
    val sourceLabel: String? = null,
    /** The provider serving several of the user's source types, and its name. */
    val providerId: String? = null,
    val providerName: String? = null,
) {
    /** A name fragment is enough: `from:` matches part of a name. */
    val firstName: String? get() = personName?.split(WHITESPACE)?.firstOrNull { it.isNotBlank() }
    val sourceType: String? get() = sourceId?.substringBefore(':')?.takeIf { it.isNotBlank() }

    private companion object {
        val WHITESPACE = Regex("\\s+")
    }
}

/** Name and email of [person] for the help; a contact known only by a number has no name to show. */
internal fun personAnchors(person: PersonDetail?): SearchAnchors = SearchAnchors(
    personName = person?.canonicalName?.trim()?.takeIf { name -> name.any(Char::isLetter) && '@' !in name },
    personEmail = person?.aliases?.firstOrNull { it.aliasType == "email" }?.alias?.takeIf { it.isNotBlank() },
)

@Composable
internal fun SearchHelp(anchors: SearchAnchors, onPick: (String) -> Unit, startExpanded: Boolean = false) {
    val c = OmTheme.colors
    var expanded by rememberSaveable { mutableStateOf(startExpanded) }
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(
            stringResource(R.string.search_help_title),
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        Text(
            stringResource(R.string.search_help_subtitle),
            style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp),
            color = c.textSecondary,
        )
        Column {
            HelpExample("after:\"last week\"", stringResource(R.string.search_example_last_week), onPick)
            anchors.firstName?.let { name ->
                HelpExample("from:$name", stringResource(R.string.search_example_from, name), onPick)
            }
            HelpExample("type:note", stringResource(R.string.search_example_notes), onPick)
        }
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .testTag("search.syntax")
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                stringResource(R.string.search_syntax_summary),
                fontSize = 15.sp,
                color = c.accent,
                modifier = Modifier.weight(1f),
            )
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = c.accent,
                modifier = Modifier.size(20.dp),
            )
        }
        if (expanded) SyntaxList(anchors)
    }
}

@Composable
private fun HelpExample(query: String, label: String, onPick: (String) -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clickable { onPick(query) }
            .heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(Icons.Outlined.Search, contentDescription = null, tint = c.accent, modifier = Modifier.size(18.dp))
        Text(label, fontSize = 15.sp, color = c.textPrimary, modifier = Modifier.weight(1f))
        Text(query, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = c.textMuted)
    }
    HorizontalDivider(thickness = 1.dp, color = c.borderLight)
}

/** The document types a gateway indexes, as `type:` values. */
private const val TYPE_VALUES = "email, event, note, conversation, file, attachment, task, contact, bookmark, " +
    "webpage, browsing-history, activity, document, reminder, project"

@Composable
private fun SyntaxList(anchors: SearchAnchors) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        anchors.firstName?.let { SyntaxRow("from:$it", stringResource(R.string.search_syntax_from_name)) }
        anchors.personEmail?.let {
            SyntaxRow("from:$it", stringResource(R.string.search_syntax_from_email, "+15550100123", "me"))
        }
        SyntaxRow("to:me", stringResource(R.string.search_syntax_to_me))
        anchors.personName?.let { SyntaxRow("with:\"$it\"", stringResource(R.string.search_syntax_with)) }
        SyntaxRow("from:alice to:bob", stringResource(R.string.search_syntax_and))
        SyntaxRow("type:email", stringResource(R.string.search_syntax_type, TYPE_VALUES))
        anchors.sourceId?.let { SyntaxRow("source:$it", stringResource(R.string.search_syntax_source_full)) }
        anchors.sourceType?.let { type ->
            SyntaxRow(
                "source:$type",
                stringResource(R.string.search_syntax_source_bare, anchors.sourceLabel ?: type),
            )
        }
        if (anchors.providerId != null && anchors.providerName != null) {
            SyntaxRow(
                "source:${anchors.providerId}",
                stringResource(R.string.search_syntax_provider, anchors.providerName),
            )
        }
        SyntaxRow(
            "after:\"last week\"",
            stringResource(R.string.search_syntax_after, "today, yesterday, \"last month\", \"last year\""),
        )
        SyntaxRow("before:2024-01-01", stringResource(R.string.search_syntax_before, "YYYY-MM-DD"))
        SyntaxRow("#INBOX", stringResource(R.string.search_syntax_tag, "tag:work"))
        Text(
            stringResource(R.string.search_syntax_hint, "from:alice from:bob", "AND/OR/NOT"),
            fontSize = 13.sp,
            color = OmTheme.colors.textSecondary,
        )
    }
}

@Composable
private fun SyntaxRow(query: String, meaning: String) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(query, fontFamily = FontFamily.Monospace, fontSize = 13.sp, color = c.textPrimary)
        Text(meaning, fontSize = 13.sp, color = c.textSecondary)
    }
}
