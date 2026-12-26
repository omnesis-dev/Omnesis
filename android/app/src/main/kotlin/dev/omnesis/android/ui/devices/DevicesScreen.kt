// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Android
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material.icons.outlined.Power
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Web
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AgentIntegrationCapability
import dev.omnesis.android.transport.dto.DeviceCapabilities
import dev.omnesis.android.transport.dto.DeviceForgetData
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.access.IntegrationLevelDialog
import dev.omnesis.android.ui.access.IntegrationLevelTarget
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PullToRefresh
import kotlinx.coroutines.delay

/** How often an update or a health check still under way is read again. */
private const val CARE_POLL_MS = 3_000L

/**
 * Device-management screen — Android counterpart of the iOS `DevicesView` and a
 * port of the portal's Settings → Devices tab. Lists every paired device by how it is
 * connected; a row opens the device's own page ([DevicePage]).
 *
 * Beyond listing, this surface mutates: update a device or check its health, take
 * back a phone's relay access, revoke a token or a device, forget a revoked device
 * (each destructive one behind a confirm), and pair a new device (one-time code +
 * generated QR). Credentials with custom scopes are issued from the CLI, so the
 * page only points there. Mutations follow the refresh-after-mutation +
 * last-action-wins notice pattern.
 */
@Composable
fun DevicesScreen(
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    focusedDeviceId: String? = null,
    vm: DevicesViewModel = hiltViewModel(),
    care: DeviceCareViewModel = hiltViewModel(),
    tailscaleJoins: TailscaleJoinRequestsViewModel = hiltViewModel(),
) {
    BackHandler(onBack = onBack)
    val devices by vm.devices.collectAsStateWithLifecycle()
    val tokens by vm.tokens.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    val careState by care.state.collectAsStateWithLifecycle()
    val forget by vm.forget.collectAsStateWithLifecycle()
    var showApprovals by remember { mutableStateOf(false) }
    val approvalClient = vm.pairingApprovalClient()
    val thisDeviceId by vm.thisDeviceId.collectAsStateWithLifecycle()
    // Tailscale joins are read only while the gateway advertises them to an administrator's
    // phone; otherwise the read asks nothing and the entry is the sign-in one.
    val joins by tailscaleJoins.state.collectAsStateWithLifecycle()
    val tailscaleEmbed by vm.tailscaleEmbed.collectAsStateWithLifecycle()
    LaunchedEffect(tailscaleJoins, tailscaleEmbed) { tailscaleJoins.refresh() }
    val tailscaleServed = joins.available == true
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    val access by vm.access.collectAsStateWithLifecycle()
    var integration by remember { mutableStateOf<IntegrationLevelTarget?>(null) }
    val integrationAccess = if (!ownerActions) null else IntegrationAccess(access) { device ->
        integration = IntegrationLevelTarget(device.id, device.name, device.accessLevelId, onlyRemoves = device.revoked)
    }

    LaunchedEffect(care) { care.refresh() }
    // An update and a health check finish on the device, so what is outstanding is read again
    // until it settles, while the screen is showing.
    val updating = updatesOutstanding((devices as? Loadable.Content)?.value.orEmpty())
    val checking = careState.health.orEmpty().values.any { it.outstanding }
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(updating, checking, lifecycleOwner) {
        if (!updating && !checking) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                delay(CARE_POLL_MS)
                if (updating) vm.refreshQuietly()
                if (checking) care.refreshHealth()
            }
        }
    }
    val res = LocalContext.current.resources

    DevicesContent(
        devices = devices,
        thisDeviceId = thisDeviceId,
        tokens = tokens,
        notice = careState.notice?.let { n -> DevicesViewModel.Notice(n.ok, n.lines.joinToString("\n") { it.text(res) }, n.deviceId) } ?: notice,
        care = careState,
        careActions = DeviceCareActions(
            onUpdate = { care.update(it, onChanged = vm::refreshQuietly) },
            onRunHealth = care::runHealth,
            onRevoke = { device, signIn -> care.revoke(device, signIn, onChanged = vm::load) },
            onWithdrawRelay = { care.withdrawRelay(it, onChanged = vm::refreshQuietly) },
        ),
        ownerActions = ownerActions,
        onBack = onBack,
        onRetry = vm::load,
        onRefresh = { vm.load(); care.refresh(); tailscaleJoins.refresh() },
        onLoadTokens = vm::loadTokens,
        onRevokeToken = { tokenId, deviceId -> care.dismissNotice(); vm.revokeToken(tokenId, deviceId) },
        onOpenForgetDevice = { care.dismissNotice(); vm.openForget(it) },
        forget = forget,
        sourceLabel = vm::sourceLabel,
        sourceIcon = vm::sourceIcon,
        onForgetDevice = vm::forgetDevice,
        onDismissForgetDevice = vm::closeForget,
        onRepairDevice = vm::openRepair,
        onPair = vm::openPair,
        onPairingRequests = if (deviceApprovalsOffered(approvalClient, joins.available)) {
            { showApprovals = true }
        } else {
            null
        },
        onDismissNotice = { care.dismissNotice(); vm.dismissNotice() },
        onOpenSettings = onOpenSettings,
        focusedDeviceId = focusedDeviceId,
        integrationAccess = integrationAccess,
    )

    integration?.let { IntegrationLevelDialog(it, onClose = { integration = null }, onSaved = vm::load) }

    if (showApprovals && (approvalClient != null || tailscaleServed)) {
        DeviceApprovalsSheet(
            client = approvalClient,
            onOpenSettings = onOpenSettings,
            onRequests = vm::pairingRequestsListed,
            tailscale = tailscaleJoins.takeIf { tailscaleServed },
            onTailscaleRequests = vm::tailscaleRequestsListed,
            onDismiss = { showApprovals = false },
        )
    }

    PairDeviceHost(vm)
}

