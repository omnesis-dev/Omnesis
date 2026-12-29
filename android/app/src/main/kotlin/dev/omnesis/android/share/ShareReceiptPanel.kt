// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Intent
import android.net.Uri
import android.text.format.Formatter
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.FileTypeIcon
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.dto.ShareResult
import dev.omnesis.android.ui.document.DocumentPictureThumbnail
import java.io.OutputStream
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@HiltViewModel
internal class ShareReceiptViewModel @Inject constructor(private val manager: SessionManager) : ViewModel() {
    private val source = manager.session
    private fun checkPairing(): SessionManager.GatewaySession {
        check(manager.session === source && manager.current() != null)
        return requireNotNull(source)
    }

    suspend fun load(id: String): ShareReceipt {
        return checkPairing().notes.shareReceipt(id, summary = true).also { checkPairing(); require(it.id == id) }
    }

    suspend fun enrich(id: String, request: EnrichShare) {
        require(checkPairing().notes.enrichShare(id, request).id == id)
        checkPairing()
    }

    suspend fun download(id: String, index: Int, destination: () -> OutputStream?) {
        val bytes = checkPairing().notes.shareOriginal(id, index)
        withContext(Dispatchers.IO) {
            checkPairing()
            requireNotNull(destination()).use { it.write(bytes) }
        }
    }
}

internal fun isShare(surface: String?) = surface == "ios-share" || surface == "android-share"

internal data class ReceiptUi(
    val receipt: ShareReceipt? = null,
    val error: Boolean = false,
    val working: Int? = null,
    val onRetry: () -> Unit = {},
    val onEnrich: (EnrichShare) -> Unit = {},
    val onDownload: (Int, Uri) -> Unit = { _, _ -> },
)

