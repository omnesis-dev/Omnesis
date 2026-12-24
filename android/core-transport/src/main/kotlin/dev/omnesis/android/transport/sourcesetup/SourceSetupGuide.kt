// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.sourcesetup

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.net.URI

/**
 * A source's own setup guide, for one that is fed by a companion app instead of a computer. The
 * text and links are the source's; a guide of a shape or size this app does not know is not shown
 * at all.
 */
data class SourceSetupGuide(
    val title: String,
    val paragraphs: List<String>,
    val links: List<Link> = emptyList(),
    val note: String? = null,
    val pairing: Pairing? = null,
) {
    data class Link(val label: String, val url: String)

    data class Pairing(val deviceKind: String, val label: String)

    /** The guide with a translation that matches its shape; one that does not is left alone rather than mixed in. */
    private fun translated(translations: JsonObject?, languages: List<String>): SourceSetupGuide {
        val language = languages.firstOrNull()?.take(2)?.lowercase() ?: return this
        val entry = translations?.child(language) ?: return this
        val title = entry.limited("title", 160) ?: return this
        val paragraphs = entry.limitedList("paragraphs", 1..8, 2000) ?: return this
        val labels = entry.limitedList("linkLabels", links.size..links.size, 120) ?: return this
        val note = entry.limited("note", 2000)
        val pairingLabel = entry.limited("pairingLabel", 120)
        if ((note == null) != (this.note == null) || (pairingLabel == null) != (pairing == null)) return this
        return SourceSetupGuide(
            title,
            paragraphs,
            links.zip(labels) { link, label -> link.copy(label = label) },
            note,
            pairingLabel?.let { pairing?.copy(label = it) },
        )
    }

    companion object {
        /** The guide in the phone's language when the source translated it. */
        fun from(marker: String?, content: JsonObject?, languages: List<String>): SourceSetupGuide? {
            if (marker == null || !marker.isText(128) || content == null || content.number("version") != 1.0) return null
            val rawLinks = content.children("links")
            if (content["links"] !is JsonArray || rawLinks.size > 4) return null
            val links = rawLinks.map { link ->
                val url = link.text("url")?.takeIf(::isSafeWebAddress) ?: return null
                Link(link.limited("label", 120) ?: return null, url)
            }
            fun given(name: String) = content[name].let { it != null && it !is JsonNull }
            val note = if (given("note")) content.limited("note", 2000) ?: return null else null
            val pairing = if (given("pairing")) {
                val pair = content.child("pairing") ?: return null
                Pairing(pair.limited("deviceKind", 32) ?: return null, pair.limited("label", 120) ?: return null)
            } else null
            return SourceSetupGuide(
                title = content.limited("title", 160) ?: return null,
                paragraphs = content.limitedList("paragraphs", 1..8, 2000) ?: return null,
                links = links,
                note = note,
                pairing = pairing,
            ).translated(content.child("translations"), languages)
        }

        private fun String.isText(limit: Int) = toByteArray().size <= limit && isNotBlank()

        private fun JsonObject.limited(name: String, limit: Int): String? = text(name)?.takeIf { it.isText(limit) }

        private fun JsonObject.limitedList(name: String, count: IntRange, limit: Int): List<String>? =
            texts(name).takeIf { list ->
                list.size in count && list.size == (this[name] as? JsonArray)?.size && list.all { it.isText(limit) }
            }

        /** An `https` address without credentials or control characters. */
        fun isSafeWebAddress(value: String): Boolean {
            if (!value.isText(2048) || '\\' in value || value.any { it.code <= 32 || it.code == 127 }) return false
            val uri = runCatching { URI(value) }.getOrNull() ?: return false
            return uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrEmpty() && uri.rawUserInfo == null
        }
    }
}
