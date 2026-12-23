// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport

private const val MAX_DOMAIN_CHARS = 253
private val SCHEME = Regex("^[a-z][a-z0-9+.-]*://")
private val LABEL = Regex("[a-z0-9](?:[a-z0-9-]*[a-z0-9])?")
private val IPV4 = Regex("""\d+(?:\.\d+){3}""")

/**
 * The bare hostname in what the owner typed: a pasted address, a host, or a host with a leading
 * dot. Null when there is none, or for a single-label host, which is not a public domain. The
 * gateway reads the same input the same way.
 */
fun captureDomain(input: String): String? {
    val typed = input.trim().lowercase().trimStart('.').replace(SCHEME, "")
    val host = typed.takeWhile { it !in "/?#" }.substringAfterLast('@').substringBefore(':').trimEnd('.')
    val ascii = runCatching { java.net.IDN.toASCII(host).lowercase() }.getOrNull().orEmpty()
    if (ascii.isEmpty() || ascii.length > MAX_DOMAIN_CHARS) return null
    if (IPV4.matches(ascii)) return ascii.takeIf { ip -> ip.split('.').all { (it.toIntOrNull() ?: 256) <= 255 } }
    val labels = ascii.split('.')
    return ascii.takeIf { labels.size >= 2 && labels.all { it.length <= 63 && LABEL.matches(it) } }
}
