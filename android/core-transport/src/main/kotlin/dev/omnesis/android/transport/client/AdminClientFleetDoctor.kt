// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.transport.client

import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.FleetDoctorBody
import dev.omnesis.android.transport.dto.FleetDoctorResponse
import dev.omnesis.android.transport.http.getPrivateJson
import dev.omnesis.android.transport.http.postJson

/** `GET /admin/fleet/doctor` — the latest health check of every device. */
suspend fun AdminClient.fleetDoctor(): List<DeviceDoctorEntry> =
    http.getPrivateJson<FleetDoctorResponse>(listOf("admin", "fleet", "doctor")).devices

/**
 * `POST /admin/fleet/doctor` — ask devices for a new health check, or every device that can run
 * one when [deviceIds] is null. The answer is the state right after asking; [fleetDoctor] reads
 * the result.
 */
suspend fun AdminClient.runFleetDoctor(deviceIds: List<String>? = null): List<DeviceDoctorEntry> =
    http.postJson<FleetDoctorBody, FleetDoctorResponse>("admin/fleet/doctor", FleetDoctorBody(deviceIds)).devices
