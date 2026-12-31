// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.http

import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.OmnesisJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.time.Duration
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resumeWithException

@PublishedApi
internal val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

/**
 * Suspends until the OkHttp call completes; cancels the call on coroutine cancellation.
 *
 * A reply that arrives as the caller goes away is closed here, since nobody else can. Read the
 * reply with [read], which closes it too.
 */
suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) = cont.resume(response) { _, unread, _ ->
            // Closing can touch the socket, and this may run on the caller's thread, often Main.
            Dispatchers.IO.dispatch(EmptyCoroutineContext, Runnable { unread.close() })
        }
        override fun onFailure(call: Call, e: IOException) {
            if (cont.isActive) cont.resumeWithException(e)
        }
    })
    cont.invokeOnCancellation { runCatching { cancel() } }
}

/**
 * Hands the reply to [body] off the caller's thread, since reading blocks, and closes it whatever
 * happens. A caller cancelled before the read begins still gets here, so the reply cannot be left open.
 */
internal suspend fun <T> Response.read(body: (Response) -> T): T {
    val caller = currentCoroutineContext()
    return withContext(NonCancellable + Dispatchers.IO) {
        use {
            caller.ensureActive()
            body(it)
        }
    }
}

/**
 * Minimal HTTP engine bound to one paired gateway: a single [OkHttpClient] (pinned
 * or not), a base URL, and an optional bearer token. Mirrors the iOS clients'
 * `dispatch` helper — it owns auth-header injection and uniform error mapping so
 * every typed client maps failures to [GatewayException] identically.
 */
class GatewayHttp(
    val client: OkHttpClient,
    val baseUrl: HttpUrl,
    val token: String?,
    val pairingGeneration: String? = null,
) {
    constructor(
        client: OkHttpClient,
        baseUrl: String,
        token: String?,
        pairingGeneration: String? = null,
    ) : this(
        client,
        requireNotNull(baseUrl.toHttpUrlOrNull()) { "invalid gateway URL: $baseUrl" },
        token,
        pairingGeneration,
    )

    fun urlFor(path: String, query: Map<String, String> = emptyMap()): HttpUrl {
        return urlForSegments(path.trim('/').split('/').filter { it.isNotEmpty() }, query)
    }

    /** Builds a URL from already-separated raw path segments, encoding each segment exactly once. */
    fun urlForSegments(segments: List<String>, query: Map<String, String> = emptyMap()): HttpUrl {
        val builder = baseUrl.newBuilder()
        segments.forEach { builder.addPathSegment(it) }
        query.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        return builder.build()
    }

    fun newRequest(url: HttpUrl): Request.Builder {
        val b = Request.Builder().url(url).header("Accept", "application/json")
        token?.let { b.header("Authorization", "Bearer $it") }
        pairingGeneration?.let { b.header("Omnesis-Pairing-Generation", it) }
        return b
    }

    /**
     * Executes a request, returning the body string on 2xx or throwing a typed error.
     * [callClient] defaults to this engine's client; a caller that needs different
     * timeouts passes one derived from it with `client.newBuilder()`, which keeps the
     * pinning and the connection pool. [readOnly] explicitly permits connection
     * recovery for a POST endpoint that only reads. Recovery stays inside the
     * existing OkHttp call budget and cancellation, with no application retry loop.
     */
    suspend fun execute(request: Request, callClient: OkHttpClient = client, readOnly: Boolean = false): String {
        // A gateway may close an idle pooled connection before our next read.
        // Let OkHttp recover safe reads within the same call budget and cancellation;
        // POST reads opt in explicitly; keep the caller's policy for mutations.
        val requestClient = if (!callClient.retryOnConnectionFailure && (readOnly || request.method in setOf("GET", "HEAD"))) {
            callClient.newBuilder().retryOnConnectionFailure(true).build()
        } else callClient
        val response = try {
            requestClient.newCall(request).await()
        } catch (e: IOException) {
            throw GatewayException.Network(e)
        }
        return response.read {
            val body = try {
                it.body?.string().orEmpty()
            } catch (e: IOException) {
                // Preserve known auth failures. Other refusals can depend on an envelope
                // code, so never turn a truncated response into a permanent verdict.
                when {
                    it.isSuccessful -> throw GatewayException.Network(e)
                    it.code == 401 || it.code == 403 -> ""
                    else -> throw IOException("Gateway error response was interrupted", e)
                }
            }
            if (it.isSuccessful) {
                body
            } else {
                val envelope = parseErrorEnvelope(body)
                throw when (it.code) {
                    401 -> GatewayException.Unauthorized()
                    403 -> GatewayException.Forbidden(envelope?.message, envelope?.code)
                    404 -> GatewayException.NotFound(envelope?.message)
                    else ->
                        GatewayException.ServerError(
                            it.code,
                            envelope?.message ?: body,
                            envelope?.code,
                            envelope?.detail,
                            envelope?.userMessage,
                            it.header("Retry-After")?.trim()?.toLongOrNull()?.takeIf { seconds -> seconds >= 0 },
                        )
                }
            }
        }
    }
}

