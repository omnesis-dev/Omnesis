// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.tasks

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.widgets.TaskWidgetDeepLink
import dev.omnesis.android.widgets.TaskWidgetUpdates
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.TaskAction
import dev.omnesis.android.transport.client.TaskView
import dev.omnesis.android.transport.dto.ConversationSummary
import dev.omnesis.android.transport.dto.TaskDetailDto
import dev.omnesis.android.transport.dto.TaskDto
import dev.omnesis.android.transport.dto.TaskMutationDto
import dev.omnesis.android.transport.dto.TaskViewDto
import dev.omnesis.android.ui.common.classifyGatewayError
import java.time.LocalDate
import java.util.UUID
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Narrow transport boundary, so the view model's sequencing is testable without a gateway. */
internal interface TasksGateway {
    fun captureAction(ownerKey: String?): (suspend (String, TaskAction) -> TaskMutationDto)? = null
    suspend fun view(view: TaskView, date: String): TaskViewDto
    suspend fun detail(id: String): TaskDetailDto
    suspend fun act(id: String, action: TaskAction): TaskMutationDto
    suspend fun undo(seq: Long): TaskMutationDto
    suspend fun conversation(id: String): ConversationSummary
}

/** A completion keeps its exact transport across coroutine dispatch and HTTP suspension. */
internal fun capturedTaskAction(
    client: dev.omnesis.android.transport.client.TasksClient,
    isCurrent: () -> Boolean,
): suspend (String, TaskAction) -> TaskMutationDto = { id, action ->
    check(isCurrent()) { "Pairing changed" }
    val result = client.act(id, action)
    check(isCurrent()) { "Pairing changed" }
    result
}

private class SessionTasksGateway(private val session: SessionManager) : TasksGateway {
    private val tasks get() = session.requireSession().tasks
    override fun captureAction(ownerKey: String?): (suspend (String, TaskAction) -> TaskMutationDto)? {
        val captured = session.session ?: return null
        val owner = dev.omnesis.android.transport.gatewayCaptureOwnerKey(captured.pairing.url, captured.pairing.deviceId)
        if (ownerKey == null || ownerKey != owner || session.current() == null) return null
        return capturedTaskAction(captured.tasks) { session.session === captured && session.current() != null }
    }
    override suspend fun view(view: TaskView, date: String) = tasks.view(view, date)
    override suspend fun detail(id: String) = tasks.detail(id)
    override suspend fun act(id: String, action: TaskAction) = tasks.act(id, action)
    override suspend fun undo(seq: Long) = tasks.undo(seq)
    override suspend fun conversation(id: String) = tasks.conversation(id)
}

/**
 * The Tasks journal. Views follow the local day or an explicit widget-selected date, because
 * the gateway places carried and due tasks relative to the day it is given. Each mutation shows the
 * gateway's receipt with Undo and then re-reads the view, so what the screen shows is always
 * the gateway's account rather than a client-side guess at where a task now belongs.
 */
