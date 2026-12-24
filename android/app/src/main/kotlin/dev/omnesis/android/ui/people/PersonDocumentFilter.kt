// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/** Which of a person's loaded documents to leave out, by where they came from and what the person was in them. */
internal data class PersonDocumentFilter(
    val hiddenSources: Set<String> = emptySet(),
    val hiddenRoles: Set<String> = emptySet(),
) {
    val isActive: Boolean get() = hiddenSources.isNotEmpty() || hiddenRoles.isNotEmpty()

    /** A document goes when its source is hidden, or when every role the person has in it is. */
    fun apply(docs: List<PersonDetailViewModel.DocRow>): List<PersonDetailViewModel.DocRow> =
        if (!isActive) docs
        else docs.filterNot { doc ->
            doc.sourceId in hiddenSources || (doc.roles.isNotEmpty() && hiddenRoles.containsAll(doc.roles))
        }

    fun toggleSource(id: String) = copy(hiddenSources = hiddenSources.toggle(id))
    fun toggleRole(role: String) = copy(hiddenRoles = hiddenRoles.toggle(role))

    private fun Set<String>.toggle(value: String) = if (value in this) this - value else this + value
}

internal data class PersonDocumentFilterOptions(val sources: List<Source>, val roles: List<String>) {
    data class Source(val id: String, val label: String, val icon: SourceIconModel)

    /** With one source and one role there is nothing to tell apart. */
    val isUseful: Boolean get() = sources.size > 1 || roles.size > 1
}

internal fun personDocumentFilterOptions(docs: List<PersonDetailViewModel.DocRow>) = PersonDocumentFilterOptions(
    sources = docs.mapNotNull { doc ->
        doc.sourceId?.let { PersonDocumentFilterOptions.Source(it, doc.sourceInstanceLabel, doc.icon) }
    }.distinctBy { it.id }.sortedBy { it.label.lowercase() },
    roles = docs.flatMap { it.roles }.distinct().sorted(),
)

@Composable
internal fun PersonDocumentFilterRow(
    options: PersonDocumentFilterOptions,
    filter: PersonDocumentFilter,
    onChange: (PersonDocumentFilter) -> Unit,
) {
    Column {
        if (options.sources.size > 1) {
            FilterLine(stringResource(R.string.person_docs_filter_sources)) {
                options.sources.forEach { source ->
                    ToggleChip(
                        label = source.label,
                        selected = source.id !in filter.hiddenSources,
                        onClick = { onChange(filter.toggleSource(source.id)) },
                        icon = { SourceIcon(source.icon, size = 14.dp) },
                    )
                }
            }
        }
        if (options.roles.size > 1) {
            FilterLine(stringResource(R.string.person_docs_filter_relationship)) {
                options.roles.forEach { role ->
                    ToggleChip(
                        label = role.replaceFirstChar { it.uppercase() },
                        selected = role !in filter.hiddenRoles,
                        onClick = { onChange(filter.toggleRole(role)) },
                    )
                }
            }
        }
    }
}

@Composable
private fun FilterLine(label: String, chips: @Composable () -> Unit) {
    Column {
        Text(label, fontSize = 11.sp, color = OmTheme.colors.textMuted)
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) { chips() }
    }
}

@Composable
private fun ToggleChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    icon: (@Composable () -> Unit)? = null,
) {
    val c = OmTheme.colors
    FilterChip(
        selected = selected,
        onClick = onClick,
        label = { Text(label, fontSize = 12.sp) },
        leadingIcon = icon,
        colors = FilterChipDefaults.filterChipColors(
            containerColor = c.bgPrimary,
            labelColor = c.textMuted,
            selectedContainerColor = c.bgTertiary,
            selectedLabelColor = c.textPrimary,
        ),
        border = FilterChipDefaults.filterChipBorder(
            enabled = true,
            selected = selected,
            borderColor = c.border,
            selectedBorderColor = c.border,
            selectedBorderWidth = 1.dp,
        ),
    )
}
