// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import android.content.res.Resources
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.ui.common.stepUpRefusal
import java.io.IOException

/** Something to say to the person: a source's or the gateway's own words, or the app's, in the phone's language. */
sealed interface Words {
    data class Said(val text: String) : Words

    /** Each argument is text, or [Words] of its own. */
    data class Own(@param:StringRes val id: Int, val args: List<Any>) : Words

    /** The app's words for a number of things, the number being their one argument. */
    data class Counted(@param:PluralsRes val id: Int, val count: Int) : Words
}

fun words(@StringRes id: Int, vararg args: Any): Words = Words.Own(id, args.toList())

fun Words.text(resources: Resources): String = when (this) {
    is Words.Said -> text
    is Words.Own -> resources.getString(id, *args.map { if (it is Words) it.text(resources) else it.toString() }.toTypedArray())
    is Words.Counted -> resources.getQuantityString(id, count, count)
}

@Composable
fun Words.text(): String = text(LocalContext.current.resources)

/** The words for a request that failed. */
internal fun failureWords(error: Throwable): Words {
    stepUpRefusal(error)?.let { return Words.Said("${it.title}. ${it.message}") }
    return when (error) {
        is GatewayException.Forbidden -> words(R.string.add_source_scope_missing)
        is GatewayException.ServerError ->
            (error.userMessage ?: error.body)?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("<") }?.let(Words::Said)
                ?: words(R.string.add_source_error_fallback)
        is GatewayException.Network, is IOException -> words(R.string.add_source_unreachable)
        else -> words(R.string.add_source_error_fallback)
    }
}

/** Whether the same request may well succeed a moment later. */
internal fun isPassing(error: Throwable): Boolean =
    error is GatewayException.Network || error is IOException || (error is GatewayException.ServerError && error.status >= 500)

/** That a source is being read, and whose it is when it belongs to an account. */
internal fun connectedAs(account: String?): Words =
    account?.let { words(R.string.add_source_connected_as, it) } ?: words(R.string.add_source_reading_now)

/** What it means for a computer to collect a source beside others. */
internal fun joinMeaning(mode: String, device: String): Words? = when (mode) {
    "handoff" -> words(R.string.add_source_join_handoff, device)
    "replicated" -> words(R.string.add_source_join_replicated, device)
    "partitioned" -> words(R.string.add_source_join_partitioned, device)
    else -> null
}
