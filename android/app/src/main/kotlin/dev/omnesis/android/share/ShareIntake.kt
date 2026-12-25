// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import dev.omnesis.android.transport.dto.LinkDepth
import dev.omnesis.android.transport.dto.ShareItem
import java.io.File
import java.io.InputStream
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.currentCoroutineContext

internal const val MAX_ITEMS = 16
internal const val MAX_BYTES = 32L * 1024 * 1024
private const val MAX_QUOTE = 65536
private const val MAX_URL = 8192
private val link = Regex("""https?://[^\s<>"\u0000-\u001F]+""", RegexOption.IGNORE_CASE)
private val unsafeName = Regex("""[\\/\p{Cc}\p{Cf}]""")

/** A draft file has a random name unrelated to any user-controlled string. */
internal data class DraftItem(
    val payload: ShareItem,
    val file: File? = null,
    val size: Long = 0,
    val offset: String = "",
    val details: Boolean = false,
    val contacts: List<ContactField> = emptyList(),
    val quarterTurns: Int = 0,
)

internal fun offsetSeconds(value: String): Int? {
    val parts = value.split(':')
    if (parts.size != 2) return null
    val minutes = parts[0].toIntOrNull()?.takeIf { it in 0..10080 } ?: return null
    val seconds = parts[1].toIntOrNull()?.takeIf { it in 0..59 } ?: return null
    return (minutes * 60 + seconds).takeIf { it <= 604800 }
}

private val sensitive = Regex("""(?i)(?:password|token|secret|signature|access[_-]?key|api[_-]?key|auth|code)\s*[:=]|PRIVATE KEY|/reset[-/]""")
internal fun sensitiveContent(value: String): Boolean = sensitive.containsMatchIn(value)

internal data class Intake(val items: List<DraftItem>, val skipped: Int)

internal data class Incoming(
    val text: List<String>,
    val subject: String?,
    val streams: List<Uri>,
    val mime: String?,
    val skipped: Int,
)

/** Read only literal text and URI grants. ClipData.coerceToText may open URIs implicitly. */
internal fun incoming(intent: Intent): Incoming {
    require(intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE)
    val text = linkedSetOf<String>()
    val streams = linkedSetOf<Uri>()
    var skipped = 0
    fun addText(value: CharSequence?) {
        val literal = value?.toString()?.takeIf { it.isNotBlank() } ?: return
        if (literal.length > MAX_QUOTE || text.size >= MAX_ITEMS) skipped++ else text.add(literal)
    }
    fun addUri(uri: Uri) {
        when {
            uri.scheme == "content" && !uri.authority.isNullOrBlank() -> streams.add(uri)
            uri.scheme == "https" || uri.scheme == "http" -> addText(uri.toString())
            else -> skipped++
        }
    }
    addText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
    if (text.isEmpty()) {
        intent.getStringExtra(Intent.EXTRA_HTML_TEXT)?.takeIf { it.length <= MAX_QUOTE }?.let {
            addText(android.text.Html.fromHtml(it, android.text.Html.FROM_HTML_MODE_COMPACT).toString().trim())
        }
    }
    if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
        val uris = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        require((uris?.size ?: 0) <= 256)
        uris?.forEach(::addUri)
        intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.take(256)?.forEach(::addText)
    } else {
        IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(::addUri)
    }
    intent.clipData?.let { clip: ClipData ->
        require(clip.itemCount <= 256)
        repeat(clip.itemCount) { index ->
            val item = clip.getItemAt(index)
            addText(item.text)
            item.uri?.let(::addUri)
        }
    }
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()?.takeIf { it.isNotBlank() }
    return Incoming(text.toList(), subject, streams.toList(), intent.type, skipped)
}

internal fun ShareItem.Link.host(): String = Uri.parse(url).host.orEmpty().lowercase()

/** Keep surrounding text intact as evidence. Only explicit link items carry network permission. */
internal fun extractText(incoming: Incoming, depth: LinkDepth): Intake {
    val items = mutableListOf<DraftItem>()
    val urls = mutableSetOf<String>()
    var skipped = incoming.skipped
    fun append(item: ShareItem) {
        if (items.size < MAX_ITEMS) items.add(DraftItem(item)) else skipped++
    }
    val subject = incoming.subject
    val lines = incoming.text.ifEmpty { listOfNotNull(subject) }
    for (line in lines) {
        if (line.length > MAX_QUOTE) { skipped++; continue }
        val found = link.findAll(line).map { match ->
            var url = match.value.trimEnd('.', ',', ';', '!', ']', '}')
            if (url.endsWith(')') && '(' !in url) url = url.dropLast(1)
            url
        }.filter { it.length <= MAX_URL && !Uri.parse(it).host.isNullOrBlank() && Uri.parse(it).userInfo == null }
            .distinct().take(MAX_ITEMS + 1).toList()
        if (found.singleOrNull() != line.trim()) append(ShareItem.Quote(line))
        for (url in found) {
            if (urls.add(url)) append(ShareItem.Link(url, if (sensitiveContent(url)) LinkDepth.OFF else depth, subject?.takeIf { it != url && it.length <= 512 }))
        }
    }
    if (urls.isEmpty() && subject != null && subject !in lines) {
        if (subject.length <= MAX_QUOTE) append(ShareItem.Quote(subject)) else skipped++
    }
    return Intake(items, skipped)
}

