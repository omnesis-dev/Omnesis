// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.health

import androidx.health.connect.client.changes.Change
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.response.ChangesResponse
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonObject

internal class HealthInventoryIncompleteException : Exception()
internal class HealthHistoryIncompleteException : Exception("Health Connect history paging made no progress")
internal class HealthInventoryReadException(cause: Exception) : Exception(cause)

/** One bounded, in-memory observation; never persist IDs and replay stale membership. */
internal class HealthInventory(val entries: List<CatalogEntry>, private val maxIds: Int) {
    val ids = LinkedHashSet<String>()
    var complete = true
    var failureReason: String? = null

    /**
     * The table holds more records than one membership claim can carry. That
     * is a property of the data, not a read failure: retrying tomorrow finds
     * the same table, so the sync reports nothing and waits a month instead.
     */
    var exceeded = false
    var token: String? = null
    private val keyColumn = HealthTypeCatalog.deleteKeyColumnFor(entries.first().tableName) ?: "id"
    private var idBytes = 2 // array brackets

    // Analytics ingest accepts 16 MiB. Keys use at most half of that; the
    // source-owned schema and request envelope fit comfortably in the rest.
    private val maxKeyBytes = 8 * 1024 * 1024
    private fun encodedKeyBytes(id: String): Int =
        JsonObject(mapOf(keyColumn to JsonPrimitive(id))).toString().toByteArray(Charsets.UTF_8).size + 1

    private fun remove(id: String) {
        if (ids.remove(id)) idBytes -= encodedKeyBytes(id)
    }

    fun add(id: String) {
        if (!complete) return
        if (id.isEmpty() || id.length > 256) {
            abandon()
            failureReason = "a record has an unusable ID"
            return
        }
        val bytes = encodedKeyBytes(id)
        if (id !in ids && (ids.size >= maxIds || idBytes + bytes > maxKeyBytes)) {
            abandon()
            exceeded = true
        } else if (ids.add(id)) idBytes += bytes
    }

    private fun abandon() {
        complete = false
        ids.clear()
        idBytes = 2
    }

    suspend fun drain(selfPackage: String, getChanges: suspend (String) -> ChangesResponse) {
        var next = token ?: throw HealthInventoryIncompleteException()
        val seen = HashSet<String>()
        while (true) {
            currentCoroutineContext().ensureActive()
            if (!seen.add(next) || seen.size > 1_000) throw HealthInventoryIncompleteException()
            val response = getChanges(next)
            if (response.changesTokenExpired) throw HealthInventoryIncompleteException()
            for (change in response.changes) {
                currentCoroutineContext().ensureActive()
                if (change is UpsertionChange && entries.none { it.recordType.isInstance(change.record) }) {
                    throw HealthInventoryIncompleteException()
                }
            }
            apply(response.changes, selfPackage)
            next = response.nextChangesToken
            if (!response.hasMore) return
        }
    }

    fun page(): HealthPage {
        val table = entries.first().tableName
        val key = HealthTypeCatalog.deleteKeyColumnFor(table) ?: "id"
        return HealthPage(table, HealthSchemas.forTable(table), emptyList(),
            HealthSyncUnit("$table inventory", null),
            presentKeys = ids.map { mapOf(key to JsonPrimitive(it)) },
            observationId = UUID.randomUUID().toString())
    }

    fun apply(changes: List<Change>, selfPackage: String) {
        for (change in changes) when (change) {
            is DeletionChange -> remove(change.recordId)
            is UpsertionChange -> if (change.record.metadata.dataOrigin.packageName == selfPackage) {
                remove(change.record.metadata.id)
            } else add(change.record.metadata.id)
        }
    }
}

/**
 * Absence needs a whole table, including every type sharing its deletion key.
 * The history grant removes Health Connect's fixed pre-grant visibility floor.
 * Three daily observations bootstrap corroboration; weekly observations keep
 * custom absence policies and temporarily ignored claims converging afterward.
 */
internal class HealthPresenceRecovery(
    cursor: HealthCursor,
    private val now: Instant,
    maxIds: Int,
    readable: List<CatalogEntry>,
    granted: Set<String>,
) {
    val inventories: Map<String, HealthInventory> = HealthTypeCatalog.entries.groupBy { it.tableName }
        .filter { (table, entries) ->
            HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY in granted &&
                readable.containsAll(entries) && due(cursor.presence[table])
        }.mapValues { (_, entries) -> HealthInventory(entries, maxIds) }

    fun inventoryFor(entry: CatalogEntry): HealthInventory? = inventories[entry.tableName]
    fun invalidate(entry: CatalogEntry) { inventoryFor(entry)?.complete = false }

    fun authorized(inventory: HealthInventory, granted: Set<String>, categories: Set<HealthCategory>): Boolean =
        HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY in granted && inventory.entries.all { entry ->
            HealthTypeCatalog.readPermissionFor(entry) in granted &&
                (HealthCategory.fromTableName(entry.tableName)?.let { it in categories } ?: true)
        }

    fun reset(cursor: HealthCursor, table: String): HealthCursor = cursor.copy(
        presence = cursor.presence + (table to HealthPresenceState(attemptedAt = cursor.presence[table]?.attemptedAt)),
    )

    fun attempted(cursor: HealthCursor, table: String): HealthCursor {
        val state = cursor.presence[table] ?: HealthPresenceState()
        return cursor.copy(presence = cursor.presence + (table to state.copy(attemptedAt = now.toString())))
    }

    fun acknowledged(cursor: HealthCursor, table: String): HealthCursor {
        val state = cursor.presence[table] ?: HealthPresenceState()
        return cursor.copy(presence = cursor.presence + (table to state.copy(
            confirmations = state.confirmations.coerceIn(0, 3).let { minOf(3, it + 1) }, completedAt = now.toString(),
            exceededAt = null,
        )))
    }

    /** The table outgrew one membership claim; see [HealthInventory.exceeded]. */
    fun exceeded(cursor: HealthCursor, table: String): HealthCursor {
        val state = cursor.presence[table] ?: HealthPresenceState()
        return cursor.copy(presence = cursor.presence + (table to state.copy(exceededAt = now.toString())))
    }

    private fun due(state: HealthPresenceState?): Boolean {
        if (state == null) return true
        fun elapsed(value: String?, interval: Duration): Boolean = value == null || runCatching {
            val previous = Instant.parse(value)
            now.isBefore(previous) || !now.isBefore(previous.plus(interval))
        }.getOrDefault(true)
        // A failed/incomplete scan retries daily rather than consuming history
        // every background tick. A completed observation follows its own cadence.
        // A table too large for one claim stays too large: reading its whole
        // history again only to stop at the limit is retried monthly, in case
        // records were removed.
        return elapsed(state.attemptedAt, Duration.ofDays(1)) &&
            elapsed(state.exceededAt, Duration.ofDays(30)) &&
            elapsed(state.completedAt, Duration.ofDays(if (state.confirmations < 3) 1 else 7))
    }
}
