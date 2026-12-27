// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.BitmapFactory
import android.media.MediaExtractor
import android.media.MediaFormat
import android.webkit.MimeTypeMap
import dev.omnesis.android.transport.dto.ShareItem
import java.io.File
import java.util.zip.ZipFile

// Only formats that Android can decode to fresh pixels. No wildcard image or audio fallbacks.
internal val shareImages = setOf("image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp",
    "image/avif", "image/heif", "image/heic")
internal val shareAudio = setOf("audio/ogg", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/amr",
    "audio/x-caf", "audio/wav", "audio/aac", "audio/opus", "audio/flac")
private val prohibited = ("dng raw crw cr2 cr3 nef nrw arw srf sr2 raf orf rw2 rwl pef ptx x3f 3fr fff iiq " +
    "erf mef mos mrw kdc dcr k25 bay cap eip gpr r3d srw tiff tif ori mdc rwz dcs drf " +
    "mp4 mkv mov avi 3gp 3g2 m4v webm mpg mpeg mts m2ts mxf flv wmv ogv vob asf qt 3gpp divx hevc h264 h265 " +
    "zip tar gz bz2 xz 7z rar apk exe bin iso dmg jar").split(' ').toSet()
private val packagedDocuments = mapOf(
    "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "odt" to "application/vnd.oasis.opendocument.text",
    "ods" to "application/vnd.oasis.opendocument.spreadsheet",
    "odp" to "application/vnd.oasis.opendocument.presentation",
    "pkpass" to "application/vnd.apple.pkpass",
    "pkpasses" to "application/vnd.apple.pkpasses",
)
private val codeExtensions = "txt log py java kt c h cc cpp js jsx ts tsx css rs sh swift go rb sql xml yaml yml toml tex srt vtt tsv".split(' ').toSet()

internal fun sharedMime(provider: String?, name: String, sender: String?): String? {
    val extension = name.substringAfterLast('.', "").lowercase()
    if (extension in prohibited || sender?.startsWith("video/", ignoreCase = true) == true) return null
    val type = provider?.substringBefore(';')?.trim()?.lowercase()
    // A ZIP media type is only a transport hint for a named supported package. The
    // actual directory markers are checked below, before the item is offered for saving.
    if (type in setOf("application/zip", "application/x-zip-compressed")) return packagedDocuments[extension]
    val generic = type.isNullOrBlank() || type in setOf("application/octet-stream", "*/*", "image/*", "audio/*", "text/*")
    if (!generic && supportedMime(type) == null) return null
    if (extension == "vcf") return "text/vcard"
    if (extension == "ics") return "text/calendar"
    if (!generic) return supportedMime(type)
    val inferred = packagedDocuments[extension] ?: when (extension) {
        in codeExtensions -> "text/plain"
        "md" -> "text/markdown"
        "caf" -> "audio/x-caf"
        "m4a" -> "audio/x-m4a"
        else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
    }
    return if (inferred != null) supportedMime(inferred) else supportedMime(sender)
}

internal fun audioTracksOnly(tracks: List<String?>): Boolean =
    tracks.isNotEmpty() && tracks.all { it?.startsWith("audio/") == true }

private fun audioOnly(file: File): Boolean {
    val extractor = MediaExtractor()
    return try {
        file.inputStream().use { extractor.setDataSource(it.fd) }
        audioTracksOnly((0 until extractor.trackCount).map { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME) })
    } finally { extractor.release() }
}

private fun officeOrPass(file: File, mime: String): Boolean = ZipFile(file).use { zip ->
    fun has(name: String) = zip.getEntry(name)?.isDirectory == false
    when {
        mime.endsWith(".wordprocessingml.document") -> has("word/document.xml") && has("[Content_Types].xml")
        mime.endsWith(".spreadsheetml.sheet") -> has("xl/workbook.xml") && has("[Content_Types].xml")
        mime.endsWith(".presentationml.presentation") -> has("ppt/presentation.xml") && has("[Content_Types].xml")
        mime.startsWith("application/vnd.oasis.opendocument.") -> has("content.xml") && has("mimetype")
        mime.endsWith(".pkpass") -> has("pass.json") && has("manifest.json")
        mime.endsWith(".pkpasses") -> zip.size() in 1..128 && zip.entries().asSequence().all { it.name.endsWith(".pkpass") }
        else -> false
    }
}

private fun literalText(file: File): Boolean = file.bufferedReader().use { reader ->
    val chars = CharArray(8192)
    var count = reader.read(chars)
    while (count > 0) {
        for (i in 0 until count) {
            val c = chars[i]
            if (c == '\uFFFD' || (c.isISOControl() && !c.isWhitespace())) return@use false
        }
        count = reader.read(chars)
    }
    true
}

/** A declared type alone cannot promote an arbitrary granted stream. Check again on offline replay. */
internal fun validShareFile(item: ShareItem.Attachment, file: File, uploading: Boolean): Boolean = runCatching {
    val mime = item.mimeType
    require(file.length() in 1..MAX_BYTES && supportedMime(mime) == mime)
    require(item.name.substringAfterLast('.', "").lowercase() !in prohibited)
    val header = file.inputStream().use { stream ->
        val bytes = ByteArray(64)
        String(bytes, 0, stream.read(bytes), Charsets.ISO_8859_1)
    }
    if (listOf("FUJIFILMCCD-RAW", "IIRO", "MMOR", "FOVb", "MZ", "\u007fELF").any { header.startsWith(it) }) return@runCatching false
    if (header.startsWith("BEGIN:VCARD", ignoreCase = true) && mime != "text/vcard") return@runCatching false
    val brand = if (header.startsWith("ftyp", 4)) header.drop(8).take(4) else ""
    when {
        mime in shareImages -> {
            if (uploading && (item.keepOriginal || mime != "image/jpeg")) return@runCatching false
            val recognized = when (mime) {
                "image/jpeg" -> header.startsWith("\u00ff\u00d8\u00ff")
                "image/png" -> header.startsWith("\u0089PNG\r\n\u001a\n")
                "image/gif" -> header.startsWith("GIF8")
                "image/webp" -> header.startsWith("RIFF") && header.startsWith("WEBP", 8)
                "image/bmp" -> header.startsWith("BM")
                else -> brand in setOf("heic", "heix", "mif1", "avif")
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            if (recognized) BitmapFactory.decodeFile(file.path, bounds)
            recognized && bounds.outWidth in 1..65536 && bounds.outHeight in 1..65536
        }
        mime in shareAudio -> when {
            header.startsWith("caff") -> mime == "audio/x-caf" && header.startsWith("desc", 8)
            else -> audioOnly(file)
        }
        brand.isNotEmpty() -> false
        mime == "application/pdf" -> header.startsWith("%PDF-")
        mime in setOf("application/msword", "application/vnd.ms-excel", "application/x-msexcel", "application/vnd.ms-powerpoint") ->
            header.startsWith("\u00d0\u00cf\u0011\u00e0\u00a1\u00b1\u001a\u00e1")
        header.startsWith("PK\u0003\u0004") -> officeOrPass(file, mime)
        mime == "application/rtf" || mime == "text/rtf" -> header.startsWith("{\\rtf")
        mime.startsWith("text/") || mime == "application/json" || mime == "message/rfc822" -> literalText(file)
        else -> false
    }
}.getOrDefault(false)
