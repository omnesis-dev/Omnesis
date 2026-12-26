// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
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
import dev.omnesis.android.transport.dto.ShareItem
import dev.omnesis.android.ui.notes.noteTime
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal data class ShareOptions(
    val initial: LinkDepth = LinkDepth.FULL,
    val sites: Map<String, LinkDepth> = emptyMap(),
) {
    fun forLink(link: ShareItem.Link): LinkDepth =
        if (sensitiveContent(link.url)) LinkDepth.OFF else sites[siteKey(link.host())] ?: initial
}

// Avoid keeping a list of visited domains or any URL path in preferences.
private fun siteKey(host: String): String = android.util.Base64.encodeToString(
    java.security.MessageDigest.getInstance("SHA-256").digest(host.toByteArray()), android.util.Base64.NO_WRAP,
)

@Singleton
internal class SharePreferences @Inject constructor(@ApplicationContext context: Context) {
    private val prefs = context.getSharedPreferences("share-settings", Context.MODE_PRIVATE)
    private val state = MutableStateFlow(readOptions())
    val settings = state.asStateFlow()

    private fun readOptions(): ShareOptions {
        val depth = when (prefs.getString("mode", null)) {
            "NEVER", "ASK" -> LinkDepth.OFF
            else -> if (prefs.getBoolean("full", true)) LinkDepth.FULL else LinkDepth.METADATA
        }
        val sites = mutableMapOf<String, LinkDepth>()
        prefs.getStringSet("excluded", null)?.forEach { sites[siteKey(it)] = LinkDepth.OFF }
        LinkDepth.entries.forEach { level ->
            prefs.getStringSet(level.name, null)?.forEach { sites[it] = level }
        }
        return ShareOptions(depth, sites)
    }

    @Synchronized
    fun remember(items: List<DraftItem>) {
        val choices = items.filter { it.pickedDepth }.mapNotNull { it.payload as? ShareItem.Link }
        if (choices.isEmpty()) return
        val current = state.value
        set(current.copy(sites = current.sites + choices.associate { siteKey(it.host()) to it.enrich }))
    }

    @Synchronized
    fun set(options: ShareOptions) {
        val edit = prefs.edit().remove("excluded").remove("disclosed").remove("owner").remove("id").remove("timestamp")
            .putString("mode", if (options.initial == LinkDepth.OFF) "NEVER" else "ALWAYS")
            .putBoolean("full", options.initial == LinkDepth.FULL)
        LinkDepth.entries.forEach { level ->
            edit.putStringSet(level.name, options.sites.filterValues { it == level }.keys.toSet())
        }
        edit.apply()
        state.value = options
    }
}

private val LinkDepth.label: Int get() = when (this) {
    LinkDepth.FULL -> R.string.share_full
    LinkDepth.METADATA -> R.string.share_metadata
    LinkDepth.OFF -> R.string.share_link_only
}

@Composable
internal fun LinkChoice(value: LinkDepth, enabled: Boolean, onSelect: (LinkDepth) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.share_preferences), modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium)
        Box {
            TextButton(enabled = enabled, onClick = { expanded = true }) {
                Text(stringResource(value.label))
                Icon(Icons.Outlined.ArrowDropDown, null)
            }
            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                LinkDepth.entries.reversed().forEach { depth ->
                    DropdownMenuItem(text = { Text(stringResource(depth.label)) },
                        trailingIcon = { if (depth == value) Icon(Icons.Outlined.Check, null) },
                        onClick = { expanded = false; onSelect(depth) })
                }
            }
        }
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
        LinkChoice(options.initial, true) { onChange(ShareOptions(it)) }
        Text(stringResource(R.string.share_defaults), style = MaterialTheme.typography.bodySmall,
            color = OmTheme.colors.textSecondary)
        if (options.sites.isNotEmpty()) {
            TextButton(onClick = { onChange(options.copy(sites = emptyMap())) }) {
                Text(stringResource(R.string.share_reset_sites))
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
