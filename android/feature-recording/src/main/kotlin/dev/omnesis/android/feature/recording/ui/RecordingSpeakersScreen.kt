// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.feature.recording.RecordingPlayback
import dev.omnesis.android.transport.dto.RecordingSuggestion
import kotlinx.coroutines.delay
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.ErrorView
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.PersonAvatar
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.RecordingSpeakerDto
import dev.omnesis.android.transport.dto.SpeakerMapping
import dev.omnesis.android.transport.dto.displayName

/**
 * One recording (experimental): its audio while the gateway keeps it, its
 * transcript, who spoke and saying who each speaker is, and who else was there
 * without a speaking turn of their own.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecordingSpeakersScreen(
    onBack: () -> Unit,
    onOpenDocument: (documentId: String) -> Unit,
    vm: RecordingSpeakersViewModel = hiltViewModel(),
    pageVm: RecordingPageViewModel = hiltViewModel(),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val page by pageVm.state.collectAsStateWithLifecycle()
    val playback by pageVm.player.state.collectAsStateWithLifecycle()
    RecordingPageEffects(state, page, playback, vm, pageVm)
    LaunchedEffect(page.deleted) { if (page.deleted) onBack() }
    val actions = remember(vm, pageVm, onOpenDocument) {
        RecordingPageActions(
            onOpenTranscript = onOpenDocument,
            onUseTitle = pageVm::useTitle,
            onDismissSuggestion = pageVm::dismiss,
            onTogglePlay = pageVm.player::toggle,
            onPlayChunk = pageVm.player::playChunk,
            onSeek = pageVm.player::seekTo,
            onSkip = pageVm.player::skip,
        )
    }
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.recording_page_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.recording_back))
                    }
                },
                actions = { if (page.recording != null && !page.live) RecordingMenu(enabled = !page.busy, onDelete = pageVm::delete) },
            )
        },
    ) { padding ->
        RecordingSpeakersContent(
            state = state,
            onRetry = vm::load,
            onChoosePerson = vm::openPicker,
            onAddPresent = { vm.openPicker(RecordingSpeakersViewModel.ALSO_PRESENT) },
            onRemovePresent = vm::removeParticipant,
            page = page,
            playback = playback,
            pageActions = actions,
            modifier = Modifier.padding(padding),
        )
    }
    state.picker?.let { picker ->
        ModalBottomSheet(
            onDismissRequest = vm::closePicker,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = OmTheme.colors.bgPrimary,
        ) {
            PersonPickerContent(
                picker = picker,
                onQueryChange = vm::onPickerQuery,
                onPick = { vm.choosePerson(picker.speaker, it) },
                onUseName = {
                    vm.closePicker()
                    vm.name(picker.speaker, it)
                },
                suggestions = page.suggestedFor(picker.speaker, state),
                onPickSuggestion = {
                    vm.closePicker()
                    vm.setPerson(picker.speaker, it.personId.orEmpty(), it.name.orEmpty())
                },
                onDismissSuggestion = pageVm::dismiss,
                speaker = state.speakers.firstOrNull { it.speaker == picker.speaker },
                onThisIsMe = {
                    vm.closePicker()
                    vm.setSelf(picker.speaker)
                },
                onRemoveName = {
                    vm.closePicker()
                    vm.clear(picker.speaker)
                },
            )
        }
    }
}

/** Whom the calendar has for [speaker], or for someone present without a turn, less those already said to be there. */
internal fun RecordingPageUiState.suggestedFor(speaker: Int, state: RecordingSpeakersUiState): List<RecordingSuggestion> {
    val conversation = state.speakers.firstOrNull { it.speaker == speaker }?.conversation
    val offered = if (speaker == RecordingSpeakersViewModel.ALSO_PRESENT) everyoneSuggested else people(conversation)
    val there = (state.speakers.map { it.personId } + state.participants.map { it.personId }).toSet()
    return offered.filter { it.personId !in there }
}

/**
 * The screen's body, taking its state as arguments so a screenshot test renders
 * every state without a gateway. Paints its own background.
 */
