// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.ArrowUpward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.OmnesisCard
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem

@Composable
internal fun ShareComposer(
    draft: ShareDraft,
    onCancel: () -> Unit,
    onEdit: (ShareDraft) -> Unit,
    onSave: (Boolean) -> Unit,
    onAttach: () -> Unit = {},
) {
    val c = OmTheme.colors
    var confirm by remember { mutableStateOf(false) }
    Scaffold(containerColor = c.bgPrimary) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).imePadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 8.dp, bottom = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onCancel, enabled = !draft.saving) {
                    Icon(Icons.Outlined.Close, stringResource(R.string.share_cancel))
                }
                Text(stringResource(R.string.share_title), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                Button(onClick = { if (draft.needsConfirmation) confirm = true else onSave(true) },
                    enabled = draft.valid, shape = RoundedCornerShape(12.dp)) {
                    if (draft.saving) OmSpinner() else Text(stringResource(R.string.settings_save))
                }
            }
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (draft.loading) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OmSpinner()
                        Text(stringResource(R.string.share_loading))
                    }
                }
                if (draft.gateway.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.Storage, null, Modifier.size(17.dp), tint = c.textSecondary)
                    Text(stringResource(R.string.share_destination, draft.gateway), color = c.textSecondary,
                        style = MaterialTheme.typography.bodyMedium)
                }
                draft.error?.let { Text(stringResource(it), color = c.danger) }
                if (draft.items.sumOf { it.size } > MAX_BYTES) Text(stringResource(R.string.share_large), color = c.danger)
                if (draft.skipped > 0) Text(stringResource(R.string.share_skipped, draft.skipped), color = c.warning)
                if (draft.items.isNotEmpty()) {
                    OutlinedTextField(
                        value = draft.note, onValueChange = { onEdit(draft.copy(note = it)) },
                        modifier = Modifier.fillMaxWidth(), enabled = !draft.saving, minLines = 3, maxLines = 6,
                        shape = RoundedCornerShape(12.dp), isError = draft.note.length > 8192,
                        label = { Text(stringResource(R.string.share_note)) },
                        placeholder = { Text(stringResource(R.string.share_hint)) },
                        supportingText = if (draft.note.length > 8000) { { Text(stringResource(R.string.share_length, draft.note.length)) } } else null,
                    )
                    draft.recent?.let { recent ->
                        ShareCheck(stringResource(R.string.share_append, dev.omnesis.android.ui.notes.noteTime(recent.timestamp)),
                            draft.append, !draft.saving) { onEdit(draft.copy(append = it)) }
                    }
                    if (sensitiveContent(draft.note)) Text(stringResource(R.string.share_secret), color = c.warning)
                    Text(stringResource(R.string.share_shared), style = MaterialTheme.typography.titleMedium)
                    draft.items.forEachIndexed { index, draftItem ->
                        key(draftItem.file, index) { SharedItemCard(draft, index, onEdit, onAttach) }
                    }
                    if (draft.items.any { it.payload is ShareItem.Link }) {
                        Caption(stringResource(R.string.share_disclosure))
                    }
                } else if (!draft.loading && draft.error == null) Text(stringResource(R.string.share_empty))
                Spacer(Modifier.height(12.dp))
            }
        }
    }
    if (confirm) {
        AlertDialog(onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.share_consent_title)) },
            text = { Text(stringResource(R.string.share_disclosure)) },
            confirmButton = { TextButton(onClick = { confirm = false; onSave(true) }) { Text(stringResource(R.string.share_confirm)) } },
            dismissButton = { TextButton(onClick = { confirm = false; onSave(false) }) { Text(stringResource(R.string.share_decline)) } })
    }
}