/** The parts of the gateway's error envelope that callers act on: `error`, `code`, `detail` and the optional `message` sentence. */
private class ErrorEnvelope(val message: String, val code: String?, val detail: JsonElement?, val userMessage: String?)

/**
 * Read `{ "error": …, "code": … }` out of an error response, or null when the
 * body is not that envelope — a proxy's HTML, a truncated read, an empty body.
 * A null result leaves the raw body in place: no less useful than before, and
 * never mistaken for a message the gateway wrote.
 */
private fun parseErrorEnvelope(body: String): ErrorEnvelope? =
    runCatching {
        val obj = OmnesisJson.parseToJsonElement(body).jsonObject
        val message = obj["error"]?.jsonPrimitive?.content?.trim()
        if (message.isNullOrEmpty()) return@runCatching null
        ErrorEnvelope(
            message,
            obj["code"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() },
            obj["detail"]?.takeUnless { it is JsonNull },
            (obj["message"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.takeIf { it.isNotEmpty() },
        )
    }.getOrNull()

/** Decodes a JSON body into [T], wrapping failures as [GatewayException.Decoding]. */
inline fun <reified T> decodeBody(body: String): T =
    try {
        OmnesisJson.decodeFromString<T>(body)
    } catch (e: Exception) {
        throw GatewayException.Decoding("failed to decode ${T::class.simpleName}", e)
    }

suspend inline fun <reified T> GatewayHttp.getJson(
    path: String,
    query: Map<String, String> = emptyMap(),
): T = decodeBody(execute(newRequest(urlFor(path, query)).get().build()))

/** GET whose dynamic values remain one encoded path segment and whose response must not be cached. */
suspend inline fun <reified T> GatewayHttp.getPrivateJson(
    segments: List<String>,
    query: Map<String, String> = emptyMap(),
    headers: Map<String, String> = emptyMap(),
): T = decodeBody(
    execute(
        newRequest(urlForSegments(segments, query))
            .header("Cache-Control", "no-store")
            .apply { headers.forEach { (name, value) -> header(name, value) } }
            .get()
            .build(),
    ),
)

/**
 * GET of a binary file (an image) by raw path segments, returning its bytes on 2xx. Failures map
 * to [GatewayException] as every other call does, without reading a binary body as an envelope.
 * [noStore] keeps private bytes out of every cache on the way.
 */
suspend fun GatewayHttp.getBytes(segments: List<String>, accept: String, noStore: Boolean = false): ByteArray {
    val request = newRequest(urlForSegments(segments))
        .header("Accept", accept)
        .apply { if (noStore) header("Cache-Control", "no-store") }
        .get()
        .build()
    val response = try {
        client.newCall(request).await()
    } catch (e: IOException) {
        throw GatewayException.Network(e)
    }
    return response.read {
        when {
            it.isSuccessful -> it.body?.bytes() ?: ByteArray(0)
            it.code == 401 -> throw GatewayException.Unauthorized()
            it.code == 403 -> throw GatewayException.Forbidden()
            it.code == 404 -> throw GatewayException.NotFound()
            else -> throw GatewayException.ServerError(it.code, null)
        }
    }
}

suspend inline fun <reified B, reified T> GatewayHttp.postJson(path: String, body: B): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlFor(path)).post(payload).build()))
}

/** JSON POST with query parameters encoded separately from the path. */
suspend inline fun <reified B, reified T> GatewayHttp.postJson(
    path: String,
    query: Map<String, String>,
    body: B,
): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlFor(path, query)).post(payload).build()))
}

/** JSON POST with dynamic raw path segments encoded exactly once. */
suspend inline fun <reified B, reified T> GatewayHttp.postJsonSegments(
    segments: List<String>,
    body: B,
): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlForSegments(segments)).post(payload).build()))
}

/** Read-only JSON POST; callers must verify the endpoint cannot change saved state. */
suspend inline fun <reified B, reified T> GatewayHttp.postReadJsonSegments(
    segments: List<String>,
    body: B,
): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlForSegments(segments)).post(payload).build(), readOnly = true))
}

/** POST with an empty `{}` body (matches the iOS source-action calls); discards the response. */
suspend fun GatewayHttp.post(path: String) {
    execute(newRequest(urlFor(path)).post("{}".toRequestBody(JSON_MEDIA)).build())
}

