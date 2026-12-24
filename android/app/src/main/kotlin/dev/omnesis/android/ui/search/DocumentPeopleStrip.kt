// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.search

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.DocumentPeople
import dev.omnesis.android.transport.dto.DocumentPerson
import dev.omnesis.android.ui.people.PeopleAvatar
import java.text.NumberFormat

/** Who a result shows, and how many more are on it. */
internal data class ShownPeople(val people: List<DocumentPerson>, val more: Int)

/** One entry a person, in at most [slots] places; the last place counts the rest when they do not all fit. */
internal fun DocumentPeople.shown(slots: Int = 4): ShownPeople {
    val distinct = people.distinctBy { it.personId }
    val count = maxOf(total ?: 0, distinct.size)
    val visible = distinct.take(if (count > slots) slots - 1 else slots)
    return ShownPeople(visible, if (visible.isEmpty()) 0 else count - visible.size)
}

/** The people on a search result; tapping one opens them. */
@Composable
internal fun DocumentPeopleStrip(people: DocumentPeople, onOpenPerson: (id: String, name: String) -> Unit) {
    val shown = people.shown()
    if (shown.people.isEmpty()) return
    // Lines the first avatar up with the text above, past its tap area.
    Row(Modifier.offset(x = (-6).dp), verticalAlignment = Alignment.CenterVertically) {
        shown.people.forEach { person ->
            Box(
                Modifier.size(36.dp).clip(CircleShape)
                    .clickable(
                        onClickLabel = stringResource(R.string.document_item_open_person, person.canonicalName),
                        role = Role.Button,
                    ) { onOpenPerson(person.personId, person.canonicalName) }
                    .testTag("search.person.${person.personId}"),
                contentAlignment = Alignment.Center,
            ) {
                PeopleAvatar(person.canonicalName, isSelf = person.isSelf, size = 24.dp)
            }
        }
        if (shown.more > 0) {
            val count = NumberFormat.getIntegerInstance(LocalConfiguration.current.locales[0]).format(shown.more)
            Text(
                text = "+$count",
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                color = OmTheme.colors.textMuted,
                modifier = Modifier.padding(start = 4.dp),
            )
        }
    }
}
