// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.ui.notes.noteTime
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal enum class LinkMode(val label: Int) {
    ALWAYS(R.string.share_auto),
    ASK(R.string.share_ask),
    NEVER(R.string.share_never),
}

internal data class ShareOptions(
    val mode: LinkMode = LinkMode.ALWAYS,
    val full: Boolean = true,
    val disclosed: Boolean = false,
    val excluded: Set<String> = emptySet(),
) {
    val depth get() = if (full) LinkDepth.FULL else LinkDepth.METADATA
    val initial get() = if (mode == LinkMode.ALWAYS) depth else LinkDepth.OFF
}

@Singleton
internal class SharePreferences @Inject constructor(@ApplicationContext context: Context) {
    private val prefs = context.getSharedPreferences("share-settings", Context.MODE_PRIVATE)
    private val state = MutableStateFlow(ShareOptions(
        LinkMode.entries.firstOrNull { it.name == prefs.getString("mode", null) } ?: LinkMode.ALWAYS,
        prefs.getBoolean("full", true),
        prefs.getBoolean("disclosed", false),
        prefs.getStringSet("excluded", emptySet()).orEmpty().toSet(),
    ))
    val settings = state.asStateFlow()

    /** A timestamp is enough to identify the previous share without retaining its contents. */
    @Synchronized
    fun remember(owner: String, id: String, timestamp: String) {
        val last = recent(owner)
        if (last == null || java.time.Instant.parse(last.timestamp) < java.time.Instant.parse(timestamp)) {
            prefs.edit().putString("owner", owner).putString("id", id).putString("timestamp", timestamp).apply()
        }
    }

    @Synchronized
    fun recent(owner: String): RecentShare? {
        if (prefs.getString("owner", null) != owner) return null
        return RecentShare(prefs.getString("id", null) ?: return null, prefs.getString("timestamp", null) ?: return null)
    }

    fun set(options: ShareOptions) {
        prefs.edit().putString("mode", options.mode.name)
            .putBoolean("full", options.full)
            .putBoolean("disclosed", options.disclosed).putStringSet("excluded", options.excluded).apply()
        state.value = options
    }
}

@HiltViewModel
internal class ShareSettingsViewModel @Inject constructor(
    val notes: SharedNotes,
    val preferences: SharePreferences,
) : ViewModel() {
    fun retry(id: String) { viewModelScope.launch { notes.outbox.retry(id) } }
    fun saveAsNew(id: String) { viewModelScope.launch { notes.outbox.saveAsNew(id) } }
    fun discard(id: String) { viewModelScope.launch { notes.outbox.discard(id) } }
}

@Composable
internal fun ShareSettingsSection(vm: ShareSettingsViewModel = hiltViewModel()) {
    val options by vm.preferences.settings.collectAsStateWithLifecycle()
    val waiting by vm.notes.outbox.waiting.collectAsStateWithLifecycle()
    LaunchedEffect(vm) { vm.notes.outbox.recover() }
    ShareSettingsContent(options, waiting, vm.preferences::set, vm::retry, vm::discard, vm::saveAsNew)
}

@Composable
internal fun ShareCheck(label: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().toggleable(checked, enabled, Role.Checkbox, onChange),
        verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, onCheckedChange = null, enabled = enabled, modifier = Modifier.height(48.dp).padding(end = 12.dp))
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
internal fun ShareSettingsContent(
    options: ShareOptions,
    waiting: List<WaitingShare>,
    onChange: (ShareOptions) -> Unit,
    retry: (String) -> Unit,
    discard: (String) -> Unit,
    saveAsNew: (String) -> Unit = {},
) {
    var removing by remember { mutableStateOf<String?>(null) }
    Spacer(Modifier.height(16.dp))
    Text(
        stringResource(R.string.share_settings).uppercase(),
        style = MaterialTheme.typography.labelMedium.copy(letterSpacing = 0.5.sp),
        fontWeight = FontWeight.SemiBold,
        color = OmTheme.colors.textSecondary,
        modifier = Modifier.padding(top = OmSpacing.sm, bottom = OmSpacing.xs),
    )
    OmnesisCard(Modifier.fillMaxWidth(), padding = 16.dp) {
        Text(stringResource(R.string.share_preferences), style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(6.dp))
        Text(stringResource(R.string.share_defaults), style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary)
        LinkMode.entries.forEach { mode ->
            val selected = options.mode == mode
            Row(Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton,
                onClick = { onChange(options.copy(mode = mode)) }),
                verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected, onClick = null, modifier = Modifier.height(48.dp).padding(end = 12.dp))
                Text(stringResource(mode.label), style = MaterialTheme.typography.bodyMedium)
            }
        }
        HorizontalDivider(color = OmTheme.colors.border)
        ShareCheck(stringResource(R.string.share_full), options.full) { onChange(options.copy(full = it)) }
        Text(stringResource(R.string.share_disclosure), style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary)
        options.excluded.sorted().forEach { host ->
            TextButton(onClick = { onChange(options.copy(excluded = options.excluded - host)) }) {
                Text(stringResource(R.string.share_unexclude, host))
            }
        }
        if (waiting.isNotEmpty()) {
            Spacer(Modifier.height(16.dp))
            Text(stringResource(R.string.share_pending), style = MaterialTheme.typography.titleMedium)
            waiting.forEach { entry ->
                Spacer(Modifier.height(10.dp))
                HorizontalDivider(color = OmTheme.colors.border)
                Spacer(Modifier.height(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (entry.capturedAt.isNotBlank()) Text(noteTime(entry.capturedAt), style = MaterialTheme.typography.bodyMedium)
                    val status = when (entry.hold) {
                        Hold.AUTH -> R.string.share_auth
                        Hold.OTHER_PAIRING -> R.string.share_other
                        Hold.DAMAGED -> R.string.share_damaged
                        Hold.UPDATE -> R.string.share_update
                        Hold.REJECTED -> R.string.share_rejected
                        Hold.APPEND_CONFLICT -> R.string.share_append_conflict
                        null -> R.string.share_waiting
                    }
                    Text(stringResource(status), style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
                    Row {
                        if (entry.hold == Hold.APPEND_CONFLICT) {
                            TextButton(onClick = { saveAsNew(entry.id) }) { Text(stringResource(R.string.share_new_note)) }
                        } else if (entry.hold != Hold.OTHER_PAIRING && entry.hold != Hold.DAMAGED) {
                            TextButton(onClick = { retry(entry.id) }) { Text(stringResource(R.string.share_retry)) }
                        }
                        TextButton(onClick = { removing = entry.id }) {
                            Text(stringResource(R.string.share_discard), color = OmTheme.colors.danger)
                        }
                    }
                }
            }
        }
    }
    removing?.let { id ->
        AlertDialog(onDismissRequest = { removing = null },
            text = { Text(stringResource(R.string.share_discard_prompt)) },
            confirmButton = { TextButton(onClick = { removing = null; discard(id) }) {
                Text(stringResource(R.string.share_discard), color = OmTheme.colors.danger)
            } },
            dismissButton = { TextButton(onClick = { removing = null }) { Text(stringResource(R.string.share_cancel)) } })
    }
}
