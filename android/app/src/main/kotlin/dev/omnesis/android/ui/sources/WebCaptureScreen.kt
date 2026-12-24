// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources

import android.text.format.DateUtils
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.PauseCircle
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.captureDomain
import dev.omnesis.android.transport.dto.WebCapturePause
import dev.omnesis.android.ui.common.ActionOutcome
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.RowGroup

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

/** Where the last change was made, so what it did shows beside it. */
internal enum class CapturePlace { Pause, Add, Excluded, Screenshots }

/** What paired browsers may capture: a pause, the excluded sites, and page screenshots. */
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
    initiallyActed: CapturePlace = CapturePlace.Add,
    now: Long = System.currentTimeMillis(),
) = SourcePage(stringResource(R.string.source_admin_capture_menu), onBack) { modifier ->
    when (state) {
        Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Cards)
        is Loadable.Error -> GatewayErrorView(
            context = "read the page-capture settings",
            error = state.throwable,
            onRetry = onRetry,
            onOpenSettings = onOpenSettings,
            modifier = modifier,
        )
        is Loadable.Content -> SourcePageColumn(modifier) {
            val ui = state.value
            var acted by rememberSaveable { mutableStateOf(initiallyActed) }
            val said = ui.error?.let { ActionOutcome(it, failed = true) } ?: ui.note?.let { ActionOutcome(noteText(it)) }

            fun outcome(place: CapturePlace) = said.takeIf { acted == place }

            fun running(place: CapturePlace) = ui.busy && acted == place

            PauseGroup(
                ui.policy.pause?.takeIf { it.inForce(now) },
                ui.sourcePaused,
                ui.busy,
                outcome(CapturePlace.Pause),
                onPause = { acted = CapturePlace.Pause; onPause(it) },
                onResume = { acted = CapturePlace.Pause; onResume() },
            )
            AddGroup(ui.note, ui.busy, running(CapturePlace.Add), outcome(CapturePlace.Add), initialInput) { domain, purge ->
                acted = CapturePlace.Add
                onExclude(domain, purge)
            }
            ExcludedGroup(ui.policy.excludedDomains, ui.busy, outcome(CapturePlace.Excluded)) {
                acted = CapturePlace.Excluded
                onInclude(it)
            }
            ui.policy.screenshots?.let { screenshots ->
                RowGroup(
                    footer = stringResource(
                        if (screenshots.available) {
                            R.string.source_admin_capture_screenshots_hint
                        } else {
                            R.string.source_admin_capture_screenshots_unavailable
                        },
                    ),
                    outcome = outcome(CapturePlace.Screenshots),
                ) {
                    toggle(
                        text(R.string.source_admin_capture_screenshots),
                        checked = screenshots.enabled && screenshots.available,
                        enabled = screenshots.available && !ui.busy,
                    ) {
                        acted = CapturePlace.Screenshots
                        onScreenshots(it)
                    }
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

@Composable
private fun PauseGroup(
    pause: WebCapturePause?,
    sourcePaused: Boolean,
    busy: Boolean,
    outcome: ActionOutcome?,
    onPause: (Long?) -> Unit,
    onResume: () -> Unit,
) {
    val context = LocalContext.current
    if (sourcePaused || pause != null) {
        RowGroup(outcome = outcome) {
            val until = pause?.until?.let {
                DateUtils.formatDateTime(
                    context, it,
                    DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_ALL,
                )
            }
            val caption = when {
                sourcePaused -> text(R.string.source_admin_capture_source_paused)
                until != null -> text(R.string.source_admin_capture_paused_until, until)
                else -> text(R.string.source_admin_capture_paused_open)
            }
            row(hasIcon = true) {
                GroupedRow(
                    stringResource(R.string.source_admin_capture_paused),
                    caption,
                    Icons.Outlined.PauseCircle,
                    iconColor = OmTheme.colors.warning,
                )
            }
            if (!sourcePaused) {
                action(text(R.string.source_admin_capture_resume), icon = Icons.Outlined.PlayCircle, running = busy, onClick = onResume)
            }
        }
        return
    }
    RowGroup(header = stringResource(R.string.source_admin_capture_pause_title), outcome = outcome) {
        listOf(
            R.string.source_admin_capture_pause_hour to HOUR_MS,
            R.string.source_admin_capture_pause_day to 24 * HOUR_MS,
            R.string.source_admin_capture_pause_open to null,
        ).forEach { (label, length) -> action(text(label), enabled = !busy) { onPause(length) } }
    }
}

@Composable
private fun AddGroup(
    note: WebCaptureNote?,
    busy: Boolean,
    running: Boolean,
    outcome: ActionOutcome?,
    initialInput: String,
    onExclude: (String, Boolean) -> Unit,
) {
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
    RowGroup(
        header = stringResource(R.string.source_admin_capture_add_title),
        footer = if (outcome == null) stringResource(R.string.source_admin_capture_excluded_hint) else null,
        outcome = outcome,
    ) {
        row {
            GroupedContent {
                GroupedTextField(
                    label = stringResource(R.string.source_admin_capture_add_title),
                    value = input,
                    onChange = {
                        input = it
                        invalid = null
                    },
                    placeholder = "example.com",
                    problem = invalid?.let { stringResource(R.string.source_admin_capture_invalid_domain, it) },
                    showsLabel = false,
                    keyboardType = KeyboardType.Uri,
                )
            }
        }
        toggle(text(R.string.source_admin_capture_purge), purge) { purge = it }
        action(text(R.string.source_admin_capture_exclude), enabled = !busy && input.isNotBlank(), running = running) {
            val domain = captureDomain(input)
            when {
                domain == null -> invalid = input.trim()
                purge -> purging = domain
                else -> onExclude(domain, false)
            }
        }
    }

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
private fun ExcludedGroup(domains: List<String>, busy: Boolean, outcome: ActionOutcome?, onInclude: (String) -> Unit) = RowGroup(
    header = stringResource(R.string.source_admin_capture_excluded_title),
    outcome = outcome,
) {
    if (domains.isEmpty()) note(text(R.string.source_admin_capture_excluded_empty))
    domains.forEach { domain ->
        row {
            val c = OmTheme.colors
            Row(
                Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.xs).heightIn(min = 52.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(domain, Modifier.weight(1f).padding(vertical = OmSpacing.md), style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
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