internal fun safeName(value: String?, fallback: String): String =
    value?.replace(unsafeName, "")?.trim()?.takeIf { it.isNotEmpty() && it != "." && it != ".." }
        ?.take(255)?.trimEnd { it.isHighSurrogate() } ?: fallback

private val supported = setOf(
    "application/pdf", "text/plain", "text/csv", "text/markdown", "text/vcard", "text/calendar",
    "text/rtf", "text/html", "application/json", "message/rfc822", "application/msword",
    "application/rtf", "application/vnd.ms-excel", "application/x-msexcel", "application/vnd.ms-powerpoint",
    "application/vnd.apple.pkpass", "application/vnd.apple.pkpasses",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.oasis.opendocument.presentation",
)
internal fun supportedMime(raw: String?): String? {
    val type = raw?.substringBefore(';')?.trim()?.lowercase() ?: return null
    if (type == "text/x-vcard" || type == "application/vcard") return "text/vcard"
    return when (type) {
        "audio/x-flac" -> "audio/flac"
        "audio/x-wav", "audio/wave" -> "audio/wav"
        "audio/mp3" -> "audio/mpeg"
        "audio/m4a" -> "audio/mp4"
        "audio/x-aac" -> "audio/aac"
        "application/ogg" -> "audio/ogg"
        "application/x-pdf" -> "application/pdf"
        "application/ics" -> "text/calendar"
        "application/csv" -> "text/csv"
        "text/x-markdown" -> "text/markdown"
        "image/jpg" -> "image/jpeg"
        "application/javascript", "application/xml", "application/yaml", "application/x-sh",
        "text/css", "text/javascript", "text/xml", "text/yaml", "text/x-python", "text/x-java-source",
        "text/x-c", "text/x-c++src", "text/x-kotlin", "text/x-shellscript" -> "text/plain"
        else -> type.takeIf { it in supported || it in shareImages || it in shareAudio }
    }
}

internal suspend fun copyBounded(source: InputStream, destination: File, remaining: Long): Long {
    var bytes = 0L
    destination.outputStream().use { out ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            currentCoroutineContext().ensureActive()
            val read = source.read(buffer)
            if (read < 0) break
            require(read > 0 && bytes + read <= remaining)
            out.write(buffer, 0, read)
            bytes += read
        }
        require(bytes > 0)
        out.fd.sync()
    }
    return bytes
}

/** Require a specific read grant, even if the phone already has broad permission to the provider. */
internal suspend fun importShare(context: Context, intent: Intent, folder: File, depth: LinkDepth, budget: Long = MAX_BYTES): Intake {
    val incoming = incoming(intent)
    val extracted = extractText(incoming, depth)
    val items = extracted.items.toMutableList()
    var skipped = extracted.skipped
    var remaining = budget.coerceIn(0, MAX_BYTES)
    val resolver = context.contentResolver
    for ((index, uri) in incoming.streams.withIndex()) {
        if (items.size >= MAX_ITEMS || remaining == 0L || index >= MAX_ITEMS) { skipped++; continue }
        val target = File(folder, UUID.randomUUID().toString())
        try {
            require(context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
                PackageManager.PERMISSION_GRANTED)
            val authority = requireNotNull(uri.authority).substringAfterLast('@')
            require(context.packageManager.resolveContentProvider(authority, 0)?.applicationInfo?.uid != Process.myUid())
            val rawName = runCatching {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else null
                }
            }.getOrNull()
            val name = safeName(rawName, "item-${index + 1}")
            val mime = requireNotNull(sharedMime(resolver.getType(uri), name, incoming.mime))
            val item = ShareItem.Attachment(name, mime)
            val size = requireNotNull(resolver.openInputStream(uri)).use { copyBounded(it, target, remaining) }
            require(validShareFile(item, target, uploading = false))
            val contacts = if (mime == "text/vcard") {
                require(size <= 2 * 1024 * 1024)
                contactFields(target.readText()).also { require(it.isNotEmpty()) }
            } else emptyList()
            items.add(DraftItem(item, target, size, contacts = contacts))
            remaining -= size
        } catch (cancelled: CancellationException) {
            target.delete()
            throw cancelled
        } catch (_: Exception) {
            target.delete()
            skipped++
        }
    }
    return Intake(items, skipped)
}
