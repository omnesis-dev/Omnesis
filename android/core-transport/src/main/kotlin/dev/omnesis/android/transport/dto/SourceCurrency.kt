// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder

/** What the owner decides about a device that stopped reporting. */
enum class SourceWaitingDecision(val wire: String) {
    KEEP_WAITING("keep-waiting"),
    STOP_WAITING("stop-waiting"),
}

/** Request body for `POST /admin/sources/:id/devices/:deviceId/waiting`. */
@Serializable
data class SourceWaitingBody(val decision: String)

/**
 * How current a source is, or one device's part of it. Mirrors `SourceCurrencyView` in
 * packages/types/src/source-frontier.ts. Times are ISO 8601.
 */
@Serializable
data class SourceCurrency(
    /** `vouched`, `read` or `clock`: what the source's reads can prove. */
    val standard: String,
    /** When the last completed read began. */
    val checkedThrough: String? = null,
    /** Everything up to here is known to have arrived. */
    val vouchedThrough: String? = null,
    /** The owner chose not to wait for this device. */
    val setAside: Boolean = false,
) {
    val checkedAt: Instant? get() = checkedThrough?.let(::instant)
    val vouchedAt: Instant? get() = vouchedThrough?.let(::instant)

    private fun instant(iso: String): Instant? = runCatching { OffsetDateTime.parse(iso).toInstant() }.getOrNull()
}

/** How current one device leaves a source; [deviceId] is null when no device is told apart. */
data class DeviceCurrency(val deviceId: String?, val currency: SourceCurrency)

/** How current each device leaves the source, or the source as a whole when one device reads it. */
val SourceSyncStatus.currencyByDevice: List<DeviceCurrency>
    get() {
        val parts = members.orEmpty().mapNotNull { member -> member.currency?.let { DeviceCurrency(member.deviceId, it) } }
        return if (parts.size > 1) parts else currency?.let { listOf(DeviceCurrency(deviceId, it)) } ?: parts
    }

/** A currency of a shape this app cannot read costs the currency alone, never the status it comes with. */
internal object LenientCurrencySerializer : KSerializer<SourceCurrency?> {
    private val delegate = SourceCurrency.serializer().nullable

    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun deserialize(decoder: Decoder): SourceCurrency? {
        val input = decoder as? JsonDecoder ?: return delegate.deserialize(decoder)
        val element = input.decodeJsonElement()
        return runCatching { input.json.decodeFromJsonElement(delegate, element) }.getOrNull()
    }

    override fun serialize(encoder: Encoder, value: SourceCurrency?) = delegate.serialize(encoder, value)
}
