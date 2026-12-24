// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import dev.omnesis.android.R
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.http.GatewayStepUpException
import dev.omnesis.android.ui.common.StepUpRefusal
import dev.omnesis.android.ui.common.stepUpRefusal
import kotlinx.coroutines.CancellationException

/** Words chosen away from the screen and read in the interface language when they are drawn. */
internal sealed interface AccessWords {
    /** [args] may hold other words, which are read first. */
    data class Resource(@StringRes val id: Int, val args: List<Any> = emptyList()) : AccessWords

    /** A sentence the gateway wrote. */
    data class Plain(val text: String) : AccessWords
}

internal fun accessWords(@StringRes id: Int, vararg args: Any): AccessWords = AccessWords.Resource(id, args.toList())

@Composable
internal fun AccessWords.text(): String = when (this) {
    is AccessWords.Plain -> text
    is AccessWords.Resource -> {
        val read = args.map { if (it is AccessWords) it.text() else it }
        stringResource(id, *read.toTypedArray())
    }
}

/**
 * Why an access action failed, in the owner's words, or null when they closed the passkey page themselves.
 * [known] words the gateway's own refusal names; a sentence of the gateway's passes through; anything else
 * is [fallback].
 */
internal fun accessActionFailure(
    error: Throwable, @StringRes fallback: Int, known: Map<String, Int> = emptyMap(),
): AccessWords? {
    if (error is CancellationException) return null
    if (error is GatewayStepUpException) return when (error.reason) {
        GatewayStepUpException.Reason.CANCELLED -> null
        GatewayStepUpException.Reason.NOT_CONFIRMED -> accessWords(R.string.access_step_up_unfinished)
        GatewayStepUpException.Reason.UNAVAILABLE -> accessWords(R.string.access_step_up_unavailable)
        GatewayStepUpException.Reason.UNEXPECTED -> accessWords(fallback)
    }
    when (stepUpRefusal(error)) {
        StepUpRefusal.REQUIRED -> return accessWords(R.string.access_step_up_unfinished)
        StepUpRefusal.UNAVAILABLE -> return accessWords(R.string.access_step_up_unavailable)
        null -> Unit
    }
    return when (error) {
        is GatewayException.Forbidden -> accessWords(R.string.access_refused_by_older_gateway)
        is GatewayException.NotFound -> accessWords(known["not-found"] ?: fallback)
        is GatewayException.ServerError -> {
            // The access routes refuse with a kebab-case name, the others with a sentence.
            val code = accessManagementErrorCode(error)
            (known[code] ?: known[error.body])?.let { return accessWords(it) }
            val sentence = error.userMessage ?: error.body?.trim()?.takeIf { ' ' in it && !it.startsWith("<") && !it.startsWith("{") }
            sentence?.let { AccessWords.Plain(it) } ?: accessWords(fallback)
        }
        else -> accessWords(fallback)
    }
}
