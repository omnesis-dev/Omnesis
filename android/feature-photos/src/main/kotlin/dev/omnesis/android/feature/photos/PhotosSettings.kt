// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.feature.photos

import dev.omnesis.android.transport.PushRefusalLedger
import java.time.Instant
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Abstract string key/value store backing [PhotosSettings]. SharedPreferences
 * conforms in production (see `di/PhotosModule`); tests inject an
 * [InMemoryKeyValueStore].
 */
interface KeyValueStore {
    fun get(key: String): String?

    /** Stores [value] under [key]; null removes the entry. */
    fun put(key: String, value: String?)
}

/** In-memory backing for tests. */
class InMemoryKeyValueStore(
    initial: Map<String, String> = emptyMap(),
) : KeyValueStore {
    private val values = initial.toMutableMap()

    override fun get(key: String): String? = synchronized(values) { values[key] }

    override fun put(key: String, value: String?) {
        synchronized(values) {
            if (value == null) values.remove(key) else values[key] = value
        }
    }
}

/** What sending small copies waits for. */
enum class PhotoCopyWait { WIFI, STORAGE, BUSY, UNREACHABLE, NOT_KEPT }

/** How many of the photos the gateway has a document for also have their small copy there. */
data class PhotoCopyProgress(val sent: Int, val total: Int, val wait: PhotoCopyWait? = null)

/**
 * Per-user Photos preferences. Survives app relaunches (SharedPreferences in
 * production) but is wiped on uninstall.
 *
 * The main pieces of state:
 *  1. [photosEnabled] — the user has opted in to Photos syncing. Drives
 *     whether the gateway registers a `photos:local` source row and whether
 *     the sync worker + media-observer job run at all.
 *  2. [lastReconcileAt] — when the whole-library reconcile snapshot last
 *     ran. Throttled to at most once/day (see `PhotosSyncCoordinator`) since
 *     a photo library is orders of magnitude larger than, say, a call log —
 *     sending every current asset id on every sync pass would be real cost.
 *  3. [copiesEnabled] — the user also lets small copies of the photos be kept
 *     on the gateway, so they can be found by what they show. Off by default;
 *     without it only extracted text and details are sent. Turning Photos off
 *     takes this consent back too, so turning it on again never resumes it.
 */
class PhotosSettings(private val store: KeyValueStore) {

    object Keys {
        const val ENABLED = "omnesis.photos.enabled"
        const val PERMISSION_PERMANENTLY_DENIED = "omnesis.photos.permissionPermanentlyDenied"
        const val LAST_RECONCILE_AT = "omnesis.photos.lastReconcileAt"
        const val PUSH_PREFIX = "omnesis.photos.push"
        const val ACCESS = "omnesis.photos.access"
        const val ACCESS_GENERATION = "omnesis.photos.accessGeneration"
        const val SELECTION = "omnesis.photos.selection"
        const val COPIES_ENABLED = "omnesis.photos.copiesEnabled"
        const val COPIES_SINCE = "omnesis.photos.copiesSince"
        const val COPIES_HOLD_UNTIL = "omnesis.photos.copiesHoldUntil"
        const val COPIES_PROGRESS = "omnesis.photos.copiesProgress"
        const val COPIES_MAY_EXIST = "omnesis.photos.copiesMayExist"
        const val COPIES_DELETION_PENDING = "omnesis.photos.copiesDeletionPending"
    }

    /**
     * Refusals counted against the backfill page the sync is stuck on, and the
     * record of the pages it gave up on. The unit is the cursor position the
     * page started from, which moves only when a page gets through.
     */
    val pushRefusals = PushRefusalLedger(
        sourceId = PhotosSyncCoordinator.SOURCE_ID,
        keyPrefix = Keys.PUSH_PREFIX,
        read = store::get,
        write = store::put,
    )

    var photosEnabled: Boolean
        get() = store.get(Keys.ENABLED) == "true"
        set(value) {
            store.put(Keys.ENABLED, value.toString())
            if (!value) copiesEnabled = false
        }

    var permissionPermanentlyDenied: Boolean
        get() = store.get(Keys.PERMISSION_PERMANENTLY_DENIED) == "true"
        set(value) = store.put(Keys.PERMISSION_PERMANENTLY_DENIED, value.toString())

    fun recordPermissionResult(primaryGranted: Boolean, permanentlyDenied: Boolean) {
        permissionPermanentlyDenied = !primaryGranted && permanentlyDenied
    }

    fun observePermission(primaryGranted: Boolean) {
        if (primaryGranted) permissionPermanentlyDenied = false
    }

    var lastReconcileAt: Instant?
        get() = instant(Keys.LAST_RECONCILE_AT)
        set(value) = store.put(Keys.LAST_RECONCILE_AT, value?.toString())

    var copiesEnabled: Boolean
        get() = store.get(Keys.COPIES_ENABLED) == "true"
        set(value) = store.put(Keys.COPIES_ENABLED, value.toString())

    /** Photos added before this are the backlog, whose copies wait for an unmetered network. */
    var copiesSince: Instant?
        get() = instant(Keys.COPIES_SINCE)
        set(value) = store.put(Keys.COPIES_SINCE, value?.toString())

