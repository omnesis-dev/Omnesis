// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.setup.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.components.StopContributingDialog
import dev.omnesis.android.designsystem.components.SyncProgressIndicator
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.setup.SetupStepCopy
import dev.omnesis.android.transport.SyncPassProgress

/** Source-owned content shares one summary and management-page hierarchy. */
@Composable
fun SourceSettings(
    title: String,
    enabled: Boolean,
    syncing: Boolean,
    onEnable: () -> Unit,
    onDisable: () -> Unit,
    onSync: () -> Unit,
    copy: SetupStepCopy,
    howItWorks: String,
    showDetails: Boolean = false,
    canEnable: Boolean = true,
    attention: String? = null,
    pass: SyncPassProgress? = null,
    /** What turning this source off means besides what it means for every source. */
    stopNote: String? = null,
    status: @Composable () -> Unit,
    controls: @Composable () -> Unit,
) {
    var managing by rememberSaveable { mutableStateOf(false) }
    val c = OmTheme.colors
    val busy = syncing || pass != null
    if (!showDetails) Column(Modifier.fillMaxWidth().padding(vertical = OmSpacing.xs)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .clickable(role = Role.Button, onClickLabel = "Manage $title") { managing = true }
                .semantics { contentDescription = "Manage $title" },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            Icon(copy.glyph, contentDescription = null, tint = copy.tint, modifier = Modifier.size(24.dp))
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
                if (enabled) status() else Text(attention ?: "Off", style = MaterialTheme.typography.bodySmall, color = if (attention != null) c.warning else c.textSecondary)
            }
            if (enabled) IconButton(onClick = onSync, enabled = !busy) {
                Icon(Icons.Outlined.Refresh, contentDescription = "Sync $title", tint = if (!busy) c.accent else c.textMuted)
            }
            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(20.dp))
        }
        if (enabled && busy) {
            SyncProgressIndicator(
                label = pass?.label,
                processed = pass?.processed ?: 0,
                total = pass?.total,
                modifier = Modifier.fillMaxWidth().padding(top = OmSpacing.xs),
                dense = true,
            )
        }
    }
    val page: @Composable () -> Unit = {
        SourceSettingsPage(
            title = title, enabled = enabled, canEnable = canEnable,
            onEnable = { managing = false; onEnable() }, onDisable = onDisable,
            copy = copy, howItWorks = howItWorks, onBack = { managing = false }, stopNote = stopNote, controls = controls,
        )
    }
    if (showDetails) page()
    else if (managing) {
        Dialog(onDismissRequest = { managing = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) { page() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SourceSettingsPage(
    title: String,
    enabled: Boolean,
    canEnable: Boolean,
    onEnable: () -> Unit,
    onDisable: () -> Unit,
    copy: SetupStepCopy,
    howItWorks: String,
    onBack: () -> Unit,
    stopNote: String?,
    controls: @Composable () -> Unit,
) {
    val c = OmTheme.colors
    var confirming by remember { mutableStateOf(false) }
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(title, color = c.textPrimary, style = MaterialTheme.typography.titleMedium) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back", tint = c.accent) } },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(OmSpacing.lg), verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            OmnesisCard(padding = OmSpacing.lg) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("Enabled", modifier = Modifier.weight(1f), color = c.textPrimary)
                    Switch(checked = enabled, enabled = enabled || canEnable, onCheckedChange = { if (it) onEnable() else confirming = true })
                }
            }
            controls()
            SetupWhatsSentDisclosure(copy)
            OmnesisCard(padding = OmSpacing.lg) {
                Text("How it works", style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
                Text(howItWorks, style = MaterialTheme.typography.bodySmall, color = c.textSecondary, modifier = Modifier.padding(top = OmSpacing.sm))
            }
        }
    }
    if (confirming) StopContributingDialog(onConfirm = { confirming = false; onDisable() }, onDismiss = { confirming = false }, note = stopNote)
}
