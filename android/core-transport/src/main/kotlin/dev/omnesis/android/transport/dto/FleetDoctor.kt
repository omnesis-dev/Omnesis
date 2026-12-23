// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.dto

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

// The gateway's health reports: the report itself, shared by every screen that shows one, and
// the per-device checks a paired gateway runs for the owner.

/** How one check came out. A status this build does not know decodes to [Unknown]. */
@Serializable(with = DoctorCheckStatusSerializer::class)
enum class DoctorCheckStatus(val wire: String) {
    Pass("pass"),
    Warn("warn"),
    Fail("fail"),
    NotApplicable("not-applicable"),
    Unknown("unknown"),
}

/** One line of a health report. [hint] says what to do about a warning or a failure. */
@Serializable
data class DoctorCheck(
    val id: String,
    val section: String = "",
    val status: DoctorCheckStatus = DoctorCheckStatus.Unknown,
    val message: String = "",
    val hint: String? = null,
)

@Serializable
data class DoctorSummary(val errors: Int = 0, val warnings: Int = 0)

/** The report `omnesis doctor` prints, for a gateway or for one device. */
@Serializable
data class DoctorReport(
    val ok: Boolean,
    val summary: DoctorSummary = DoctorSummary(),
    val checks: List<DoctorCheck> = emptyList(),
) {
    /** The checks under their headings, in the order the report lists them. */
    val sections: Map<String, List<DoctorCheck>> get() = checks.groupBy { it.section }
}

/** Where the latest health check of one device stands. */
@Serializable(with = DeviceDoctorStateSerializer::class)
enum class DeviceDoctorState(val wire: String) {
    NotRun("not-run"),

    /** Asked for, and waiting for the device to connect. */
    Pending("pending"),
    Running("running"),
    Complete("complete"),
    Failed("failed"),

    /** The device cannot run one; the entry's detail says why. */
    NotApplicable("not-applicable"),
    Unknown("unknown"),
}

/** One device's row of `/admin/fleet/doctor`. [completedAt] is an ISO-8601 time. */
@Serializable
data class DeviceDoctorEntry(
    val deviceId: String,
    val name: String? = null,
    val online: Boolean? = null,
    val state: DeviceDoctorState = DeviceDoctorState.Unknown,
    val completedAt: String? = null,
    /** Why the check is waiting, failed, or cannot run here. */
    val detail: String? = null,
    val report: DoctorReport? = null,
)

@Serializable
data class FleetDoctorResponse(val devices: List<DeviceDoctorEntry> = emptyList())

/** Without [deviceIds], every device that can run a check is asked for one. */
@Serializable
data class FleetDoctorBody(val deviceIds: List<String>? = null)

internal object DoctorCheckStatusSerializer : KSerializer<DoctorCheckStatus> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("DoctorCheckStatus", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: DoctorCheckStatus) = encoder.encodeString(value.wire)
    override fun deserialize(decoder: Decoder): DoctorCheckStatus {
        val raw = decoder.decodeString()
        return DoctorCheckStatus.entries.firstOrNull { it.wire == raw } ?: DoctorCheckStatus.Unknown
    }
}

internal object DeviceDoctorStateSerializer : KSerializer<DeviceDoctorState> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("DeviceDoctorState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: DeviceDoctorState) = encoder.encodeString(value.wire)
    override fun deserialize(decoder: Decoder): DeviceDoctorState {
        val raw = decoder.decodeString()
        return DeviceDoctorState.entries.firstOrNull { it.wire == raw } ?: DeviceDoctorState.Unknown
    }
}
