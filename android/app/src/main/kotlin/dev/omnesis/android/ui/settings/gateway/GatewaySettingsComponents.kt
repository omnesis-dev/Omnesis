// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings.gateway

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.icu.util.ULocale
import android.os.PersistableBundle
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.transport.settings.GatewaySettingsResource
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.gatewayErrorKind
import dev.omnesis.android.ui.common.joinedAbove
import dev.omnesis.android.ui.settings.openInCustomTab
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.delay

/** The frame of every gateway settings screen. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GatewaySettingsPage(
    title: String,
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    GatewaySettingsScaffold(title, onBack, actions, bottomBar) { modifier -> GroupedColumn(modifier, content) }
}

/** The groups of a page, one under the other. */
@Composable
internal fun GroupedColumn(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
    verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    content = content,
)

/** The bar and background of a page whose content scrolls in its own way. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GatewaySettingsScaffold(
    title: String,
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (Modifier) -> Unit,
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        modifier = Modifier.imePadding(),
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.gateway_settings_back)) }
                },
                actions = actions,
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
        bottomBar = bottomBar,
    ) { padding -> content(Modifier.fillMaxSize().padding(padding)) }
}

/**
 * A screen over one value the gateway serves: what was read, a notice while it cannot be read
 * again, and the change that failed.
 */
@Composable
internal fun <T : Any> GatewaySettingsPage(
    title: String,
    /** Completes "trying to …" in a full-screen error. */
    context: String,
    state: GatewaySettingsResource.State<T>,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit,
    missing: String = stringResource(R.string.gateway_settings_this_gateway_doesnt_have_this_setting),
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable ColumnScope.(T) -> Unit,
) {
    val value = state.value
    if (value != null) {
        GatewaySettingsPage(title, onBack, actions) {
            state.loadError?.let { StaleNotice(it, onRetry) }
            state.failure?.let { FailureNotice(it) }
            content(value)
        }
    } else {
        GatewaySettingsUnread(title, context, state.loadError, onBack, onRetry, onOpenSettings, missing)
    }
}

/** A screen with nothing read yet: loading, an error, or a gateway without the setting. */
@Composable
internal fun GatewaySettingsUnread(
    title: String,
    context: String,
    error: Throwable?,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit,
    missing: String = stringResource(R.string.gateway_settings_this_gateway_doesnt_have_this_setting),
) {
    val c = OmTheme.colors
    GatewaySettingsScaffold(title, onBack) { modifier ->
        when (error) {
            null -> LoadingView(modifier, style = LoadingStyle.Cards, label = stringResource(R.string.gateway_settings_loading))
            is GatewayException.NotFound -> Column(
                modifier.padding(OmSpacing.xl),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.sm, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = c.textPrimary)
                Text(missing, style = MaterialTheme.typography.bodyMedium, color = c.textSecondary, textAlign = TextAlign.Center)
            }
            else -> GatewayErrorView(context, error, onRetry, onOpenSettings, modifier)
        }
    }
}

/** What is on screen was read earlier; the gateway cannot be reached now. */
@Composable
internal fun StaleNotice(error: Throwable, onRetry: () -> Unit) {
    OmnesisCard(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Note(gatewayErrorKind(error).title(), Tone.WARNING) }
            TextButton(onClick = onRetry) { Text(stringResource(R.string.gateway_settings_retry), color = OmTheme.colors.accent) }
        }
    }
}

/** Why the last change was not made. A passkey page the owner closed needs no explanation. */
@Composable
internal fun FailureNotice(error: Throwable) {
    if ((error as? GatewayStepUpException)?.reason == GatewayStepUpException.Reason.CANCELLED) return
    val c = OmTheme.colors
    OmnesisCard(Modifier.fillMaxWidth(), padding = OmSpacing.lg) {
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            Icon(Icons.Outlined.ErrorOutline, null, tint = c.danger, modifier = Modifier.size(20.dp))
            Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
                Text(stringResource(R.string.gateway_settings_that_change_was_not_made), style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
                Text(gatewayErrorKind(error).detail("make that change"), style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
            }
        }
    }
}

/** Runs [load] at once and again after each [pause], while the screen is in front. A null pause ends it. */
@Composable
internal fun ReadWhileShown(key: Any? = Unit, pause: () -> Long? = { null }, load: suspend () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, key) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            load()
            while (true) {
                delay(pause() ?: break)
                load()
            }
        }
    }
}

