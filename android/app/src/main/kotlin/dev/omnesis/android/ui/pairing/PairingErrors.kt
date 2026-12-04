// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.pairing

import dev.omnesis.android.pairing.PairingPayloadException
import dev.omnesis.android.pairing.PairingOperationException
import dev.omnesis.android.pairing.PairingStage
import dev.omnesis.android.pairing.PrefsCipherException
import dev.omnesis.android.transport.GatewayException
import java.io.InterruptedIOException
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.ProviderException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

internal const val PAIRING_CODE_USED_MESSAGE =
    "This pairing code has already been used or has expired. Create a new one on your gateway and scan it again."

internal const val PAIRING_CERTIFICATE_MESSAGE =
    "Couldn't verify your gateway's certificate. Check the address in the pairing code. For Tailscale, use the gateway's hostname, not its IP address."

internal const val PAIRING_FAILED_MESSAGE = "Pairing didn't finish. Try again."

internal const val PAIRING_TAILNET_MESSAGE =
    "This gateway's address is on your Tailscale network, and this phone isn't connected to it."

/** What a failed pairing shows: a sentence, or the state that offers to open Tailscale. */
internal sealed interface PairingFailure {
    data class Message(val text: String) : PairingFailure

    /**
     * The QR code marked its gateway URL as an address on the owner's Tailscale network, and
     * this phone could not reach it there.
     */
    data object TailnetUnreachable : PairingFailure
}

/**
 * [pairingErrorMessage], except that an unreachable gateway whose pairing code marked its
 * address as a [tailnet] one is [PairingFailure.TailnetUnreachable]. Without the marker the
 * result is always the sentence.
 */
internal fun pairingFailure(error: Throwable, gatewayHost: String?, tailnet: Boolean): PairingFailure =
    if (tailnet && classify(error) == PairingErrorKind.Unreachable) PairingFailure.TailnetUnreachable
    else PairingFailure.Message(pairingErrorMessage(error, gatewayHost))

private enum class PairingErrorKind { SpentCode, Certificate, Unreachable, Other }

private fun classify(error: Throwable): PairingErrorKind {
    val cause = pairingCause(error)
    val chain = causeChain(cause)
    return when {
        cause is GatewayException.ServerError && isSpentPairingCode(cause) -> PairingErrorKind.SpentCode
        chain.any { it is SSLHandshakeException || it is SSLPeerUnverifiedException || it is CertificateException } ->
            PairingErrorKind.Certificate
        chain.any { it.isUnreachable() } -> PairingErrorKind.Unreachable
        else -> PairingErrorKind.Other
    }
}

/**
 * What the pairing screen says when a pairing attempt fails, in plain words:
 * a spent or expired code, a certificate that doesn't check out, a gateway
 * this phone can't reach at [gatewayHost], a local payload validation message,
 * or a fixed diagnostic reference identifying the failed
 * stage and category. Gateway response bodies and raw exception messages never reach
 * the fallback copy.
 */
internal fun pairingErrorMessage(error: Throwable, gatewayHost: String?): String = when (classify(error)) {
    PairingErrorKind.SpentCode -> PAIRING_CODE_USED_MESSAGE
    PairingErrorKind.Certificate -> PAIRING_CERTIFICATE_MESSAGE
    PairingErrorKind.Unreachable -> unreachableMessage(gatewayHost)
    PairingErrorKind.Other ->
        readablePayloadDetail(error)?.let { "Pairing didn't finish: ${it.trimEnd('.')}." }
            ?: diagnosticMessage(error)
}

private fun isSpentPairingCode(error: GatewayException.ServerError): Boolean {
    val body = error.body?.lowercase() ?: return false
    return "pairing code" in body && ("invalid" in body || "expired" in body || "used" in body)
}

private fun Throwable.isUnreachable(): Boolean =
    this is UnknownHostException ||
        this is ConnectException ||
        // A connection reset or other TLS failure that is not about the certificate.
        this is SSLException ||
        this is NoRouteToHostException ||
        this is InterruptedIOException

private fun unreachableMessage(host: String?): String {
    val where = host?.takeIf { it.isNotBlank() }?.let { " at $it" }.orEmpty()
    return "Couldn't reach your gateway$where. Check its power and this phone's connection. If it works only at home, connect both devices to Tailscale and pair using the gateway's Tailscale hostname."
}

