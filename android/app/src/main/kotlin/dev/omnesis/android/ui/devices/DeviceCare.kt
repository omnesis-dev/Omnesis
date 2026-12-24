// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import android.content.res.Resources
import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DeviceEnrollmentRecord
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.FleetUpdateResponse
import dev.omnesis.android.transport.dto.ManagedInstallation
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

// What a paired device's card says and offers beyond its name: its build, its health, its trust
// in the gateway, how it is notified, and what revoking it stops. The gateway judges; these only
// put its verdicts into words.

/** Words for a card: this app's own, or the gateway's as it said them. */
sealed interface DeviceText {
    data class Words(@param:StringRes val id: Int, val args: List<Any>) : DeviceText

    data class Said(val text: String) : DeviceText
}

internal fun words(@StringRes id: Int, vararg args: Any): DeviceText = DeviceText.Words(id, args.toList())

internal fun DeviceText.text(res: Resources): String = when (this) {
    is DeviceText.Said -> text
    is DeviceText.Words -> res.getString(id, *args.map { if (it is DeviceText) it.text(res) else it }.toTypedArray())
}

enum class DeviceTone { Muted, Active, Warning, Danger }

/** One thing to know about a device. [title] shows on the closed card, [detail] once it is open. */
data class DeviceNotice(
    val title: DeviceText,
    val tone: DeviceTone,
    val detail: List<DeviceText> = emptyList(),
    /** Updating the device resolves it. */
    val updateResolves: Boolean = false,
)

private const val SELF_UPDATE_REFUSED = "command-unsupported"

internal fun deviceNotices(device: DeviceRecord): List<DeviceNotice> = buildList {
    if (device.revoked) {
        if (device.needsPairing) {
            add(
                DeviceNotice(
                    words(R.string.device_care_needs_repair),
                    DeviceTone.Warning,
                    listOf(words(R.string.device_care_repair_hint)),
                ),
            )
        }
        return@buildList
    }
    if (device.versionState == "unsupported") {
        add(DeviceNotice(words(R.string.device_care_version_unsupported), DeviceTone.Danger))
    }
    updateNotice(device)?.let(::add)
    if (device.agentAuthorization?.status == "needs-reauthorization") {
        add(DeviceNotice(words(R.string.device_care_needs_reauth), DeviceTone.Danger))
    }
    trustNotice(device)?.let(::add)
}

/** Where an update asked of the device stands; null when none is outstanding and none failed. */
private fun updateNotice(device: DeviceRecord): DeviceNotice? {
    val version = device.desiredVersion?.let(::buildName) ?: words(R.string.device_care_update_unknown)
    val refusal = device.updateDisposition?.takeIf { it.kind == "refused" && it.code == SELF_UPDATE_REFUSED }?.reason
    val (title, tone) = when (device.updateState) {
        "pending" -> words(R.string.device_care_state_pending, version) to DeviceTone.Muted
        "dispatched" -> words(R.string.device_care_state_updating, version) to DeviceTone.Active
        "restart-pending" -> words(R.string.device_care_state_restart) to DeviceTone.Warning
        "unsupported" -> words(R.string.device_care_state_unsupported) to DeviceTone.Warning
        "failed" -> words(R.string.device_care_state_failed) to DeviceTone.Danger
        else -> return null
    }
    val detail = if (device.updateState == "unsupported") refusal else device.updateDetail
    return DeviceNotice(title, tone, listOfNotNull(detail?.trim()?.takeIf(String::isNotEmpty)?.let(DeviceText::Said)))
}

/** An update to an exact commit is named by its short hash. */
private fun buildName(desired: String) = DeviceText.Said(
    if (desired.startsWith("commit:")) desired.removePrefix("commit:").take(SHORT_COMMIT) else desired,
)

private const val SHORT_COMMIT = 7

/** A device that trusts one exact certificate cannot follow the gateway's renewal of it. */
private fun trustNotice(device: DeviceRecord): DeviceNotice? {
    val trust = device.tlsTrust ?: return null
    val remedy = listOfNotNull(trust.remedy.trim().takeIf(String::isNotEmpty)?.let(DeviceText::Said))
    return when (trust.status) {
        "stranded" -> DeviceNotice(
            words(R.string.device_care_cert_changed),
            DeviceTone.Warning,
            listOf(words(R.string.device_care_tls_stranded, calendarDate(trust.rotatedAt))) + remedy,
        )
        "pinned-renews" -> DeviceNotice(
            words(R.string.device_care_pinned_cert),
            DeviceTone.Danger,
            listOf(words(R.string.device_care_tls_pinned, calendarDate(trust.renewsAt))) + remedy,
            updateResolves = trust.updateFollows,
        )
        else -> null
    }
}

/** The day of a certificate change, in UTC as the gateway counts it. */
private fun calendarDate(iso: String?): String = runCatching {
    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withZone(ZoneOffset.UTC).format(Instant.parse(iso))
}.getOrDefault(iso.orEmpty())