/** Saves what the page edits, from its bar. */
@Composable
internal fun SaveAction(enabled: Boolean, saving: Boolean, onSave: () -> Unit) =
    BarAction(stringResource(if (saving) R.string.gateway_settings_saving else R.string.settings_save), enabled && !saving, onSave)

/** The one thing a page is for, in its bar. */
@Composable
internal fun BarAction(label: String, enabled: Boolean, onClick: () -> Unit) = TextButton(onClick = onClick, enabled = enabled) {
    Text(label, color = if (enabled) OmTheme.colors.accent else OmTheme.colors.textMuted)
}

enum class Tone { PLAIN, SUCCESS, WARNING, DANGER }

@Composable
internal fun Tone.color(): Color = when (this) {
    Tone.PLAIN -> OmTheme.colors.textSecondary
    Tone.SUCCESS -> OmTheme.colors.success
    Tone.WARNING -> OmTheme.colors.warning
    Tone.DANGER -> OmTheme.colors.danger
}

/** An explanation inside a section, with a symbol when it says how something is going. */
@Composable
internal fun Note(text: String, tone: Tone = Tone.PLAIN) {
    val c = OmTheme.colors
    if (tone == Tone.PLAIN) return Text(text, style = MaterialTheme.typography.bodySmall, color = c.textSecondary)
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        val symbol = when (tone) {
            Tone.SUCCESS -> Icons.Outlined.CheckCircle
            Tone.WARNING -> Icons.Outlined.WarningAmber
            else -> Icons.Outlined.ErrorOutline
        }
        Icon(symbol, null, tint = tone.color(), modifier = Modifier.size(18.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = c.textPrimary)
    }
}

/** A [Note] as a row of a group. [joined] to the row over it, it says what is wrong with that one, or how it went. */
@Composable
internal fun NoteRow(text: String, tone: Tone = Tone.PLAIN, joined: Boolean = false) =
    GroupedContent(if (joined) Modifier.joinedAbove() else Modifier) { Note(text, tone) }

/** Something the gateway is doing now. */
@Composable
internal fun WaitingRow(text: String, detail: String? = null) =
    GroupedRow(text, detail, trailing = { OmSpinner(Modifier.size(18.dp), color = OmTheme.colors.accent, strokeWidth = 2.dp) })

/** A choice shown as its current answer, with the others in a menu. */
@Composable
internal fun <T> ChoiceRow(
    label: String,
    options: List<T>,
    selected: T,
    enabled: Boolean = true,
    name: @Composable (T) -> String,
    onSelect: (T) -> Unit,
) {
    val c = OmTheme.colors
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.DropdownList) { open = true }
            .heightIn(min = 52.dp).padding(horizontal = OmSpacing.lg, vertical = OmSpacing.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        Text(label, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary, modifier = Modifier.weight(1f))
        Box(Modifier.weight(1.4f), contentAlignment = Alignment.CenterEnd) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    name(selected),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (enabled) c.accent else c.textMuted,
                    textAlign = TextAlign.End,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Icon(Icons.Outlined.UnfoldMore, null, tint = if (enabled) c.accent else c.textMuted, modifier = Modifier.size(16.dp))
            }
            DropdownMenu(open, onDismissRequest = { open = false }, containerColor = c.bgSecondary) {
                options.forEach { option ->
                    DropdownMenuItem(
                        text = { Text(name(option), color = c.textPrimary) },
                        trailingIcon = if (option == selected) ({ Icon(Icons.Outlined.Check, null, tint = c.accent) }) else null,
                        onClick = {
                            open = false
                            if (option != selected) onSelect(option)
                        },
                    )
                }
            }
        }
    }
}

@Composable
internal fun Field(
    value: String,
    onChange: (String) -> Unit,
    label: String? = null,
    placeholder: String? = null,
    modifier: Modifier = Modifier,
    keyboard: KeyboardType = KeyboardType.Text,
    monospace: Boolean = false,
    singleLine: Boolean = true,
    minLines: Int = 1,
    enabled: Boolean = true,
    error: Boolean = false,
) {
    val c = OmTheme.colors
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        modifier = modifier.fillMaxWidth(),
        label = label?.let { { Text(it) } },
        placeholder = placeholder?.let { { Text(it, color = c.textMuted) } },
        singleLine = singleLine,
        minLines = minLines,
        enabled = enabled,
        isError = error,
        textStyle = MaterialTheme.typography.bodyMedium.let { if (monospace) it.copy(fontFamily = FontFamily.Monospace) else it },
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = !monospace && keyboard == KeyboardType.Text, keyboardType = keyboard),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = c.accent, unfocusedBorderColor = c.border, errorBorderColor = c.danger,
            focusedTextColor = c.textPrimary, unfocusedTextColor = c.textPrimary, errorTextColor = c.textPrimary,
            focusedLabelColor = c.accent, unfocusedLabelColor = c.textSecondary, errorLabelColor = c.danger, cursorColor = c.accent,
        ),
    )
}