    /** The gateway asked for no more copies before this. */
    var copiesHoldUntil: Instant?
        get() = instant(Keys.COPIES_HOLD_UNTIL)
        set(value) = store.put(Keys.COPIES_HOLD_UNTIL, value?.toString())

    /** Copies were sent to the gateway and not deleted since, whether or not the setting is still on. */
    var copiesMayExist: Boolean
        get() = store.get(Keys.COPIES_MAY_EXIST) == "true"
        set(value) = store.put(Keys.COPIES_MAY_EXIST, value.toString())

    /** The user asked for the copies to be deleted, and the gateway has not confirmed it yet. */
    val copiesDeletionPending: Boolean
        get() = store.get(Keys.COPIES_DELETION_PENDING) == "true"

    private val _copyProgress = MutableStateFlow(storedCopyProgress())

    /** How far sending has got, as of the last run; null before the first. */
    val copyProgress: StateFlow<PhotoCopyProgress?> = _copyProgress.asStateFlow()

    /** [keep] also stores it, for the next launch to start from. */
    fun reportCopyProgress(progress: PhotoCopyProgress?, keep: Boolean = true) {
        _copyProgress.value = progress
        if (keep) store.put(Keys.COPIES_PROGRESS, progress?.let { "${it.sent} ${it.total} ${it.wait ?: ""}" })
    }

    private fun storedCopyProgress(): PhotoCopyProgress? {
        val fields = store.get(Keys.COPIES_PROGRESS)?.split(' ') ?: return null
        val sent = fields.getOrNull(0)?.toIntOrNull() ?: return null
        val total = fields.getOrNull(1)?.toIntOrNull() ?: return null
        return PhotoCopyProgress(sent, total, PhotoCopyWait.entries.firstOrNull { it.name == fields.getOrNull(2) })
    }

    /** Start keeping small copies: every photo already in the library is backlog. */
    fun turnOnCopies(now: Instant) {
        copiesSince = now
        copiesHoldUntil = null
        store.put(Keys.COPIES_DELETION_PENDING, null)
        reportCopyProgress(null)
        copiesEnabled = true
    }

    /** Stop keeping small copies. A deletion asked for stays owed until [copiesDeleted]. */
    fun turnOffCopies(delete: Boolean) {
        copiesEnabled = false
        if (delete) store.put(Keys.COPIES_DELETION_PENDING, "true")
    }

    /** The gateway holds no copies from this phone any more. */
    fun copiesDeleted() {
        store.put(Keys.COPIES_DELETION_PENDING, null)
        copiesMayExist = false
        reportCopyProgress(null)
    }

    private fun instant(key: String): Instant? =
        store.get(key)?.let { runCatching { Instant.parse(it) }.getOrNull() }

    val accessGeneration: Long
        get() = store.get(Keys.ACCESS_GENERATION)?.toLongOrNull() ?: 0L

    /** Monotonic epoch: a LIMITED/DENIED -> FULL expansion requires a complete re-baseline. */
    @Synchronized
    fun observeAccess(access: PhotosAccess): Long {
        val previous = store.get(Keys.ACCESS)?.let { runCatching { PhotosAccess.valueOf(it) }.getOrNull() }
        var generation = accessGeneration
        if (previous != PhotosAccess.FULL && access == PhotosAccess.FULL) {
            generation += 1
            store.put(Keys.ACCESS_GENERATION, generation.toString())
            lastReconcileAt = null
        }
        if (access == PhotosAccess.FULL) store.put(Keys.SELECTION, EVERY_PHOTO)
        store.put(Keys.ACCESS, access.name)
        return generation
    }

    /**
     * Takes note of [ids], every photo a LIMITED grant lets this phone read. A photo added to the
     * choice can be older than those already gone through, where no cursor would look again, so a
     * choice that gained one requires a complete re-baseline, as a FULL expansion does. After FULL
     * access, whatever is chosen was within the cursor's reach already.
     */
    @Synchronized
    fun observeSelection(ids: Collection<String>) {
        val before = store.get(Keys.SELECTION)
        val known = before?.split(' ')?.toSet().orEmpty()
        val selection = ids.joinToString(" ")
        if (selection != before) store.put(Keys.SELECTION, selection)
        if (before != EVERY_PHOTO && ids.any { it !in known }) store.put(Keys.ACCESS_GENERATION, (accessGeneration + 1).toString())
    }

    /** Wipe every setting — called on unpair so a fresh pairing starts from defaults. */
    fun reset() {
        store.put(Keys.ENABLED, null)
        store.put(Keys.PERMISSION_PERMANENTLY_DENIED, null)
        store.put(Keys.LAST_RECONCILE_AT, null)
        store.put(Keys.ACCESS, null)
        store.put(Keys.ACCESS_GENERATION, null)
        store.put(Keys.SELECTION, null)
        store.put(Keys.COPIES_ENABLED, null)
        store.put(Keys.COPIES_SINCE, null)
        store.put(Keys.COPIES_HOLD_UNTIL, null)
        store.put(Keys.COPIES_MAY_EXIST, null)
        store.put(Keys.COPIES_DELETION_PENDING, null)
        reportCopyProgress(null)
        pushRefusals.clear()
    }

    private companion object {
        /** Stands for the selection while access is FULL. */
        const val EVERY_PHOTO = "every"
    }
}
