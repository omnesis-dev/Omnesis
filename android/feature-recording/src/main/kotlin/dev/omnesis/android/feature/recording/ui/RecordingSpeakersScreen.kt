// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.material.icons.outlined.Person
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.res.stringResource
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
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.PersonAvatar
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.PersonSummary
import dev.omnesis.android.transport.dto.RecordingParticipantDto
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
            onAcceptPerson = { speaker, person -> vm.setPerson(speaker, person.personId.orEmpty(), person.name.orEmpty()) },
            onTogglePlay = pageVm.player::toggle,
            onPlayChunk = pageVm.player::playChunk,
            onSeek = pageVm.player::seekTo,
            onSkip = pageVm.player::skip,
        )
    }
    val snackbar = remember { SnackbarHostState() }
    var naming by rememberSaveable { mutableStateOf<Int?>(null) }
    LaunchedEffect(state.message) {
        state.message?.let {
            snackbar.showSnackbar(it)
            vm.dismissMessage()
        }
    }
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(stringResource(R.string.recording_page_title), style = MaterialTheme.typography.titleMedium)
                        val title = page.recording?.title ?: state.title
                        if (title.isNotBlank()) {
                            Text(
                                title,
                                style = MaterialTheme.typography.bodySmall,
                                color = OmTheme.colors.textMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = { if (page.recording != null && !page.live) RecordingMenu(enabled = !page.busy, onDelete = pageVm::delete) },
            )
        },
    ) { padding ->
        RecordingSpeakersContent(
            state = state,
            onRetry = vm::load,
            onSetSelf = vm::setSelf,
            onChoosePerson = vm::openPicker,
            onName = { naming = it },
            onClear = vm::clear,
            onAddPresent = { vm.openPicker(RecordingSpeakersViewModel.ALSO_PRESENT) },
            onNamePresent = { naming = RecordingSpeakersViewModel.ALSO_PRESENT },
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
            containerColor = OmTheme.colors.bgSecondary,
        ) {
            PersonPickerContent(
                picker = picker,
                onQueryChange = vm::onPickerQuery,
                onPick = { vm.choosePerson(picker.speaker, it) },
            )
        }
    }
    naming?.let { speaker ->
        val current = state.speakers.firstOrNull { it.speaker == speaker }
        NameSpeakerDialog(
            speaker = speaker,
            initial = current?.takeIf { it.personId == null && !it.isSelf }?.name.orEmpty(),
            alsoPresent = speaker == RecordingSpeakersViewModel.ALSO_PRESENT,
            onDismiss = { naming = null },
            onSave = {
                vm.name(speaker, it)
                naming = null
            },
        )
    }
}

/**
 * The screen's body, taking its state as arguments so a screenshot test renders
 * every state without a gateway. Paints its own background.
 */