/** The pair sheet, over whatever screen opened it on [vm]. */
@Composable
internal fun PairDeviceHost(vm: DevicesViewModel) {
    val pair by vm.pair.collectAsStateWithLifecycle()
    val ownerActions by vm.ownerActions.collectAsStateWithLifecycle()
    val access by vm.access.collectAsStateWithLifecycle()
    pair?.let { state ->
        PairDeviceSheet(
            state = state,
            onPair = vm::pairDevice,
            onSelectAddress = vm::selectPairAddress,
            onDismiss = vm::closePair,
            repairTarget = state.repairTarget,
            // A new integration's level is chosen in the sheet itself, so nothing is opened from here.
            integrationAccess = if (ownerActions) IntegrationAccess(access) else null,
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DevicesContent(
    devices: Loadable<List<DeviceRecord>>,
    thisDeviceId: String? = null,
    tokens: Map<String, Loadable<List<TokenRecord>>>,
    notice: DevicesViewModel.Notice? = null,
    care: DeviceCareUi = DeviceCareUi(),
    careActions: DeviceCareActions = DeviceCareActions(),
    ownerActions: Boolean = false,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onRefresh: () -> Unit = onRetry,
    onLoadTokens: (String) -> Unit = {},
    onRevokeToken: (String, String) -> Unit = { _, _ -> },
    onOpenForgetDevice: (DeviceRecord) -> Unit = {},
    forget: DevicesViewModel.ForgetState? = null,
    onForgetDevice: (DeviceForgetData) -> Unit = {},
    onDismissForgetDevice: () -> Unit = {},
    onRepairDevice: (DeviceRecord) -> Unit = {},
    onPair: () -> Unit = {},
    onPairingRequests: (() -> Unit)? = null,
    onDismissNotice: () -> Unit = {},
    onOpenSettings: () -> Unit = {},
    /** The device whose page opens at once. */
    focusedDeviceId: String? = null,
    /** The instant relative times ("just now", "5m ago") are measured from. */
    now: Long = System.currentTimeMillis(),
    sourceLabel: (String) -> String = { it.substringBefore(":") },
    sourceIcon: (String) -> SourceIconModel = { SourceIconModel() },
    integrationAccess: IntegrationAccess? = null,
) {
    val c = OmTheme.colors
    // Destructive-confirm targets (null = no dialog open).
    var revokeDeviceConfirm by remember { mutableStateOf<DeviceRecord?>(null) }
    var updateConfirm by remember { mutableStateOf<List<DeviceRecord>?>(null) }
    var withdrawConfirm by remember { mutableStateOf<DeviceRecord?>(null) }
    var revokeTokenConfirm by remember { mutableStateOf<Pair<String, String>?>(null) }

    var opened by rememberSaveable { mutableStateOf(focusedDeviceId) }
    val open = (devices as? Loadable.Content)?.value?.firstOrNull { it.id == opened }

    if (open != null) {
        val leave = { onDismissNotice(); opened = null }
        BackHandler(onBack = leave)
        DevicePage(
            device = open,
            tokens = tokens[open.id],
            isThis = open.id == thisDeviceId,
            answer = notice?.takeIf { it.deviceId == null || it.deviceId == open.id },
            health = care.health?.get(open.id),
            asking = care.asking,
            managed = care.managed?.takeIf { it.keepsDevicePaired(open.id) },
            onUpdate = if (open in updatableDevices(listOf(open), care.target)) ({ updateConfirm = listOf(open) }) else null,
            updateTarget = care.target,
            onRunHealth = { careActions.onRunHealth(open.id) },
            onWithdrawRelay = { withdrawConfirm = open },
            onLoadTokens = { onLoadTokens(open.id) },
            onRevokeDevice = { revokeDeviceConfirm = open },
            onForgetDevice = { onOpenForgetDevice(open) },
            onRepairDevice = { onRepairDevice(open) },
            onRevokeToken = { revokeTokenConfirm = it to open.id },
            now = now,
            integrationAccess = integrationAccess,
            onBack = leave,
        )
    } else Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = stringResource(R.string.gateway_settings_back),
                            tint = c.textPrimary,
                        )
                    }
                },
                title = { Text(stringResource(R.string.settings_nav_devices), style = MaterialTheme.typography.titleMedium, color = c.textPrimary) },
                actions = {
                    if (onPairingRequests != null) {
                        IconButton(onClick = onPairingRequests) {
                            Icon(Icons.Outlined.VerifiedUser, contentDescription = stringResource(R.string.devices_requests), tint = c.accent)
                        }
                    }
                    IconButton(onClick = onPair) {
                        Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.pair_title), tint = c.accent)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    scrolledContainerColor = c.bgPrimary,
                ),
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize().background(c.bgPrimary)) {
            when (devices) {
                Loadable.Loading -> LoadingView(style = LoadingStyle.Cards)
                is Loadable.Error -> GatewayErrorView(
                    context = "load devices",
                    error = devices.throwable,
                    onRetry = onRetry,
                    onOpenSettings = onOpenSettings,
                )
                is Loadable.Content -> {
                    if (devices.value.isEmpty()) {
                        DevicesEmpty()
                    } else {
                        PullToRefresh(refreshing = devices.refreshing, onRefresh = onRefresh) {
                            DevicesList(
                                devices = devices.value,
                                thisDeviceId = thisDeviceId,
                                notice = notice?.takeIf { it.deviceId == null },
                                care = care,
                                now = now,
                                onOpen = { onDismissNotice(); opened = it.id },
                                onUpdate = { updateConfirm = it },
                                onRunHealth = { careActions.onRunHealth(null) },
                            )
                        }
                    }
                }
            }
        }
    }

    revokeDeviceConfirm?.let { device ->
        RevokeDeviceDialog(
            device = device,
            signIn = if (ownerActions) trustedSignIn(device.enrollment) else null,
            onConfirm = { signIn -> careActions.onRevoke(device, signIn); revokeDeviceConfirm = null },
            onDismiss = { revokeDeviceConfirm = null },
        )
    }
    val target = care.target
    updateConfirm?.takeIf { target != null }?.let { chosen ->
        UpdateDevicesDialog(
            devices = chosen,
            target = target.orEmpty(),
            onConfirm = { careActions.onUpdate(chosen); updateConfirm = null },
            onDismiss = { updateConfirm = null },
        )
    }
    withdrawConfirm?.let { device ->
        ConfirmDialog(
            title = stringResource(R.string.device_care_withdraw_title, device.name),
            body = stringResource(R.string.device_care_withdraw_body),
            confirmLabel = stringResource(R.string.device_care_withdraw),
            onConfirm = { careActions.onWithdrawRelay(device); withdrawConfirm = null },
            onDismiss = { withdrawConfirm = null },
        )
    }
    forget?.let { state ->
        ForgetDeviceDialog(
            state = state,
            sourceLabel = sourceLabel,
            sourceIcon = sourceIcon,
            onConfirm = onForgetDevice,
            onRetry = { onOpenForgetDevice(state.device) },
            onDismiss = onDismissForgetDevice,
        )
    }
    revokeTokenConfirm?.let { (tokenId, deviceId) ->
        ConfirmDialog(
            title = stringResource(R.string.device_revoke_token),
            body = stringResource(R.string.device_revoke_token_help),
            confirmLabel = stringResource(R.string.device_care_revoke_confirm),
            onConfirm = { onRevokeToken(tokenId, deviceId); revokeTokenConfirm = null },
            onDismiss = { revokeTokenConfirm = null },
        )
    }
}

