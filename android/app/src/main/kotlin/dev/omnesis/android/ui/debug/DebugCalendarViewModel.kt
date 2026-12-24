// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import dev.omnesis.android.transport.dto.debug.CalendarItemDetail
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DebugCalendarState(
    val today: LocalDate,
    val zoom: CalendarZoom = CalendarZoom.Week,
    val anchor: LocalDate = today,
    /** `null` shows every origin. */
    val origin: String? = null,
    val load: DebugLoad<CalendarWindow> = DebugLoad(),
    val open: CalendarEntryDetail? = null,
) {
    val days: List<LocalDate> get() = visibleDays(zoom, anchor)
    val entries: List<CalendarEntry>
        get() = load.value?.entries.orEmpty().filter { origin == null || it.origin == origin }
}

/** The entry being read, with what the gateway adds to it once asked. */
data class CalendarEntryDetail(
    val entry: CalendarEntry,
    val detail: CalendarItemDetail? = null,
    val related: List<CalendarEntry> = emptyList(),
    val titles: Map<String, String> = emptyMap(),
)

@HiltViewModel
class DebugCalendarViewModel internal constructor(
    private val gateway: DebugGateway,
    val catalog: SourceCatalog,
    private val zone: ZoneId,
    private val now: () -> Long,
) : ViewModel() {
    @Inject constructor(session: SessionManager, catalog: SourceCatalog) :
        this(SessionDebugGateway(session), catalog, ZoneId.systemDefault(), System::currentTimeMillis)

    private val _state = MutableStateFlow(DebugCalendarState(today()))
    val state: StateFlow<DebugCalendarState> = _state.asStateFlow()
    private var job: Job? = null
    private var detailJob: Job? = null

    private fun today(): LocalDate = Instant.ofEpochMilli(now()).atZone(zone).toLocalDate()

    fun start() {
        if (_state.value.load.value == null && job?.isActive != true) read(keep = false)
    }

    fun refresh() = read(keep = true)

    fun setZoom(zoom: CalendarZoom) = move { it.copy(zoom = zoom) }

    fun goTo(day: LocalDate) = move { it.copy(anchor = day, zoom = CalendarZoom.Day) }

    fun shift(by: Long) = move { it.copy(anchor = shiftAnchor(it.zoom, it.anchor, by)) }

    fun goToToday() = move { it.copy(anchor = today()) }

    fun setOrigin(origin: String?) = _state.update { it.copy(origin = origin) }

    private fun move(change: (DebugCalendarState) -> DebugCalendarState) {
        val before = _state.value
        _state.update { change(it).copy(today = today()) }
        if (_state.value.zoom != before.zoom || _state.value.anchor != before.anchor) read(keep = false)
    }

    private fun read(keep: Boolean) {
        job?.cancel()
        _state.update { it.copy(load = if (keep) it.load.copy(loading = true) else DebugLoad(loading = true)) }
        val request = _state.value.let { calendarRequest(it.zoom, it.anchor, zone, now()) }
        job = viewModelScope.launch {
            val result = try {
                DebugLoad(
                    gateway.call {
                        catalog.ensureLoaded(admin)
                        readCalendar { cursor -> debug.calendarPage(request.fromMs, request.toMs, zone.id, request.kinds, cursor) }
                    },
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value.load.copy(loading = false, error = e)
            }
            _state.update { it.copy(load = result) }
        }
    }

    /** Shows [entry] at once, then the passages and document titles that support it. */
    fun open(entry: CalendarEntry) {
        detailJob?.cancel()
        val related = entry.related(_state.value.load.value?.entries.orEmpty())
        _state.update { it.copy(open = CalendarEntryDetail(entry, related = related)) }
        detailJob = viewModelScope.launch {
            optional { debug.calendarItem(entry.id, zone.id) }?.let { found -> updateOpen { it.copy(detail = found) } }
            entry.documentIds.take(MAX_TITLES).forEach { id ->
                optional { search.document(id).title }?.let { title -> updateOpen { it.copy(titles = it.titles + (id to title)) } }
            }
        }
    }

    fun close() {
        detailJob?.cancel()
        _state.update { it.copy(open = null) }
    }

    private fun updateOpen(change: (CalendarEntryDetail) -> CalendarEntryDetail) =
        _state.update { it.copy(open = it.open?.let(change)) }

    /** The entry reads well without these, so a failure leaves them out. */
    private suspend fun <T> optional(block: suspend GatewayClients.() -> T): T? = try {
        gateway.call(block)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private companion object {
        const val MAX_TITLES = 10
    }
}
