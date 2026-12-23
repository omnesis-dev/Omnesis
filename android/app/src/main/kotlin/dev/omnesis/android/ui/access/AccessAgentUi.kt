// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.ui.privacy.AgentMark
import dev.omnesis.android.ui.privacy.AuditCaller
import kotlinx.coroutines.delay
import java.io.File

// The pieces the agent pages share, on top of the access screens' own kit.

/** A page with a bar and scrolling content, for the pages that only show things. [footer] is pinned under it. */
@Composable
internal fun AccessPage(
    title: String, leading: String, onLeading: () -> Unit, enabled: Boolean = true,
    footer: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit,
) {
    val colors = AccessUi.colors
    Column(Modifier.fillMaxSize().background(colors.background)) {
        AccessTopBar(title, leading, onLeading, enabled = enabled)
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .then(if (footer == null) Modifier.imePadding().navigationBarsPadding() else Modifier)
                .padding(horizontal = AccessUi.Inset).padding(top = 12.dp, bottom = 24.dp),
            content = content,
        )
        footer?.let {
            Box(Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(horizontal = AccessUi.Inset).padding(top = 12.dp, bottom = 16.dp)) { it() }
        }
    }
}

/** The outlined button of an action that ends something. */
@Composable
internal fun AccessDestructiveButton(label: String, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val colors = AccessUi.colors
    val shape = RoundedCornerShape(12.dp)
    Box(
        modifier.fillMaxWidth().heightIn(min = 44.dp).clip(shape).border(1.dp, colors.divider, shape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = AccessType.Button, color = if (enabled) colors.danger else colors.muted, textAlign = TextAlign.Center) }
}

/** What a change just did. */
@Composable
internal fun AccessDone(text: String) {
    Text(text, style = AccessType.RowSecondary, color = AccessUi.colors.success, modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite })
}

/** Why what is on the page cannot go ahead. */
@Composable
internal fun AccessProblem(text: String) {
    Text(text, style = AccessType.RowSecondary, color = AccessUi.colors.danger, modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Assertive })
}

@Composable
internal fun AccessChevron() {
    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = AccessUi.colors.muted, modifier = Modifier.size(22.dp))
}

/** An agent's logo, found by the name it signed in with. */
@Composable
internal fun AccessAgentLogo(name: String?, size: Dp) = AgentMark(AuditCaller(name.orEmpty(), null), size = size)

/** An access level to pick, with what it allows. */
@Composable
internal fun AccessLevelChoice(level: AccessLevelSummary, selected: Boolean, enabled: Boolean = true, choose: () -> Unit) {
    AccessChoice(level.name, null, selected, enabled, extra = { AccessCapabilityPills(AccessCapabilityHoldings.of(level.rules), Modifier.padding(top = 4.dp)) }, choose = choose)
}

/** Text meant for another computer: shown in full, with a way to copy it and one to send it there. */
@Composable
internal fun AccessCopyBox(value: String, title: String? = null) {
    val colors = AccessUi.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    var copied by remember(value) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(2_000); copied = false } }
    Column(
        Modifier.fillMaxWidth().background(colors.surface, RoundedCornerShape(14.dp)).padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        title?.let { Text(it, style = AccessType.RowSecondary, color = colors.secondary) }
        SelectionContainer { Text(value, fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp, color = colors.primary) }
        Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            AccessTextAction(stringResource(if (copied) R.string.access_copy_copied else R.string.access_copy_copy)) {
                clipboard.setText(AnnotatedString(value))
                copied = true
            }
            AccessTextAction(stringResource(R.string.access_copy_share)) { context.shareText(value) }
        }
    }
}

private fun Context.shareText(value: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, value)
    startActivity(Intent.createChooser(send, null))
}

/** Writes [bytes] where the app it is sent to may read them once, and opens the share sheet. */
internal fun Context.shareFile(name: String, bytes: ByteArray) {
    val file = File(File(cacheDir, "shared").apply { mkdirs() }, name).apply { writeBytes(bytes) }
    val uri = FileProvider.getUriForFile(this, "$packageName.shared", file)
    val send = Intent(Intent.ACTION_SEND).setType("application/x-pem-file").putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(name, uri)
    startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
}

/** What an agent may read: nothing chosen yet, nothing at all, or what a level allows. */
internal sealed interface AccessLevelPick {
    data object Unchosen : AccessLevelPick
    data object Denied : AccessLevelPick
    data class Level(val id: String) : AccessLevelPick

    val levelId: String? get() = (this as? Level)?.id

    companion object {
        fun of(levelId: String?): AccessLevelPick = levelId?.let(::Level) ?: Denied
    }
}

/**
 * The level given to an agent, as a menu of the levels it can get. A person's default already means no access
 * until a level is chosen, so its form sets [offersDenied] to false.
 */
@Composable
internal fun AccessLevelMenu(
    description: String, levels: List<AccessLevelSummary>, selection: AccessLevelPick, enabled: Boolean = true,
    offersDenied: Boolean = true, choose: (AccessLevelPick) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val title = when (selection) {
        AccessLevelPick.Unchosen -> stringResource(R.string.access_host_choose_level)
        AccessLevelPick.Denied -> stringResource(R.string.access_host_no_access)
        is AccessLevelPick.Level -> levels.firstOrNull { it.id == selection.id }?.name ?: "–"
    }
    Box {
        AccessTextAction("$title  ▾", enabled = enabled, description = "$description, $title") { open = true }
        androidx.compose.material3.DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            @Composable fun item(label: String, pick: AccessLevelPick) = androidx.compose.material3.DropdownMenuItem(
                text = { Text(label, style = AccessType.RowAction) },
                onClick = { open = false; if (pick != selection) choose(pick) },
            )
            if (offersDenied) item(stringResource(R.string.access_host_no_access), AccessLevelPick.Denied)
            levels.forEach { item(it.name, AccessLevelPick.Level(it.id)) }
        }
    }
}

/** Makes a whole row the control of the tick box in it. */
internal fun Modifier.toggleRow(checked: Boolean, change: (Boolean) -> Unit): Modifier =
    toggleable(value = checked, role = Role.Checkbox, onValueChange = change)
