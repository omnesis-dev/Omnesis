// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Watch
import androidx.compose.material.icons.outlined.WatchOff
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSwitch
import dev.omnesis.android.wear.WatchLink

/** The Watch section bound to the app's state; draws nothing on a phone without a Wearable Data Layer. */
@Composable
fun WatchSettingsSection(vm: WatchSettingsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.refresh() }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        vm.onMicrophoneAnswered(it)
    }
    state?.let {
        WatchSection(
            state = it,
            onSetDecisionGate = vm::setDecisionGate,
            onEnableTranscription = { microphone.launch(Manifest.permission.RECORD_AUDIO) },
            onRetryRecordings = vm::retryRecordings,
        )
    }
}

/**
 * The Wear OS watch as the phone serves it: whether a watch running Omnesis is in reach, whether
 * one Send button leaves the question-or-note decision to the gateway, and what the phone needs
 * to transcribe a recording itself. The decision gate is a gateway setting shared by every watch.
 */
@Composable
internal fun WatchSection(
    state: WatchSettingsState,
    onSetDecisionGate: (Boolean) -> Unit,
    onEnableTranscription: () -> Unit,
    onRetryRecordings: () -> Unit,
) {
    val c = OmTheme.colors
    GroupedSection(
        "Watch",
        "Speak from the Omnesis tile or complication, then tap once to send. " +
            "When gateway transcription is off, this phone transcribes on-device with vocabulary hints. " +
            "No live transcript appears on the watch.",
    ) {
        WatchLinkRow(state.link)
        state.decisionGate?.let { gate ->
            val changeable = gate.canChange && !gate.saving
            GroupedRow(
                "Use decision gate for watch capture",
                if (gate.needsDecisionModel) "Assign a decision model to use Send. Until then, the watch shows Ask and Tell." else null,
                modifier = Modifier.toggleable(gate.enabled, changeable, Role.Switch, onSetDecisionGate),
                trailing = {
                    if (gate.saving) OmSpinner(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    GroupedSwitch(gate.enabled, changeable)
                },
            )
        }
        state.error?.let { error ->
            GroupedContent { Text(error, style = MaterialTheme.typography.bodySmall, color = c.danger) }
        }
        when (val transcription = state.transcription) {
            WatchSettingsState.Transcription.None -> Unit
            is WatchSettingsState.Transcription.NeedsMicrophone -> {
                ActionRow("Enable phone transcription for watch", onClick = onEnableTranscription)
                if (transcription.denied) {
                    GroupedContent {
                        Text(
                            "Allow the microphone for Omnesis in Android settings. " +
                                "On-device recognition also needs your language installed.",
                            style = MaterialTheme.typography.bodySmall,
                            color = c.danger,
                        )
                    }
                }
            }
            is WatchSettingsState.Transcription.Waiting -> ActionRow(
                if (transcription.recordings == 1) {
                    "Retry 1 waiting recording"
                } else {
                    "Retry ${transcription.recordings} waiting recordings"
                },
                onClick = onRetryRecordings,
            )
        }
    }
}

@Composable
private fun WatchLinkRow(link: WatchLink) {
    val c = OmTheme.colors
    when (link) {
        WatchLink.NoWatch -> GroupedRow("No watch connected", icon = Icons.Outlined.WatchOff, iconColor = c.textMuted)
        is WatchLink.AppMissing ->
            GroupedRow("Omnesis isn't on ${link.watchName}", "Install Omnesis on your watch.", Icons.Outlined.Watch, iconColor = c.warning)
        is WatchLink.Connected -> GroupedRow("Connected to ${link.watchName}", icon = Icons.Outlined.CheckCircle, iconColor = c.success)
    }
}
