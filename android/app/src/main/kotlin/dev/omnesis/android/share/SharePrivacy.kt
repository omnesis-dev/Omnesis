// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.share

import android.graphics.Bitmap
import dev.omnesis.android.transport.dto.ShareItem
import java.io.File
import java.util.UUID

internal data class ContactField(val card: Int, val key: String, val value: String, val selected: Boolean)

/** Rebuild vCards from the chosen literal fields. Never send hidden notes, embedded photos or binary fields. */
internal fun contactFields(raw: String): List<ContactField> {
    val fields = mutableListOf<ContactField>()
    var card = 0
    for (line in raw.replace(Regex("""\r?\n[ \t]"""), "").lineSequence()) {
        val property = line.substringBefore(':')
        val key = property.substringBefore(';').substringAfterLast('.').uppercase()
        if (key == "BEGIN") card++
        if (key !in setOf("FN", "ORG", "TITLE", "EMAIL", "TEL")) continue
        if ("ENCODING=" in property.uppercase()) continue
        val value = line.substringAfter(':', "").trim()
        if (value.isBlank() || value.length > 512 || value.any { it.isISOControl() }) continue
        require(fields.size < 128)
        fields.add(ContactField(card, key, value, key == "FN"))
    }
    return fields
}

internal fun contactFile(fields: List<ContactField>): String {
    val selected = fields.filter { it.selected }
    require(selected.isNotEmpty())
    return selected.groupBy { it.card }.values.joinToString("") { group ->
        buildString {
            append("BEGIN:VCARD\r\nVERSION:3.0\r\n")
            for (field in group) append("${field.key}:${field.value}\r\n")
            append("END:VCARD\r\n")
        }
    }
}

/** For OCR-only image uploads strip EXIF, including GPS and thumbnails, by encoding just the pixels. */
internal fun preparePrivateCopy(draft: DraftItem): DraftItem {
    val item = draft.payload as? ShareItem.Attachment ?: return draft
    val file = requireNotNull(draft.file)
    val target = File(requireNotNull(file.parentFile), UUID.randomUUID().toString())
    val upload = when {
        item.mimeType == "text/vcard" -> {
            target.outputStream().use {
                it.write(contactFile(draft.contacts).toByteArray())
                it.fd.sync()
            }
            item.copy(name = "contact.vcf")
        }
        item.mimeType.startsWith("image/") -> {
            val image = decodeShareImage(draft, 3200)
            val codes = try {
                target.outputStream().use {
                    check(image.compress(Bitmap.CompressFormat.JPEG, 96, it))
                    it.fd.sync()
                }
                imageCodes(image).ifEmpty { null }
            } finally { image.recycle() }
            item.copy(keepOriginal = false, qrText = codes, name = item.name.substringBeforeLast('.').take(245) + ".jpg", mimeType = "image/jpeg")
        }
        else -> return draft
    }
    return DraftItem(upload, target, target.length())
}
