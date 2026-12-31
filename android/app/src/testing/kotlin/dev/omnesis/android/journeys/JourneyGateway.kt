// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import androidx.test.platform.app.InstrumentationRegistry
import dev.omnesis.android.transport.tls.LeafCertPinner
import java.net.URI
import java.net.URLEncoder
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The synthetic gateway a journey drives the app against. The tests of this module and of
 * `:sign-in-tests` compile it.
 *
 * The script that runs the tests boots it on the host and passes its
 * address as the emulator reaches it (`10.0.2.2`), its admin token and its TLS
 * leaf fingerprint as instrumentation arguments. The token belongs to that
 * throwaway gateway only. The helper talks to the gateway directly to set a
 * journey up — minting a pairing code, reading back what the app did — and
 * never stands in for the app itself.
 */
class JourneyGateway private constructor(
    val url: String,
    private val token: String,
    val fingerprint: String,
) {
    private val pinner = LeafCertPinner(fingerprint)
    private val http = OkHttpClient.Builder()
        .sslSocketFactory(pinner.socketFactory, pinner.trustManager)
        .hostnameVerifier(pinner.hostnameVerifier)
        .callTimeout(45, TimeUnit.SECONDS)
        .build()

    /** `host:port` as the pairing confirmation sheet shows it. */
    val hostAndPort: String
        get() = URI(url).let { "${it.host}:${it.port}" }

    /** Mints a one-time Android pairing code and returns it with the QR payload the gateway would show. */
    fun mintPairing(deviceName: String): Pairing {
        val pending = post(
            "/admin/devices/pair",
            buildJsonObject {
                put("kind", "android")
                put("name", deviceName)
            },
        )
        val code = pending.string("pairingCode")
        val qr = post(
            "/admin/devices/pair-qr",
            buildJsonObject {
                put("pairingCode", code)
                put("gatewayUrl", url)
                put("trustMode", "pinned-leaf")
            },
        )
        return Pairing(code = code, payload = qr.string("qrPayload"))
    }

    /** Whether the gateway lists a device of [kind] with this name. */
    fun hasDevice(name: String, kind: String): Boolean {
        val items: JsonArray = request(Request.Builder().url("$url/admin/devices").get())["items"]?.jsonArray
            ?: return false
        return items.any { item ->
            val device = item.jsonObject
            device["name"]?.jsonPrimitive?.content == name && device["kind"]?.jsonPrimitive?.content == kind
        }
    }

    /** Switches Image Understanding in Omnesis Lab, which only an experimental gateway has. */
    fun setImageUnderstanding(on: Boolean) {
        val body = buildJsonObject { put("enabled", on) }.toString().toRequestBody(JSON)
        request(Request.Builder().url("$url/admin/lab/imageUnderstanding").put(body))
    }

    /** The documents the app's Photos source has on the gateway, by the photo's id in MediaStore. */
    fun photoDocuments(): Map<String, PhotoDocument> {
        val recent = request(Request.Builder().url("$url/sources/photos:local/recent?limit=100").get())["documents"]?.jsonArray
        val ids = recent.orEmpty().map { it.jsonObject.string("id") }
        if (ids.isEmpty()) return emptyMap()
        val documents = post("/documents/bulk", buildJsonObject { put("ids", JsonArray(ids.map(::JsonPrimitive))) })["docs"]!!.jsonObject
        return documents.values.map { it.jsonObject }.associate { document ->
            document.string("external_id") to PhotoDocument(document.string("id"), hasCopy = "preview" in document)
        }
    }

    /** The small copy of a photo, as the gateway serves it to every client. */
    fun photoCopy(document: PhotoDocument): ByteArray =
        http.newCall(authorized(Request.Builder().url("$url/documents/${document.id}/preview").get())).execute().use { response ->
            check(response.isSuccessful) { "The gateway answered a photo's copy with HTTP ${response.code}" }
            check(response.header("Content-Type") == "image/jpeg") { "The copy is ${response.header("Content-Type")}" }
            response.body!!.bytes()
        }

    /**
     * Deletes what the last library snapshots left out now, not at the sweep's own next turn.
     * A sweep takes turns between documents and structured rows, so it runs twice.
     */
    fun sweepAbsentDocuments() = repeat(2) { post("/admin/background/run/absence.sweep", buildJsonObject {}) }

    /** Deletes every agent conversation, so the app opens on an empty Ask screen. */
    fun deleteAllConversations() {
        val listed = request(Request.Builder().url("$url/agent/conversations").get())["conversations"]?.jsonArray.orEmpty()
        listed.forEach { request(Request.Builder().url("$url/agent/conversations/${it.jsonObject.string("id")}").delete()) }
    }

    data class PhotoDocument(val id: String, val hasCopy: Boolean)

    /** Removes a source and waits until nothing of it is left; one that is not there is fine. */
    fun removeSource(id: String) {
        val path = "$url/admin/sources"
        fun JsonObject.lists(name: String) = this[name]?.jsonArray.orEmpty().any { it.jsonObject["id"]?.jsonPrimitive?.content == id }
        fun inventory() = request(Request.Builder().url(path).get())
        if (inventory().lists("items")) request(Request.Builder().url("$path/${URLEncoder.encode(id, "UTF-8")}").delete())
        val deadline = System.currentTimeMillis() + 60_000
        while (inventory().let { it.lists("items") || it.lists("pendingRemovals") }) {
            check(System.currentTimeMillis() < deadline) { "$id was not removed" }
            Thread.sleep(500)
        }
    }

    fun notesWithAnnotation(text: String): List<String> =
        request(Request.Builder().url("$url/notes/history").get()).getValue("entries").jsonArray
            .map { it.jsonObject }.filter { it["text"]?.jsonPrimitive?.content == text }
            .map { it.string("id") }

    fun finalShareReceipt(id: String): List<JsonObject>? {
        val receipt = request(Request.Builder().url("$url/notes/share/$id").get())
        if (receipt.string("status") == "pending") return null
        return receipt.getValue("items").jsonArray.map { it.jsonObject }
    }

    fun originalStatus(id: String, index: Int): Int {
        val request = Request.Builder().url("$url/notes/share/$id/original/$index")
            .header("Authorization", "Bearer $token").build()
        return http.newCall(request).execute().use { it.code }
    }

    fun indexedNoteTitle(term: String): String? =
        request(Request.Builder().url("$url/documents/search?q=$term").get()).getValue("results").jsonArray
            .firstOrNull { it.jsonObject.string("source_id") == "omnesis-notes" }?.jsonObject?.string("title")

    /** Whether the gateway lists a source, which one being removed no longer is. */
    fun hasSource(id: String): Boolean =
        request(Request.Builder().url("$url/admin/sources").get())["items"]?.jsonArray.orEmpty()
            .any { it.jsonObject["id"]?.jsonPrimitive?.content == id }

    /** What the gateway warns of about a source and about each device that feeds it. */
    fun noticeKinds(sourceId: String): List<String> {
        val status = syncStatus(sourceId)
        return (listOf(status) + status["members"]?.jsonArray.orEmpty().map { it.jsonObject })
            .flatMap { it["notices"]?.jsonArray.orEmpty() }
            .map { it.jsonObject.string("kind") }
    }

    /** When a source was last looked at, as the device that reads it reported; null before a first report. */
    fun checkedThrough(sourceId: String): Instant? {
        if (!hasSource(sourceId)) return null
        return syncStatus(sourceId)["currency"]?.jsonObject?.get("checkedThrough")?.jsonPrimitive?.contentOrNull?.let(Instant::parse)
    }

    private fun syncStatus(sourceId: String): JsonObject =
        request(Request.Builder().url("$url/admin/sync/status/${URLEncoder.encode(sourceId, "UTF-8")}").get())

    data class Pairing(val code: String, val payload: String)

    private fun post(path: String, body: JsonObject): JsonObject =
        request(Request.Builder().url("$url$path").post(body.toString().toRequestBody(JSON)))

    private fun request(builder: Request.Builder): JsonObject {
        val request = authorized(builder)
        http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            check(response.isSuccessful) { "The gateway answered ${request.url.encodedPath} with HTTP ${response.code}: $text" }
            return Json.parseToJsonElement(text).jsonObject
        }
    }

    private fun authorized(builder: Request.Builder): Request = builder.header("Authorization", "Bearer $token").build()

    private fun JsonObject.string(key: String): String =
        checkNotNull(this[key]?.jsonPrimitive?.content) { "The gateway's answer has no $key" }

    companion object {
        private val JSON = "application/json".toMediaType()

        /**
         * Reads the instrumentation arguments the journey script supplies. A run
         * without them fails rather than skipping: a silent skip would read as a pass.
         */
        fun fromInstrumentationArguments(): JourneyGateway {
            val args = InstrumentationRegistry.getArguments()
            fun required(name: String): String = checkNotNull(args.getString(name)?.takeIf(String::isNotBlank)) {
                "Instrumentation argument $name is missing. Run these tests through scripts/run-mobile-journeys.sh or scripts/run-android-e2e.sh."
            }
            return JourneyGateway(
                url = required("journeyGatewayUrl").trimEnd('/'),
                token = required("journeyToken"),
                fingerprint = required("journeyFingerprint").lowercase(),
            )
        }
    }
}
