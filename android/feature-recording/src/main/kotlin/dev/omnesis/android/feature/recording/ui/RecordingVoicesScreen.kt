// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import android.Manifest
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.transport.client.VoiceClip
import dev.omnesis.android.transport.dto.KnownVoice
import dev.omnesis.android.transport.dto.KnownVoicesStatus
import dev.omnesis.android.transport.dto.NewParticipant
import dev.omnesis.android.transport.dto.SelfVoiceStatus
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The voices the gateway recognises, and the page where someone reads aloud to enrol theirs. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecordingVoicesScreen(onBack: () -> Unit, vm: RecordingVoicesViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var deleting by remember { mutableStateOf<VoiceDeletion?>(null) }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission(), vm::onMicPermission)
    val picking = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch { vm.sendPicked(withContext(Dispatchers.IO) { pickedClip(context.contentResolver, uri) }) }
    }
    // The microphone only while the passage is on screen.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { vm.interrupted() }
    val enrolling = state.enrolling
    BackHandler(enabled = enrolling != null, onBack = vm::closeEnrolment)
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        stringResource(
                            when (enrolling) {
                                null -> R.string.recording_voices
                                VoiceEnrolment.Mine -> R.string.recording_voice_yours
                                is VoiceEnrolment.Other -> R.string.recording_voice_add_title
                            },
                        ),
                    )
                },
                navigationIcon = {
                    IconButton(onClick = { if (enrolling == null) onBack() else vm.closeEnrolment() }) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.recording_back))
                    }
                },
            )
        },
    ) { padding ->
        if (enrolling == null) {
            RecordingVoicesContent(
                state = state,
                onEnrol = vm::enrol,
                onAdd = vm::openPicker,
                onDelete = { deleting = it },
                modifier = Modifier.padding(padding),
            )
        } else {
            VoiceEnrolmentContent(
                state = state,
                enrolment = enrolling,
                onRecord = { microphone.launch(Manifest.permission.RECORD_AUDIO) },
                onStop = vm::stopAndSend,
                onPick = { picking.launch("audio/*") },
                onOpenSettings = {
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                    )
                },
                modifier = Modifier.padding(padding),
            )
        }
    }
    state.picker?.let { picker ->
        ModalBottomSheet(
            onDismissRequest = vm::closePicker,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = OmTheme.colors.bgPrimary,
        ) {
            PersonPickerContent(picker, onQueryChange = vm::onPickerQuery, onPick = vm::choosePerson, onUseName = vm::chooseName)
        }
    }
    deleting?.let { deletion ->
        RecordingDeleteDialog(
            title = when (deletion) {
                is VoiceDeletion.Known ->
                    stringResource(R.string.recording_voice_delete_known, context.resources.knownVoiceName(deletion.voice))
                else -> stringResource(R.string.recording_voice_delete_yours)
            },
            message = stringResource(
                if (deletion is VoiceDeletion.Known) {
                    R.string.recording_voice_delete_known_message
                } else {
                    R.string.recording_voice_delete_yours_message
                },
            ),
            onDismiss = { deleting = null },
            onDelete = {
                deleting = null
                vm.delete(deletion)
            },
        )
    }
}

/** The clip at [uri], or null when it cannot be read. One past the limit comes back just past it. */
private fun pickedClip(resolver: ContentResolver, uri: Uri): VoiceClip? = runCatching {
    val type = resolver.getType(uri) ?: "application/octet-stream"
    val limit = RecordingVoicesViewModel.MAX_CLIP_BYTES + 1
    val audio = resolver.openInputStream(uri)?.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (out.size() < limit) {
            val read = input.read(buffer)
            if (read < 0) break
            out.write(buffer, 0, read)
        }
        out.toByteArray()
    } ?: return null
    // The name is this app's own, never the picked file's.
    VoiceClip(audio, "voice.${MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: "audio"}", type)
}.getOrNull()

