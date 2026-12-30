// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import dev.omnesis.android.transport.dto.DocumentItemAuthorView
import dev.omnesis.android.transport.dto.DocumentItemParentView
import dev.omnesis.android.transport.dto.DocumentItemView

/**
 * Builds a body and the items a gateway would serve for it together, the way a
 * source's renderer does, so a fixture's offsets cannot drift from its text.
 */
internal class ItemBodyBuilder {
    private val text = StringBuilder()
    val items = mutableListOf<DocumentItemView>()

    /** Append text that belongs to no item. */
    fun outside(value: String) = apply { text.append(value) }

    /** Append one item: what the source writes before the words, the words, and what it writes after. */
    fun item(
        id: String,
        at: String = "2026-03-02T08:16:00.000Z",
        leadIn: String = "",
        words: String = "",
        tail: String = "",
        author: DocumentItemAuthorView? = null,
        flags: List<String> = emptyList(),
        parent: DocumentItemParentView? = null,
        transcribed: Boolean = false,
    ) = apply {
        val start = text.length
        text.append(leadIn)
        val textStart = text.length
        text.append(words)
        val textEnd = text.length
        text.append(tail)
        items += DocumentItemView(
            id = id, at = at, start = start, end = text.length,
            textStart = textStart.takeIf { words.isNotEmpty() }, textEnd = textEnd.takeIf { words.isNotEmpty() },
            flags = flags, author = author, parent = parent, transcribed = transcribed,
        )
    }

    val content: String get() = text.toString()

    fun itemize(): ItemizedDocument? = itemizeDocument(content, items)
}
