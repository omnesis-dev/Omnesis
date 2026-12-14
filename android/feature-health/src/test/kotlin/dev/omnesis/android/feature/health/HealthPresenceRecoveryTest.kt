// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.health

import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.records.HeightRecord
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ChangesResponse
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.testing.FakeHealthConnectClient
import androidx.health.connect.client.testing.FakePermissionController
import androidx.health.connect.client.testing.stubs.Stub
import androidx.health.connect.client.testing.populatedWithTestValues
import androidx.health.connect.client.units.Mass
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class HealthPresenceRecoveryTest {
    private val now = Instant.parse("2030-01-01T00:00:00Z")
    private val body = HealthTypeCatalog.entries.filter { it.tableName == "hc_body" }
    private val history = HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY
    private val grants get() = body.map { HealthTypeCatalog.readPermissionFor(it) }.toSet() + history

    private fun fake(): FakeHealthConnectClient {
        val permissions = FakePermissionController(grantAll = false)
        grants.forEach { permissions.grantPermission(it) }
        return FakeHealthConnectClient(permissionController = permissions)
    }

    private fun source(fake: HealthConnectClient, at: Instant = now, limit: Int = 100_000) =
        HealthConnectSource(fake, "local", "dev.omnesis.android", HealthSettings(InMemoryKeyValueStore()),
            clock = { at }, presenceMaxIds = limit)

    private fun weight(id: String = "reading-current", time: Instant = now.minusSeconds(3600)) = WeightRecord(
        time = time, zoneOffset = null, weight = Mass.kilograms(70.0),
        metadata = Metadata.manualEntry().populatedWithTestValues(id = id),
    )

    private fun present(pages: List<HealthPage>): List<Map<String, JsonElement>>? =
        pages.singleOrNull { it.tableName == "hc_body" && it.presentKeys != null }?.presentKeys

    @Test fun completeInventoryRecoversDeletionWithoutAnAvailableTombstoneAndIncludesAllTableTypes() = runTest {
        val fake = fake()
        // The gateway retains an old record; an expired upstream token can no
        // longer supply its tombstone. Fresh history contains only this record.
        fake.insertRecords(listOf(weight(time = Instant.parse("1965-01-01T00:00:00Z")), HeightRecord(
            time = Instant.parse("1966-01-01T00:00:00Z"), zoneOffset = null, height = Length.meters(1.7), metadata = Metadata.manualEntry(),
        )))
        val deletedId = fake.insertRecords(listOf(weight(time = Instant.parse("1967-01-01T00:00:00Z")))).recordIdsList.single()
        val legacy = HealthCursor(tokens = body.associate { entry ->
            entry.name to fake.getChangesToken(ChangesTokenRequest(setOf(entry.recordType)))
        })
        fake.deleteRecords(WeightRecord::class, listOf(deletedId), emptyList())
        legacy.tokens.values.forEach { fake.expireToken(it) }
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(legacy) { pages += it }
        val keys = present(pages)!!
        assertEquals(2, keys.size)
        assertTrue(keys.all { it.containsKey("record_id") })
        assertFalse(keys.any { it["record_id"] == JsonPrimitive(deletedId) })
        assertEquals(body.map { it.name }.toSet(), outcome.cursor.tokens.keys)
        assertEquals(1, outcome.cursor.presence["hc_body"]!!.confirmations)
        assertNotNull(pages.single { it.presentKeys != null }.observationId)
    }

    @Test fun missingHistoryOrOneSharedTableGrantWithholdsTheWholeClaim() = runTest {
        for (missing in listOf(history, HealthTypeCatalog.readPermissionFor(body.first()))) {
            val fake = fake()
            (fake.permissionController as FakePermissionController).revokePermission(missing)
            val pages = mutableListOf<HealthPage>()
            val outcome = source(fake).sync(HealthCursor()) { pages += it }
            assertNull(present(pages))
            assertTrue(outcome.cursor.presence.isEmpty())
        }
    }

    @Test fun repeatedPagingWithholdsAbsenceAndRetriesDailyWithoutAdvancingConfirmations() = runTest {
        val fake = fake()
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> { request ->
            if (request.recordType == WeightRecord::class) ReadRecordsResponse(listOf(weight()), "stuck")
            else null
        }
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(HealthCursor()) { pages += it }
        assertNull(present(pages))
        assertEquals(0, outcome.cursor.presence["hc_body"]!!.confirmations)
        assertTrue(outcome.failed.any { "inventory incomplete" in it })
        assertTrue(outcome.failed.any { "Weight history paging incomplete" in it })
        assertFalse(policy(outcome.cursor, now.plusSeconds(3600)).inventories.containsKey("hc_body"))
        assertTrue(policy(outcome.cursor, now.plusSeconds(86400)).inventories.containsKey("hc_body"))
    }

    @Test fun cappedInventoryAfterIncrementalSyncIsNotAFailureAndWaitsAMonth() = runTest {
        val fake = fake()
        val permissions = fake.permissionController as FakePermissionController
        permissions.revokePermission(history)
        val previous = source(fake).sync(HealthCursor()) {}.cursor
        permissions.grantPermission(history)
        val added = fake.insertRecords(listOf(weight(), weight(time = now.minusSeconds(7200)))).recordIdsList

        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake, limit = 1).sync(previous) { pages += it }

        assertEquals(added.map { JsonPrimitive(it) }.toSet(),
            pages.flatMap { it.records }.map { it.getValue("record_id") }.toSet())
        assertNotEquals(previous.tokenFor("Weight"), outcome.cursor.tokenFor("Weight"))
        assertNull(present(pages))
        val state = outcome.cursor.presence.getValue("hc_body")
        assertEquals(0, state.confirmations)
        assertEquals(now.toString(), state.exceededAt)
        // The data was read in full: the pass is a success and says so.
        assertTrue(outcome.failed.isEmpty())
        assertNotNull(outcome.cursor.lastFullSyncAt)
        assertFalse(policy(outcome.cursor, now.plusSeconds(29 * 86400L)).inventories.containsKey("hc_body"))
        assertTrue(policy(outcome.cursor, now.plusSeconds(30 * 86400L)).inventories.containsKey("hc_body"))
    }

    @Test fun completedInventoryClearsAnEarlierCapacityMark() = runTest {
        val fake = fake()
        val month = now.plusSeconds(30 * 86400L)
        val capped = HealthCursor(presence = mapOf("hc_body" to HealthPresenceState(exceededAt = now.toString())))
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake, at = month).sync(capped) { pages += it }
        assertNotNull(present(pages))
        assertNull(outcome.cursor.presence.getValue("hc_body").exceededAt)
        assertEquals(1, outcome.cursor.presence.getValue("hc_body").confirmations)
    }

    @Test fun capAndEmptyNonterminalPageNeverAssertPartialMembership() = runTest {
        for (emptyNonterminal in listOf(false, true)) {
            val fake = fake()
            fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> { request ->
                if (request.recordType == WeightRecord::class) {
                    if (emptyNonterminal) ReadRecordsResponse(emptyList<Record>(), "more")
                    else ReadRecordsResponse(listOf(weight("a"), weight("b")), null)
                } else null
            }
            val pages = mutableListOf<HealthPage>()
            val outcome = source(fake, limit = 1).sync(HealthCursor()) { pages += it }
            assertNull(present(pages))
            // Stalled paging is a read failure; a table over the limit is not.
            assertEquals(emptyNonterminal, outcome.failed.isNotEmpty())
            assertEquals(!emptyNonterminal, outcome.cursor.presence.getValue("hc_body").exceededAt != null)
        }
    }

    @Test fun changesAfterHistoryAreDrainedBeforeMembershipIsAsserted() = runTest {
        val fake = fake()
        var groupedToken: String? = null
        var historyStarted = false
        val client = object : HealthConnectClient by fake {
            override suspend fun getChangesToken(request: ChangesTokenRequest): String {
                val token = fake.getChangesToken(request)
                if (request.recordTypes.size > 1) {
                    assertFalse(historyStarted)
                    assertEquals(body.map { it.recordType }.toSet(), request.recordTypes)
                    groupedToken = token
                }
                return token
            }
        }
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> { request ->
            historyStarted = true
            if (request.recordType == WeightRecord::class) ReadRecordsResponse(listOf(weight("removed-during-read")), null)
            else null
        }
        fake.overrides.getChanges = Stub<String, ChangesResponse> { token ->
            assertEquals(groupedToken, token)
            ChangesResponse(listOf(DeletionChange("removed-during-read"), UpsertionChange(weight("arrived-during-read"))),
                "drained", hasMore = false, changesTokenExpired = false)
        }
        val pages = mutableListOf<HealthPage>()
        source(client).sync(HealthCursor()) { pages += it }
        assertNotNull(groupedToken)
        assertEquals(listOf(mapOf("record_id" to JsonPrimitive("arrived-during-read"))), present(pages))
        // Membership replay need not duplicate the normal per-type delta uploads.
        assertTrue(pages.last().presentKeys != null)
    }

    @Test fun expiredOrNonprogressingDrainWithholdsAndRestartsBurst() = runTest {
        for (expired in listOf(false, true)) {
            val fake = fake()
            fake.overrides.getChanges = Stub<String, ChangesResponse> { token ->
                ChangesResponse(emptyList(), token, hasMore = !expired, changesTokenExpired = expired)
            }
            val pages = mutableListOf<HealthPage>()
            val outcome = source(fake).sync(HealthCursor()) { pages += it }
            assertNull(present(pages))
            assertEquals(0, outcome.cursor.presence["hc_body"]!!.confirmations)
            assertTrue(outcome.failed.isNotEmpty())
        }
    }

    @Test fun rejectedFinalUploadDoesNotAdvanceSuccessfulObservation() = runTest {
        val fake = fake()
        var failure: HealthSyncException? = null
        try {
            source(fake).sync(HealthCursor()) { if (it.presentKeys != null) throw IOException("upload interrupted") }
        } catch (e: HealthSyncException) { failure = e }
        assertNotNull(failure)
        assertEquals(0, failure!!.cursor.presence["hc_body"]!!.confirmations)
        assertNull(failure!!.cursor.presence["hc_body"]!!.completedAt)
        assertTrue(failure!!.cursor.tokens.isNotEmpty())
    }

    @Test fun grantRevokedDuringPagingWithholdsInventoryEvenWhenReadsFinish() = runTest {
        val fake = fake()
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> {
            (fake.permissionController as FakePermissionController).revokePermission(history)
            null
        }
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(HealthCursor()) { pages += it }
        assertNull(present(pages))
        assertTrue(outcome.failed.any { "permissions changed" in it })
        assertEquals(0, outcome.cursor.presence["hc_body"]!!.confirmations)
    }

    @Test fun providerFailureDuringFinalDrainCannotAdvanceConfirmationOrLoseNormalTokens() = runTest {
        val fake = fake()
        fake.overrides.getChanges = Stub<String, ChangesResponse> { throw IOException("provider unavailable") }
        var failure: HealthSyncException? = null
        try { source(fake).sync(HealthCursor()) {} } catch (e: HealthSyncException) { failure = e }
        assertNotNull(failure)
        assertEquals(body.size, failure!!.cursor.tokens.size)
        assertEquals(0, failure!!.cursor.presence["hc_body"]!!.confirmations)
    }

    @Test fun providerRejectingUnrestrictedAuditRangeStillDeliversOrdinaryChanges() = runTest {
        val fake = fake()
        val permissions = fake.permissionController as FakePermissionController
        permissions.revokePermission(history)
        val previous = source(fake).sync(HealthCursor()) {}.cursor
        permissions.grantPermission(history)
        val newId = fake.insertRecords(listOf(weight(time = Instant.parse("2020-01-01T00:00:00Z")))).recordIdsList.single()
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> { request ->
            if (request.timeRangeFilter.startTime == Instant.ofEpochMilli(Long.MIN_VALUE)) {
                throw IllegalArgumentException("provider does not support unrestricted history range")
            }
            null
        }
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(previous) { pages += it }
        assertNull(present(pages))
        assertTrue(outcome.failed.isNotEmpty())
        assertTrue(pages.flatMap { it.records }.any { it["record_id"] == JsonPrimitive(newId) })
        assertNotEquals(previous.tokenFor("Weight"), outcome.cursor.tokenFor("Weight"))
    }

    @Test fun cancellationDuringGroupDrainStopsWithoutPublishingMembership() = runTest {
        val fake = fake()
        val started = CompletableDeferred<Unit>()
        val never = CompletableDeferred<ChangesResponse>()
        val client = object : HealthConnectClient by fake {
            override suspend fun getChanges(changesToken: String): ChangesResponse {
                started.complete(Unit)
                return never.await()
            }
        }
        val pages = mutableListOf<HealthPage>()
        val pass = async { source(client).sync(HealthCursor()) { pages += it } }
        started.await()
        pass.cancelAndJoin()
        assertTrue(pass.isCancelled)
        assertNull(present(pages))
    }

    @Test fun cancelledHistoryReadDoesNotFallBackOrPublish() = runTest {
        val fake = fake()
        var reads = 0
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> {
            reads++
            throw CancellationException("cancelled read")
        }
        val pages = mutableListOf<HealthPage>()
        var cancelled = false
        try { source(fake).sync(HealthCursor()) { pages += it } }
        catch (e: CancellationException) { cancelled = true }
        assertTrue(cancelled)
        assertEquals(1, reads)
        assertTrue(pages.isEmpty())
    }

    @Test fun dueAuditPreservesPendingExplicitDeletionAndDoesNotUploadUnchangedHistory() = runTest {
        val fake = fake()
        val permissions = fake.permissionController as FakePermissionController
        permissions.revokePermission(history)
        val ids = fake.insertRecords(listOf(
            weight(time = Instant.parse("2020-01-01T00:00:00Z")),
            weight(time = Instant.parse("2020-01-02T00:00:00Z")),
        )).recordIdsList
        val previous = source(fake).sync(HealthCursor()) {}.cursor
        fake.deleteRecords(WeightRecord::class, listOf(ids.first()), emptyList())
        permissions.grantPermission(history)
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(previous) { pages += it }
        assertTrue(outcome.failed.isEmpty())
        assertEquals(1, outcome.deleted)
        assertEquals(0, outcome.upserted)
        assertTrue(pages.all { it.records.isEmpty() })
        assertTrue(ids.first() in pages.first().deletedIds)
        assertEquals(listOf(mapOf("record_id" to JsonPrimitive(ids.last()))), present(pages))
        assertTrue(pages.last().presentKeys != null)
    }

    @Test fun realisticUuidInventoryFitsAndEscapedUnicodeIsBoundedByActualEncodedSize() {
        val inventory = HealthInventory(body, 100_000)
        repeat(100_000) { inventory.add(java.util.UUID(0L, it.toLong()).toString()) }
        assertTrue(inventory.complete)
        assertEquals(100_000, inventory.ids.size)
        val encoded = dev.omnesis.android.transport.dto.OmnesisJson.encodeToString(
            dev.omnesis.android.transport.dto.AnalyticsIngestBody.serializer(),
            dev.omnesis.android.transport.dto.AnalyticsIngestBody("hc_body", emptyList(),
                schema = HealthSchemas.forTable("hc_body"), presentKeys = inventory.page().presentKeys),
        ).toByteArray(Charsets.UTF_8)
        assertTrue(encoded.size < 16 * 1024 * 1024)
        val unicode = HealthInventory(body, 100_000)
        var inserted = 0
        while (unicode.complete && inserted < 20_000) {
            unicode.add("$inserted-" + "漢\"".repeat(100))
            inserted++
        }
        assertFalse(unicode.complete)
        assertTrue(unicode.exceeded)
        assertTrue(inserted > 10_000)
        assertTrue(unicode.ids.isEmpty())
    }

    @Test fun unusableIdAbandonsTheInventoryAsAFailureNotACapacityLimit() {
        val inventory = HealthInventory(body, 100_000)
        inventory.add("x".repeat(257))
        assertFalse(inventory.complete)
        assertFalse(inventory.exceeded)
        assertNotNull(inventory.failureReason)
    }

    @Test fun membershipRemovalsReleaseByteBudgetUnderChurn() {
        val inventory = HealthInventory(body, 100_000)
        repeat(30_000) { index ->
            val id = "$index-" + "漢".repeat(200)
            inventory.add(id)
            inventory.apply(listOf(DeletionChange(id)), "dev.omnesis.android")
        }
        assertTrue(inventory.complete)
        assertTrue(inventory.ids.isEmpty())
    }

    @Test fun clockRollbackAllowsFreshAttemptAndCorruptConfirmationCountsAreClamped() {
        val future = now.plusSeconds(86400).toString()
        val cursor = HealthCursor(presence = mapOf("hc_body" to HealthPresenceState(3, future, future)))
        assertTrue("hc_body" in policy(cursor, now).inventories)
        for ((before, after) in listOf(-100 to 1, Int.MAX_VALUE to 3)) {
            val malformed = HealthCursor(presence = mapOf("hc_body" to HealthPresenceState(confirmations = before)))
            assertEquals(after, policy(malformed, now).acknowledged(malformed, "hc_body")
                .presence["hc_body"]!!.confirmations)
        }
    }

    @Test fun authorizedInventoryUsesExplicitFullTimeBoundsIncludingFutureRecords() = runTest {
        val fake = fake()
        val id = fake.insertRecords(listOf(weight(time = Instant.parse("2035-01-01T00:00:00Z")))).recordIdsList.single()
        var auditedReads = 0
        fake.overrides.readRecords = Stub<ReadRecordsRequest<*>, ReadRecordsResponse<*>> { request ->
            assertEquals(Instant.ofEpochMilli(Long.MIN_VALUE), request.timeRangeFilter.startTime)
            assertEquals(Instant.ofEpochMilli(Long.MAX_VALUE), request.timeRangeFilter.endTime)
            auditedReads++
            null
        }
        val pages = mutableListOf<HealthPage>()
        val outcome = source(fake).sync(HealthCursor()) { pages += it }
        assertTrue(outcome.failed.isEmpty())
        assertEquals(body.size, auditedReads)
        assertEquals(listOf(mapOf("record_id" to JsonPrimitive(id))), present(pages))
    }

    private fun policy(cursor: HealthCursor, at: Instant) =
        HealthPresenceRecovery(cursor, at, 100_000, body, grants)

    @Test fun cadenceIsThreeDailyThenWeeklyIndefinitelyAndLongOfflineStillStartsFresh() {
        var cursor = HealthCursor()
        for (day in listOf(0L, 1L, 2L, 9L, 16L, 100L)) {
            val at = now.plusSeconds(day * 86400)
            val recovery = policy(cursor, at)
            assertTrue("due day $day", "hc_body" in recovery.inventories)
            cursor = recovery.acknowledged(recovery.attempted(cursor, "hc_body"), "hc_body")
            assertFalse("not due an hour later", "hc_body" in policy(cursor, at.plusSeconds(3600)).inventories)
            if (day >= 2L) assertFalse("weekly after burst", "hc_body" in policy(cursor, at.plusSeconds(86400)).inventories)
        }
        val reset = policy(cursor, now).reset(cursor, "hc_body")
        assertEquals(0, reset.presence["hc_body"]!!.confirmations)
        assertNull(reset.presence["hc_body"]!!.completedAt)
        assertEquals(cursor, HealthCursor.fromJsonElement(cursor.toJsonElement()))
    }
}