@Composable
fun RecordingSpeakersContent(
    state: RecordingSpeakersUiState,
    onRetry: () -> Unit,
    onChoosePerson: (Int) -> Unit,
    modifier: Modifier = Modifier,
    onAddPresent: () -> Unit = {},
    onRemovePresent: (String) -> Unit = {},
    page: RecordingPageUiState = RecordingPageUiState(),
    playback: RecordingPlayback = RecordingPlayback(),
    pageActions: RecordingPageActions = RecordingPageActions(),
) {
    val base = modifier.fillMaxSize().background(OmTheme.colors.bgPrimary)
    when (val load = state.load) {
        RecordingSpeakersUiState.Load.Loading -> LoadingView(base, style = LoadingStyle.People)
        is RecordingSpeakersUiState.Load.Failed -> ErrorView(load.message, base, onRetry = onRetry)
        RecordingSpeakersUiState.Load.Loaded -> Column(
            base.verticalScroll(rememberScrollState()).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md).padding(bottom = OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
        ) {
            val recording = page.recording
            val conversations = recording?.conversations.orEmpty()
            val speaker: RecordingGroupScope.(RecordingSpeakerDto) -> Unit = {
                row(AvatarSize) { SpeakerRow(it, state, onChoosePerson) }
            }
            recording?.let { RecordingHeader(it, page.failure) }
            if (playback.timeline.segments.isNotEmpty()) {
                RecordingPlayerCard(playback, pageActions, keptUntil = page.detail?.chunks?.mapNotNull { it.audioDeletedAt }?.maxOrNull())
            }
            if (recording != null && conversations.isEmpty()) {
                RecordingGroup { recordingRows(recording.documentId, null, page, pageActions) }
            }
            conversations.forEach { conversation ->
                val span = LocalContext.current.resources.recordingConversationSpan(conversation)
                RecordingGroup(listOfNotNull(conversation.title, span).joinToString(" · ")) {
                    recordingRows(conversation.documentId, conversation, page, pageActions)
                    state.speakers.filter { it.conversation == conversation.number }.forEach { speaker(it) }
                }
            }
            // Everyone in a recording that was not split, and voices no conversation claims.
            val others = state.speakers.filter { s -> conversations.none { it.number == s.conversation } }
            RecordingGroup(stringResource(R.string.recording_who_spoke), stringResource(R.string.recording_who_spoke_note)) {
                others.forEach { speaker(it) }
            }
            if (state.speakers.isEmpty()) QuietText(stringResource(R.string.recording_no_voices), Modifier.padding(horizontal = OmSpacing.xs))
            if (conversations.isNotEmpty() && recording?.state == "recording") {
                QuietText(stringResource(R.string.recording_going_on), Modifier.padding(horizontal = OmSpacing.xs))
            }
            AlsoPresent(state, onAddPresent, onRemovePresent)
            page.detail?.let { RecordingFailedParts(it, playback, pageActions.onPlayChunk, pageActions.onTogglePlay) }
        }
    }
}

/** People who were there but are not one of the speakers. */
@Composable
private fun AlsoPresent(state: RecordingSpeakersUiState, onAdd: () -> Unit, onRemove: (String) -> Unit) = RecordingGroup(
    stringResource(R.string.recording_also_present),
    stringResource(if (state.speakers.isEmpty()) R.string.recording_also_present_alone else R.string.recording_also_present_note),
) {
    val saving = state.savingParticipants
    state.participants.forEach { participant ->
        row(SmallAvatarSize) {
            val c = OmTheme.colors
            val label = participantLabel(participant)
            Row(Modifier.padding(start = OmSpacing.lg, end = OmSpacing.xs).heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                PersonAvatar(name = label, size = SmallAvatarSize)
                Spacer(Modifier.width(OmSpacing.md))
                Text(label, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary, modifier = Modifier.weight(1f))
                IconButton(onClick = { onRemove(participant.key) }, enabled = !saving) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.recording_remove_participant, label), tint = c.textMuted)
                }
            }
        }
    }
    state.message?.takeIf { state.messageAbout == RecordingSpeakersViewModel.ALSO_PRESENT }?.let { row { GroupRow { Problem(it) } } }
    row(IconSize) {
        val c = OmTheme.colors
        val tint = if (saving) c.textMuted else c.accent
        GroupRow(Modifier.clickable(enabled = !saving, role = Role.Button, onClick = onAdd).testTag("recording-add-present")) {
            Icon(Icons.Outlined.Add, contentDescription = null, tint = tint, modifier = Modifier.size(IconSize))
            Text(
                stringResource(R.string.recording_add_person),
                style = MaterialTheme.typography.bodyLarge,
                color = tint,
                modifier = Modifier.weight(1f),
            )
            if (saving) OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
        }
    }
}

@Composable
private fun Problem(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, color = OmTheme.colors.danger)

