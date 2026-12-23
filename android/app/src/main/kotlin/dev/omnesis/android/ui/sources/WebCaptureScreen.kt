// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.captureDomain
import dev.omnesis.android.transport.dto.WebCapturePause
import dev.omnesis.android.transport.dto.WebCaptureScreenshots
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable

private const val HOUR_MS = 3_600_000L

@Composable
fun WebCaptureScreen(onBack: () -> Unit, onOpenSettings: () -> Unit, vm: WebCaptureViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    WebCaptureContent(
        state = state,
        onBack = onBack,
        onRetry = vm::load,
        onOpenSettings = onOpenSettings,
        onPause = vm::pause,
        onResume = vm::resume,
        onExclude = vm::exclude,
        onInclude = vm::include,
        onScreenshots = vm::setScreenshots,
    )
}

/** What paired browsers may capture: a pause, the excluded sites, and page screenshots. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WebCaptureContent(
    state: Loadable<WebCaptureUi>,
    onBack: () -> Unit = {},
    onRetry: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
    onPause: (Long?) -> Unit = {},
    onResume: () -> Unit = {},
    onExclude: (domain: String, purge: Boolean) -> Unit = { _, _ -> },
    onInclude: (String) -> Unit = {},
    onScreenshots: (Boolean) -> Unit = {},
    initialInput: String = "",
    now: Long = System.currentTimeMillis(),
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back", tint = c.accent)
                    }
                },
                title = {
                    Text(
                        stringResource(R.string.source_admin_capture_menu),
                        style = MaterialTheme.typography.titleMedium,
                        color = c.textPrimary,
                    )
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
    ) { padding ->
        when (state) {
            Loadable.Loading -> LoadingView(Modifier.padding(padding), style = LoadingStyle.Cards)
            is Loadable.Error -> GatewayErrorView(
                context = "read the page-capture settings",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = Modifier.padding(padding),
            )
            is Loadable.Content -> {
                val ui = state.value
                Column(
                    Modifier
                        .padding(padding)
                        .fillMaxWidth()
                        .imePadding()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = OmSpacing.lg)
                        .padding(bottom = OmSpacing.xl),
                    verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
                ) {
                    ui.error?.let { Text(it, fontSize = 13.sp, color = c.danger) }
                    ui.note?.let { Text(noteText(it), fontSize = 13.sp, color = c.success) }
                    PauseSection(ui.policy.pause?.takeIf { it.inForce(now) }, ui.sourcePaused, ui.busy, onPause, onResume)
                    ExcludedSection(ui.policy.excludedDomains, ui.busy, ui.note, initialInput, onExclude, onInclude)
                    ui.policy.screenshots?.let { ScreenshotsSection(it, ui.busy, onScreenshots) }
                }
            }
        }
    }
}

private fun WebCapturePause.inForce(now: Long): Boolean = until?.let { it > now } ?: true

@Composable
private fun noteText(note: WebCaptureNote): String = when (note) {
    is WebCaptureNote.Included -> stringResource(R.string.source_admin_capture_included, note.domain)
    is WebCaptureNote.Excluded -> note.purged?.let {
        stringResource(R.string.source_admin_capture_excluded_purged, note.domain, it)
    } ?: stringResource(R.string.source_admin_capture_excluded, note.domain)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PauseSection(
    pause: WebCapturePause?,
    sourcePaused: Boolean,
    busy: Boolean,
    onPause: (Long?) -> Unit,
    onResume: () -> Unit,
) {
    val c = OmTheme.colors
    val context = LocalContext.current
    if (sourcePaused) {
        SectionHeaderRule(stringResource(R.string.source_admin_capture_paused))
        Hint(stringResource(R.string.source_admin_capture_source_paused))
        return
    }
    if (pause != null) {
        SectionHeaderRule(stringResource(R.string.source_admin_capture_paused))
        Text(
            pause.until?.let {
                val time = DateUtils.formatDateTime(
                    context, it,
                    DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_ALL,
                )
                stringResource(R.string.source_admin_capture_paused_until, time)
            } ?: stringResource(R.string.source_admin_capture_paused_open),
            fontSize = 14.sp,
            color = c.textPrimary,
        )
        Button(onClick = onResume, enabled = !busy) { Text(stringResource(R.string.source_admin_capture_resume)) }
        return
    }
    SectionHeaderRule(stringResource(R.string.source_admin_capture_pause_title))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        listOf(
            R.string.source_admin_capture_pause_hour to HOUR_MS,
            R.string.source_admin_capture_pause_day to 24 * HOUR_MS,
            R.string.source_admin_capture_pause_open to null,
        ).forEach { (label, length) ->
            OutlinedButton(onClick = { onPause(length) }, enabled = !busy) {
                Text(stringResource(label), color = if (busy) c.textMuted else c.accent)
            }
        }
    }
}

@Composable
private fun ExcludedSection(
    domains: List<String>,
    busy: Boolean,
    note: WebCaptureNote?,
    initialInput: String,
    onExclude: (String, Boolean) -> Unit,
    onInclude: (String) -> Unit,
) {
    val c = OmTheme.colors
    var input by rememberSaveable { mutableStateOf(initialInput) }
    var purge by rememberSaveable { mutableStateOf(false) }
    var invalid by rememberSaveable { mutableStateOf<String?>(null) }
    var purging by rememberSaveable { mutableStateOf<String?>(null) }
    // The field empties only once the gateway took the domain, so a refused one can be corrected.
    LaunchedEffect(note) {
        if (note is WebCaptureNote.Excluded) {
            input = ""
            purge = false
        }
    }

    SectionHeaderRule(stringResource(R.string.source_admin_capture_excluded_title))
    Hint(stringResource(R.string.source_admin_capture_excluded_hint))
    if (domains.isEmpty()) {
        Hint(stringResource(R.string.source_admin_capture_excluded_empty))
    } else {
        Column {
            domains.forEachIndexed { index, domain ->
                if (index > 0) HorizontalDivider(color = c.borderLight)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(domain, Modifier.weight(1f), fontSize = 15.sp, color = c.textPrimary)
                    IconButton(onClick = { onInclude(domain) }, enabled = !busy) {
                        Icon(
                            Icons.Outlined.Close,
                            contentDescription = stringResource(R.string.source_admin_capture_remove_domain, domain),
                            tint = c.textSecondary,
                        )
                    }
                }
            }
        }
    }
    OutlinedTextField(
        value = input,
        onValueChange = {
            input = it
            invalid = null
        },
        label = { Text(stringResource(R.string.source_admin_capture_add_domain)) },
        singleLine = true,
        isError = invalid != null,
        supportingText = invalid?.let { typed -> { Text(stringResource(R.string.source_admin_capture_invalid_domain, typed)) } },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth(),
    )
    Row(
        Modifier.fillMaxWidth().toggleable(purge, role = Role.Checkbox) { purge = it },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Checkbox(checked = purge, onCheckedChange = null)
        Text(stringResource(R.string.source_admin_capture_purge), fontSize = 14.sp, color = c.textPrimary)
    }
    Button(
        onClick = {
            val domain = captureDomain(input)
            when {
                domain == null -> invalid = input.trim()
                purge -> purging = domain
                else -> onExclude(domain, false)
            }
        },
        enabled = !busy && input.isNotBlank(),
    ) { Text(stringResource(R.string.source_admin_capture_exclude)) }

    purging?.let { domain ->
        ConfirmDialog(
            title = stringResource(R.string.source_admin_capture_exclude_title, domain),
            body = stringResource(R.string.source_admin_capture_purge_warning, domain),
            confirmLabel = stringResource(R.string.source_admin_capture_exclude),
            onConfirm = {
                purging = null
                onExclude(domain, true)
            },
            onDismiss = { purging = null },
        )
    }
}

@Composable
private fun ScreenshotsSection(screenshots: WebCaptureScreenshots, busy: Boolean, onChange: (Boolean) -> Unit) {
    val c = OmTheme.colors
    val label = stringResource(R.string.source_admin_capture_screenshots)
    val on = screenshots.enabled && screenshots.available
    val enabled = screenshots.available && !busy
    HorizontalDivider(color = c.border)
    Row(
        Modifier.fillMaxWidth().toggleable(on, enabled = enabled, role = Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(label, Modifier.weight(1f), fontSize = 15.sp, color = c.textPrimary)
        Switch(checked = on, onCheckedChange = null, enabled = enabled)
    }
    if (screenshots.available) {
        Hint(stringResource(R.string.source_admin_capture_screenshots_hint))
    } else {
        Text(stringResource(R.string.source_admin_capture_screenshots_unavailable), fontSize = 13.sp, color = c.danger)
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, fontSize = 13.sp, lineHeight = 18.sp, color = OmTheme.colors.textSecondary)
}
