// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import dev.omnesis.android.session.SessionManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.Base64
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Agent logos, fetched once per paired gateway and kept in memory: the app carries no agent brand
 * art, so each one comes from the gateway the phone is paired with ([AgentLogo]).
 *
 * [logos] maps an [AgentLogo.key] to its art: SVG markup, or `png:<base64>` for a bitmap. A logo
 * the gateway does not serve is recorded empty, so it is not asked for again and its row keeps
 * the fallback mark.
 */
@Singleton
class AgentLogoStore @Inject constructor(private val session: SessionManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _logos = MutableStateFlow<Map<String, String>>(emptyMap())
    val logos: StateFlow<Map<String, String>> = _logos.asStateFlow()
    private val requested = hashSetOf<String>()
    private var gateway: Any? = null

    /** Fetch the logos in [wanted] this store has not asked the current gateway for yet. */
    fun ensure(wanted: Set<AgentLogo>) {
        val current = session.session ?: return
        val missing = synchronized(requested) {
            if (gateway !== current) {
                gateway = current
                requested.clear()
                _logos.value = emptyMap()
            }
            wanted.filter { requested.add(it.key) }
        }
        missing.forEach { logo ->
            scope.launch {
                val art = runCatching {
                    when (logo) {
                        is AgentLogo.PortalAsset -> {
                            val bytes = current.admin.agentLogo(logo.file)
                            if (logo.file.endsWith(".png")) {
                                "png:" + Base64.getEncoder().encodeToString(bytes)
                            } else {
                                bytes.toString(Charsets.UTF_8).takeIf { it.trimStart().startsWith("<") }.orEmpty()
                            }
                        }
                        is AgentLogo.Provider -> current.admin.providerLogo(logo.providerId)
                            .takeIf { it.trimStart().startsWith("<svg") }.orEmpty()
                    }
                }.getOrDefault("")
                // Several downloads can finish together. Publish under the same lock as the
                // gateway reset so a late completion cannot drop a sibling mark or cross sessions.
                synchronized(requested) {
                    if (gateway === current && session.session === current) _logos.value = _logos.value + (logo.key to art)
                }
            }
        }
    }
}

/** A `data:` address Coil renders, with `currentColor` in SVG art drawn in [tint] (`#RRGGBB`). */
internal fun agentLogoDataUri(art: String, tint: String): String? = when {
    art.isEmpty() -> null
    art.startsWith("png:") -> "data:image/png;base64," + art.removePrefix("png:")
    else -> "data:image/svg+xml;base64," +
        Base64.getEncoder().encodeToString(art.replace("currentColor", tint).toByteArray(Charsets.UTF_8))
}