/** One voice: whose it is, how long they spoke and something they said. Opens [PersonPickerContent] to say who it is. */
@Composable
private fun SpeakerRow(speaker: RecordingSpeakerDto, state: RecordingSpeakersUiState, onChoose: (Int) -> Unit) {
    val c = OmTheme.colors
    val label = speakerLabel(speaker)
    val saving = speaker.speaker in state.saving
    GroupRow(
        Modifier
            .clickable(
                enabled = !saving,
                onClickLabel = stringResource(if (speaker.mapped) R.string.recording_change_person else R.string.recording_choose_person),
                role = Role.Button,
            ) { onChoose(speaker.speaker) }
            .testTag("recording-speaker-${speaker.speaker}"),
    ) {
        SpeakerAvatar(speaker, label)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            QuietText(speakerDetail(speaker))
            speaker.samples.firstOrNull()?.let { line ->
                Text(
                    "“$line”",
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            state.message?.takeIf { state.messageAbout == speaker.speaker }?.let { Problem(it) }
        }
        if (saving) {
            OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
        } else {
            Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
    }
}

@Composable
private fun SpeakerAvatar(speaker: RecordingSpeakerDto, label: String) {
    val c = OmTheme.colors
    when {
        speaker.isSelf -> Box(Modifier.size(AvatarSize).background(c.accent, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.Person, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
        }
        speaker.mapped -> PersonAvatar(name = label, size = AvatarSize)
        else -> Box(Modifier.size(AvatarSize).background(c.bgTertiary, CircleShape), contentAlignment = Alignment.Center) {
            Text(speaker.speaker.toString(), style = MaterialTheme.typography.labelLarge, color = c.textSecondary)
        }
    }
}

private val AvatarSize = 36.dp
private val SmallAvatarSize = 28.dp

/** Keeps the page's two halves and the sound in step with each other and with the screen. */
@Composable
private fun RecordingPageEffects(
    state: RecordingSpeakersUiState,
    page: RecordingPageUiState,
    playback: RecordingPlayback,
    vm: RecordingSpeakersViewModel,
    pageVm: RecordingPageViewModel,
) {
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { pageVm.player.pause() }
    // Naming someone changes the counts and what the calendar still suggests.
    val settled = state.saving.isEmpty() && !state.savingParticipants
    val named = state.speakers.map { it.speaker to it.mapped } to state.participants.map { it.key }
    LaunchedEffect(settled, named) { if (settled && state.load == RecordingSpeakersUiState.Load.Loaded) pageVm.refresh() }
    // A recording still arriving moves on by itself; one that plays is left under its scrubber.
    val progress = page.recording?.state
    var seen by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(progress) {
        if (seen != null && progress != seen) vm.load()
        seen = progress ?: seen
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(progress, playback.phase) {
        if (progress == null || progress == "done" || playback.phase != RecordingPlayback.Phase.STOPPED) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(FOLLOW_MS)
                pageVm.refresh()
            }
        }
    }
    LaunchedEffect(playback.phase) {
        while (playback.phase == RecordingPlayback.Phase.PLAYING) {
            pageVm.player.tick()
            delay(TICK_MS)
        }
    }
}

private const val FOLLOW_MS = 10_000L
private const val TICK_MS = 250L

@Composable
private fun RecordingMenu(enabled: Boolean, onDelete: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, enabled = enabled) {
            Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.recording_more_actions))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.recording_delete), color = OmTheme.colors.danger) },
                leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null, tint = OmTheme.colors.danger) },
                onClick = {
                    open = false
                    confirming = true
                },
            )
        }
    }
    if (confirming) {
        RecordingDeleteDialog(
            title = stringResource(R.string.recording_delete_title),
            message = stringResource(R.string.recording_delete_message),
            onDismiss = { confirming = false },
            onDelete = {
                confirming = false
                onDelete()
            },
        )
    }
}

/** Says what is lost before something is deleted for good. */
@Composable
internal fun RecordingDeleteDialog(title: String, message: String, onDismiss: () -> Unit, onDelete: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(message) },
        confirmButton = {
            TextButton(onClick = onDelete) { Text(stringResource(R.string.recording_delete_confirm), color = OmTheme.colors.danger) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.recording_cancel)) } },
    )
}

/** How long they spoke, and where their name comes from when it is not one the owner picked among People. */
@Composable
private fun speakerDetail(speaker: RecordingSpeakerDto): String {
    val time = LocalContext.current.resources.recordingLength(speaker.talkMs)
    return when {
        speaker.selfMatched || speaker.voiceMatched -> stringResource(R.string.recording_by_voice, time)
        speaker.mapped && !speaker.isSelf && speaker.personId == null -> stringResource(R.string.recording_name_you_gave, time)
        else -> time
    }
}

/**
 * The person picker's body: a search field, whom the calendar suggests and the matching people. For a voice in a
 * recording it is also where the owner says the voice is their own, or takes a name off it.
 */