/** The voices page's body, taking its state as arguments so every state renders without a gateway. */
@Composable
fun RecordingVoicesContent(
    state: RecordingVoicesUiState,
    onEnrol: (VoiceEnrolment) -> Unit,
    onAdd: () -> Unit,
    onDelete: (VoiceDeletion) -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    val base = modifier.fillMaxSize().background(c.bgPrimary)
    if (!state.loaded) {
        LoadingView(base)
        return
    }
    Column(
        base.verticalScroll(rememberScrollState()).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md).padding(bottom = OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    ) {
        val inset = Modifier.padding(horizontal = OmSpacing.xs)
        state.failure?.let { Text(it.resolved(), inset, style = MaterialTheme.typography.bodyMedium, color = c.danger) }
        if (state.mine?.ready == false || state.known?.ready == false) {
            Text(stringResource(R.string.recording_voices_not_ready), inset, style = MaterialTheme.typography.bodyMedium, color = c.warning)
        }
        state.mine?.let { MyVoice(it, state, onEnrol, onDelete) }
        state.known?.let { KnownVoices(it, state.busy, onEnrol, onAdd, onDelete) }
        if (!state.offered) QuietText(stringResource(R.string.recording_voices_none), inset)
    }
}

@Composable
private fun MyVoice(
    status: SelfVoiceStatus,
    state: RecordingVoicesUiState,
    onEnrol: (VoiceEnrolment) -> Unit,
    onDelete: (VoiceDeletion) -> Unit,
) {
    val resources = LocalContext.current.resources
    val profile = status.profile
    val enrol = stringResource(if (profile == null) R.string.recording_voice_enrol_yours else R.string.recording_voice_enrol_again)
    val delete = stringResource(R.string.recording_voice_delete_mine)
    RecordingGroup(
        stringResource(R.string.recording_voice_yours),
        note = listOfNotNull(
            stringResource(if (profile == null) R.string.recording_voice_yours_intro else R.string.recording_voice_yours_note),
            stringResource(R.string.recording_voice_elsewhere).takeIf { state.elsewhere.isNotEmpty() },
        ).joinToString("\n\n"),
    ) {
        profile?.let {
            row {
                GroupContent {
                    Text(
                        if (it.current) {
                            stringResource(R.string.recording_voice_yours_enrolled, recordingDay(it.enrolledAt), resources.recordingLength(it.speechMs))
                        } else {
                            stringResource(R.string.recording_voice_yours_stale)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (it.current) OmTheme.colors.textPrimary else OmTheme.colors.warning,
                    )
                }
            }
        }
        state.elsewhere.forEach { other ->
            row {
                val name = when {
                    other.deviceId == null -> stringResource(R.string.recording_voice_portal)
                    else -> other.deviceName ?: stringResource(R.string.recording_voice_removed_device)
                }
                VoiceRow(
                    name = name,
                    detail = when {
                        other.current -> stringResource(
                            R.string.recording_voice_enrolled_speech,
                            recordingDay(other.enrolledAt),
                            resources.recordingLength(other.speechMs),
                        )
                        other.deviceName == null -> stringResource(R.string.recording_voice_other_model)
                        else -> stringResource(R.string.recording_voice_other_model_device)
                    },
                    current = other.current,
                ) { DeleteIcon(name, enabled = !state.busy) { onDelete(VoiceDeletion.Elsewhere(other)) } }
            }
        }
        action(enrol, Icons.Outlined.Mic, Modifier.testTag("recording-voices-enrol-mine"), status.ready && !state.busy) {
            onEnrol(VoiceEnrolment.Mine)
        }
        if (profile != null) {
            action(delete, Icons.Outlined.Delete, enabled = !state.busy, danger = true) { onDelete(VoiceDeletion.Mine) }
        }
    }
}

@Composable
private fun KnownVoices(
    status: KnownVoicesStatus,
    busy: Boolean,
    onEnrol: (VoiceEnrolment) -> Unit,
    onAdd: () -> Unit,
    onDelete: (VoiceDeletion) -> Unit,
) {
    val resources = LocalContext.current.resources
    val add = stringResource(R.string.recording_voice_add)
    RecordingGroup(stringResource(R.string.recording_voices_other), stringResource(R.string.recording_voices_other_intro)) {
        status.voices.forEach { voice ->
            row {
                val name = resources.knownVoiceName(voice)
                VoiceRow(
                    name = name,
                    detail = if (voice.current) {
                        stringResource(R.string.recording_voice_enrolled, recordingDay(voice.enrolledAt))
                    } else {
                        stringResource(R.string.recording_voice_other_model_again)
                    },
                    current = voice.current,
                ) {
                    IconButton(onClick = { onEnrol(voice.again()) }, enabled = status.ready && !busy) {
                        Icon(
                            Icons.Outlined.Mic,
                            contentDescription = "${stringResource(R.string.recording_voice_enrol_again)}: $name",
                            tint = OmTheme.colors.accent,
                        )
                    }
                    DeleteIcon(name, enabled = !busy) { onDelete(VoiceDeletion.Known(voice)) }
                }
            }
        }
        action(add, Icons.Outlined.Add, Modifier.testTag("recording-voices-add"), status.ready && !busy, onClick = onAdd)
    }
}

private fun KnownVoice.again() = VoiceEnrolment.Other(
    personId?.let(NewParticipant::Person) ?: NewParticipant.Name(name.orEmpty()),
    name,
    voiceId = id,
)

@Composable
private fun VoiceRow(name: String, detail: String, current: Boolean, trailing: @Composable () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.xs, top = OmSpacing.sm, bottom = OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = OmSpacing.xs)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, color = OmTheme.colors.textPrimary)
            QuietText(detail, warning = !current)
        }
        trailing()
    }
}

