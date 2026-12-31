// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

import dev.omnesis.android.transport.dto.DocumentPreview
import dev.omnesis.android.transport.http.GatewayHttp
import dev.omnesis.android.transport.http.await
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl

/**
 * Reads document pictures (`GET /documents/:id/preview`) over the paired
 * session's own HTTP client, and keeps them in a [DocumentPreviewCache].
 *
 * A cached picture is served without a request once this loader has checked it
 * for the same `capturedAt`. Otherwise the loader asks again with the cached
 * ETag, so an unchanged picture costs a 304. A 404 drops the cached picture.
 * When the gateway cannot be reached or answers with a server error, the
 * cached picture is still served.
 *
 * The picture's url must resolve to the paired gateway's own origin: the
 * bearer token is never sent anywhere else.
 */
class DocumentPreviewLoader(
    private val http: GatewayHttp,
    private val cache: DocumentPreviewCache,
) {
    private val validated = ConcurrentHashMap<String, String>()
    private val locks = Array(LOCK_STRIPES) { Mutex() }

    /** The encoded picture [preview] names. */
    suspend fun imageData(preview: DocumentPreview): ByteArray {
        val url = resolvePreviewUrl(preview.url, http.baseUrl)
            ?: throw GatewayException.InvalidResponse("preview is not on this gateway")
        val key = DocumentPreviewCache.key(http.baseUrl.toString(), preview.url)
        // One request at a time per picture: a second view waits and is then served from the cache.
        return locks[Math.floorMod(key.hashCode(), LOCK_STRIPES)].withLock { load(url, key, preview.capturedAt) }
    }

    private suspend fun load(url: HttpUrl, key: String, capturedAt: String): ByteArray {
        val generation = cache.generation
        val cached = withContext(Dispatchers.IO) { cache.entry(key) }
        if (cached != null && validated[key] == capturedAt) return cached.data

        val request = http.newRequest(url)
            .header("Accept", "image/webp, image/jpeg;q=0.9, image/*;q=0.8")
            .apply { cached?.etag?.let { header("If-None-Match", it) } }
            .get()
            .build()
        return withContext(Dispatchers.IO) {
            val response = try {
                http.client.newCall(request).await()
            } catch (e: IOException) {
                return@withContext cached?.data ?: throw GatewayException.Network(e)
            }
            response.use {
                when {
                    it.code == 304 && cached != null -> {
                        validated[key] = capturedAt
                        cached.data
                    }
                    it.isSuccessful -> {
                        val bytes = try {
                            it.body?.bytes() ?: ByteArray(0)
                        } catch (e: IOException) {
                            return@use cached?.data ?: throw GatewayException.Network(e)
                        }
                        if (bytes.isEmpty()) throw GatewayException.InvalidResponse("empty preview")
                        cache.store(key, DocumentPreviewCache.Entry(bytes, it.header("ETag")), generation)
                        validated[key] = capturedAt
                        bytes
                    }
                    it.code == 401 -> throw GatewayException.Unauthorized()
                    it.code == 403 -> throw GatewayException.Forbidden()
                    it.code == 404 -> {
                        validated.remove(key)
                        cache.remove(key)
                        throw GatewayException.NotFound()
                    }
                    it.code >= 500 && cached != null -> cached.data
                    else -> throw GatewayException.ServerError(it.code, null)
                }
            }
        }
    }

    private companion object {
        const val LOCK_STRIPES = 32
    }
}

/** [path] on the gateway at [base], or null when it names any other scheme, host or port. */
internal fun resolvePreviewUrl(path: String, base: HttpUrl): HttpUrl? {
    if (path.isBlank()) return null
    return base.resolve(path)?.takeIf { it.scheme == base.scheme && it.host == base.host && it.port == base.port }
}

/**
 * Memory and disk cache for document pictures, keyed by gateway and path.
 * Both layers are bounded and drop what was used longest ago first. The
 * pictures come from the owner's own data, so [directory] is app-private and
 * outside device backups; [clear] forgets everything on unpairing.
 */
class DocumentPreviewCache(
    private val directory: File?,
    private val memoryLimit: Int = 24 * 1024 * 1024,
    private val diskLimit: Long = 96L * 1024 * 1024,
) {
    class Entry(val data: ByteArray, val etag: String?)

    private val memory = LinkedHashMap<String, Entry>(16, 0.75f, true)
    private var memoryBytes = 0

    /** Moves on every [clear], so a read that started before it cannot put its picture back. */
    @get:Synchronized
    var generation: Int = 0
        private set

    @Synchronized
    fun entry(key: String): Entry? {
        memory[key]?.let { return it }
        val file = imageFile(key)?.takeIf { it.isFile } ?: return null
        val entry = runCatching {
            Entry(file.readBytes(), etagFile(key)?.takeIf { it.isFile }?.readText()?.ifBlank { null })
        }.getOrNull()?.takeIf { it.data.isNotEmpty() } ?: return null
        file.setLastModified(System.currentTimeMillis())
        remember(key, entry)
        return entry
    }

    /** Keeps [entry], unless the cache was cleared after [asOf] was read. */
    @Synchronized
    fun store(key: String, entry: Entry, asOf: Int = generation) {
        if (asOf != generation) return
        remember(key, entry)
        val image = imageFile(key) ?: return
        runCatching {
            directory?.mkdirs()
            // The old ETag goes first and the new one last, so an interrupted write never pairs a picture with another's ETag.
            etagFile(key)?.delete()
            val partial = File(directory, "$key.part")
            partial.writeBytes(entry.data)
            check(partial.renameTo(image)) { "could not move the picture into place" }
            entry.etag?.let { etagFile(key)?.writeText(it) }
            trimDisk()
        }
    }

    @Synchronized
    fun remove(key: String) {
        memory.remove(key)?.let { memoryBytes -= it.data.size }
        imageFile(key)?.delete()
        etagFile(key)?.delete()
    }

    @Synchronized
    fun clear() {
        generation++
        memory.clear()
        memoryBytes = 0
        directory?.deleteRecursively()
    }

    private fun remember(key: String, entry: Entry) {
        memory.put(key, entry)?.let { memoryBytes -= it.data.size }
        memoryBytes += entry.data.size
        val oldest = memory.entries.iterator()
        while (memoryBytes > memoryLimit && memory.size > 1 && oldest.hasNext()) {
            memoryBytes -= oldest.next().value.data.size
            oldest.remove()
        }
    }

    private fun trimDisk() {
        val images = directory?.listFiles { file -> file.name.endsWith(IMAGE_SUFFIX) } ?: return
        var total = images.sumOf { it.length() }
        for (file in images.sortedBy { it.lastModified() }) {
            if (total <= diskLimit) return
            total -= file.length()
            file.delete()
            etagFile(file.name.removeSuffix(IMAGE_SUFFIX))?.delete()
        }
    }

    private fun imageFile(key: String): File? = directory?.let { File(it, "$key$IMAGE_SUFFIX") }

    private fun etagFile(key: String): File? = directory?.let { File(it, "$key.etag") }

    companion object {
        private const val IMAGE_SUFFIX = ".img"

        fun key(gateway: String, path: String): String =
            MessageDigest.getInstance("SHA-256").digest("$gateway|$path".toByteArray())
                .joinToString("") { "%02x".format(it) }
    }
}