/** The devices the gateway would command to update; none until the version they move to is known. */
internal fun updatableDevices(devices: List<DeviceRecord>, target: String?): List<DeviceRecord> =
    if (target == null) emptyList() else devices.filter { !it.revoked && it.updateDisposition?.kind == "update" }

/** Whether the list is worth re-reading for the outcome of an update. */
internal fun updatesOutstanding(devices: List<DeviceRecord>): Boolean =
    devices.any { !it.revoked && (it.updateState == "pending" || it.updateState == "dispatched") }

/** What the gateway did with an update request. Asked is not updated: the card's version tells that. */
internal fun updateAnswer(answer: FleetUpdateResponse): DeviceCareNotice {
    val (declined, asked) = answer.devices.partition { it.declined }
    return DeviceCareNotice(
        ok = declined.isEmpty(),
        lines = declined.map { DeviceText.Said("${it.name}: ${it.detail ?: it.state}") } +
            listOfNotNull(
                asked.takeIf { it.isNotEmpty() }
                    ?.let { all -> words(R.string.device_care_update_asked, all.joinToString(", ") { it.name }) },
            ),
    )
}

internal val DeviceDoctorEntry.canRun: Boolean
    get() = state == DeviceDoctorState.NotRun || state == DeviceDoctorState.Complete || state == DeviceDoctorState.Failed

internal val DeviceDoctorEntry.outstanding: Boolean
    get() = state == DeviceDoctorState.Pending || state == DeviceDoctorState.Running

/** What a health check that has no report to show says about itself. */
internal fun healthLine(entry: DeviceDoctorEntry): DeviceText? {
    val detail = entry.detail?.trim()?.takeIf(String::isNotEmpty)?.let(DeviceText::Said)
    return when (entry.state) {
        DeviceDoctorState.NotRun -> words(R.string.device_care_health_not_checked)
        DeviceDoctorState.Pending -> words(
            if (entry.online == true) R.string.device_care_health_pending_online else R.string.device_care_health_pending_offline,
        )
        DeviceDoctorState.Running -> words(R.string.device_care_health_running)
        DeviceDoctorState.Failed -> detail ?: words(R.string.device_care_health_failed)
        DeviceDoctorState.NotApplicable -> detail ?: words(R.string.device_care_health_na)
        DeviceDoctorState.Complete ->
            if (entry.report == null) words(R.string.device_care_health_unavailable) else null
        DeviceDoctorState.Unknown -> detail
    }
}

internal val DeviceRecord.isPhone: Boolean get() = kind == "ios" || kind == "android"

@StringRes
internal fun notificationTransport(transport: String?): Int = when (transport) {
    "direct-apns" -> R.string.device_care_transport_apns
    "direct-fcm" -> R.string.device_care_transport_fcm
    "relay" -> R.string.device_care_transport_relay
    "socket" -> R.string.device_care_transport_socket
    else -> R.string.device_care_transport_none
}

/** The sentence beside a control another program keeps from changing. */
internal fun managedReason(managed: ManagedInstallation): DeviceText =
    if (managed.managerId == "omnesis-desktop") {
        words(R.string.device_care_managed_desktop)
    } else {
        words(R.string.device_care_managed, managed.by)
    }

/** A connection signed in from an agent installation, which stops with it. */
data class StoppedConnection(val name: String, val label: String?)

/** What revoking a device stops. */
data class RevocationReview(
    val connections: List<StoppedConnection>,
    /** False when the gateway cannot name every connection the revoke would stop. */
    val complete: Boolean,
    /** Binds the revoke to this review. */
    val fingerprint: String?,
)

private val FINGERPRINT = Regex("[a-f0-9]{64}")

internal fun revocationReview(device: DeviceRecord): RevocationReview {
    if (device.kind != "agent") return RevocationReview(emptyList(), complete = true, fingerprint = null)
    val named = device.revocationImpact?.corpusCredentials
    val fingerprint = device.revocationImpact?.fingerprint?.takeIf { named != null && FINGERPRINT.matches(it) }
    return RevocationReview(
        connections = named.orEmpty().map { c -> StoppedConnection(c.principalName, c.credentialLabel?.takeIf { it != c.principalName }) },
        complete = fingerprint != null,
        fingerprint = fingerprint,
    )
}

/** The sign-in a device joined with, when the gateway can be told to stop trusting it. */
data class TrustedSignIn(val id: String, @param:StringRes val label: Int)

internal fun trustedSignIn(enrollment: DeviceEnrollmentRecord?): TrustedSignIn? {
    val id = enrollment?.signInId?.takeIf(String::isNotEmpty) ?: return null
    val label = when (enrollment.signIn) {
        "passkey" -> R.string.device_care_sign_in_passkey
        "apple" -> R.string.device_care_sign_in_apple
        "google" -> R.string.device_care_sign_in_google
        else -> return null
    }
    return TrustedSignIn(id, label)
}