@Composable
fun PersonPickerContent(
    picker: PersonPickerState,
    onQueryChange: (String) -> Unit,
    onPick: (PersonSummary) -> Unit,
    /** Takes the typed text as the name of someone who is not among the owner's people. */
    onUseName: (String) -> Unit,
    modifier: Modifier = Modifier,
    suggestions: List<RecordingSuggestion> = emptyList(),
    onPickSuggestion: (RecordingSuggestion) -> Unit = {},
    onDismissSuggestion: (RecordingSuggestion) -> Unit = {},
    speaker: RecordingSpeakerDto? = null,
    onThisIsMe: () -> Unit = {},
    onRemoveName: () -> Unit = {},
) {
    val c = OmTheme.colors
    val typed = picker.query.trim()
    Column(modifier.fillMaxWidth().padding(bottom = OmSpacing.lg)) {
        Text(
            when (picker.speaker) {
                RecordingSpeakersViewModel.ALSO_PRESENT -> stringResource(R.string.recording_who_else)
                RecordingSpeakersViewModel.NEW_VOICE -> stringResource(R.string.recording_voice_add_title)
                else -> stringResource(R.string.recording_who_is, picker.speaker)
            },
            style = MaterialTheme.typography.titleLarge,
            color = c.textPrimary,
            modifier = Modifier.padding(horizontal = OmSpacing.lg).semantics { heading() },
        )
        Spacer(Modifier.height(OmSpacing.md))
        OutlinedTextField(
            value = picker.query,
            onValueChange = onQueryChange,
            placeholder = { Text(stringResource(R.string.recording_search_people)) },
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg),
        )
        Spacer(Modifier.height(OmSpacing.md))
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg).heightIn(min = 120.dp, max = 480.dp)) {
            if (typed.isEmpty() && speaker != null) {
                item(key = "speaker") {
                    val me = stringResource(R.string.recording_this_is_me)
                    val removeName = stringResource(R.string.recording_remove_name)
                    RecordingGroup {
                        if (!speaker.isSelf) action(me, Icons.Outlined.Person, Modifier.testTag("recording-this-is-me"), onClick = onThisIsMe)
                        if (speaker.mapped) {
                            action(removeName, Icons.Outlined.PersonRemove, Modifier.testTag("recording-remove-name"), danger = true, onClick = onRemoveName)
                        }
                    }
                    Spacer(Modifier.height(OmSpacing.lg))
                }
            }
            if (typed.isEmpty() && suggestions.isNotEmpty()) {
                item(key = "calendar") {
                    RecordingGroup(stringResource(R.string.recording_on_your_calendar)) {
                        suggestions.forEach { suggestion ->
                            row(AvatarSize) {
                                RecordingPersonSuggestion(
                                    suggestion,
                                    onAccept = { onPickSuggestion(suggestion) },
                                    onDismiss = { onDismissSuggestion(suggestion) },
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(OmSpacing.lg))
                }
            }
            if (typed.length in 1..SpeakerMapping.MAX_NAME_LENGTH) {
                item(key = "name") {
                    val useName = stringResource(R.string.recording_use_as_name, typed)
                    RecordingGroup {
                        action(useName, Icons.Outlined.Edit, Modifier.testTag("recording-use-name")) { onUseName(typed) }
                    }
                    Spacer(Modifier.height(OmSpacing.lg))
                }
            }
            item(key = "people") {
                when {
                    picker.results.isEmpty() && picker.searching -> LoadingRows(style = LoadingStyle.People, count = 2)
                    picker.results.isEmpty() -> Text(
                        stringResource(if (picker.failed) R.string.recording_people_failed else R.string.recording_nobody_matches),
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (picker.failed) c.danger else c.textMuted,
                        modifier = Modifier.padding(OmSpacing.xs),
                    )
                    else -> RecordingGroup(stringResource(R.string.recording_people)) {
                        picker.results.forEach { person -> row(AvatarSize) { PersonRow(person, onPick) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun PersonRow(person: PersonSummary, onPick: (PersonSummary) -> Unit) = GroupRow(Modifier.clickable(role = Role.Button) { onPick(person) }) {
    PersonAvatar(name = person.displayName, size = AvatarSize)
    Column(Modifier.weight(1f)) {
        Text(person.displayName, style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
        if (person.documentCount > 0) {
            QuietText(
                if (person.documentCount == 1) {
                    stringResource(R.string.recording_one_item)
                } else {
                    stringResource(R.string.recording_items, person.documentCount)
                },
            )
        }
    }
}
