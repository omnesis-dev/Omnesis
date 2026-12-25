// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.AccessLevelSummary
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.privacy.AgentMark
import dev.omnesis.android.ui.privacy.AuditCaller
import java.io.File
import kotlinx.coroutines.delay

// The pieces the agent pages share, on top of the access screens' own kit.

/** An agent's logo, found by the name it signed in with. */
@Composable
internal fun AccessAgentLogo(name: String?, size: Dp) = AgentMark(AuditCaller(name.orEmpty(), null), size = size)

/** An access level to pick in a group of rows, with what it allows. */
@Composable
internal fun AccessLevelPickRow(level: AccessLevelSummary, selected: Boolean, enabled: Boolean = true, choose: () -> Unit) = PickRow(
    level.name, selected, enabled,
    extra = { AccessCapabilityPills(AccessCapabilityHoldings.of(level.rules), Modifier.padding(top = 4.dp)) },
    onPick = choose,
)

/** Text meant for another computer, as a row of a group: shown in full, with a way to copy it and one to send it there. */
@Composable
internal fun AgentCopyRow(value: String, title: String? = null) {
    val colors = OmTheme.colors
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    var copied by remember(value) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(2_000); copied = false } }
    Column(Modifier.fillMaxWidth().padding(horizontal = OmSpacing.lg).padding(top = OmSpacing.md), verticalArrangement = Arrangement.spacedBy(OmSpacing.xs)) {
        title?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary) }
        SelectionContainer {
            Text(value, style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace), color = colors.textPrimary)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.xl)) {
            CopyRowAction(stringResource(if (copied) R.string.access_copy_copied else R.string.access_copy_copy), if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy) {
                clipboard.setText(AnnotatedString(value))
                copied = true
            }
            CopyRowAction(stringResource(R.string.access_copy_share), Icons.Outlined.Share) { context.shareText(value) }
        }
    }
}

@Composable
private fun CopyRowAction(label: String, icon: ImageVector, onClick: () -> Unit) {
    val accent = OmTheme.colors.accent
    Row(
        Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
    ) {
        Icon(icon, contentDescription = null, tint = accent, modifier = Modifier.size(18.dp))
        Text(label, style = MaterialTheme.typography.labelLarge, color = accent)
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
