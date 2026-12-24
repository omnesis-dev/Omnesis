// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.SourceRecord

/** One chip in the search screen's source row: a source type the user has, its accounts folded together. */
data class SearchSourceChip(
    /** The `source:` value. */
    val type: String,
    val label: String,
    /** A source of this type, for its icon. */
    val sourceId: String,
    /** Documents across every account of the type; 0 when the gateway has not reported counts. */
    val documentCount: Int,
)

/**
 * The chips to offer: one per source type among the registered sources, most documents first and
 * then by label. With [documentsBySource] a type holding nothing gets no chip, since filtering to
 * it finds nothing; without it every type is offered. A type whose descriptor says experimental is
 * offered only while the gateway runs in experimental mode.
 */
internal fun searchSourceChips(
    sources: List<SourceRecord>,
    documentsBySource: Map<String, Int>?,
    experimental: Boolean,
    catalog: SourceCatalog,
): List<SearchSourceChip> = sources
    .filterNot { it.archived }
    .groupBy { it.type.ifBlank { catalog.typeOf(it.id) } }
    .filterKeys { it.isNotBlank() && (experimental || !catalog.isExperimental(it)) }
    .map { (type, accounts) ->
        SearchSourceChip(
            type = type,
            label = catalog.familyLabel(type),
            sourceId = accounts.first().id,
            documentCount = accounts.sumOf { documentsBySource?.get(it.id) ?: 0 },
        )
    }
    .filter { documentsBySource == null || it.documentCount > 0 }
    .sortedWith(compareByDescending<SearchSourceChip> { it.documentCount }.thenBy { it.label.lowercase() })

@Composable
internal fun SearchSourceChipRow(
    chips: List<SearchSourceChip>,
    query: String,
    catalog: SourceCatalog,
    onToggle: (String) -> Unit,
) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = OmSpacing.lg),
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        chips.forEach { chip ->
            val selected = SourceFilterQuery.contains(chip.type, query)
            FilterChip(
                selected = selected,
                onClick = { onToggle(chip.type) },
                label = { Text(chip.label, fontSize = 13.sp) },
                leadingIcon = { SourceIcon(catalog.iconModel(chip.sourceId), size = 16.dp) },
                modifier = Modifier.testTag("search.source.${chip.type}"),
                colors = FilterChipDefaults.filterChipColors(
                    containerColor = c.bgPrimary,
                    labelColor = c.textSecondary,
                    selectedContainerColor = c.accent.copy(alpha = 0.16f),
                    selectedLabelColor = c.textPrimary,
                ),
                border = FilterChipDefaults.filterChipBorder(
                    enabled = true,
                    selected = selected,
                    borderColor = c.border,
                    selectedBorderColor = c.accent,
                    selectedBorderWidth = 1.dp,
                ),
            )
        }
    }
}