/** Payload validation is locally authored; remote error bodies are never diagnostic copy. */
private fun readablePayloadDetail(error: Throwable): String? =
    (pairingCause(error) as? PairingPayloadException)?.message?.trim()
        ?.takeIf { it.isNotEmpty() && it.length <= MAX_DETAIL_LENGTH && !it.startsWith("<") }

/** A bounded traversal also tolerates malformed exception cause cycles. */
private fun causeChain(error: Throwable): List<Throwable> =
    generateSequence(error) { current -> current.cause?.takeIf { it !== current } }.take(8).toList()

private fun pairingCause(error: Throwable): Throwable =
    causeChain(error).firstOrNull { it !is PairingOperationException } ?: error

/** Only fixed identifiers and an HTTP status are allowed in a screenshot's reference. */
internal fun pairingDiagnosticReference(error: Throwable): String {
    val stage = (error as? PairingOperationException)?.stage
    val cause = pairingCause(error)
    val chain = causeChain(cause)
    val stageCode = when (stage) {
        PairingStage.PREPARE_DEVICE -> "PREPARE"
        PairingStage.EXCHANGE -> "EXCHANGE"
        PairingStage.SAVE_CREDENTIALS -> "SAVE"
        PairingStage.ACTIVATE_SESSION -> "ACTIVATE"
        null -> "UNKNOWN"
    }
    val httpStatus = when (cause) {
        is GatewayException.Unauthorized -> 401
        is GatewayException.Forbidden -> 403
        is GatewayException.NotFound -> 404
        is GatewayException.ServerError -> cause.status.takeIf { it in 100..599 }
        else -> null
    }
    val category = when {
        httpStatus != null -> "HTTP-$httpStatus"
        cause is GatewayException.Decoding || cause is GatewayException.InvalidResponse -> "RESPONSE"
        classify(cause) == PairingErrorKind.Certificate -> "CERTIFICATE"
        chain.any { it is IOException || it is GatewayException.Network } -> "NETWORK"
        stage == PairingStage.SAVE_CREDENTIALS || chain.any {
            it is GeneralSecurityException || it is ProviderException || it is PrefsCipherException
        } -> "STORAGE"
        else -> "OTHER"
    }
    return "PAIR-$stageCode-$category"
}

/** Safe log metadata deliberately omits messages, bodies, URLs and stack traces. */
internal fun pairingDiagnosticLog(error: Throwable): String =
    "reference=${pairingDiagnosticReference(error)} exceptions=" +
        causeChain(error).joinToString(">") { it.javaClass.simpleName }

private fun diagnosticMessage(error: Throwable): String {
    val stage = (error as? PairingOperationException)?.stage
    val cause = pairingCause(error)
    val message = when (stage) {
        PairingStage.PREPARE_DEVICE -> "Couldn't prepare this phone for pairing. Restart the app and try again."
        PairingStage.SAVE_CREDENTIALS -> "Couldn't securely save this pairing on the phone. Restart the app and try again."
        PairingStage.ACTIVATE_SESSION -> "Pairing was saved, but this phone couldn't open the session. Close and reopen the app."
        PairingStage.EXCHANGE, null -> when (cause) {
            is GatewayException.Unauthorized, is GatewayException.Forbidden ->
                "The gateway or its network refused the pairing request. Check access restrictions and try again."
            is GatewayException.NotFound ->
                "The gateway address didn't offer pairing. Check the address and try again."
            is GatewayException.Decoding, is GatewayException.InvalidResponse ->
                "The pairing service returned an unreadable response. Try again or contact your gateway administrator."
            is GatewayException.ServerError -> when (cause.status) {
                429 -> "Too many pairing attempts (HTTP 429). Wait a minute and try again."
                in 500..599 -> "The pairing service is temporarily unavailable (HTTP ${cause.status}). Try again in a few minutes."
                in 400..499 -> "The pairing service rejected the request (HTTP ${cause.status}). Check the gateway address and pairing code, then try again."
                else -> PAIRING_FAILED_MESSAGE
            }
            else -> PAIRING_FAILED_MESSAGE
        }
    }
    return "$message Reference: ${pairingDiagnosticReference(error)}."
}

private const val MAX_DETAIL_LENGTH = 200
