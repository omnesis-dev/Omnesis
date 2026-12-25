// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme

/** One thing to say above the screen in front. */
internal class HomeNotice(val key: String, val content: @Composable () -> Unit)

/**
 * The most urgent of [notices], and a row that shows the rest. It takes its own room above the screen, so it covers
 * none of the screen's controls, and several at once never push the screen away.
 */
@Composable
internal fun HomeNotices(notices: List<HomeNotice>, startExpanded: Boolean = false) {
    if (notices.isEmpty()) return
    val c = OmTheme.colors
    var showsAll by rememberSaveable { mutableStateOf(startExpanded) }
    val more = notices.size - 1
    // Once there is nothing left to fold, the next pair starts folded again.
    LaunchedEffect(more == 0) { if (more == 0) showsAll = false }
    Column(
        Modifier.fillMaxWidth().background(c.bgPrimary).statusBarsPadding().animateContentSize()
            .padding(start = OmSpacing.md, end = OmSpacing.md, top = OmSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Column(
            Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            (if (showsAll) notices else notices.take(1)).forEach { notice -> key(notice.key) { notice.content() } }
        }
        if (more > 0) {
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { showsAll = !showsAll }
                    .testTag("home.moreNotices").heightIn(min = 48.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    when {
                        showsAll -> stringResource(R.string.home_notices_less)
                        more == 1 -> stringResource(R.string.home_notices_one_more)
                        else -> stringResource(R.string.home_notices_more, more)
                    },
                    style = MaterialTheme.typography.labelLarge,
                    color = c.accent,
                )
                Icon(
                    Icons.Outlined.KeyboardArrowDown,
                    contentDescription = null,
                    tint = c.accent,
                    modifier = Modifier.padding(start = OmSpacing.xs).size(18.dp).rotate(if (showsAll) 180f else 0f),
                )
            }
        }
    }
}