/** A value to copy: an address, or a command for the gateway's computer. Android hides a [secret] in its clipboard preview. */
@Composable
internal fun CopyRow(text: String, label: String? = null, secret: Boolean = false) {
    val c = OmTheme.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2_000)
            copied = false
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = OmSpacing.lg, end = OmSpacing.xs, top = OmSpacing.xs, bottom = OmSpacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(vertical = OmSpacing.xs), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            label?.let { Text(it, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary) }
            SelectionContainer {
                Text(text, style = MaterialTheme.typography.bodySmall.monospaced(), color = if (label == null) c.textPrimary else c.textSecondary)
            }
        }
        IconButton(onClick = {
            if (secret) context.copySecret(text) else clipboard.setText(AnnotatedString(text))
            copied = true
        }) {
            Icon(
                if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy,
                if (copied) stringResource(R.string.gateway_settings_copied) else stringResource(R.string.gateway_settings_copy),
                tint = c.accent,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

private fun Context.copySecret(secret: String) {
    val clip = ClipData.newPlainText("", secret)
    clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
}

private fun TextStyle.monospaced() = copy(fontFamily = FontFamily.Monospace)

/** Opens a page outside the app. Anything but https is not offered. */
@Composable
internal fun WebLink(label: String, url: String) {
    val context = LocalContext.current
    if (url.startsWith("https://")) ActionRow(label) { openInCustomTab(context, url) }
}

@Composable
internal fun ShareBar(share: Float, color: Color = OmTheme.colors.accent) {
    LinearProgressIndicator(
        progress = { share.coerceIn(0f, 1f) },
        color = color,
        trackColor = OmTheme.colors.borderLight,
        drawStopIndicator = {},
        modifier = Modifier.fillMaxWidth(),
    )
}

/** Asks before something is lost. */
@Composable
internal fun Confirm(
    title: String,
    text: String,
    action: String,
    danger: Boolean = true,
    dismiss: String = stringResource(R.string.settings_cancel),
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(title, color = c.textPrimary) },
        text = if (text.isEmpty()) null else ({ Text(text, color = c.textSecondary) }),
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onConfirm()
            }) { Text(action, color = if (danger) c.danger else c.accent) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(dismiss, color = c.textSecondary) } },
    )
}

/** What to run on the gateway's computer when Omnesis may not run it itself. */
@Composable
internal fun HostCommand(reason: String?, command: String?) {
    reason?.let { NoteRow(it, Tone.WARNING) }
    command?.let {
        NoteRow(stringResource(R.string.gateway_settings_run_this_on_the_gateways_computer_this))
        CopyRow(it)
    }
}

/** A size as every page writes it: "48 GB", "4.2 GB", "310 MB". */
@Composable
internal fun bytes(count: Long?): String = count?.let { sizeText(it, LocalConfiguration.current.locales[0]) } ?: "–"

/** Whole units once a size has three digits, and one decimal below that, in the reader's own language. */
internal fun sizeText(count: Long, locale: Locale): String {
    val (size, unit) = when {
        count >= 1e12 -> count / 1e12 to MeasureUnit.TERABYTE
        count >= 1e9 -> count / 1e9 to MeasureUnit.GIGABYTE
        count >= 1e6 -> count / 1e6 to MeasureUnit.MEGABYTE
        else -> count / 1e3 to MeasureUnit.KILOBYTE
    }
    val whole = size >= 100 || (count < 1e9 && size >= 10)
    val numbers = android.icu.text.NumberFormat.getInstance(locale).apply { maximumFractionDigits = if (whole) 0 else 1 }
    return MeasureFormat.getInstance(ULocale.forLocale(locale), MeasureFormat.FormatWidth.SHORT, numbers).format(Measure(size, unit))
}

internal fun number(value: Number): String = NumberFormat.getNumberInstance().format(value)

/** A gateway time, in the reader's own format. */
internal fun gatewayTime(iso: String?): String? = runCatching { Instant.parse(iso) }.getOrNull()?.let {
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(it)
}