@HiltViewModel
class TasksViewModel internal constructor(
    private val gateway: TasksGateway,
    private val catalog: SourceCatalog? = null,
    private val countsStore: TaskCountsStore? = null,
    private val focusBus: TaskFocusBus? = null,
    /** Whether the gateway opens conversations about tasks; absent reads as never. */
    private val chatAvailable: Flow<Boolean>? = null,
    private val tellAvailable: Flow<Boolean>? = null,
    private val onTasksChanged: () -> Unit = {},
    private val today: () -> LocalDate,
) : ViewModel() {
    @Inject constructor(
        session: SessionManager,
        catalog: SourceCatalog,
        countsStore: TaskCountsStore,
        focusBus: TaskFocusBus,
        @ApplicationContext context: Context,
    ) : this(
        SessionTasksGateway(session),
        catalog,
        countsStore,
        focusBus,
        session.taskConversationsAvailable,
        session.taskNoteCaptureAvailable,
        { TaskWidgetUpdates.refresh(context) },
        { LocalDate.now() },
    )

    /** A task document's source icon, resolved generically through the source catalog. */
    fun iconFor(sourceId: String): SourceIconModel = catalog?.iconModel(sourceId) ?: SourceIconModel()

    private val _state = MutableStateFlow(TasksUiState(day = today().toString()))
    val state: StateFlow<TasksUiState> = _state.asStateFlow()
    private var receiptCounter = 0L

    /**
     * Each read and each command takes the next generation; a read applies only while its
     * generation is still the latest. A read that started before a command was sent can
     * otherwise land after the command's own re-read and paint the task as it was.
     */
    private var generation = 0L
    private var focusGeneration = 0L

    init {
        load()
        tellAvailable?.let { available ->
            viewModelScope.launch { available.collect { on -> _state.update { it.copy(tellAvailable = on) } } }
        }
        chatAvailable?.let { available ->
            viewModelScope.launch { available.collect { on -> _state.update { it.copy(chatAvailable = on) } } }
        }
        focusBus?.let { bus ->
            viewModelScope.launch {
                bus.request.filterNotNull().collect { request ->
                    bus.consume(request)
                    focus(request.taskId)
                }
            }
        }
    }

    /** Called only from the resumed Tasks screen, so an off-screen back-stack model cannot steal a destination. */
    suspend fun collectWidgetRequests() {
        val bus = focusBus ?: return
        bus.journal.filterNotNull().collect { request ->
            if (bus.takeJournal(request)) {
                openJournal(request.journal)
                request.journal.taskId?.let(::focus)
            }
        }
    }

    /** The real local day stays authoritative for task moves, even while browsing a future page. */
    val localDay: LocalDate get() = today()

    fun openJournal(link: TaskWidgetDeepLink) {
        generation++
        focusGeneration++
        val referenceDay = link.day.toString().takeUnless { it == today().toString() }
        _state.update {
            it.copy(
                referenceDay = referenceDay,
                day = link.day.toString(),
                segment = if (link.view == TaskWidgetDeepLink.View.MONTH) TaskSegment.MONTH else TaskSegment.TODAY,
                tasks = emptyList(), counts = dev.omnesis.android.transport.dto.TaskCountsDto(),
                automaticChanges = emptyList(), automaticChangeCount = 0,
                loading = true, refreshing = false, loadError = null, editing = null, history = null,
            )
        }
        load()
    }

    fun returnToToday() {
        openJournal(TaskWidgetDeepLink(TaskWidgetDeepLink.View.TODAY, today()))
    }

    private fun tasksChanged() { runCatching(onTasksChanged) }

    /**
     * Read the current segment. [quietly] keeps the rows on screen under the pull-to-refresh
     * indicator; otherwise an empty list shows the loading state.
     */
    fun load(quietly: Boolean = false) = read(showRefresh = quietly)

    /** Re-read after a command, keeping the rows on screen with no indicator. */
    private fun reread() = read(showRefresh = false, keepRows = true)

    private fun read(showRefresh: Boolean, keepRows: Boolean = showRefresh) {
        val day = _state.value.referenceDay ?: today().toString()
        val readGeneration = ++generation
        _state.update {
            it.copy(
                day = day,
                automaticChanges = if (day == it.day) it.automaticChanges else emptyList(),
                automaticChangeCount = if (day == it.day) it.automaticChangeCount else 0,
                loading = if (keepRows) it.loading else it.tasks.isEmpty(),
                refreshing = showRefresh && it.tasks.isNotEmpty(),
            )
        }
        val segment = _state.value.segment
        viewModelScope.launch {
            try {
                val view = gateway.view(segment.view, day)
                if (readGeneration != generation) return@launch
                // Every view carries the whole journal's counts, so each read — including the
                // re-read after a command — keeps the menu's count current.
                if (_state.value.referenceDay == null && (view.day.isEmpty() || view.day == day)) countsStore?.publish(view.counts)
                _state.update { TasksReducer.viewLoaded(it, segment, view) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                if (readGeneration != generation) return@launch
                _state.update { TasksReducer.viewFailed(it, segment, error) }
            }
        }
    }

    fun select(segment: TaskSegment) {
        if (_state.value.segment == segment) return
        _state.update { TasksReducer.selectSegment(it, segment) }
        load()
    }

    /**
     * The circle: an open task completes, a resolved one reopens — shown at once, confirmed by
     * the gateway. On a suggestion it marks it done directly: it was done before the user saw it.
     */
    fun tapBullet(task: TaskDto) {
        if (task.id in _state.value.pending) return
        val action = if (task.isResolved) TaskAction.Reopen else TaskAction.Complete()
        generation++
        _state.update { TasksReducer.toggleOptimistically(it, task.id) }
        run(task, restore = task) { gateway.act(task.id, action) }
    }

    /**
     * What a target of the action fan does to its task. Done goes through the circle's path,
     * which shows the row done at once; Done + note and Accept with note open the note capture;
     * the moves and Cancel task are ordinary commands, each with a receipt and Undo. On a
     * suggestion, the time targets accept it planned for that time.
     */
    fun closeTell() { _state.update { it.copy(telling = null) } }

    fun perform(task: TaskDto, action: TaskFanAction) {
        if (task.isSuggestion) return performOnSuggestion(task, action)
        when (action) {
            TaskFanAction.Done -> tapBullet(task)
            TaskFanAction.Tell -> if (_state.value.tellAvailable) _state.update { it.copy(telling = task) }
            TaskFanAction.DoneWithNote -> openNote(task)
            TaskFanAction.Tomorrow -> mutate(task, TaskAction.Migrate(TaskDates.tomorrow(localDay)))
            TaskFanAction.NextMonth -> mutate(task, TaskAction.Migrate(TaskDates.nextMonth(localDay)))
            is TaskFanAction.Month -> mutate(task, TaskAction.Migrate(action.month))
            TaskFanAction.CancelTask -> mutate(task, TaskAction.Strike())
            TaskFanAction.ChatAbout -> chatAbout(task)
            TaskFanAction.Accept, TaskFanAction.AcceptWithNote, TaskFanAction.Today, TaskFanAction.NextWeek,
            TaskFanAction.Someday, TaskFanAction.Ignore,
            TaskFanAction.OtherMonth, TaskFanAction.Back, TaskFanAction.LaterMonths, TaskFanAction.EarlierMonths,
            TaskFanAction.AcceptFor -> Unit
        }
    }

    private fun performOnSuggestion(task: TaskDto, action: TaskFanAction) {
        when (action) {
            TaskFanAction.Tell -> if (_state.value.tellAvailable) _state.update { it.copy(telling = task) }
            TaskFanAction.Accept -> accept(task, null)
            TaskFanAction.AcceptWithNote -> openNote(task)
            TaskFanAction.Done -> tapBullet(task)
            TaskFanAction.Ignore -> ignore(task)
            TaskFanAction.Today -> accept(task, localDay.toString())
            TaskFanAction.Tomorrow -> accept(task, TaskDates.tomorrow(localDay))
            TaskFanAction.NextWeek -> accept(task, TaskDates.nextWeek(localDay))
            TaskFanAction.NextMonth -> accept(task, TaskDates.nextMonth(localDay))
            is TaskFanAction.Month -> accept(task, action.month)
            TaskFanAction.Someday -> accept(task, TaskDates.SOMEDAY)
            TaskFanAction.DoneWithNote, TaskFanAction.CancelTask,
            TaskFanAction.OtherMonth, TaskFanAction.Back, TaskFanAction.LaterMonths, TaskFanAction.EarlierMonths,
            TaskFanAction.AcceptFor, TaskFanAction.ChatAbout -> Unit
        }
    }

    /**
     * "Chat about this": ask the gateway for a new conversation about [task], then hand its id
     * to the screen to open. One request at a time, so a second tap while the first is in
     * flight does not open two conversations. A refusal leaves the screen where it is and says
     * so briefly.
     */
    fun chatAbout(task: TaskDto) {
        if (_state.value.openingChat != null) return
        _state.update { it.copy(openingChat = task.id, chatError = null) }
        viewModelScope.launch {
            try {
                val conversation = gateway.conversation(task.id)
                _state.update { it.copy(openingChat = null, openConversation = conversation.sessionId) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                _state.update { it.copy(openingChat = null, chatError = chatErrorMessage(error)) }
                if (error is GatewayException.NotFound) reread()
            }
        }
    }

    /** The screen opened [TasksUiState.openConversation]. */
    fun conversationOpened() = _state.update { it.copy(openConversation = null) }

    fun clearChatError() = _state.update { it.copy(chatError = null) }

    /**
     * The id the open note capture's accept sends, fixed for as long as the capture is open, so
     * saving again after a lost answer replays the same note rather than writing a second one.
     */
    private var noteId: String = UUID.randomUUID().toString()

    private fun openNote(task: TaskDto) {
        noteId = UUID.randomUUID().toString()
        _state.update { it.copy(noting = task) }
    }

    /**
     * Save the note the capture took: an own task completes with it, a suggestion is accepted
     * with it (the gateway hands the note to the note agent). Returns null once the gateway took
     * it, or the sentence to show in the capture when it did not, so the note is never lost to a
     * refusal. Runs in the view model's scope: closing the capture does not cancel it.
     */
    suspend fun saveCapturedNote(task: TaskDto, note: String, ownerKey: String?): String? {
        val action = gateway.captureAction(ownerKey)
            ?: return "Pairing changed. Your words remain here; restore their original pairing to save them."
        return saveNoteUsing(task, note, action)
    }

    suspend fun saveNote(task: TaskDto, note: String): String? = saveNoteUsing(task, note, gateway::act)

    private suspend fun saveNoteUsing(task: TaskDto, note: String, act: suspend (String, TaskAction) -> TaskMutationDto): String? {
        if (task.id in _state.value.pending) return null
        val action = if (task.isSuggestion) TaskAction.Accept(note = note, noteId = noteId) else TaskAction.Complete(note)
        generation++
        _state.update { TasksReducer.begin(it, task.id) }
        return viewModelScope.async {
            try {
                val result = act(task.id, action)
                tasksChanged()
                _state.update { TasksReducer.mutated(it, task.id, result, ++receiptCounter) }
                reread()
                null
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                val message = classifyGatewayError(error)
                _state.update { it.copy(pending = it.pending - task.id) }
                if (isRefusal(error)) reread()
                message
            }
        }.await()
    }

    fun closeNote() = _state.update { it.copy(noting = null) }

    fun confirmProposal(task: TaskDto) = mutate(task, TaskAction.Confirm)
    fun keepAsIs(task: TaskDto) = mutate(task, TaskAction.Keep)
    fun accept(task: TaskDto, scheduledFor: String?) = mutate(task, TaskAction.Accept(scheduledFor))
    fun ignore(task: TaskDto) = mutate(task, TaskAction.Ignore())

    fun saveEdit(task: TaskDto, edit: TaskAction.Edit) = mutate(task, edit)

    fun undo(receipt: TaskReceipt) {
        val seq = receipt.undoSeq ?: return
        undo(seq)
    }

    /** Undo a change Omnesis applied on its own, from the task's open history, and show it again. */
    fun undoFromHistory(history: TaskHistoryState) {
        val seq = history.autoAppliedUndoSeq ?: return
        undo(seq) { openHistory(history.task) }
    }

    private fun undo(seq: Long, then: () -> Unit = {}) {
        _state.update { it.copy(receipt = null) }
        viewModelScope.launch {
            try {
                val result = gateway.undo(seq)
                tasksChanged()
                _state.update { TasksReducer.undone(it, result, ++receiptCounter) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                _state.update { it.copy(actionError = classifyGatewayError(error)) }
            }
            reread()
            then()
        }
    }

    fun dismissReceipt(receipt: TaskReceipt) =
        _state.update { if (it.receipt?.id == receipt.id) it.copy(receipt = null) else it }

    fun clearActionError() = _state.update { it.copy(actionError = null) }

    /** Open a task's details: its editor, with its history a tap away. */
    fun openDetails(task: TaskDto) = _state.update { it.copy(editing = task) }
    fun closeEditor() = _state.update { it.copy(editing = null) }

    /**
     * Show one task with its details open, asked for from elsewhere in the app (a brief's task
     * chip). The task is read as it now stands, wherever it sits in the journal; one that no
     * longer exists says so instead.
     */
    fun focus(taskId: String) {
        val focusRequest = ++focusGeneration
        viewModelScope.launch {
            try {
                val detail = gateway.detail(taskId)
                if (focusRequest != focusGeneration) return@launch
                _state.update { it.copy(editing = detail.task, history = null) }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                if (focusRequest != focusGeneration) return@launch
                _state.update { it.copy(actionError = classifyGatewayError(error)) }
            }
        }
    }

    fun openHistory(task: TaskDto) {
        _state.update { it.copy(history = TaskHistoryState(task), editing = null) }
        viewModelScope.launch {
            try {
                val detail = gateway.detail(task.id)
                _state.update { current ->
                    val open = current.history?.takeIf { it.task.id == task.id } ?: return@update current
                    current.copy(history = open.copy(detail = detail, task = detail.task, loading = false))
                }
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                _state.update { current ->
                    val open = current.history?.takeIf { it.task.id == task.id } ?: return@update current
                    current.copy(history = open.copy(loading = false, error = classifyGatewayError(error)))
                }
            }
        }
    }

    fun closeHistory() = _state.update { it.copy(history = null) }

    private fun mutate(task: TaskDto, action: TaskAction) {
        if (task.id in _state.value.pending) return
        generation++
        _state.update { TasksReducer.begin(it, task.id) }
        run(task, restore = null) { gateway.act(task.id, action) }
    }

    /**
     * Send a command, then re-read the view: one command can move a task between sections or
     * segments, and only the gateway knows where it now belongs. A refusal puts back what was
     * shown optimistically; a refusal that says the screen was stale also re-reads it.
     */
    private fun run(task: TaskDto, restore: TaskDto?, call: suspend () -> TaskMutationDto) {
        viewModelScope.launch {
            try {
                val result = call()
                tasksChanged()
                _state.update { TasksReducer.mutated(it, task.id, result, ++receiptCounter) }
                reread()
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Throwable) {
                _state.update { TasksReducer.failed(it, task.id, restore, classifyGatewayError(error)) }
                if (isRefusal(error)) reread()
            }
        }
    }
}

/**
 * Whether the gateway refused a command on what it holds — the task changed elsewhere (409),
 * was already accepted or is no longer what the command expects (400, 422), or is gone (404).
 * The screen was showing something stale, so it is re-read. Authorization and transport
 * failures say nothing about the task and leave the list as it is.
 */
internal fun isRefusal(error: Throwable): Boolean = when (error) {
    is GatewayException.NotFound -> true
    is GatewayException.ServerError -> error.status in 400..499
    else -> false
}

/**
 * The one line a failed "Chat about this" shows. The gateway answers 503 when it has no agent
 * to hold the conversation (no model assigned, or the agent switched off).
 */
internal fun chatErrorMessage(error: Throwable): String = when {
    error is GatewayException.NotFound -> "This task no longer exists."
    error is GatewayException.ServerError && error.status == 503 ->
        "Couldn't open a chat: the agent isn't available. Check its model in Settings → Models."
    else -> "Couldn't open a chat. ${classifyGatewayError(error)}"
}
