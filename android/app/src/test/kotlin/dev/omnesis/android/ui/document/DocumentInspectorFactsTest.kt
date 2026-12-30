// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.document

import dev.omnesis.android.transport.dto.DocumentDate
import dev.omnesis.android.transport.dto.DocumentDetail
import java.util.Locale
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DocumentInspectorFactsTest {
    private fun label(date: DocumentDate) = documentDateLabel(date, Locale.US) { "<$it>" }

    @Test
    fun a_date_is_written_at_its_own_precision() {
        assertEquals("2026", formatFoundDate("2026", Locale.US))
        assertEquals("Aug 2026", formatFoundDate("2026-08", Locale.US))
        assertEquals("Aug 4, 2026", formatFoundDate("2026-08-04", Locale.US))
        assertEquals("next spring", formatFoundDate("next spring", Locale.US))
        assertEquals("2026-13-40", formatFoundDate("2026-13-40", Locale.US))
    }

    @Test
    fun a_range_shows_both_ends_or_the_one_it_has() {
        assertEquals("Aug 4, 2026", label(DocumentDate("date", resolvedStart = "2026-08-04")))
        assertEquals("Aug 2026 – Sep 2026", label(DocumentDate("range", "2026-08", "2026-09")))
        assertEquals("<before> Sep 2026", label(DocumentDate("range", resolvedEnd = "2026-09", mod = "before")))
        assertEquals("Sep 2026", label(DocumentDate("range", resolvedStart = "2026-09")))
        assertNull(label(DocumentDate("range")))
        assertNull(label(DocumentDate("a-kind-from-the-future", resolvedStart = " ")))
    }

    private fun document(metadata: JsonElement = JsonNull, stream: String? = null, device: String? = null) = DocumentDetail(
        id = "d1", providerId = "notes:local", sourceId = "notes:local", externalId = "e1", title = "Checklist",
        metadata = metadata, sourceCreatedAt = "2026-01-02T00:00:00Z", streamId = stream, deviceName = device,
    )

    @Test
    fun the_device_is_named_only_for_a_shared_source() {
        assertNull(document().deviceLabel)
        assertNull(document(stream = "", device = "Studio laptop").deviceLabel)
        assertEquals("Studio laptop", document(stream = "device-1", device = "Studio laptop").deviceLabel)
        assertEquals("device-1", document(stream = "device-1").deviceLabel)
    }

    @Test
    fun relevance_is_a_whole_percentage_when_rated() {
        assertEquals(87, document(buildJsonObject { put("relevanceScore", 0.866) }).relevancePercent())
        assertNull(document().relevancePercent())
        assertNull(document(buildJsonObject { put("relevanceScore", "high") }).relevancePercent())
        assertNull(document(JsonPrimitive("text")).relevancePercent())
    }

    @Test
    fun a_connection_is_named_in_words() {
        assertEquals("Same picture", relationship("same-picture"))
        assertEquals("Email thread", relationship("email_thread"))
        assertNull("a plain reference says nothing more", relationship("references"))
        assertNull(relationship("url"))
        assertNull(relationship(""))
    }
}