@Composable
internal fun rememberShareReceipt(id: String, vm: ShareReceiptViewModel = hiltViewModel()): ReceiptUi = key(id) {
    var receipt by remember { mutableStateOf<ShareReceipt?>(null) }
    var error by remember { mutableStateOf(false) }
    var working by remember { mutableStateOf<Int?>(null) }
    var revision by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(id, revision, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            try {
                error = false
                while (true) {
                    val latest = vm.load(id)
                    receipt = latest
                    if (latest.status != "pending") break
                    delay(5000)
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { error = true }
        }
    }
    val context = LocalContext.current
    ReceiptUi(receipt, error, working, onRetry = { revision++ }, onEnrich = { request ->
        if (working == null) {
            working = request.index
            scope.launch {
                try {
                    vm.enrich(id, request)
                    revision++
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { error = true }
                finally { working = null }
            }
        }
    }, onDownload = { index, uri ->
        if (working == null && uri.scheme == "content") {
            working = index
            scope.launch {
                val message = try {
                    vm.download(id, index) { context.contentResolver.openOutputStream(uri, "wt") }
                    R.string.share_downloaded
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { R.string.share_download_error }
                finally { working = null }
                Toast.makeText(context, message, Toast.LENGTH_LONG).show()
            }
        }
    })
}

internal fun ShareResult.heading(): String =
    title?.takeIf { it.isNotBlank() }
        ?: if (kind == "text") text?.lineSequence()?.firstOrNull { it.isNotBlank() }?.take(180) ?: name
        else name.ifBlank { url.orEmpty() }

internal fun ShareResult.linkAction(): Int? = when {
    url == null || status == "pending" -> null
    refreshState == "failed" || status in setOf("unavailable", "failed", "blocked") -> R.string.share_retry
    enrich == LinkDepth.FULL || enrich == null && fetchedAt != null -> R.string.share_refresh
    enrich == LinkDepth.METADATA -> R.string.share_fetch_full
    else -> R.string.share_enrich
}

@Composable
internal fun ShareReceiptContent(ui: ReceiptUi, onOpenDocument: (String) -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (ui.error) {
            Text(stringResource(R.string.share_receipt_error), color = OmTheme.colors.warning)
            TextButton(onClick = ui.onRetry) { Text(stringResource(R.string.share_retry)) }
        } else if (ui.receipt == null) {
            Text(stringResource(R.string.share_loading), style = MaterialTheme.typography.bodySmall,
                color = OmTheme.colors.textSecondary)
        }
        ui.receipt?.items?.forEachIndexed { index, item ->
            key(index, item.name) { AttachmentRow(item, ui, index, onOpenDocument) }
        }
    }
}

@Composable
private fun attachmentMetadata(item: ShareResult, working: Boolean): String {
    val state = when {
        item.status == "pending" || working -> when {
            item.url == null -> R.string.share_processing
            item.fetchedAt != null || working -> R.string.share_refreshing
            else -> R.string.share_fetching
        }
        item.refreshState == "failed" -> R.string.share_refresh_failed
        item.refreshState == "updated" -> R.string.share_updated
        item.refreshState == "unchanged" -> R.string.share_current
        item.status == "ready" -> null
        item.status == "partial" -> R.string.share_partial
        item.status == "no-text" -> R.string.share_notext
        item.status == "unavailable" -> R.string.share_unavailable
        item.status == "blocked" -> R.string.share_blocked
        else -> R.string.share_failed
    }
    val info = when (item.kind) {
        "url" -> item.url?.let { Uri.parse(it).host }
        "file" -> if (item.heading() != item.name) item.name else item.name.substringAfterLast('.', "").uppercase()
        else -> stringResource(R.string.share_excerpt)
    }
    return listOfNotNull(
        state?.let { stringResource(it) }, info?.takeIf { it.isNotBlank() },
        item.pages?.takeIf { it > 0 }?.let { if (it == 1) stringResource(R.string.share_page) else stringResource(R.string.share_pages, it) },
        item.size?.takeIf { it > 0 }?.let { Formatter.formatShortFileSize(LocalContext.current, it) },
    ).joinToString(" · ")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AttachmentRow(item: ShareResult, ui: ReceiptUi, index: Int, onOpenDocument: (String) -> Unit) {
    val c = OmTheme.colors
    val context = LocalContext.current
    val shape = RoundedCornerShape(14.dp)
    val id = item.documentId?.takeIf { it.isNotBlank() }
    val action = item.linkAction()
    val original = item.hasOriginal && item.mimeType?.startsWith("image/") != true
    val pending = item.status == "pending" || ui.working == index
    val uri = item.url?.let { Uri.parse(it) }?.takeIf { it.scheme in setOf("https", "http") && !it.host.isNullOrBlank() }
    val clickable = if (id != null) Modifier.clickable { onOpenDocument(id) } else Modifier
    var menu by remember { mutableStateOf(false) }
    fun enrich() {
        val depth = if (action == R.string.share_retry && item.enrich == LinkDepth.METADATA) LinkDepth.METADATA else LinkDepth.FULL
        ui.onEnrich(EnrichShare(index, depth))
    }
    Column(Modifier.fillMaxWidth().clip(shape).background(c.bgPrimary).border(1.dp, c.borderLight, shape)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).testTag("share.item.$index").then(clickable).padding(start = 14.dp, end = 6.dp, top = 14.dp, bottom = 14.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                when (item.kind) {
                    "url" -> Icon(Icons.Outlined.Link, null, tint = c.accent)
                    "text" -> Icon(Icons.AutoMirrored.Outlined.Notes, null, tint = c.accent)
                    else -> DocumentPictureThumbnail(item.preview, width = 44.dp, height = 44.dp) {
                        FileTypeIcon(item.mimeType, item.name, size = 28.dp)
                    }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(item.heading(), style = MaterialTheme.typography.titleSmall, color = c.textPrimary,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                    val meta = attachmentMetadata(item, ui.working == index)
                    if (meta.isNotBlank()) Text(meta, style = MaterialTheme.typography.bodySmall,
                        color = if (item.refreshState == "failed") c.warning else c.textSecondary,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                if (id != null && uri == null && !original) Icon(Icons.Outlined.ChevronRight, null, tint = c.textSecondary)
            }
            if (uri != null || original || action == R.string.share_refresh) {
                val launcher = rememberLauncherForActivityResult(
                    ActivityResultContracts.CreateDocument(supportedMime(item.mimeType) ?: "application/octet-stream"),
                ) { destination -> destination?.let { ui.onDownload(index, it) } }
                val hint = stringResource(if (action == R.string.share_refresh) R.string.share_refresh_hint else R.string.share_options)
                Box(Modifier.size(48.dp)) {
                    TooltipBox(positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
                        tooltip = { PlainTooltip { Text(hint) } }, state = rememberTooltipState()) {
                        IconButton(onClick = { menu = true }, modifier = Modifier.testTag("share.options.$index")) {
                            Icon(Icons.Outlined.MoreVert, hint, tint = c.textSecondary)
                        }
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (uri != null) DropdownMenuItem(text = { Text(stringResource(R.string.share_open)) }, onClick = {
                            menu = false
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
                        })
                        if (action == R.string.share_refresh) DropdownMenuItem(
                            text = { Text(stringResource(action)) }, enabled = ui.working == null,
                            onClick = { menu = false; enrich() })
                        if (original) DropdownMenuItem(text = { Text(stringResource(R.string.share_original)) },
                            enabled = ui.working == null, onClick = {
                                menu = false
                                launcher.launch(safeName(item.name, "attachment"))
                            })
                    }
                }
            }
        }
        if (id == null && !pending && !item.text.isNullOrBlank()) {
            SelectionContainer {
                Text(item.text.orEmpty(), Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (action != null && action != R.string.share_refresh) {
            TextButton(onClick = ::enrich, enabled = ui.working == null, modifier = Modifier.padding(start = 40.dp)) {
                Text(stringResource(action))
            }
        }
        if (pending) {
            // Freeze one frame in previews so the indeterminate animation can settle.
            if (LocalInspectionMode.current) LinearProgressIndicator(progress = { 0.35f }, modifier = Modifier.fillMaxWidth())
            else LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    }
}
