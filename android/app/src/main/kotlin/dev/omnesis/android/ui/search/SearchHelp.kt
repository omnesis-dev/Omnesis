// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PersonDetail
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.RowGroup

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

/** What Search shows before a search: examples to tap, and the filters on demand. */
@Composable
internal fun SearchHelp(anchors: SearchAnchors, onPick: (String) -> Unit, startExpanded: Boolean = false) {
    var expanded by rememberSaveable { mutableStateOf(startExpanded) }
    val filters = stringResource(R.string.search_syntax_summary)
    GroupedPage {
        PageHeader(stringResource(R.string.search_help_title), detail = stringResource(R.string.search_help_subtitle))
        RowGroup(header = stringResource(R.string.search_help_examples)) {
            row(hasIcon = true) { HelpExample("after:\"last week\"", stringResource(R.string.search_example_last_week), onPick) }
            anchors.firstName?.let { name ->
                row(hasIcon = true) { HelpExample("from:$name", stringResource(R.string.search_example_from, name), onPick) }
            }
            row(hasIcon = true) { HelpExample("type:note", stringResource(R.string.search_example_notes), onPick) }
        }
        RowGroup {
            details(filters, expanded, icon = Icons.Outlined.FilterList, modifier = Modifier.testTag("search.syntax")) { expanded = !expanded }
        }
        if (expanded) FilterGuide(anchors)
    }
}

@Composable
private fun HelpExample(query: String, label: String, onPick: (String) -> Unit) =
    GroupedRow(label, caption = query, icon = Icons.Outlined.Search, modifier = Modifier.clickable(role = Role.Button) { onPick(query) })

/** The document types a gateway indexes, as `type:` values, after the one the example shows. */
private const val TYPE_VALUES = "note, event, conversation, file, attachment, task, contact, bookmark, " +
    "webpage, browsing-history, activity, document, reminder, project"

/** Every filter, one group per thing it narrows by. */
@Composable
private fun FilterGuide(anchors: SearchAnchors) {
    RowGroup(header = stringResource(R.string.search_filters_people)) {
        anchors.firstName?.let { row { FilterRow("from:$it", stringResource(R.string.search_syntax_from_name, it)) } }
        anchors.personEmail?.let { row { FilterRow("from:$it", stringResource(R.string.search_syntax_from_email, "me")) } }
        row { FilterRow("to:me", stringResource(R.string.search_syntax_to_me)) }
        anchors.personName?.let { row { FilterRow("with:\"$it\"", stringResource(R.string.search_syntax_with, it)) } }
    }
    RowGroup(header = stringResource(R.string.search_filters_dates)) {
        row {
            FilterRow(
                "after:\"last week\"",
                stringResource(R.string.search_syntax_after, "today, yesterday, \"last month\", \"last year\""),
            )
        }
        row { FilterRow("before:2024-01-01", stringResource(R.string.search_syntax_before, "YYYY-MM-DD")) }
    }
    RowGroup(header = stringResource(R.string.search_filters_types)) {
        row { FilterRow("type:email", stringResource(R.string.search_syntax_type, TYPE_VALUES)) }
    }
    RowGroup(header = stringResource(R.string.search_filters_sources)) {
        anchors.sourceId?.let { row { FilterRow("source:$it", stringResource(R.string.search_syntax_source_full)) } }
        anchors.sourceType?.let { type ->
            row { FilterRow("source:$type", stringResource(R.string.search_syntax_source_bare, anchors.sourceLabel ?: type)) }
        }
        if (anchors.providerId != null && anchors.providerName != null) {
            row { FilterRow("source:${anchors.providerId}", stringResource(R.string.search_syntax_provider, anchors.providerName)) }
        }
        row { FilterRow("#INBOX", stringResource(R.string.search_syntax_tag, "tag:work")) }
    }
    RowGroup(header = stringResource(R.string.search_filters_combining)) {
        row { FilterRow("from:alice to:bob", stringResource(R.string.search_syntax_and)) }
        row { FilterRow("from:alice from:bob", stringResource(R.string.search_syntax_or)) }
        row {
            GroupedContent {
                Text(
                    stringResource(R.string.search_syntax_hint, "AND, OR, NOT"),
                    style = MaterialTheme.typography.bodySmall,
                    color = OmTheme.colors.textSecondary,
                )
            }
        }
    }
}

@Composable
private fun FilterRow(query: String, meaning: String) {
    val c = OmTheme.colors
    GroupedContent {
        SelectionContainer {
            Text(query, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace, color = c.textPrimary)
        }
        Text(meaning, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    }
}
