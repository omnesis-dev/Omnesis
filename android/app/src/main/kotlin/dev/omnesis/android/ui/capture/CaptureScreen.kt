// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.capture

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MicOff
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.omnesis.android.ui.notes.NotesHistoryScreen
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.landingPalette
import dev.omnesis.android.ui.common.LandingMicUnavailableGlyph
import dev.omnesis.android.ui.common.LandingMicGlyph
import dev.omnesis.android.ui.common.LandingMicRings
import dev.omnesis.android.ui.common.LandingBackdrop
import dev.omnesis.android.ui.common.LANDING_MIC_CENTRE_Y
import androidx.compose.material3.TopAppBarDefaults
import dev.omnesis.android.notes.QueueReason
import kotlinx.coroutines.delay

/**
 * "Tell Omnesis" quick capture: opens listening (once the mic permission
 * resolves), streams the transcript into an editable field, and saves to the
 * gateway — or the durable offline queue — with the launching surface's slug.
 */
@Composable
fun CaptureScreen(
    onClose: () -> Unit,
    vm: CaptureViewModel = hiltViewModel(),
    onOpenSettings: () -> Unit = {},
    onOpenTask: (String) -> Unit = {},
    /** Set when the capture completes a task with its note rather than saving a note. */
    completion: TaskCompletionCapture? = null,
    noteProcessingNotice: String? = null,
    onOpenAgentSettings: () -> Unit = {},
    taskContext: TaskNoteContext? = null,
    onOpenConversation: (String) -> Unit = {},
    onAsk: (CaptureQuestion) -> Boolean = { false },
    onOpenDocument: (String) -> Unit = {},
) {
    if (taskContext != null) {
        DisposableEffect(vm, taskContext) {
            vm.beginTaskNote(taskContext)
            onDispose { vm.endTaskNote() }
        }
    }
    if (completion != null) {
        // Before the permission effect below starts listening, so this visit starts afresh.
        DisposableEffect(vm) {
            vm.beginTaskCompletion()
            onDispose { vm.endTaskCompletion() }
        }
    }
    val historyOpen by vm.historyOpen.collectAsStateWithLifecycle()
    val state by vm.state.collectAsStateWithLifecycle()
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    LaunchedEffect(state.questionToAsk) {
        state.questionToAsk?.let { question ->
            // The conversation opens on the answer; the keyboard that typed the question would cover it.
            focusManager.clearFocus(force = true)
            keyboard?.hide()
            vm.completeAskHandoff(question, onAsk(question))
        }
    }
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(vm, lifecycle) {
        // A navigation transition pauses the old entry before the new one may take the mic.
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) vm.stopListening()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            vm.stopListening()
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted -> vm.onMicPermission(granted) }

    fun micGranted() = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO,
    ) == PackageManager.PERMISSION_GRANTED

    // Dictation starts as soon as the screen opens; the runtime prompt fires
    // first when the permission hasn't been granted yet.
    LaunchedEffect(Unit) {
        lifecycle.withResumed {
            if (!historyOpen) {
                vm.prepareMicrophoneCapture()
                if (micGranted()) vm.onMicPermission(true) else permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    // A completion's note goes to the task; the Tasks screen says what happened, with Undo.
    val completionNote = state.completionNote
    if (completion != null && completionNote != null) {
        LaunchedEffect(completionNote) { vm.completionFinished(vm.saveCompletion(completionNote, completion)) }
    }

    // Linger on the confirmation just long enough to read it, then close. A completion has no
    // confirmation of its own: the task's receipt is it.
    val save = state.save
    LaunchedEffect(save) {
        if (save is SaveState.Done) {
            if (completion == null) delay(1200)
            onClose()
        }
    }

    CaptureContent(
        noteProcessingNotice = noteProcessingNotice.takeIf { completion == null },
        onOpenAgentSettings = onOpenAgentSettings,
        state = state,
        onMicTap = {
            when (state.speech) {
                SpeechState.PREPARING, SpeechState.LISTENING, SpeechState.RECORDING -> vm.stopListening()
                SpeechState.IDLE -> vm.startListening()
                // A tap on the muted mic re-asks; the system remembers a hard denial.
                SpeechState.DENIED -> {
                    vm.prepareMicrophoneCapture()
                    permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
                // Neither has an in-app remedy: the language pack is installed
                // from system settings, which no public intent can deep-link to.
                SpeechState.LANGUAGE_NOT_DOWNLOADED, SpeechState.UNAVAILABLE -> Unit
            }
        },
        onTextChange = vm::onTextEdited,
        onSave = if (state.unified && state.automaticRouting) vm::sendRouted else vm::save,
        onAsk = vm::ask,
        onCancel = onClose,
        onDismissError = vm::dismissError,
        onDiscardVoiceNote = vm::discardVoiceNote,
        onHistory = if (completion == null && !state.unified) vm::openHistory else null,
        completionSubject = completion?.subject,
        completionKind = completion?.kind ?: TaskNoteKind.COMPLETE,
    )
    if (historyOpen) Dialog(onDismissRequest = vm::closeHistory,
        properties = DialogProperties(usePlatformDefaultWidth = false)) {
        NotesHistoryScreen(onBack = vm::closeHistory, onCapture = vm::closeHistory,
            captureLabel = "Back to capture",
            onOpenDocument = { id -> vm.closeHistory(); onOpenDocument(id) },
            onOpenTask = { id -> vm.closeHistory(); onOpenTask(id) },
            onOpenConversation = { id -> vm.closeHistory(); onClose(); onOpenConversation(id) },
            onOpenSettings = onOpenSettings)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CaptureContent(
    state: CaptureUiState,
    onMicTap: () -> Unit,
    onTextChange: (String) -> Unit,
    onSave: () -> Unit,
    onCancel: () -> Unit,
    onDismissError: () -> Unit,
    onDiscardVoiceNote: () -> Unit = {},
    onHistory: (() -> Unit)? = null,
    /** What the note is about — a task's title or a brief item's sentence — when it does not stand alone. */
    completionSubject: String? = null,
    /** What the note does to that subject, which words the screen. */
    completionKind: TaskNoteKind = TaskNoteKind.COMPLETE,
    noteProcessingNotice: String? = null,
    onOpenAgentSettings: () -> Unit = {},
    onAsk: () -> Unit = {},
) {
    val c = OmTheme.colors
    // The same wash the agent landing screen sits on, with the halo centred on the
    // mic — this surface is its sibling: one calm screen with a single glowing
    // subject in the middle. Behind the Scaffold, and the Scaffold's own chrome is
    // transparent, so it is one continuous screen rather than a wash starting below
    // an app bar with its own container colour.
    Box(Modifier.fillMaxSize()) {
        LandingBackdrop(Modifier.matchParentSize(), focusY = LANDING_MIC_CENTRE_Y)
        Scaffold(
        containerColor = Color.Transparent,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onCancel) {
                        Icon(Icons.Outlined.Close, contentDescription = "Cancel", tint = c.accent)
                    }
                },
                title = {
                    val contextSubject = completionSubject ?: state.taskContext?.title
                    if (contextSubject == null) {
                        Text(if (state.unified) "Omnesis" else "Tell Omnesis")
                    } else {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(if (completionSubject == null) "Tell Omnesis" else completionKind.heading)
                            Text(
                                contextSubject,
                                modifier = Modifier.semantics { contentDescription = "Task context: $contextSubject" },
                                style = MaterialTheme.typography.bodySmall,
                                color = c.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                actions = { onHistory?.let { action -> TextButton(onClick = action, enabled = state.save !is SaveState.Saving) { Text("Notes") } } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = Color.Transparent,
                    titleContentColor = c.textPrimary,
                ),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when (val save = state.save) {
                is SaveState.Done -> SavedConfirmation(queued = save.queued)
                else -> CaptureForm(
                    noteProcessingNotice = noteProcessingNotice,
                    onOpenAgentSettings = onOpenAgentSettings,
                    state = state,
                    completing = completionKind.takeIf { completionSubject != null },
                    saving = save is SaveState.Saving,
                    onMicTap = onMicTap,
                    onTextChange = onTextChange,
                    onSave = onSave,
                    onAsk = onAsk,
                    onCancel = onCancel,
                    onDismissError = onDismissError,
                    onDiscardVoiceNote = onDiscardVoiceNote,
                )
            }
        }
    }
    }
}

@Composable
private fun CaptureForm(
    noteProcessingNotice: String?,
    onOpenAgentSettings: () -> Unit,
    state: CaptureUiState,
    /** What the note does to its subject, when it has one. */
    completing: TaskNoteKind?,
    saving: Boolean,
    onMicTap: () -> Unit,
    onTextChange: (String) -> Unit,
    onSave: () -> Unit,
    onCancel: () -> Unit,
    onDismissError: () -> Unit,
    onDiscardVoiceNote: () -> Unit,
    onAsk: () -> Unit,
) {
    val c = OmTheme.colors
    val voiceNote = state.voiceNote
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .imePadding()
            .padding(OmSpacing.lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        dev.omnesis.android.ui.tasks.NoteProcessingNotice(noteProcessingNotice, onOpenAgentSettings)
        Spacer(Modifier.height(OmSpacing.lg))
        MicVisual(speech = state.speech, hasVoiceNote = voiceNote != null, onTap = onMicTap)
        Spacer(Modifier.height(OmSpacing.md))
        Text(
            if (voiceNote != null && state.unified) {
                when {
                    saving -> "Sending…"
                    voiceNote.recording -> "Listening…"
                    state.automaticRouting -> "Ready to send"
                    else -> "Choose Ask or Tell when you’re ready"
                }
            } else if (voiceNote != null) voiceNoteStatusLine(voiceNote) else statusLine(state.speech),
            style = MaterialTheme.typography.bodySmall,
            color = when (state.speech) {
                SpeechState.LISTENING, SpeechState.RECORDING -> c.accent
                // The only status line that is an instruction to act on rather
                // than an aside, so it carries readable weight.
                SpeechState.LANGUAGE_NOT_DOWNLOADED -> c.textSecondary
                else -> c.textMuted
            },
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(OmSpacing.lg))

        // A voice note has no text to show or edit: its words come from the gateway.
        if (voiceNote != null) {
            VoiceNoteCard(
                note = voiceNote,
                label = if (state.unified) "Voice input" else "Voice note",
                enabled = !saving,
                onRecordMore = onMicTap,
                onDiscard = onDiscardVoiceNote,
            )
        } else OutlinedTextField(
            value = state.textWithPartial(),
            onValueChange = onTextChange,
            modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp),
            placeholder = {
                Text(completing?.prompt ?: if (state.unified) "Ask a question or tell Omnesis something" else "What should Omnesis remember?", color = c.textMuted)
            },
            enabled = !saving,
            shape = RoundedCornerShape(20.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = c.accent,
                // The agent composer's rim: blue-gray, not the neutral hairline a
                // Material field would draw on an opaque card.
                unfocusedBorderColor = landingPalette.composerRim,
                focusedContainerColor = landingPalette.composerFill,
                unfocusedContainerColor = landingPalette.composerFill,
                disabledContainerColor = landingPalette.composerFill,
                focusedTextColor = c.textPrimary,
                unfocusedTextColor = c.textPrimary,
                // The field is disabled while saving; keep the note legible
                // instead of letting it wash out to the disabled gray.
                disabledTextColor = c.textPrimary,
                disabledBorderColor = landingPalette.composerRim,
                cursorColor = c.accent,
            ),
        )

        val save = state.save
        if (save is SaveState.Failed) {
            Spacer(Modifier.height(OmSpacing.md))
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(OmRadius.medium))
                    .background(c.warning.copy(alpha = 0.12f))
                    .padding(OmSpacing.md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = c.warning, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(10.dp))
                Text(
                    save.message,
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textPrimary,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(10.dp))
                IconButton(onClick = onDismissError, modifier = Modifier.size(20.dp)) {
                    Icon(Icons.Outlined.Close, contentDescription = "Dismiss", tint = c.textMuted, modifier = Modifier.size(14.dp))
                }
            }
        }

        Spacer(Modifier.weight(1f))
        Spacer(Modifier.height(OmSpacing.lg))

        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            if (state.unified && !state.automaticRouting) {
                Button(
                    onClick = onAsk,
                    modifier = Modifier.weight(1f),
                    enabled = (state.textWithPartial().isNotBlank() || voiceNote != null) && !saving,
                    colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
                ) { Text("Ask") }
            } else {
                TextButton(onClick = onCancel, modifier = Modifier.weight(1f), enabled = !saving) {
                    Text("Cancel", color = c.textSecondary)
                }
            }
            Button(
                onClick = onSave,
                modifier = Modifier.weight(if (state.unified && !state.automaticRouting) 1f else 2f),
                // A voice note is saved as recorded: its text comes from the gateway.
                enabled = ((state.taskContext?.hasInstruction(state.textWithPartial()) ?: state.textWithPartial().isNotBlank()) || voiceNote != null) && !saving,
                colors = ButtonDefaults.buttonColors(containerColor = c.accent, contentColor = Color.White),
            ) {
                if (saving) {
                    OmSpinner(modifier = Modifier.size(16.dp), color = if (state.unified) c.accent else Color.White)
                    Spacer(Modifier.width(8.dp))
                    Text(if (state.unified) "Sending…" else "Saving…")
                } else {
                    Text(completing?.confirm ?: if (state.unified) { if (state.automaticRouting) "Send" else "Tell" } else "Tell Omnesis")
                }
            }
        }
    }
}

/**
 * The mic as this screen's subject — lit and breathing while the recogniser is hot,
 * the way the Omnesis mark is lit on the agent landing screen.
 */
@Composable
private fun MicVisual(speech: SpeechState, hasVoiceNote: Boolean, onTap: () -> Unit) {
    val listening = speech == SpeechState.LISTENING || speech == SpeechState.RECORDING
    // About to listen is neither lit nor struck out: the microphone is simply not open yet.
    val muted = !listening && speech != SpeechState.IDLE && speech != SpeechState.PREPARING

    Box(contentAlignment = Alignment.Center) {
        // Outside the tap target, which is clipped to a circle — rings drawn inside
        // it would be cut off as they grew past its edge.
        if (listening) LandingMicRings()
        Box(
            Modifier
                // The glyph is a mic shape, not a disc, so the tap target has to be
                // declared rather than inherited from the artwork.
                .size(88.dp)
                .clip(CircleShape)
                .clickable(
                    onClickLabel = when {
                        speech == SpeechState.RECORDING -> "Stop recording"
                        speech == SpeechState.LISTENING -> "Stop listening"
                        speech == SpeechState.PREPARING -> "Cancel"
                        hasVoiceNote -> "Record more"
                        else -> "Start listening"
                    },
                    onClick = onTap,
                ),
            contentAlignment = Alignment.Center,
        ) {
            if (muted) LandingMicUnavailableGlyph() else LandingMicGlyph(listening = listening)
        }
    }
}

/** Post-save confirmation; [queued] null = landed on the gateway, else the queue reason picks the copy. */
@Composable
private fun SavedConfirmation(queued: QueueReason?) {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxSize().padding(OmSpacing.lg),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            if (queued != null) Icons.Outlined.CloudOff else Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = if (queued != null) c.textMuted else c.success,
            modifier = Modifier.size(48.dp),
        )
        Spacer(Modifier.height(OmSpacing.md))
        Text(
            when (queued) {
                null -> "Told Omnesis"
                QueueReason.UNPAIRED -> "Saved on this phone"
                QueueReason.PAIRING_CHANGED -> "Saved on this phone"
                QueueReason.RECOVERY_ONLY -> "Saved on this phone"
                QueueReason.UNREACHABLE -> "Saved on this phone"
                QueueReason.UNAUTHORIZED -> "Saved on this phone"
                QueueReason.FEATURE_OFF -> "Saved on device"
            },
            style = MaterialTheme.typography.titleMedium,
            color = c.textPrimary,
        )
        if (queued != null) {
            Spacer(Modifier.height(OmSpacing.sm))
            Text(
                when (queued) {
                    QueueReason.UNPAIRED ->
                        "This note has no original gateway pairing. Open unsent notes to recover it or discard this local copy."
                    QueueReason.PAIRING_CHANGED ->
                        "This note stays with its original pairing. Open unsent notes to recover it or restore that pairing."
                    QueueReason.RECOVERY_ONLY ->
                        "Open unsent notes to copy text, save audio, or discard this local capture. Retry leaves it local."
                    QueueReason.UNREACHABLE ->
                        "The gateway isn't reachable right now — this note will sync automatically."
                    QueueReason.UNAUTHORIZED ->
                        "Restore this note’s original gateway and device pairing to sync it."
                    QueueReason.FEATURE_OFF ->
                        "This gateway cannot accept this capture yet. Enable the feature or update the gateway; it stays on this phone."
                },
                style = MaterialTheme.typography.bodySmall,
                color = c.textSecondary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

private fun voiceNoteStatusLine(note: VoiceNoteUi): String =
    if (note.recording) {
        "Recording — your gateway will transcribe this note."
    } else {
        "Your gateway will transcribe this note. Tap the mic to record more."
    }

private fun statusLine(speech: SpeechState): String = when (speech) {
    SpeechState.PREPARING -> "Getting ready…"
    SpeechState.LISTENING -> "Listening…"
    SpeechState.RECORDING -> "Recording — your gateway will transcribe this note."
    SpeechState.IDLE -> "Tap the mic to talk, or just type"
    SpeechState.DENIED -> "Microphone access is off — type your note, or tap the mic to allow access"
    SpeechState.LANGUAGE_NOT_DOWNLOADED ->
        "Dictation runs on this phone only, and your language's offline speech pack isn't " +
            "installed. Add it in the phone's settings under Speech Services by Google → " +
            "Offline speech recognition. Until then, just type your note."
    SpeechState.UNAVAILABLE -> "Speech recognition isn't available on this device — type your note"
}
