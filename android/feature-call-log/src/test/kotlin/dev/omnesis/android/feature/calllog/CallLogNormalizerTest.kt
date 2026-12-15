// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.calllog

import android.provider.CallLog
import dev.omnesis.android.transport.dto.DocumentInputDto
import dev.omnesis.android.transport.dto.DocumentItemAuthorDto
import dev.omnesis.android.transport.dto.DocumentItemLimits
import dev.omnesis.android.transport.dto.IngestDocumentsBody
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.PersonIdentifierDto
import dev.omnesis.android.transport.dto.itemFingerprint
import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Tests for [CallLogNormalizer]. Runs under Robolectric — not for a
 * ContentResolver (this class never touches one), but because
 * `normalizedPhone` calls the real `android.telephony.PhoneNumberUtils`
 * framework API, which plain JVM unit tests stub to defaults.
 */
@RunWith(RobolectricTestRunner::class)
class CallLogNormalizerTest {

    private fun row(
        id: Long = 1,
        number: String? = "+14155552671",
        cachedName: String? = null,
        dateMillis: Long = 1_759_400_000_000L,
        durationSeconds: Long = 0,
        type: Int = CallLog.Calls.INCOMING_TYPE,
        countryIso: String? = "US",
        features: Int = 0,
        missedReason: Int? = null,
        numberPresentation: Int = CallLog.Calls.PRESENTATION_ALLOWED,
    ) = RawCallRow(id, number, cachedName, dateMillis, durationSeconds, type, countryIso, features, missedReason, numberPresentation)

    @Test
    fun `outgoing type is the only outgoing direction`() {
        assertTrue(CallLogNormalizer.isOutgoing(row(type = CallLog.Calls.OUTGOING_TYPE)))
        for (t in listOf(CallLog.Calls.INCOMING_TYPE, CallLog.Calls.MISSED_TYPE, CallLog.Calls.REJECTED_TYPE, CallLog.Calls.BLOCKED_TYPE)) {
            assertFalse(CallLogNormalizer.isOutgoing(row(type = t)))
        }
    }

    @Test
    fun `only incoming and outgoing types are connected`() {
        assertTrue(CallLogNormalizer.isConnected(row(type = CallLog.Calls.INCOMING_TYPE)))
        assertTrue(CallLogNormalizer.isConnected(row(type = CallLog.Calls.OUTGOING_TYPE)))
        for (t in listOf(CallLog.Calls.MISSED_TYPE, CallLog.Calls.REJECTED_TYPE, CallLog.Calls.BLOCKED_TYPE, CallLog.Calls.VOICEMAIL_TYPE)) {
            assertFalse("type $t should not be connected", CallLogNormalizer.isConnected(row(type = t)))
        }
    }