/** JSON POST with a static path, discarding the response. */
suspend inline fun <reified B> GatewayHttp.postJsonDiscarding(path: String, body: B) {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    execute(newRequest(urlFor(path)).post(payload).build())
}

/** POST with an empty `{}` body, decoding the response into [T]. */
suspend inline fun <reified T> GatewayHttp.postEmpty(path: String, query: Map<String, String> = emptyMap()): T =
    decodeBody(execute(newRequest(urlFor(path, query)).post("{}".toRequestBody(JSON_MEDIA)).build()))

/**
 * Empty-body POST with dynamic raw path segments, discarding the response.
 *
 * For routes that answer 2xx with nothing meaningful — a decode into a typed shape would
 * fail on an empty body and there is nothing to read anyway.
 */
suspend fun GatewayHttp.postSegments(segments: List<String>) {
    execute(newRequest(urlForSegments(segments)).post("{}".toRequestBody(JSON_MEDIA)).build())
}

/** JSON POST with dynamic raw path segments, discarding the response. */
suspend inline fun <reified B> GatewayHttp.postJsonSegmentsDiscarding(
    segments: List<String>,
    body: B,
    query: Map<String, String> = emptyMap(),
) {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    execute(newRequest(urlForSegments(segments, query)).post(payload).build())
}

/** Empty-body POST with dynamic raw path segments encoded exactly once. */
suspend inline fun <reified T> GatewayHttp.postEmptySegments(segments: List<String>): T =
    decodeBody(
        execute(
            newRequest(urlForSegments(segments))
                .post("{}".toRequestBody(JSON_MEDIA))
                .build(),
        ),
    )

suspend inline fun <reified B, reified T> GatewayHttp.patchJson(path: String, body: B): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlFor(path)).patch(payload).build()))
}

suspend inline fun <reified B, reified T> GatewayHttp.putJson(path: String, body: B): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlFor(path)).put(payload).build()))
}

/** JSON PUT with dynamic raw path segments encoded exactly once. */
suspend inline fun <reified B, reified T> GatewayHttp.putJsonSegments(segments: List<String>, body: B): T {
    val payload = OmnesisJson.encodeToString(body).toRequestBody(JSON_MEDIA)
    return decodeBody(execute(newRequest(urlForSegments(segments)).put(payload).build()))
}

/**
 * POST of a prebuilt body (a multipart upload, not JSON), decoding the 2xx reply into [T].
 * [timeout] replaces the engine's call, read and write timeouts for this one call, for an
 * upload whose size outlasts an ordinary API round trip.
 */
suspend inline fun <reified T> GatewayHttp.postBody(
    path: String,
    body: RequestBody,
    timeout: Duration,
    query: Map<String, String> = emptyMap(),
): T {
    val callClient = client.newBuilder()
        .callTimeout(timeout)
        .readTimeout(timeout)
        .writeTimeout(timeout)
        .build()
    return decodeBody(execute(newRequest(urlFor(path, query)).post(body).build(), callClient))
}

/**
 * PUT of a prebuilt body (a multipart upload) to dynamic raw path segments encoded
 * exactly once, decoding the 2xx reply into [T]. [timeout] replaces the engine's
 * call, read and write timeouts for this one call.
 */
suspend inline fun <reified T> GatewayHttp.putBodySegments(
    segments: List<String>,
    body: RequestBody,
    timeout: Duration,
): T {
    val callClient = client.newBuilder()
        .callTimeout(timeout)
        .readTimeout(timeout)
        .writeTimeout(timeout)
        .build()
    return decodeBody(execute(newRequest(urlForSegments(segments)).put(body).build(), callClient))
}

/** DELETE; discards the `{ok:true}` response. */
suspend fun GatewayHttp.delete(path: String, query: Map<String, String> = emptyMap()) {
    execute(newRequest(urlFor(path, query)).delete().build())
}

/** DELETE with dynamic raw path segments encoded exactly once. */
suspend fun GatewayHttp.deleteSegments(segments: List<String>, query: Map<String, String> = emptyMap()) {
    execute(newRequest(urlForSegments(segments, query)).delete().build())
}

/** DELETE, decoding the response into [T]. */
suspend inline fun <reified T> GatewayHttp.deleteJson(path: String, query: Map<String, String> = emptyMap()): T =
    decodeBody(execute(newRequest(urlFor(path, query)).delete().build()))

/** DELETE with dynamic raw path segments encoded exactly once, decoding the response into [T]. */
suspend inline fun <reified T> GatewayHttp.deleteJsonSegments(segments: List<String>): T =
    decodeBody(execute(newRequest(urlForSegments(segments)).delete().build()))
