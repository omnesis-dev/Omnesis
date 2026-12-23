// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.debug

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.session.SessionManager
import dev.omnesis.android.transport.client.fleetDoctor
import dev.omnesis.android.transport.client.runFleetDoctor
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DeviceDoctorState
import dev.omnesis.android.transport.dto.DoctorCheck
import dev.omnesis.android.transport.dto.DoctorCheckStatus
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.transport.dto.debug.WireInstantSerializer
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

@HiltViewModel
class DebugHealthViewModel internal constructor(private val gateway: DebugGateway) : ViewModel() {
    @Inject constructor(session: SessionManager) : this(SessionDebugGateway(session))

    private val doctorLoader = DebugLoader { gateway.call { debug.gatewayDoctor() } }
    private val fleetLoader = DebugLoader { gateway.call { admin.fleetDoctor() } }
    val doctor = doctorLoader.state
    val fleet = fleetLoader.state
    val ownerActions = gateway.ownerActions

    private val _askFailed = MutableStateFlow(false)

    /** The last request for a check never reached the devices. */
    val askFailed: StateFlow<Boolean> = _askFailed.asStateFlow()

    fun refresh() {
        viewModelScope.launch { doctorLoader.load() }
        viewModelScope.launch { fleetLoader.load() }
    }

    suspend fun pollFleet() = fleetLoader.load()

    /** Asks one device for a new check, or every device that can run one. */
    fun check(deviceId: String?) {
        viewModelScope.launch {
            _askFailed.value = try {
                gateway.call { admin.runFleetDoctor(deviceId?.let(::listOf)) }
                false
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                true
            }
            fleetLoader.load()
        }
    }
}

/** A device is still working on its check, so its row is about to change. */
internal fun List<DeviceDoctorEntry>.awaitingDevice(): Boolean =
    any { it.state == DeviceDoctorState.Pending || it.state == DeviceDoctorState.Running }

private const val FLEET_POLL_MS = 3_000L

@Composable
internal fun DebugHealthScreen(nav: DebugNav, vm: DebugHealthViewModel = hiltViewModel()) {
    val doctor by vm.doctor.collectAsStateWithLifecycle()
    val fleet by vm.fleet.collectAsStateWithLifecycle()
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    val askFailed by vm.askFailed.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.refresh() }
    if (fleet.value.orEmpty().awaitingDevice()) PollWhileVisible(FLEET_POLL_MS) { vm.pollFleet() }
    DebugHealthContent(doctor, fleet, ownerActions, askFailed, nav, vm::refresh, vm::check)
}

@Composable
internal fun DebugHealthContent(
    doctor: DebugLoad<DoctorReport>,
    fleet: DebugLoad<List<DeviceDoctorEntry>>,
    ownerActions: Boolean,
    askFailed: Boolean,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onCheck: (String?) -> Unit,
) {
    DebugPage(
        stringResource(R.string.debug_health),
        doctor,
        "load the gateway's health",
        nav,
        onRefresh,
        header = { item { SectionTitle(stringResource(R.string.debug_gateway_section)) } },
    ) { report ->
        item { DebugCard { ReportBody(report) } }
        // A gateway that cannot check its other computers has no such list to show.
        if (!fleet.unsupported) fleetSection(fleet, ownerActions, askFailed, nav, onRefresh, onCheck)
    }
}

private fun LazyListScope.fleetSection(
    fleet: DebugLoad<List<DeviceDoctorEntry>>,
    ownerActions: Boolean,
    askFailed: Boolean,
    nav: DebugNav,
    onRefresh: () -> Unit,
    onCheck: (String?) -> Unit,
) {
    item { SectionTitle(stringResource(R.string.debug_other_computers)) }
    loaded(fleet, "load the other computers", nav, onRefresh) { entries ->
        val runnable = entries.filter { it.state != DeviceDoctorState.NotApplicable }
        if (askFailed) item { Notice(stringResource(R.string.debug_device_failed), OmTheme.colors.danger) }
        if (runnable.isEmpty()) item { EmptyNote(stringResource(R.string.debug_no_computers)) }
        if (ownerActions && runnable.size > 1) {
            item {
                InlineButton(stringResource(R.string.debug_check_all), enabled = !entries.awaitingDevice()) { onCheck(null) }
            }
        }
        items(entries.size, key = { entries[it].deviceId }) { index -> DeviceCard(entries[index], ownerActions) { onCheck(entries[index].deviceId) } }
    }
}