    @Test
    fun `callTypeLabel maps every known CallLog type`() {
        assertEquals("incoming", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.INCOMING_TYPE)))
        assertEquals("outgoing", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.OUTGOING_TYPE)))
        assertEquals("missed", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.MISSED_TYPE)))
        assertEquals("voicemail", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.VOICEMAIL_TYPE)))
        assertEquals("rejected", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.REJECTED_TYPE)))
        assertEquals("blocked", CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.BLOCKED_TYPE)))
        assertEquals(
            "answered_externally",
            CallLogNormalizer.callTypeLabel(row(type = CallLog.Calls.ANSWERED_EXTERNALLY_TYPE)),
        )
    }

    @Test
    fun `medium reads the FEATURES_VIDEO bit`() {
        assertEquals("voice", CallLogNormalizer.medium(row(features = 0)))
        assertEquals("video", CallLogNormalizer.medium(row(features = CallLog.Calls.FEATURES_VIDEO)))
    }

    @Test
    fun `normalizedPhone formats to E164 given a country ISO`() {
        val phone = CallLogNormalizer.normalizedPhone(row(number = "(415) 555-2671", countryIso = "US"))
        assertEquals("+14155552671", phone)
    }

    @Test
    fun `normalizedPhone falls back to the raw number without a country ISO`() {
        val phone = CallLogNormalizer.normalizedPhone(row(number = "+14155552671", countryIso = null))
        assertEquals("+14155552671", phone)
    }

    @Test
    fun `normalizedPhone is null for a blank or missing number`() {
        assertNull(CallLogNormalizer.normalizedPhone(row(number = null)))
        assertNull(CallLogNormalizer.normalizedPhone(row(number = "  ")))
    }

    @Test
    fun `normalizedPhone is null for a withheld or unknown number even when NUMBER holds a placeholder`() {
        // The provider can still populate NUMBER with a non-phone placeholder
        // ("-1", "-2", ...) for these cases — normalizedPhone must not treat
        // it as a real, dialable number regardless.
        for (presentation in listOf(
            CallLog.Calls.PRESENTATION_RESTRICTED,
            CallLog.Calls.PRESENTATION_PAYPHONE,
            CallLog.Calls.PRESENTATION_UNKNOWN,
        )) {
            assertNull(
                "presentation $presentation",
                CallLogNormalizer.normalizedPhone(row(number = "-1", numberPresentation = presentation)),
            )
        }
    }

    @Test
    fun `peerLabel and peerMention never leak a withheld number as an identity`() {
        val restricted = row(number = "-1", cachedName = null, numberPresentation = CallLog.Calls.PRESENTATION_RESTRICTED)
        assertEquals("Private number", CallLogNormalizer.peerLabel(restricted))
        assertNull(CallLogNormalizer.peerMention(restricted))

        val payphone = row(number = "-2", cachedName = null, numberPresentation = CallLog.Calls.PRESENTATION_PAYPHONE)
        assertEquals("Payphone", CallLogNormalizer.peerLabel(payphone))
        assertNull(CallLogNormalizer.peerMention(payphone))
    }

    @Test
    fun `analyticsRow counterparty is a presentation label, not the raw placeholder, for a withheld number`() {
        val withheldRow = row(number = "-1", numberPresentation = CallLog.Calls.PRESENTATION_RESTRICTED)
        val analyticsRow = CallLogNormalizer.analyticsRow(withheldRow)
        assertEquals("Private number", analyticsRow["counterparty"]?.jsonPrimitive?.content)
    }

    @Test
    fun `analyticsRow carries the missed reason only for missed calls`() {
        val missed = CallLogNormalizer.analyticsRow(row(type = CallLog.Calls.MISSED_TYPE, missedReason = 65536))
        assertEquals(65536, missed["missed_reason"]?.jsonPrimitive?.content?.toInt())

        val answered = CallLogNormalizer.analyticsRow(row(type = CallLog.Calls.INCOMING_TYPE, missedReason = null))
        assertTrue(answered["missed_reason"].toString().contains("null"))
    }

    @Test
    fun `analyticsRow direction reflects outgoing vs every other type`() {
        val outgoing = CallLogNormalizer.analyticsRow(row(type = CallLog.Calls.OUTGOING_TYPE))
        assertEquals("outgoing", outgoing["direction"]?.jsonPrimitive?.content)

        val missed = CallLogNormalizer.analyticsRow(row(type = CallLog.Calls.MISSED_TYPE))
        assertEquals("incoming", missed["direction"]?.jsonPrimitive?.content)
    }

    @Test
    fun `buildDayDocument aggregates every call for the day with a self participant`() {
        val rows = listOf(
            row(id = 1, number = "+14155552671", cachedName = "Maya Reeves", type = CallLog.Calls.INCOMING_TYPE, durationSeconds = 120),
            row(id = 2, number = "+442071234567", cachedName = null, type = CallLog.Calls.MISSED_TYPE, durationSeconds = 0, countryIso = "GB"),
        )
        val doc = CallLogNormalizer.buildDayDocument(rows, LocalDate.parse("2026-03-04"), "android", "android-call-log:local")

        assertEquals("call-log:2026-03-04", doc.externalId)
        assertEquals("Calls — 2026-03-04", doc.title)
        assertEquals("call-log", doc.metadata.documentType)
        assertEquals(true, doc.metadata.rollingAggregate)
        assertTrue(doc.content.contains("**Total:** 2 calls, 2m"))
        assertTrue(doc.content.contains("Maya Reeves"))

        val people = doc.metadata.people!!
        assertEquals(1, people.count { it.isSelf == true })
        // 3 total: the self mention plus one per distinct peer — all share role "participant".
        assertEquals(3, people.count { it.role == "participant" })
        assertEquals(2, people.count { it.isSelf != true })
    }

    @Test
    fun `buildDayDocument is deterministic (idempotent re-sync contract)`() {
        val rows = listOf(row(id = 1, type = CallLog.Calls.OUTGOING_TYPE, durationSeconds = 42))
        val date = LocalDate.parse("2026-01-15")
        val first = CallLogNormalizer.buildDayDocument(rows, date, "android", "android-call-log:local")
        val second = CallLogNormalizer.buildDayDocument(rows, date, "android", "android-call-log:local")
        assertEquals(first.contentHash, second.contentHash)
    }

    private val day: LocalDate = LocalDate.parse("2026-03-04")

    private fun at(time: String): Long = Instant.parse("2026-03-04T$time:00Z").toEpochMilli()

    private fun build(rows: List<RawCallRow>): DocumentInputDto =
        CallLogNormalizer.buildDayDocument(rows, day, "android", "android-call-log:local")

    /** The text each item's range covers, after checking the declaration describes the body. */
    private fun shown(doc: DocumentInputDto): List<String> {
        val items = doc.items
        assertNotNull("the document declares items", items)
        assertEquals(1, items!!.version)
        var previousEnd = 0
        val ids = mutableSetOf<String>()
        for (item in items.items) {
            assertTrue("item ${item.id} has an id", item.id.isNotEmpty() && item.id.length <= DocumentItemLimits.ID_CHARS)
            assertTrue("item ${item.id} is declared once", ids.add(item.id))
            assertTrue("item ${item.id} follows the one before", item.start >= previousEnd)
            assertTrue("item ${item.id} is not empty", item.start < item.end)
            assertTrue("item ${item.id} ends inside the body", item.end <= doc.content.length)
            for (offset in listOf(item.start, item.end)) {
                val splits = offset > 0 && offset < doc.content.length &&
                    Character.isHighSurrogate(doc.content[offset - 1]) && Character.isLowSurrogate(doc.content[offset])
                assertFalse("item ${item.id} splits a character at $offset", splits)
            }
            assertTrue(
                "item ${item.id} has a bounded fingerprint",
                item.fingerprint.isNotEmpty() && item.fingerprint.length <= DocumentItemLimits.FINGERPRINT_CHARS,
            )
            // Instant.parse throws on a time the gateway could not read.
            Instant.parse(item.at)
            // A call has no words.
            assertNull(item.textStart)
            assertNull(item.textEnd)
            previousEnd = item.end
        }
        return items.items.map { doc.content.substring(it.start, it.end) }
    }

    @Test
    fun `buildDayDocument writes the same body as before items were declared`() {
        val doc = build(
            listOf(
                row(id = 7, cachedName = "Maya Reeves", dateMillis = at("09:15"), durationSeconds = 185),
                row(id = 8, type = CallLog.Calls.OUTGOING_TYPE, dateMillis = at("18:02"), durationSeconds = 60, features = CallLog.Calls.FEATURES_VIDEO),
                row(id = 9, type = CallLog.Calls.MISSED_TYPE, dateMillis = at("19:40")),
            ),
        )

        assertEquals(
            listOf(
                "# Calls — 2026-03-04",
                "",
                "**Total:** 3 calls, 4m 5s",
                "",
                "- 09:15 Incoming Phone ← Maya Reeves, 3m 5s",
                "- 18:02 Outgoing Video → +14155552671, 1m",
                "- 19:40 Incoming Phone ← +14155552671, missed",
            ).joinToString("\n"),
            doc.content,
        )
    }

    @Test
    fun `buildDayDocument declares each call as an item at its own line`() {
        val doc = build(
            listOf(
                row(id = 7, cachedName = "Maya Reeves", dateMillis = at("09:15"), durationSeconds = 185),
                row(id = 8, type = CallLog.Calls.OUTGOING_TYPE, dateMillis = at("18:02"), durationSeconds = 60),
            ),
        )

        val header = "# Calls — 2026-03-04\n\n**Total:** 2 calls, 4m 5s\n\n"
        val first = "- 09:15 Incoming Phone ← Maya Reeves, 3m 5s"
        val second = "- 18:02 Outgoing Phone → +14155552671, 1m"
        assertEquals(header + first + "\n" + second, doc.content)
        assertEquals(listOf(first, second), shown(doc))

        val (incoming, outgoing) = doc.items!!.items
        assertEquals("7", incoming.id)
        assertEquals("2026-03-04T09:15:00Z", incoming.at)
        assertEquals(header.length, incoming.start)
        assertEquals(header.length + first.length, incoming.end)
        assertEquals(
            DocumentItemAuthorDto(
                name = "Maya Reeves",
                identifiers = listOf(PersonIdentifierDto(kind = "phone", value = "+14155552671")),
            ),
            incoming.author,
        )
        assertNull(incoming.flags)
        assertEquals(itemFingerprint("incoming|185|incoming"), incoming.fingerprint)

        assertEquals("8", outgoing.id)
        assertEquals("2026-03-04T18:02:00Z", outgoing.at)
        assertEquals(header.length + first.length + 1, outgoing.start)
        assertEquals(doc.content.length, outgoing.end)
        assertEquals(DocumentItemAuthorDto(isSelf = true), outgoing.author)
        assertEquals(listOf("fromSelf"), outgoing.flags)
        assertEquals(itemFingerprint("outgoing|60|outgoing"), outgoing.fingerprint)
    }

    @Test
    fun `item ranges are exact with emoji, CJK and right-to-left contact names`() {
        val names = listOf("Maya 🎉 Reeves", "明美", "👩‍👩‍👧‍👦", "מאיה", "😀", "")
        val doc = build(
            names.mapIndexed { index, name ->
                row(id = index + 1L, cachedName = name, dateMillis = at("10:0$index"), durationSeconds = 5)
            },
        )

        val expected = names.mapIndexed { index, name -> "- 10:0$index Incoming Phone ← $name, 5s" }
        assertEquals(expected, shown(doc))
        assertEquals("**Total:** 6 calls, 30s", doc.content.split("\n")[2])
        // An emoji outside the basic plane counts as two units, so the call
        // after "🎉" starts two units later than its visible length suggests.
        val items = doc.items!!.items
        assertEquals("- 10:00 Incoming Phone ← Maya  Reeves, 5s".length + 2, items[0].end - items[0].start)
        assertEquals(items[0].end + 1, items[1].start)
        // The author is named as the body names them; an empty name is no name.
        assertEquals(names.take(5), items.take(5).map { it.author?.name })
        assertNull(items[5].author?.name)
        assertEquals(listOf(PersonIdentifierDto("phone", "+14155552671")), items[5].author?.identifiers)
    }

    @Test
    fun `the total line sits above the items and never inside one`() {
        for (count in listOf(1, 2, 11, 120)) {
            val doc = build((1..count).map { row(id = it.toLong(), dateMillis = at("08:00") + it * 1_000L, durationSeconds = 600) })
            val lines = doc.content.split("\n")
            assertEquals("**Total:** $count call${if (count == 1) "" else "s"}, ${count * 10}m", lines[2])
            val totalEnd = doc.content.indexOf("\n\n", doc.content.indexOf("**Total:**"))
            assertEquals(count, doc.items!!.items.size)
            assertTrue(doc.items!!.items.all { it.start > totalEnd })
            assertEquals(lines.drop(4), shown(doc))
        }
    }

    @Test
    fun `item ids are the call log row ids, in body order, however the rows arrive`() {
        val doc = build(
            listOf(
                row(id = 30, dateMillis = at("12:00")),
                row(id = 10, dateMillis = at("09:00")),
                row(id = 20, dateMillis = at("09:00")),
                row(id = 5, dateMillis = at("23:59")),
            ),
        )

        assertEquals(listOf("10", "20", "30", "5"), doc.items!!.items.map { it.id })
        assertEquals(listOf("- 09:00", "- 09:00", "- 12:00", "- 23:59"), shown(doc).map { it.take(7) })
    }

    @Test
    fun `the same number calling repeatedly is one item per call and one participant`() {
        val doc = build(
            listOf(
                row(id = 1, dateMillis = at("09:00"), type = CallLog.Calls.MISSED_TYPE),
                row(id = 2, dateMillis = at("09:01"), type = CallLog.Calls.MISSED_TYPE),
                row(id = 3, dateMillis = at("09:02"), durationSeconds = 30),
            ),
        )

        assertEquals(3, shown(doc).size)
        assertEquals(2, doc.metadata.people!!.size)
        val items = doc.items!!.items
        // Two missed calls differ in id and time, not in what happened.
        assertEquals(items[0].fingerprint, items[1].fingerprint)
        assertNotEquals(items[0].id, items[1].id)
        assertNotEquals(items[0].fingerprint, items[2].fingerprint)
    }

    @Test
    fun `every call type is declared, and only an outgoing call is the owner's`() {
        val types = listOf(
            CallLog.Calls.INCOMING_TYPE,
            CallLog.Calls.OUTGOING_TYPE,
            CallLog.Calls.MISSED_TYPE,
            CallLog.Calls.VOICEMAIL_TYPE,
            CallLog.Calls.REJECTED_TYPE,
            CallLog.Calls.BLOCKED_TYPE,
            CallLog.Calls.ANSWERED_EXTERNALLY_TYPE,
            99,
        )
        val doc = build(types.mapIndexed { index, type -> row(id = index + 1L, type = type, dateMillis = at("11:0$index")) })

        assertEquals(types.size, shown(doc).size)
        val items = doc.items!!.items
        assertEquals(listOf("fromSelf"), items[1].flags)
        assertEquals(true, items[1].author?.isSelf)
        for (item in items.filterIndexed { index, _ -> index != 1 }) {
            assertNull(item.flags)
            assertNull(item.author?.isSelf)
        }
        assertEquals(types.size, items.map { it.fingerprint }.toSet().size)
    }

    @Test
    fun `a withheld number has no author unless the phone cached a name`() {
        val doc = build(
            listOf(
                row(id = 1, number = "-1", numberPresentation = CallLog.Calls.PRESENTATION_RESTRICTED, dateMillis = at("07:00")),
                row(id = 2, number = "-2", cachedName = "Maya Reeves", numberPresentation = CallLog.Calls.PRESENTATION_PAYPHONE, dateMillis = at("07:01")),
                row(id = 3, number = null, dateMillis = at("07:02")),
            ),
        )

        assertEquals(
            listOf(
                "- 07:00 Incoming Phone ← Private number, 0s",
                "- 07:01 Incoming Phone ← Maya Reeves, 0s",
                "- 07:02 Incoming Phone ← Unknown, 0s",
            ),
            shown(doc),
        )
        val items = doc.items!!.items
        assertNull(items[0].author)
        assertEquals(DocumentItemAuthorDto(name = "Maya Reeves"), items[1].author)
        assertNull(items[2].author)
    }

    @Test
    fun `an incoming author carries the phone the participant entry carries`() {
        val doc = build(listOf(row(id = 1, number = "(415) 555-2671", countryIso = "US", dateMillis = at("07:00"))))

        val peer = doc.metadata.people!!.single { it.isSelf != true }
        assertEquals(listOf("+14155552671"), peer.phones)
        assertEquals(
            listOf(PersonIdentifierDto(kind = "phone", value = "+14155552671")),
            doc.items!!.items.single().author?.identifiers,
        )
    }

    @Test
    fun `a name too long to declare is left off the author, not off the body`() {
        val long = "M".repeat(DocumentItemLimits.NAME_CHARS + 1)
        val doc = build(listOf(row(id = 1, cachedName = long, dateMillis = at("07:00"))))

        assertTrue(doc.content.contains(long))
        assertEquals(listOf("- 07:00 Incoming Phone ← $long, 0s"), shown(doc))
        assertNull(doc.items!!.items.single().author?.name)
    }

    @Test
    fun `a call's fingerprint follows its direction, length and outcome, and nothing else`() {
        fun print(row: RawCallRow): String = build(listOf(row)).items!!.items.single().fingerprint
        val base = print(row(durationSeconds = 120))

        assertEquals("1k61y451m2mpaj0wzgwnc1wkgu6", base)
        assertEquals(base, print(row(durationSeconds = 120, cachedName = "Maya Reeves")))
        assertEquals(base, print(row(durationSeconds = 120, number = "+442071234567", countryIso = "GB")))
        assertEquals(base, print(row(durationSeconds = 120, dateMillis = at("03:00"))))
        assertEquals(base, print(row(durationSeconds = 120, features = CallLog.Calls.FEATURES_VIDEO)))
        assertNotEquals(base, print(row(durationSeconds = 121)))
        assertNotEquals(base, print(row(durationSeconds = 120, type = CallLog.Calls.OUTGOING_TYPE)))
        assertNotEquals(base, print(row(durationSeconds = 120, type = CallLog.Calls.MISSED_TYPE)))
    }

    @Test
    fun `a day with no calls declares an empty list under the total`() {
        val doc = build(emptyList())

        assertEquals("# Calls — 2026-03-04\n\n**Total:** 0 calls, 0s\n", doc.content)
        assertEquals(emptyList<String>(), shown(doc))
    }

    @Test
    fun `a row id seen twice in a day is written twice and declared once`() {
        val doc = build(listOf(row(id = 4, dateMillis = at("09:00")), row(id = 4, dateMillis = at("09:30"))))

        assertEquals(6, doc.content.split("\n").size)
        assertEquals(listOf("- 09:00 Incoming Phone ← +14155552671, 0s"), shown(doc))
    }

    @Test
    fun `a day past the item limit keeps its whole body and declares nothing`() {
        // No number: the platform's phone formatting is not what this measures.
        fun rows(count: Int) = (1..count).map { row(id = it.toLong(), number = null, dateMillis = at("00:00") + it) }
        val full = build(rows(DocumentItemLimits.ITEMS))
        assertEquals(DocumentItemLimits.ITEMS, shown(full).size)

        val over = build(rows(DocumentItemLimits.ITEMS + 1))
        assertNull(over.items)
        assertEquals(DocumentItemLimits.ITEMS + 5, over.content.split("\n").size)
    }

    @Test
    fun `the pushed body carries items with their version, and nothing for a document without them`() {
        val doc = build(
            listOf(
                row(id = 1, dateMillis = at("09:00"), numberPresentation = CallLog.Calls.PRESENTATION_UNKNOWN),
                row(id = 2, dateMillis = at("09:05"), type = CallLog.Calls.OUTGOING_TYPE),
            ),
        )

        val wire = OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(IngestDocumentsBody(listOf(doc)))).jsonObject
        val items = wire["documents"]!!.jsonArray[0].jsonObject["items"]!!.jsonObject
        assertEquals("1", items["version"]!!.jsonPrimitive.content)
        val (unknown, outgoing) = items["items"]!!.jsonArray.map { it as JsonObject }
        // Absent facts are absent keys, never nulls.
        assertEquals(setOf("id", "at", "start", "end", "fingerprint"), unknown.keys)
        assertEquals(setOf("id", "at", "author", "flags", "start", "end", "fingerprint"), outgoing.keys)
        assertEquals(setOf("isSelf"), outgoing["author"]!!.jsonObject.keys)
        assertEquals("1", unknown["id"]!!.jsonPrimitive.content)
        assertEquals(doc.items!!.items[0].start.toString(), unknown["start"]!!.jsonPrimitive.content)

        val bare = OmnesisJson.parseToJsonElement(OmnesisJson.encodeToString(IngestDocumentsBody(listOf(doc.copy(items = null))))).jsonObject
        assertFalse(bare["documents"]!!.jsonArray[0].jsonObject.containsKey("items"))
    }
}