@Composable
private fun SharedItemCard(draft: ShareDraft, index: Int, onEdit: (ShareDraft) -> Unit, onAttach: () -> Unit) {
    val data = draft.items[index]
    val item = data.payload
    val c = OmTheme.colors
    val title = when (item) {
        is ShareItem.Link -> item.title ?: item.url
        is ShareItem.Quote -> item.text
        is ShareItem.Attachment -> item.name
    }
    val symbol = when (item) {
        is ShareItem.Link -> Icons.Outlined.Link
        is ShareItem.Quote -> Icons.AutoMirrored.Outlined.Notes
        is ShareItem.Attachment -> if (item.mimeType.startsWith("image/")) Icons.Outlined.Image else Icons.Outlined.Description
    }
    fun change(payload: ShareItem) = onEdit(draft.replace(index, data.copy(payload = payload)))
    OmnesisCard(Modifier.fillMaxWidth(), padding = 16.dp) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).background(c.accent.copy(alpha = 0.1f), RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center) {
                Icon(symbol, null, Modifier.size(20.dp), tint = c.accent)
            }
            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                Text(title, maxLines = if (item is ShareItem.Quote) 5 else 2,
                    overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.bodyMedium)
                if (item is ShareItem.Link && item.title != null) Caption(item.url)
                if (item is ShareItem.Attachment) Caption(stringResource(R.string.share_file_bytes,
                    item.mimeType, Formatter.formatShortFileSize(LocalContext.current, data.size)))
            }
            if (index > 0) IconButton(onClick = { onEdit(draft.moveUp(index)) }, enabled = !draft.saving) {
                Icon(Icons.Outlined.ArrowUpward, stringResource(R.string.share_move_up), Modifier.size(18.dp))
            }
            IconButton(onClick = { onEdit(draft.remove(index)) }, enabled = !draft.saving) {
                Icon(Icons.Outlined.Close, stringResource(R.string.share_remove, title.take(80)),
                    Modifier.size(18.dp), tint = c.textSecondary)
            }
        }
        if (sensitiveContent((item as? ShareItem.Link)?.url ?: title)) {
            Text(stringResource(R.string.share_secret), style = MaterialTheme.typography.bodySmall, color = c.warning)
        }
        when (item) {
            is ShareItem.Link -> {
                ShareCheck(stringResource(R.string.share_enrich), item.enrich != LinkDepth.OFF, !draft.saving) {
                    change(item.copy(enrich = if (it) draft.options.depth else LinkDepth.OFF))
                }
                if (item.enrich != LinkDepth.OFF) {
                    ShareCheck(stringResource(R.string.share_full), item.enrich == LinkDepth.FULL, !draft.saving) {
                        change(item.copy(enrich = if (it) LinkDepth.FULL else LinkDepth.METADATA))
                    }
                }
                TextButton(onClick = { onEdit(draft.replace(index, data.copy(details = !data.details))) },
                    enabled = !draft.saving) {
                    Text(stringResource(if (data.details) R.string.share_less else R.string.share_add_details))
                }
                if (data.details) {
                    OutlinedTextField(value = item.title.orEmpty(), onValueChange = {
                        if (it.length <= 512) change(item.copy(title = it.ifBlank { null }))
                    }, modifier = Modifier.fillMaxWidth(), label = { Text(stringResource(R.string.share_url_title)) })
                    val invalid = data.offset.isNotBlank() && offsetSeconds(data.offset) == null
                    OutlinedTextField(value = data.offset, onValueChange = {
                        onEdit(draft.replace(index, data.copy(offset = it, payload = item.copy(offsetSeconds = offsetSeconds(it)))))
                    }, modifier = Modifier.fillMaxWidth(), isError = invalid, singleLine = true,
                        label = { Text(stringResource(R.string.share_offset)) })
                    if (invalid) Caption(stringResource(R.string.share_offset_error))
                    if (draft.items.size < MAX_ITEMS) {
                        TextButton(onClick = {
                            val quote = DraftItem(ShareItem.Quote(""), details = true)
                            onEdit(draft.copy(items = draft.items.toMutableList().apply { add(index + 1, quote) }))
                        }, enabled = !draft.saving) { Text(stringResource(R.string.share_add_quote)) }
                        TextButton(onClick = onAttach, enabled = !draft.saving) { Text(stringResource(R.string.share_add_screenshot)) }
                    }
                    val host = item.host()
                    if (host !in draft.options.excluded) {
                        TextButton(onClick = {
                            onEdit(draft.copy(options = draft.options.copy(excluded = draft.options.excluded + host),
                                items = draft.items.map { entry ->
                                    val url = entry.payload as? ShareItem.Link
                                    if (url != null && url.host() == host) entry.copy(payload = url.copy(enrich = LinkDepth.OFF))
                                    else entry
                                }))
                        }) { Text(stringResource(R.string.share_exclude, host)) }
                    }
                }
            }
            is ShareItem.Quote -> {
                TextButton(onClick = { onEdit(draft.replace(index, data.copy(details = !data.details))) },
                    enabled = !draft.saving) {
                    Text(stringResource(if (data.details) R.string.share_less else R.string.share_more))
                }
                if (data.details) OutlinedTextField(value = item.text, onValueChange = {
                    if (it.length <= 65536) change(item.copy(text = it))
                }, enabled = !draft.saving, modifier = Modifier.fillMaxWidth(), maxLines = 10,
                    label = { Text(stringResource(R.string.share_excerpt)) })
            }
            is ShareItem.Attachment -> {
                if (item.mimeType.startsWith("image/") && data.file != null) {
                    ImageReview(data, enabled = !draft.saving, canAdd = draft.items.size < MAX_ITEMS,
                        replace = { onEdit(draft.replace(index, it)) },
                        addQuote = { onEdit(draft.copy(items = draft.items + DraftItem(ShareItem.Quote(it)))) })
                }
                if (data.contacts.isNotEmpty()) {
                    Caption(stringResource(R.string.share_contact_hint))
                    data.contacts.forEachIndexed { i, contact ->
                        ShareCheck(stringResource(R.string.share_file_bytes, contact.key, contact.value), contact.selected, !draft.saving) {
                            val updated = data.contacts.toMutableList()
                            updated[i] = contact.copy(selected = it)
                            onEdit(draft.replace(index, data.copy(contacts = updated)))
                        }
                    }
                }
                if (item.mimeType.startsWith("image/")) {
                    Caption(stringResource(R.string.share_image_only))
                } else {
                    ShareCheck(stringResource(if (data.contacts.isEmpty()) R.string.share_keep else R.string.share_keep_contact),
                        item.keepOriginal, !draft.saving) {
                        change(item.copy(keepOriginal = it))
                    }
                    if (item.isAudio()) {
                        ShareCheck(stringResource(R.string.share_transcribe), item.transcribe, !draft.saving) {
                            change(item.copy(transcribe = it))
                        }
                        Caption(stringResource(R.string.share_audio_hint))
                    } else if (!item.keepOriginal) Caption(stringResource(R.string.share_text_only))
                }
            }
        }
    }
}

@Composable
private fun Caption(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textSecondary)
}