@Composable
fun RecordingSpeakersContent(
    state: RecordingSpeakersUiState,
    onRetry: () -> Unit,
    onSetSelf: (Int) -> Unit,
    onChoosePerson: (Int) -> Unit,
    onName: (Int) -> Unit,
    onClear: (Int) -> Unit,
    modifier: Modifier = Modifier,
    onAddPresent: () -> Unit = {},
    onNamePresent: () -> Unit = {},
    onRemovePresent: (String) -> Unit = {},
    page: RecordingPageUiState = RecordingPageUiState(),
    playback: RecordingPlayback = RecordingPlayback(),
    pageActions: RecordingPageActions = RecordingPageActions(),
) {
    val c = OmTheme.colors
    val base = modifier.fillMaxSize().background(c.bgPrimary)
    when (val load = state.load) {
        RecordingSpeakersUiState.Load.Loading -> LoadingView(base, style = LoadingStyle.People)
        is RecordingSpeakersUiState.Load.Failed -> ErrorView(load.message, base, onRetry = onRetry)
        RecordingSpeakersUiState.Load.Loaded -> LazyColumn(
            modifier = base,
            verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
            contentPadding = PaddingValues(OmSpacing.lg),
        ) {
            page.recording?.let { item(key = "recording") { RecordingHeaderCard(it, page, pageActions) } }
            if (playback.timeline.segments.isNotEmpty()) {
                item(key = "player") { RecordingPlayerCard(playback, pageActions) }
            }
            item {
                Text(
                    if (state.speakers.isEmpty()) {
                        "Speakers were not told apart for this recording. The gateway's speaker setting is off, " +
                            "or its transcriber gives no timings to tell voices apart."
                    } else {
                        "Say who each voice is. People you choose become participants of the conversation."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = c.textSecondary,
                )
            }
            val conversations = page.recording?.conversations.orEmpty()
            fun speakers(of: List<RecordingSpeakerDto>, conversation: Int?) = items(of, key = { it.speaker }) { speaker ->
                SpeakerCard(
                    speaker = speaker,
                    saving = speaker.speaker in state.saving,
                    onSetSelf = onSetSelf,
                    onChoosePerson = onChoosePerson,
                    onName = onName,
                    onClear = onClear,
                    suggestions = if (speaker.mapped) emptyList() else page.people(conversation),
                    actions = pageActions,
                )
            }
            conversations.forEach { conversation ->
                item(key = "conversation-${conversation.number}") { RecordingConversationCard(conversation, page, pageActions) }
                speakers(state.speakers.filter { it.conversation == conversation.number }, conversation.number)
            }
            // Everyone in a recording that was not split, and voices no conversation claims.
            speakers(state.speakers.filter { s -> conversations.none { it.number == s.conversation } }, null)
            if (conversations.isNotEmpty() && page.recording?.state == "recording") {
                item(key = "going-on") { QuietText(stringResource(R.string.recording_going_on)) }
            }
            item(key = "also-present") {
                AlsoPresentCard(
                    participants = state.participants,
                    hasVoices = state.speakers.isNotEmpty(),
                    saving = state.savingParticipants,
                    onAdd = onAddPresent,
                    onName = onNamePresent,
                    onRemove = onRemovePresent,
                    suggestions = page.everyoneSuggested,
                    actions = pageActions,
                )
            }
            page.detail?.let {
                item(key = "chunks") { RecordingChunksCard(it, playback, pageActions.onPlayChunk, pageActions.onTogglePlay) }
            }
        }
    }
}

/** People who were there but are not one of the speakers. */
@Composable
private fun AlsoPresentCard(
    participants: List<RecordingParticipantDto>,
    hasVoices: Boolean,
    saving: Boolean,
    onAdd: () -> Unit,
    onName: () -> Unit,
    onRemove: (String) -> Unit,
    suggestions: List<RecordingSuggestion>,
    actions: RecordingPageActions,
) {
    val c = OmTheme.colors
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Also present", style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
                Text(
                    if (hasVoices) {
                        "People who were there but are not one of the voices above."
                    } else {
                        "People who were there during the recording."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textMuted,
                )
            }
            if (saving) OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
        }
        if (participants.isNotEmpty()) {
            Spacer(Modifier.height(OmSpacing.sm))
            participants.forEach { participant ->
                val label = participantLabel(participant)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PersonAvatar(name = label, size = 28.dp)
                    Spacer(Modifier.width(OmSpacing.md))
                    Column(Modifier.weight(1f)) {
                        Text(
                            label,
                            style = MaterialTheme.typography.bodyLarge,
                            color = c.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            if (participant.personId != null) "one of your people" else "a name you gave",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.textMuted,
                        )
                    }
                    IconButton(onClick = { onRemove(participant.key) }, enabled = !saving) {
                        Icon(Icons.Outlined.Close, contentDescription = "Remove $label", tint = c.textMuted)
                    }
                }
            }
        }
        PersonSuggestions(suggestions, RecordingSpeakersViewModel.ALSO_PRESENT, enabled = !saving, actions)
        Spacer(Modifier.height(OmSpacing.sm))
        Row(modifier = Modifier.offset(x = -OmSpacing.sm)) {
            val padding = PaddingValues(horizontal = OmSpacing.sm, vertical = 0.dp)
            TextButton(onClick = onAdd, enabled = !saving, contentPadding = padding) {
                Text("Add person…")
            }
            TextButton(onClick = onName, enabled = !saving, contentPadding = padding) {
                Text("Name…")
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SpeakerCard(
    speaker: RecordingSpeakerDto,
    saving: Boolean,
    onSetSelf: (Int) -> Unit,
    onChoosePerson: (Int) -> Unit,
    onName: (Int) -> Unit,
    onClear: (Int) -> Unit,
    suggestions: List<RecordingSuggestion>,
    actions: RecordingPageActions,
) {
    val c = OmTheme.colors
    val label = speakerLabel(speaker)
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (speaker.isSelf) {
                Box(
                    Modifier.size(36.dp).background(c.accent, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Outlined.Person, contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
                }
            } else if (speaker.mapped) {
                PersonAvatar(name = label, size = 36.dp)
            } else {
                Box(
                    Modifier.size(36.dp).background(c.bgTertiary, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        speaker.speaker.toString(),
                        style = MaterialTheme.typography.labelLarge,
                        color = c.textSecondary,
                    )
                }
            }
            Spacer(Modifier.width(OmSpacing.md))
            Column(Modifier.weight(1f)) {
                Text(
                    when {
                        speaker.isSelf && speaker.selfMatched -> stringResource(R.string.recording_you_by_voice)
                        speaker.voiceMatched -> stringResource(R.string.recording_by_voice, label)
                        else -> label
                    },
                    style = MaterialTheme.typography.titleSmall,
                    color = c.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${formatTalkTime(speaker.talkMs)} · ${mappingLine(speaker)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (saving) OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
        }
        if (speaker.samples.isNotEmpty()) {
            Spacer(Modifier.height(OmSpacing.md))
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                speaker.samples.forEach { line ->
                    Text(
                        "“$line”",
                        style = MaterialTheme.typography.bodyMedium.copy(fontStyle = FontStyle.Italic),
                        color = c.textSecondary,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        PersonSuggestions(suggestions, speaker.speaker, enabled = !saving, actions)
        Spacer(Modifier.height(OmSpacing.sm))
        // Text buttons keep the card compact; the negative offset lines their
        // labels up with the text above while keeping the full touch target.
        FlowRow(modifier = Modifier.offset(x = -OmSpacing.sm)) {
            val padding = PaddingValues(horizontal = OmSpacing.sm, vertical = 0.dp)
            if (!speaker.isSelf) {
                TextButton(onClick = { onSetSelf(speaker.speaker) }, enabled = !saving, contentPadding = padding) {
                    Text("This is me")
                }
            }
            TextButton(onClick = { onChoosePerson(speaker.speaker) }, enabled = !saving, contentPadding = padding) {
                Text("Choose person…")
            }
            TextButton(onClick = { onName(speaker.speaker) }, enabled = !saving, contentPadding = padding) {
                Text("Name…")
            }
            if (speaker.mapped) {
                TextButton(onClick = { onClear(speaker.speaker) }, enabled = !saving, contentPadding = padding) {
                    Text("Clear", color = if (saving) c.textMuted else c.danger)
                }
            }
        }
    }
}

/** The people on the owner's calendar at the time, offered for [speaker]. */
@Composable
private fun PersonSuggestions(
    suggestions: List<RecordingSuggestion>,
    speaker: Int,
    enabled: Boolean,
    actions: RecordingPageActions,
) = suggestions.forEach { suggestion ->
    RecordingPersonSuggestion(
        suggestion = suggestion,
        enabled = enabled,
        onAccept = { actions.onAcceptPerson(speaker, suggestion) },
        onDismiss = { actions.onDismissSuggestion(suggestion) },
    )
}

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

private fun mappingLine(speaker: RecordingSpeakerDto): String = when {
    speaker.isSelf -> "your voice"
    speaker.personId != null -> "one of your people"
    speaker.name != null -> "a name you gave"
    else -> "not named yet"
}

/** The person picker's body: a search field and the matching people. */
@Composable
fun PersonPickerContent(
    picker: PersonPickerState,
    onQueryChange: (String) -> Unit,
    onPick: (PersonSummary) -> Unit,
    modifier: Modifier = Modifier,
    /** Takes the typed text as a name; null where a name is given another way. */
    onUseName: ((String) -> Unit)? = null,
) {
    val c = OmTheme.colors
    Column(modifier.fillMaxWidth().padding(bottom = OmSpacing.lg)) {
        Text(
            when (picker.speaker) {
                RecordingSpeakersViewModel.ALSO_PRESENT -> "Who else was there?"
                RecordingSpeakersViewModel.NEW_VOICE -> stringResource(R.string.recording_voice_add_title)
                else -> "Who is speaker ${picker.speaker}?"
            },
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
            modifier = Modifier.padding(horizontal = OmSpacing.lg),
        )
        Spacer(Modifier.height(OmSpacing.md))
        OutlinedTextField(
            value = picker.query,
            onValueChange = onQueryChange,
            placeholder = { Text("Search people") },
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg),
        )
        val typed = picker.query.trim()
        if (onUseName != null && typed.isNotEmpty()) {
            TextButton(onClick = { onUseName(typed) }, modifier = Modifier.padding(horizontal = OmSpacing.sm)) {
                Text(stringResource(R.string.recording_use_as_name, typed))
            }
        }
        Spacer(Modifier.height(OmSpacing.sm))
        Box(Modifier.fillMaxWidth().heightIn(min = 120.dp)) {
            when {
                picker.results.isEmpty() && picker.searching ->
                    LoadingRows(style = LoadingStyle.People, count = 2)
                picker.results.isEmpty() -> Text(
                    if (picker.failed) "People could not be searched. Try again." else "No one matches.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (picker.failed) c.danger else c.textMuted,
                    modifier = Modifier.align(Alignment.Center).padding(OmSpacing.lg),
                )
                else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                    items(picker.results, key = { it.id }) { person ->
                        PersonRow(person, onPick)
                        HorizontalDivider(color = c.border, modifier = Modifier.padding(start = 68.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun PersonRow(person: PersonSummary, onPick: (PersonSummary) -> Unit) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clickable { onPick(person) }
            .padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PersonAvatar(name = person.displayName, size = 36.dp)
        Spacer(Modifier.width(OmSpacing.md))
        Column(Modifier.weight(1f)) {
            Text(
                person.displayName,
                style = MaterialTheme.typography.bodyLarge,
                color = c.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (person.documentCount > 0) {
                Text(
                    "${person.documentCount} ${if (person.documentCount == 1) "item" else "items"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textMuted,
                )
            }
        }
    }
}

@Composable
private fun NameSpeakerDialog(
    speaker: Int,
    initial: String,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
    alsoPresent: Boolean = false,
) {
    var text by rememberSaveable(speaker) { mutableStateOf(initial) }
    val valid = text.trim().length in 1..SpeakerMapping.MAX_NAME_LENGTH
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (alsoPresent) "Someone who was there" else "Name speaker $speaker") },
        text = {
            Column {
                Text(
                    "For someone who is not among your people in Omnesis.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(Modifier.height(OmSpacing.md))
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.take(SpeakerMapping.MAX_NAME_LENGTH) },
                    label = { Text("Name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onSave(text) }, enabled = valid) { Text("Save") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
