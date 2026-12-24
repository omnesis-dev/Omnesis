// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.hilt.navigation.compose.hiltViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.dto.EnrichShare
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareReceipt
import dev.omnesis.android.transport.dto.ShareResult
import dev.omnesis.android.ui.notes.noteTime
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
        return checkPairing().notes.shareReceipt(id).also { checkPairing(); require(it.id == id) }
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

@Composable
internal fun ShareReceiptPanel(id: String, vm: ShareReceiptViewModel = hiltViewModel()) = key(id) {
    var receipt by remember { mutableStateOf<ShareReceipt?>(null) }
    var error by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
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
    ShareReceiptContent(receipt, error, busy, onRetry = { revision++ }, onEnrich = { request ->
        if (!busy) {
            busy = true
            scope.launch {
                try {
                    vm.enrich(id, request)
                    revision++
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { error = true }
                finally { busy = false }
            }
        }
    }, onDownload = { index, uri ->
        if (!busy && uri.scheme == "content") {
            busy = true
            scope.launch {
                val message = try {
                    vm.download(id, index) { context.contentResolver.openOutputStream(uri, "wt") }
                    R.string.share_downloaded
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) { R.string.share_download_error }
                finally { busy = false }
                Toast.makeText(context, message, Toast.LENGTH_LONG).show()
            }
        }
    })
}

@Composable
internal fun ShareReceiptContent(
    receipt: ShareReceipt?,
    error: Boolean,
    busy: Boolean,
    onRetry: () -> Unit,
    onEnrich: (EnrichShare) -> Unit,
    onDownload: (Int, Uri) -> Unit,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.share_shared), style = MaterialTheme.typography.titleMedium)
        if (error) {
            Text(stringResource(R.string.share_receipt_error), color = OmTheme.colors.warning)
            TextButton(onClick = onRetry) { Text(stringResource(R.string.share_retry)) }
        } else if (receipt == null || busy) OmSpinner()
        receipt?.items?.forEachIndexed { index, item ->
            ShareResultCard(item, busy, { onEnrich(EnrichShare(index, it)) }, { onDownload(index, it) })
        }
    }
}

@Composable
private fun ShareResultCard(item: ShareResult, busy: Boolean, onEnrich: (LinkDepth) -> Unit, save: (Uri) -> Unit) {
    val context = LocalContext.current
    var expanded by remember { mutableStateOf(false) }
    var prompt by remember { mutableStateOf(false) }
    val status = when (item.status) {
        "ready" -> R.string.share_ready
        "partial" -> R.string.share_partial
        "no-text" -> R.string.share_notext
        "unavailable" -> R.string.share_unavailable
        "blocked" -> R.string.share_blocked
        "pending" -> R.string.share_processing
        else -> R.string.share_failed
    }
    OmnesisCard(Modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(item.name, style = MaterialTheme.typography.titleSmall)
            val marker = item.offsetSeconds?.let { "${it / 60}:${(it % 60).toString().padStart(2, '0')}" }
            val details = listOfNotNull(stringResource(status), marker, item.fetchedAt?.let(::noteTime))
            Text(details.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
            item.text?.takeIf { it.isNotBlank() }?.let { body ->
                SelectionContainer {
                    Text(if (expanded || body.length <= 400) body else body.take(400) + "…",
                        style = MaterialTheme.typography.bodyMedium)
                }
                if (body.length > 400) TextButton(onClick = { expanded = !expanded }) {
                    Text(stringResource(if (expanded) R.string.share_less else R.string.share_more))
                }
            }
            item.url?.let { raw ->
                val uri = Uri.parse(raw)
                SelectionContainer { Text(raw, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary) }
                Row {
                    if (uri.scheme in setOf("https", "http") && !uri.host.isNullOrBlank()) {
                        TextButton(onClick = {
                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
                        }) { Text(stringResource(R.string.share_open)) }
                    }
                    TextButton(onClick = { prompt = true }, enabled = !busy && item.status != "pending") {
                        Text(stringResource(R.string.share_enrich))
                    }
                }
            }
            if (item.hasOriginal && item.mimeType?.startsWith("image/") != true) {
                val launcher = rememberLauncherForActivityResult(
                    ActivityResultContracts.CreateDocument(supportedMime(item.mimeType) ?: "application/octet-stream"),
                ) { uri -> uri?.let(save) }
                TextButton(enabled = !busy, onClick = { launcher.launch(safeName(item.name, "attachment")) }) {
                    Text(stringResource(R.string.share_original))
                }
            }
        }
    }
    if (prompt) {
        var full by remember { mutableStateOf(true) }
        AlertDialog(onDismissRequest = { prompt = false }, title = { Text(stringResource(R.string.share_consent_title)) },
            text = { Column {
                Text(stringResource(R.string.share_disclosure))
                ShareCheck(stringResource(R.string.share_full), full) { full = it }
            } },
            confirmButton = { TextButton(onClick = { prompt = false; onEnrich(if (full) LinkDepth.FULL else LinkDepth.METADATA) }) {
                Text(stringResource(R.string.share_enrich))
            } },
            dismissButton = { TextButton(onClick = { prompt = false }) { Text(stringResource(R.string.share_cancel)) } })
    }
}