@Composable
private fun DeviceCard(entry: DeviceDoctorEntry, ownerActions: Boolean, onCheck: () -> Unit) {
    val waiting = entry.state == DeviceDoctorState.Pending || entry.state == DeviceDoctorState.Running
    DebugCard {
        CardTitle(entry.name ?: entry.deviceId)
        val state = when (entry.state) {
            DeviceDoctorState.NotRun -> stringResource(R.string.debug_device_not_run)
            DeviceDoctorState.Pending -> stringResource(R.string.debug_device_pending)
            DeviceDoctorState.Running -> stringResource(R.string.debug_device_running)
            DeviceDoctorState.Failed -> stringResource(R.string.debug_device_failed)
            DeviceDoctorState.NotApplicable -> stringResource(R.string.debug_na)
            DeviceDoctorState.Complete, DeviceDoctorState.Unknown -> null
        }
        state?.let { Secondary(it, color = if (entry.state == DeviceDoctorState.Failed) OmTheme.colors.danger else OmTheme.colors.textSecondary) }
        entry.detail?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
        entry.report?.let { ReportBody(it) }
        entry.completedAt?.let { Secondary(instantText(WireInstantSerializer.parseInstant(it))) }
        if (ownerActions && entry.state != DeviceDoctorState.NotApplicable) {
            val label = when {
                waiting -> R.string.debug_running_checks
                entry.state == DeviceDoctorState.NotRun -> R.string.debug_run
                else -> R.string.debug_run_again
            }
            InlineButton(stringResource(label), enabled = !waiting, onClick = onCheck)
        }
    }
}

/** What needs attention first and in full; the rest one tap away, under its own headings. */
@Composable
private fun ReportBody(report: DoctorReport) {
    val attention = report.checks
        .filter { it.status == DoctorCheckStatus.Fail || it.status == DoctorCheckStatus.Warn }
        .sortedBy { it.status != DoctorCheckStatus.Fail }
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        if (report.summary.errors > 0) TonePill(stringResource(R.string.debug_failing_n, report.summary.errors.toString()), Tone.Bad)
        if (report.summary.warnings > 0) TonePill(stringResource(R.string.debug_warnings_n, report.summary.warnings.toString()), Tone.Warn)
        if (attention.isEmpty()) {
            if (report.checks.isEmpty()) Secondary(stringResource(R.string.debug_no_checks))
            else TonePill(stringResource(R.string.debug_healthy), Tone.Good)
        }
    }
    attention.forEach { CheckRow(it) }
    if (report.checks.isNotEmpty()) {
        Disclosure(stringResource(R.string.debug_checks_n, report.checks.size.toString())) {
            report.sections.forEach { (section, checks) ->
                if (section.isNotBlank()) SectionTitle(section)
                checks.forEach { CheckRow(it) }
            }
        }
    }
}

@Composable
private fun CheckRow(check: DoctorCheck) {
    val c = OmTheme.colors
    val (icon, tint, word) = when (check.status) {
        DoctorCheckStatus.Pass -> Triple(Icons.Outlined.CheckCircle, c.success, R.string.debug_pass)
        DoctorCheckStatus.Warn -> Triple(Icons.Outlined.WarningAmber, c.warning, R.string.debug_warning)
        DoctorCheckStatus.Fail -> Triple(Icons.Outlined.ErrorOutline, c.danger, R.string.debug_failure)
        DoctorCheckStatus.NotApplicable -> Triple(Icons.Outlined.RemoveCircleOutline, c.textMuted, R.string.debug_na)
        DoctorCheckStatus.Unknown -> Triple(Icons.Outlined.RemoveCircleOutline, c.textMuted, R.string.debug_unknown)
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        Icon(icon, contentDescription = stringResource(word), tint = tint, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Body(check.message.ifBlank { check.id })
            check.hint?.takeIf { it.isNotBlank() }?.let { Secondary(it) }
        }
    }
}
