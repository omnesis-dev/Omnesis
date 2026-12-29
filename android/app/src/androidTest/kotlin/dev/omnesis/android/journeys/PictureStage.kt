// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.journeys

import androidx.test.platform.app.InstrumentationRegistry
import java.net.Socket
import java.net.URI

/**
 * The pictures and scripted models of `packages/collector/src/e2e/picture-stage.ts`, which wait
 * where a journey wants to look at work half done. Only the gateway of the picture journeys has them.
 */
class PictureStage private constructor(
    private val host: String,
    private val port: Int,
    /** The machine the models of `far-*` run on, as the app names it. */
    val recipient: String,
) {
    /** Describe this many more pictures and then wait; null never waits. */
    fun describe(answers: Int? = null) = direct("/describe" + answers?.let { "?answers=$it" }.orEmpty())

    /** Whether image search waits before each picture. */
    fun holdEmbedding(held: Boolean) = direct("/embed?held=$held")

    /** Over a plain socket: Android lets the app's own process make no HTTP request without TLS. */
    private fun direct(path: String) = Socket(host, port).use { socket ->
        socket.soTimeout = TIMEOUT_MS
        val request = "POST $path HTTP/1.1\r\nHost: stage\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        socket.getOutputStream().write(request.toByteArray())
        val status = socket.getInputStream().bufferedReader().readLine().orEmpty()
        check(" 204 " in "$status ") { "The picture stage answered $path with $status" }
    }

    companion object {
        private const val TIMEOUT_MS = 30_000

        fun fromInstrumentationArguments(): PictureStage {
            val args = InstrumentationRegistry.getArguments()
            fun required(name: String) = checkNotNull(args.getString(name)) { "This gateway holds no pictures: $name is missing." }
            return PictureStage(
                host = URI(required("journeyGatewayUrl")).host,
                port = required("journeyPicturesPort").toInt(),
                recipient = required("journeyPicturesRecipient"),
            )
        }
    }
}
