// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.recording.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.PauseCircleOutline
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.feature.recording.R
import dev.omnesis.android.transport.dto.RecordingRestoreReview
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

@HiltViewModel
class RecordingRestoreViewModel @Inject constructor(private val reviewer: RecordingRestoreReviewer) : ViewModel() {
    val state: StateFlow<RecordingRestoreUiState> = reviewer.state

    fun refresh() {
        viewModelScope.launch { reviewer.refresh() }
    }

    fun resume() {
        viewModelScope.launch { reviewer.resume() }
    }

    fun acknowledge(value: Boolean) = reviewer.acknowledge(value)

    fun dismissNotice() = reviewer.dismissNotice()
}

/** Tells the owner, above any screen, that work on restored recordings waits for them. */
@Composable
fun RecordingRestoreBanner(onReview: () -> Unit, vm: RecordingRestoreViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }
    if (state.paused && !state.noticeDismissed) RecordingRestoreNotice(onReview, vm::dismissNotice)
}

@Composable
fun RecordingRestoreNotice(onReview: () -> Unit, onDismiss: () -> Unit) {
    val c = OmTheme.colors
    OmnesisCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("home.recordingRestoreBanner")
            .clickable(onClickLabel = stringResource(R.string.recording_restore_review), role = Role.Button, onClick = onReview),
        padding = OmSpacing.md,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            Icon(Icons.Outlined.PauseCircleOutline, contentDescription = null, tint = c.accent)
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.recording_restore_notice), fontWeight = FontWeight.SemiBold, color = c.textPrimary)
                Text(
                    stringResource(R.string.recording_restore_review),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = c.accent,
                )
            }
            IconButton(onClick = onDismiss) {
                Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.recording_dismiss), tint = c.textMuted)
            }
        }
    }
}

/** What automatic work on restored recordings would do, and letting it go on. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecordingRestoreReviewScreen(onBack: () -> Unit, onOpenModels: () -> Unit, vm: RecordingRestoreViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    // Also on the way back from Models, where the choices may have changed.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }
    Scaffold(
        containerColor = OmTheme.colors.bgPrimary,
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.recording_restore_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.recording_back))
                    }
                },
            )
        },
    ) { padding ->
        RecordingRestoreReviewContent(
            state = state,
            onCheck = vm::refresh,
            onAcknowledge = vm::acknowledge,
            onResume = vm::resume,
            onOpenModels = onOpenModels,
            modifier = Modifier.padding(padding),
        )
    }
}

@Composable
fun RecordingRestoreReviewContent(
    state: RecordingRestoreUiState,
    onCheck: () -> Unit,
    onAcknowledge: (Boolean) -> Unit,
    onResume: () -> Unit,
    onOpenModels: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = OmTheme.colors
    Column(
        modifier.fillMaxSize().background(c.bgPrimary).verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        val review = state.review
        when {
            review != null && state.paused -> {
                BodyText(stringResource(R.string.recording_restore_intro))
                ChoicesCard(review, onOpenModels)
                ResumeCard(review, state, onCheck, onAcknowledge, onResume)
            }
            state.resumed && state.verified -> BodyText(stringResource(R.string.recording_restore_resumed), c.success)
            state.checking -> Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
            ) {
                OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
                BodyText(stringResource(R.string.recording_restore_checking))
            }
            else -> {
                BodyText(state.failure?.resolved() ?: stringResource(R.string.recording_restore_nothing))
                CheckAgain(enabled = true, onCheck)
            }
        }
    }
}

@Composable
private fun ChoicesCard(review: RecordingRestoreReview, onOpenModels: () -> Unit) {
    val resources = LocalContext.current.resources
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            Text(
                stringResource(R.string.recording_restore_what_happens),
                style = MaterialTheme.typography.titleSmall,
                color = OmTheme.colors.textPrimary,
            )
            Fact(R.string.recording_restore_audio, resources.recordingRestoreDeletion(review.keepAudioDays))
            Column {
                Fact(
                    R.string.recording_restore_model,
                    review.transcriberAssignment ?: stringResource(R.string.recording_restore_no_model),
                )
                TextButton(onClick = onOpenModels, modifier = Modifier.offset(x = -OmSpacing.md)) {
                    Text(stringResource(R.string.recording_restore_choose_model))
                }
            }
            Fact(R.string.recording_restore_speakers, resources.recordingRestoreSpeakers(review.speakers))
            QuietText(stringResource(R.string.recording_restore_choices_note))
        }
    }
}

@Composable
private fun ResumeCard(
    review: RecordingRestoreReview,
    state: RecordingRestoreUiState,
    onCheck: () -> Unit,
    onAcknowledge: (Boolean) -> Unit,
    onResume: () -> Unit,
) {
    OmnesisCard(modifier = Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        if (review.needsModel) BodyText(stringResource(R.string.recording_restore_needs_model), OmTheme.colors.warning)
        state.failure?.let {
            BodyText(it.resolved(), OmTheme.colors.danger)
            CheckAgain(enabled = !state.checking && !state.resuming, onCheck)
        }
        val mayAcknowledge = state.verified && !state.resuming && !review.needsModel
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .toggleable(state.acknowledged, enabled = mayAcknowledge, role = Role.Checkbox, onValueChange = onAcknowledge)
                .testTag("recording-restore-acknowledge"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
        ) {
            Checkbox(checked = state.acknowledged, onCheckedChange = null, enabled = mayAcknowledge)
            BodyText(stringResource(R.string.recording_restore_acknowledge))
        }
        Button(
            onClick = onResume,
            enabled = state.canResume,
            modifier = Modifier.fillMaxWidth().padding(top = OmSpacing.sm).testTag("recording-restore-resume"),
        ) {
            if (state.resuming) OmSpinner(Modifier.size(18.dp), strokeWidth = 2.dp)
            else Text(stringResource(R.string.recording_restore_resume))
        }
    }
}

@Composable
private fun CheckAgain(enabled: Boolean, onCheck: () -> Unit) {
    TextButton(onClick = onCheck, enabled = enabled, modifier = Modifier.offset(x = -OmSpacing.md)) {
        Text(stringResource(R.string.recording_restore_check_again))
    }
}

@Composable
private fun Fact(title: Int, value: String) = Column {
    QuietText(stringResource(title))
    BodyText(value)
}

@Composable
private fun BodyText(text: String, color: Color = OmTheme.colors.textPrimary) =
    Text(text, style = MaterialTheme.typography.bodyMedium, color = color)
