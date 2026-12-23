// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.http.GatewayHttp
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockWebServer
import org.junit.rules.ExternalResource

/** A scripted gateway and an [AdminClient] paired with it. */
class AdminGatewayRule : ExternalResource() {
    val server = MockWebServer()
    val client: AdminClient by lazy {
        AdminClient(GatewayHttp(OkHttpClient(), server.url("/").toString(), "tok"))
    }

    override fun before() = server.start()

    override fun after() = server.shutdown()
}
