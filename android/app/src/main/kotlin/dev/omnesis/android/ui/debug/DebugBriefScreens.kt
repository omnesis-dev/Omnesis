// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.debug.MorningBrief
import dev.omnesis.android.transport.dto.debug.WouldPush
import java.time.LocalDate
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

// --- The morning brief, day by day ---

@HiltViewModel
class BrainMorningBriefViewModel internal constructor(gateway: DebugGateway, private val today: () -> LocalDate) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session), LocalDate::now)

    private val _day = MutableStateFlow<LocalDate?>(null)

    /** The day being read. `null` is the latest brief, whichever day it was for. */
    val day: StateFlow<LocalDate?> = _day.asStateFlow()
    private val loader = DebugLoader { gateway.call { debug.morningBrief(_day.value?.toString()) } }
    val brief = loader.state
    private var job: Job? = null

    fun refresh() = read(clear = false)

    /** Moves from the day on screen. The latest brief stands for the day it was sent for. */
    fun shift(days: Long) = show((_day.value ?: brief.value.value.sentDay() ?: today()).plusDays(days))

    fun latest() = show(null)

    private fun show(day: LocalDate?) {
        _day.value = day
        read(clear = true)
    }

    private fun read(clear: Boolean) {
        job?.cancel()
        job = viewModelScope.launch { loader.load(clear = clear) }
    }
}

private fun MorningBrief?.sentDay(): LocalDate? = this?.sent?.day?.let { runCatching { LocalDate.parse(it) }.getOrNull() }

@Composable
internal fun BrainMorningBriefScreen(nav: DebugNav, vm: BrainMorningBriefViewModel = hiltViewModel()) {
    val brief by vm.brief.collectAsStateWithLifecycle()
    val day by vm.day.collectAsStateWithLifecycle()
    LoadOnce(brief, vm::refresh)
    BrainMorningBriefContent(brief, day, nav, vm::shift, vm::latest, vm::refresh)
}

@Composable
internal fun BrainMorningBriefContent(
    load: DebugLoad<MorningBrief>,
    day: LocalDate?,
    nav: DebugNav,
    onShift: (Long) -> Unit,
    onLatest: () -> Unit,
    onRefresh: () -> Unit,
) {
    DebugPage(
        stringResource(R.string.debug_morning_brief),
        load,
        "load the morning brief",
        nav,
        onRefresh,
        header = { item { DayBar(day?.toString() ?: load.value?.sent?.day, latest = day == null, onShift, onLatest) } },
    ) { brief ->
        val sent = brief.sent
        item {
            when {
                sent != null -> DebugCard {
                    Fact(stringResource(R.string.debug_obs_shipped), instantText(sent.sentAt))
                    sent.conversationId?.let { id ->
                        Link(stringResource(R.string.debug_open_conversation)) { nav.openConversation(id) }
                    }
                }
                day != null -> Secondary(stringResource(R.string.debug_no_brief_day, dayText(day.toString())))
                else -> Secondary(stringResource(R.string.debug_no_brief))
            }
        }
        if (sent == null && brief.items.isNotEmpty()) item { Secondary(stringResource(R.string.debug_brief_waiting)) }
        if (sent != null && brief.items.isEmpty()) item { EmptyNote(stringResource(R.string.debug_brief_no_items)) }
        items(brief.items.size) { index ->
            val item = brief.items[index]
            val observation = item.observation
            // An observation the gateway has removed has no page to open.
            val open: (() -> Unit)? = observation?.let { { nav.open(brainRoute(BrainSection.Observations, it.id)) } }
            DebugCard(onClick = open) {
                CardTitle("${numberText(item.rank)}. ${observation?.summary ?: item.observationId}", chevron = open != null) {
                    observation?.let { StatePill(it.state) }
                }
            }
        }
    }
}

@Composable
private fun DayBar(day: String?, latest: Boolean, onShift: (Long) -> Unit, onLatest: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onShift(-1) }) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.debug_previous))
        }
        Text(
            day?.let { dayText(it) } ?: stringResource(R.string.debug_latest),
            style = MaterialTheme.typography.bodyMedium,
            color = OmTheme.colors.textPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = { onShift(1) }, enabled = !latest) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.debug_next))
        }
        TextButton(onClick = onLatest, enabled = !latest) { Text(stringResource(R.string.debug_latest)) }
    }
}

// --- What would have been pushed ---

@HiltViewModel
class BrainWouldPushViewModel internal constructor(gateway: DebugGateway) :
    DebugValueViewModel<List<WouldPush>>({ gateway.call { debug.wouldPush() } }) {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))
}

@Composable
internal fun BrainWouldPushScreen(nav: DebugNav, vm: BrainWouldPushViewModel = hiltViewModel()) {
    val entries by vm.state.collectAsStateWithLifecycle()
    LoadOnce(entries, vm::refresh)
    BrainWouldPushContent(entries, nav, vm::refresh)
}

@Composable
internal fun BrainWouldPushContent(load: DebugLoad<List<WouldPush>>, nav: DebugNav, onRefresh: () -> Unit) {
    DebugPage(stringResource(R.string.debug_would_push), load, "load what would have been pushed", nav, onRefresh) { entries ->
        item { Secondary(stringResource(R.string.debug_would_push_hint)) }
        if (entries.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_would_push)) }
        items(entries.size, key = { entries[it].id }) { index ->
            val entry = entries[index]
            DebugCard(onClick = { nav.open(brainRoute(BrainSection.Observations, entry.id)) }) {
                CardTitle(entry.summary, chevron = true) { StatePill(entry.state) }
                Fact(stringResource(R.string.debug_would_push_at), instantText(entry.wouldPushAt))
                entry.shippedAt?.let { Fact(stringResource(R.string.debug_obs_shipped), instantText(it)) }
                entry.relevantUntil?.let { Fact(stringResource(R.string.debug_relevant_until), instantText(it)) }
            }
        }
    }
}
