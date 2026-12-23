// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.SearchResultItem
import dev.omnesis.android.ui.document.docTypeLabel

internal data class SearchFacet(val value: String, val count: Int)

/** How the loaded results split by document type and by source, largest first. */
internal data class SearchFacets(val types: List<SearchFacet>, val sources: List<SearchFacet>) {
    /** Results that are all one type from one source leave nothing to narrow. */
    val isUseful: Boolean get() = types.size > 1 || sources.size > 1
}

internal fun searchFacets(items: List<SearchResultItem>) = SearchFacets(
    types = facetCounts(items.map { it.documentType }),
    sources = facetCounts(items.map { it.sourceId }),
)

private fun facetCounts(values: List<String>): List<SearchFacet> =
    values.filter { it.isNotBlank() }
        .groupingBy { it }.eachCount()
        .map { SearchFacet(it.key, it.value) }
        .sortedByDescending { it.count }

/** [query] narrowed by one more `key:value`, or unchanged when it already carries it. */
internal fun narrowedQuery(query: String, key: String, value: String): String {
    val token = if (value.any(Char::isWhitespace)) "$key:\"$value\"" else "$key:$value"
    val text = query.trim()
    return if (" $text ".contains(" $token ", ignoreCase = true)) text else "$text $token".trim()
}

@Composable
internal fun SearchFacetRows(
    facets: SearchFacets,
    catalog: SourceCatalog,
    onNarrow: (key: String, value: String) -> Unit,
) {
    Column(
        Modifier.padding(bottom = OmSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        if (facets.types.size > 1) {
            FacetLine(stringResource(R.string.search_facet_type)) {
                facets.types.forEach { facet ->
                    FacetButton(docTypeLabel(facet.value) ?: facet.value, facet, "type") {
                        onNarrow("type", facet.value)
                    }
                }
            }
        }
        if (facets.sources.size > 1) {
            FacetLine(stringResource(R.string.search_facet_source)) {
                facets.sources.forEach { facet ->
                    FacetButton(
                        catalog.label(facet.value),
                        facet,
                        "source",
                        icon = { SourceIcon(catalog.iconModel(facet.value), size = 14.dp) },
                    ) { onNarrow("source", facet.value) }
                }
            }
        }
    }
}

@Composable
private fun FacetLine(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        Text(title, fontSize = 11.sp, color = OmTheme.colors.textMuted)
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) { content() }
    }
}

@Composable
private fun FacetButton(
    label: String,
    facet: SearchFacet,
    key: String,
    icon: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgSecondary)
            .clickable(role = Role.Button, onClick = onClick)
            .testTag("search.facet.$key.${facet.value}")
            .heightIn(min = 36.dp)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        icon?.invoke()
        Text(label, fontSize = 13.sp, color = c.textPrimary)
        Text(facet.count.toString(), fontSize = 12.sp, color = c.textMuted)
    }
}
