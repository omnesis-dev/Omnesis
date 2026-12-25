// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.CallMerge
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.Group
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.MergedFromPerson
import dev.omnesis.android.ui.common.RowGroup
import dev.omnesis.android.ui.common.countedHeading

/** On a person who was merged into another: says so, and opens the other. */
@Composable
fun MergedIntoBanner(targetName: String?, onOpen: () -> Unit) {
    val title = stringResource(R.string.person_merged_into, targetName ?: stringResource(R.string.person_merged_someone))
    val body = stringResource(R.string.person_merged_into_body)
    RowGroup { link(title, caption = body, icon = Icons.AutoMirrored.Outlined.CallMerge, onClick = onOpen) }
}

/** On a person others were merged into: how many, and the way to see who. */
@Composable
fun MergedFromSummary(count: Int, onShowDetails: () -> Unit) {
    val title = if (count == 1) stringResource(R.string.person_merged_from_one) else stringResource(R.string.person_merged_from_many, count)
    RowGroup { link(title, icon = Icons.Outlined.Group, onClick = onShowDetails) }
}

/** Body of the bottom sheet that lists everyone who was merged into one person. */
@Composable
fun MergedFromSheetBody(
    merged: List<MergedFromPerson>,
    canonicalName: String,
    iconFor: (String) -> SourceIconModel,
    onOpenPerson: (id: String, name: String?) -> Unit,
) {
    val target = canonicalName.ifBlank { stringResource(R.string.person_merged_this) }
    Column(Modifier.fillMaxWidth().background(OmTheme.colors.bgPrimary).padding(start = OmSpacing.lg, end = OmSpacing.lg, bottom = OmSpacing.xl)) {
        RowGroup(header = countedHeading(stringResource(R.string.person_merged_into, target), merged.size)) {
            merged.forEach { person ->
                row(leading = PersonRowAvatar) { MergedFromRow(person, iconFor) { onOpenPerson(person.id, person.canonicalName) } }
            }
        }
    }
}

/** The avatar at the start of a row about a person. */
internal val PersonRowAvatar = 32.dp

@Composable
private fun MergedFromRow(person: MergedFromPerson, iconFor: (String) -> SourceIconModel, onOpen: () -> Unit) {
    val c = OmTheme.colors
    val name = person.canonicalName.ifBlank { stringResource(R.string.person_no_name) }
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).heightIn(min = 56.dp)
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        PeopleAvatar(name = name, isSelf = false, size = PersonRowAvatar)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            personRelativeTime(person.appliedAt.takeIf { it.isNotBlank() })?.let {
                Text(stringResource(R.string.person_merged_when, it), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
        }
        if (person.sourceIds.isNotEmpty()) PersonSourceStrip(sourceIds = person.sourceIds, iconFor = iconFor, max = 4)
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
    }
}