@Composable
private fun DeleteIcon(name: String, enabled: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled) {
        Icon(
            Icons.Outlined.Delete,
            contentDescription = "${stringResource(R.string.recording_delete_confirm)}: $name",
            tint = OmTheme.colors.textMuted,
        )
    }
}

/** The passage someone reads aloud, or a clip of them to send instead. */
@Composable
fun VoiceEnrolmentContent(
    state: RecordingVoicesUiState,
    enrolment: VoiceEnrolment,
    onRecord: () -> Unit,
    onStop: () -> Unit,
    onPick: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    Column(modifier.fillMaxSize().background(c.bgPrimary)) {
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.lg),
        ) {
            Text(
                when (enrolment) {
                    VoiceEnrolment.Mine -> stringResource(R.string.recording_voice_read_yours, state.minSpeechSeconds)
                    is VoiceEnrolment.Other -> stringResource(
                        R.string.recording_voice_read_other,
                        enrolment.name ?: stringResource(R.string.recording_voice_this_person),
                        state.minSpeechSeconds,
                    )
                },
                style = MaterialTheme.typography.bodyMedium,
                color = c.textSecondary,
            )
            OmnesisCard(padding = OmSpacing.lg) {
                Text(stringResource(R.string.recording_voice_passage), style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
            }
        }
        Column(
            Modifier.fillMaxWidth().padding(OmSpacing.lg),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            val problem = state.failure?.resolved() ?: stringResource(R.string.recording_voice_mic_denied).takeIf { state.micDenied }
            problem?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = c.danger, textAlign = TextAlign.Center)
            }
            if (state.micDenied) {
                TextButton(onClick = onOpenSettings) { Text(stringResource(R.string.recording_open_phone_settings)) }
            }
            when {
                state.busy -> {
                    OmSpinner(Modifier.size(24.dp))
                    QuietText(stringResource(R.string.recording_voice_enrolling))
                }
                state.recordingSince != null -> {
                    RecordingFor(state.recordingSince)
                    WideButton(Icons.Outlined.Stop, R.string.recording_voice_stop, "voice-enrol-stop", onStop)
                }
                else -> {
                    WideButton(Icons.Outlined.Mic, R.string.recording_voice_record, "voice-enrol-record", onRecord)
                    TextButton(onClick = onPick) { Text(stringResource(R.string.recording_voice_send_file)) }
                }
            }
        }
    }
}

@Composable
private fun RecordingFor(since: Long) {
    var now by remember(since) { mutableLongStateOf(since) }
    LaunchedEffect(since) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    Text(
        stringResource(R.string.recording_voice_recording_for, recordingClock(now - since)),
        style = MaterialTheme.typography.bodyMedium,
        color = OmTheme.colors.danger,
    )
}

@Composable
private fun WideButton(icon: ImageVector, label: Int, tag: String, onClick: () -> Unit) {
    Button(onClick = onClick, modifier = Modifier.fillMaxWidth().testTag(tag)) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(OmSpacing.sm))
        Text(stringResource(label))
    }
}