@Composable
internal fun ForgetDeviceDialog(
    state: DevicesViewModel.ForgetState,
    onConfirm: (DeviceForgetData) -> Unit,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
    initialData: DeviceForgetData = DeviceForgetData.Keep,
    sourceLabel: (String) -> String = { it.substringBefore(":") },
    sourceIcon: (String) -> SourceIconModel = { SourceIconModel() },
) {
    val c = OmTheme.colors
    var data by remember(state.impact?.fingerprint) { mutableStateOf(initialData) }
    val impact = state.impact
    androidx.compose.material3.AlertDialog(
        onDismissRequest = { if (!state.submitting) onDismiss() },
        containerColor = c.bgSecondary,
        title = { Text("Forget ${state.device.name}?", color = c.textPrimary) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
            ) {
                Text("This device will stop syncing and will no longer report device or source errors.", color = c.textSecondary)
                if (state.loading) {
                    OmSpinner()
                    Text("Reviewing this device’s sources…", color = c.textSecondary)
                }
                if (impact?.hasSources == true) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Affected sources (${impact.sources.size})", fontWeight = FontWeight.SemiBold, color = c.textPrimary)
                        impact.sources.forEach { source ->
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                SourceIcon(sourceIcon(source.id), size = 22.dp)
                                Text(sourceLabel(source.id), color = c.textPrimary, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("What happens to its data?", fontWeight = FontWeight.SemiBold, color = c.textPrimary)
                        DeviceForgetData.entries.forEach { option ->
                            Row(
                                modifier = Modifier.fillMaxWidth()
                                    .selectable(selected = data == option, enabled = !state.submitting, role = Role.RadioButton) { data = option }
                                    .heightIn(min = 48.dp)
                                    .padding(vertical = 6.dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                RadioButton(selected = data == option, onClick = null, enabled = !state.submitting)
                                Column(modifier = Modifier.padding(start = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(option.title, color = c.textPrimary, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        if (option == DeviceForgetData.Keep) {
                                            "Keep previously indexed data searchable."
                                        } else {
                                            "Remove data held only by this device."
                                        },
                                        color = c.textSecondary,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                }
                            }
                        }
                        Text(
                            "Other devices keep syncing. Their data and history already kept from forgotten devices are preserved.",
                            color = c.textSecondary,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                state.error?.let { Text(it, color = c.danger) }
            }
        },
        confirmButton = {
            if (impact != null) {
                TextButton(onClick = { onConfirm(data) }, enabled = !state.submitting && !state.loading) {
                    Text(
                        if (state.submitting) "Forgetting…" else if (data == DeviceForgetData.Delete && impact.hasSources) "Forget and delete data" else "Forget device",
                        color = if (data == DeviceForgetData.Delete) c.danger else c.accent,
                    )
                }
            } else if (!state.loading) {
                TextButton(onClick = onRetry) { Text("Try again", color = c.accent) }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !state.submitting) { Text("Cancel", color = c.textSecondary) }
        },
    )
}

@Composable
private fun ConfirmDialog(
    title: String,
    body: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(title, color = c.textPrimary) },
        text = { Text(body, color = c.textSecondary) },
        confirmButton = {
            androidx.compose.material3.TextButton(onClick = onConfirm) { Text(confirmLabel, color = c.danger) }
        },
        dismissButton = {
            androidx.compose.material3.TextButton(onClick = onDismiss) { Text(stringResource(R.string.settings_cancel), color = c.textSecondary) }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PairDeviceSheet(
    state: DevicesViewModel.PairState,
    onPair: (DevicePairingRequest) -> Unit,
    onSelectAddress: (String) -> Unit,
    onDismiss: () -> Unit,
    repairTarget: DeviceRecord?,
    integrationAccess: IntegrationAccess? = null,
) {
    val sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)
    androidx.compose.material3.ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = OmTheme.colors.bgPrimary,
    ) {
        PairDeviceSheetContent(state, onPair, onSelectAddress, repairTarget, integrationAccess)
    }
}

/** The pair sheet's content: the form, then the code at the address the gateway's plan recommends. */
@Composable
internal fun PairDeviceSheetContent(
    state: DevicesViewModel.PairState,
    onPair: (DevicePairingRequest) -> Unit,
    onSelectAddress: (String) -> Unit,
    repairTarget: DeviceRecord?,
    integrationAccess: IntegrationAccess? = null,
) {
    PairDeviceContent(
        pending = state.pending,
        kind = state.kind,
        qrPayload = state.qrPayload,
        qrError = state.qrError,
        submitting = state.submitting,
        error = state.error ?: state.stepUpProblem?.let { stringResource(it) },
        onPair = onPair,
        repairTarget = repairTarget,
        addressPlan = state.addressPlan,
        planError = state.planError,
        selectedUrl = state.selectedUrl,
        onSelectAddress = onSelectAddress,
        integrationAccess = integrationAccess,
        gatewayUrl = state.gatewayUrl,
        levelName = state.levelName,
    )
}

/** The paired devices: this phone, those connected now, the rest, and those whose access was taken back. */
@Composable
private fun DevicesList(
    devices: List<DeviceRecord>,
    thisDeviceId: String?,
    notice: DevicesViewModel.Notice?,
    care: DeviceCareUi,
    now: Long,
    onOpen: (DeviceRecord) -> Unit,
    onUpdate: (List<DeviceRecord>) -> Unit,
    onRunHealth: () -> Unit,
) {
    val grouped = remember(devices, thisDeviceId) { DeviceGrouping.group(devices, thisDeviceId) }
    val updatable = remember(devices, care.target) { updatableDevices(devices, care.target) }
    val (revoked, paired) = grouped.other.partition { it.revoked }
    val group: @Composable (Int, List<DeviceRecord>) -> Unit = { title, members ->
        if (members.isNotEmpty()) {
            GroupedSection(stringResource(title)) {
                members.forEach { DeviceListRow(it, isThis = it.id == grouped.thisDevice?.id, updates = it in updatable, now = now) { onOpen(it) } }
            }
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
    ) {
        val online = grouped.live.size + if (grouped.thisDevice?.revoked == false) 1 else 0
        PageHeader(
            when (online) {
                0 -> stringResource(R.string.devices_online_zero)
                1 -> stringResource(R.string.devices_online_one)
                else -> stringResource(R.string.devices_online_count, online)
            },
        )
        notice?.let { GroupedSection { AnswerRow(it) } }
        group(R.string.device_this, listOfNotNull(grouped.thisDevice))
        group(R.string.devices_online_now, grouped.live)
        if (updatable.isNotEmpty() || care.health != null) GroupedSection {
            if (updatable.isNotEmpty()) ActionRow(stringResource(R.string.device_care_update_all, updatable.size)) { onUpdate(updatable) }
            if (care.health != null) ActionRow(stringResource(R.string.device_care_health_run_all), enabled = !care.asking, onClick = onRunHealth)
        }
        group(R.string.devices_other, paired)
        group(R.string.devices_revoked, revoked)
    }
}

/** What a device is and how it is doing, on the row that opens its page. */
@Composable
private fun DeviceListRow(device: DeviceRecord, isThis: Boolean, updates: Boolean, now: Long, onClick: () -> Unit) {
    val c = OmTheme.colors
    val caption = listOfNotNull(
        DeviceKindMeta.label(device.kind),
        device.version?.takeIf { !device.revoked && it.isNotBlank() },
        if (!isThis && (device.revoked || device.online != true)) DeviceGrouping.statusLine(device, now = now).show() else null,
    ).joinToString(" · ")
    val notice = remember(device) { deviceNotices(device) }.firstOrNull()
    GroupedRow(
        device.name,
        caption,
        DeviceKindMeta.icon(device.kind),
        modifier = Modifier.testTag("devices.row.${device.id}"),
        titleOnOneLine = true,
        iconColor = c.textSecondary,
        note = notice?.title?.show() ?: if (updates) stringResource(R.string.device_update_available) else null,
        noteColor = notice?.tone?.color() ?: c.accent,
        opensPage = true,
        onClick = onClick,
    )
}

// --- Device-kind display metadata ------------------------------------------

/**
 * Generic device-kind → (label, icon) mapping. Device kinds are a gateway
 * concept (`collector`, `cli`, `portal`, `ios`, `android`, `agent`), not
 * source-specific, so this lives in shared UI; it mirrors the portal's
 * `KIND_LABELS` / `KindIcon`.
 */
object DeviceKindMeta {
    fun label(kind: String): String = when (kind) {
        "collector" -> "Collector"
        "cli" -> "CLI"
        "portal" -> "Portal"
        "ios" -> "iOS app"
        "android" -> "Android app"
        "agent" -> "Agent integration"
        "integration" -> "Integration"
        "browser" -> "Browser extension"
        else -> kind
    }

    fun icon(kind: String): ImageVector = when (kind) {
        // The collector is the physical host machine running the sync engine,
        // not a data store — a laptop, matching the portal + iOS collector icon.
        "collector" -> Icons.Outlined.Laptop
        "cli" -> Icons.Outlined.Terminal
        // The portal is the web UI in a browser — a browser window, matching the
        // portal's own window glyph and iOS's `macwindow`.
        "portal" -> Icons.Outlined.Web
        "ios" -> Icons.Outlined.Smartphone
        // The Android robot marks an Android device, matching the portal's
        // bugdroid glyph; a generic phone wouldn't tell it apart from an iPhone.
        "android" -> Icons.Outlined.Android
        "agent" -> Icons.Outlined.Hub
        // Third-party code plugged into Omnesis, matching the portal's plug glyph.
        "integration" -> Icons.Outlined.Power
        "browser" -> Icons.Outlined.Extension
        else -> Icons.Outlined.Devices
    }

    /**
     * Whether pairing this kind is done by scanning a QR with an Omnesis app.
     * Only the mobile apps consume the QR payload; a CLI/portal/collector pairs
     * by exchanging the raw code, so showing them a "scan with the app" QR is
     * misleading. Mirrors the portal gating the QR on `kind === "ios"`.
     */
    fun usesQr(kind: String?): Boolean = kind == "ios" || kind == "android"
}

/** The sign-in a waiting device used, as one word beside its kind. */
internal fun deviceSignInMethod(signIn: String?): String? = when (signIn) {
    "google" -> "Google"
    "apple" -> "Apple"
    "passkey" -> "Passkey"
    else -> null
}

@Composable
private fun DevicesEmpty() {
    val c = OmTheme.colors
    Column(
        Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(Icons.Outlined.Devices, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(36.dp))
        Spacer(Modifier.height(10.dp))
        Text(stringResource(R.string.devices_empty), style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        Spacer(Modifier.height(4.dp))
        Text(
            stringResource(R.string.devices_empty_help),
            style = MaterialTheme.typography.bodySmall,
            color = c.textSecondary,
            textAlign = TextAlign.Center,
        )
    }
}

// --- Previews --------------------------------------------------------------

private fun sampleDevices(): List<DeviceRecord> = listOf(
    DeviceRecord(
        id = "dev-collector-1",
        name = "Studio Desktop",
        kind = "collector",
        pairedAt = System.currentTimeMillis() - 86_400_000L * 30,
        lastSeenAt = System.currentTimeMillis() - 45_000L,
        capabilities = DeviceCapabilities(hostname = "studio-desktop.local"),
        online = true,
    ),
    DeviceRecord(
        id = "dev-android-1",
        name = "Maya's Phone",
        kind = "android",
        pairedAt = System.currentTimeMillis() - 86_400_000L * 5,
        lastSeenAt = System.currentTimeMillis() - 600_000L,
        online = false,
    ),
    DeviceRecord(
        id = "dev-agent-1",
        name = "Northstar Agent",
        kind = "agent",
        pairedAt = System.currentTimeMillis() - 86_400_000L * 2,
        lastSeenAt = System.currentTimeMillis() - 120_000L,
        capabilities = DeviceCapabilities(
            agentIntegration = AgentIntegrationCapability(
                harness = "openclaw",
                maxConcurrentRuns = 2,
            ),
        ),
        online = true,
    ),
)

private fun sampleTokens(): Map<String, Loadable<List<TokenRecord>>> = mapOf(
    "dev-collector-1" to Loadable.Content(
        listOf(
            TokenRecord(
                id = "tok-1",
                deviceId = "dev-collector-1",
                name = "initial",
                scopes = listOf("admin", "write:*"),
                createdAt = System.currentTimeMillis() - 86_400_000L * 30,
                lastUsedAt = System.currentTimeMillis() - 45_000L,
            ),
            TokenRecord(
                id = "tok-2",
                deviceId = "dev-collector-1",
                name = null,
                scopes = listOf("read"),
                createdAt = System.currentTimeMillis() - 86_400_000L * 12,
                lastUsedAt = null,
            ),
        ),
    ),
)

@Preview(name = "Devices · list · dark")
@Composable
private fun DevicesPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        DevicesContent(
            devices = Loadable.Content(sampleDevices()),
            tokens = sampleTokens(),
            onBack = {}, onRetry = {},
        )
    }
}

@Preview(name = "Devices · empty · dark")
@Composable
private fun DevicesEmptyPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        DevicesContent(
            devices = Loadable.Content(emptyList()),
            tokens = emptyMap(),
            onBack = {}, onRetry = {},
        )
    }
}
