// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.devices

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Android
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Extension
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.KeyboardArrowDown
import androidx.compose.material.icons.outlined.KeyboardArrowUp
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Power
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.VpnKey
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material.icons.outlined.Web
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.TextButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.SourceIcon
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmRadius
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.dto.AgentIntegrationCapability
import dev.omnesis.android.transport.dto.DeviceCapabilities
import dev.omnesis.android.transport.dto.DeviceEnrollmentRecord
import dev.omnesis.android.transport.dto.DeviceForgetData
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.TokenRecord
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.access.IntegrationLevelDialog
import dev.omnesis.android.ui.access.IntegrationLevelTarget
import dev.omnesis.android.ui.common.TimeFormat
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.ManagedInstallation
import kotlinx.coroutines.delay

/** How often an update or a health check still under way is read again. */
private const val CARE_POLL_MS = 3_000L

/**
 * Device-management screen — Android counterpart of the iOS `DevicesView` and a
 * port of the portal's Settings → Devices tab. Lists every paired device with
 * its kind, live-connection state, and paired / activity times; expanding a row reveals
 * the credentials (tokens) minted for it. Reached from the Settings Gateway card.
 *
 * Beyond listing, this surface mutates: update a device or check its health, take
 * back a phone's relay access, revoke a token or a device, forget a revoked device
 * (each destructive one behind a confirm), and pair a new device (one-time code +
 * generated QR). Credentials with custom scopes are issued from the CLI, so the
 * card only points there. Mutations follow the refresh-after-mutation +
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
        onExpand = vm::loadTokens,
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
    onExpand: (String) -> Unit = {},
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
    otherExpanded: Boolean = false,
    focusedDeviceId: String? = null,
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

    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowBack,
                            contentDescription = "Back to Settings",
                            tint = c.accent,
                        )
                    }
                },
                title = { Text("Devices", style = MaterialTheme.typography.titleMedium, color = c.textPrimary) },
                actions = {
                    if (onPairingRequests != null) {
                        IconButton(onClick = onPairingRequests) {
                            Icon(Icons.Outlined.VerifiedUser, contentDescription = "Pairing requests", tint = c.textPrimary)
                        }
                    }
                    IconButton(onClick = onPair) {
                        Icon(Icons.Outlined.Add, contentDescription = "Pair a device", tint = c.textPrimary)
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
                                tokens = tokens,
                                notice = notice,
                                care = care,
                                onUpdate = { updateConfirm = it },
                                onRunHealth = careActions.onRunHealth,
                                onWithdrawRelay = { withdrawConfirm = it },
                                onExpand = onExpand,
                                onRevokeDevice = { revokeDeviceConfirm = it },
                                onForgetDevice = onOpenForgetDevice,
                                onRepairDevice = onRepairDevice,
                                onRevokeToken = { tokenId, deviceId -> revokeTokenConfirm = tokenId to deviceId },
                                onDismissNotice = onDismissNotice,
                                otherExpanded = otherExpanded,
                                focusedDeviceId = focusedDeviceId,
                                integrationAccess = integrationAccess,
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
            title = "Revoke token?",
            body = "Any process still using this token will start getting 401s on its next request.",
            confirmLabel = "Revoke",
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
        text = { Text(body, color = c.textSecondary, style = MaterialTheme.typography.bodySmall) },
        confirmButton = {
            androidx.compose.material3.TextButton(onClick = onConfirm) { Text(confirmLabel, color = c.danger) }
        },
        dismissButton = {
            androidx.compose.material3.TextButton(onClick = onDismiss) { Text("Cancel", color = c.accent) }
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

@Composable
private fun DevicesList(
    devices: List<DeviceRecord>,
    thisDeviceId: String?,
    tokens: Map<String, Loadable<List<TokenRecord>>>,
    notice: DevicesViewModel.Notice?,
    care: DeviceCareUi,
    onUpdate: (List<DeviceRecord>) -> Unit,
    onRunHealth: (String?) -> Unit,
    onWithdrawRelay: (DeviceRecord) -> Unit,
    onExpand: (String) -> Unit,
    onRevokeDevice: (DeviceRecord) -> Unit,
    onForgetDevice: (DeviceRecord) -> Unit,
    onRepairDevice: (DeviceRecord) -> Unit,
    onRevokeToken: (String, String) -> Unit,
    onDismissNotice: () -> Unit,
    otherExpanded: Boolean,
    focusedDeviceId: String?,
    integrationAccess: IntegrationAccess?,
) {
    var showOther by remember { mutableStateOf(otherExpanded || focusedDeviceId != null) }
    val grouped = remember(devices, thisDeviceId) { DeviceGrouping.group(devices, thisDeviceId) }
    LaunchedEffect(focusedDeviceId, devices) {
        if (focusedDeviceId != null && devices.any { it.id == focusedDeviceId }) {
            onExpand(focusedDeviceId)
        }
    }

    val updatable = remember(devices, care.target) { updatableDevices(devices, care.target) }
    val card: @Composable (DeviceRecord, Boolean) -> Unit = { device, isThis ->
        DeviceCard(
            device = device,
            isThis = isThis,
            tokens = tokens[device.id],
            failure = notice?.takeIf { it.deviceId == device.id && !it.ok }?.text,
            health = care.health?.get(device.id),
            asking = care.asking,
            managed = care.managed?.takeIf { it.keepsDevicePaired(device.id) },
            onUpdate = if (device in updatable) ({ onUpdate(listOf(device)) }) else null,
            onRunHealth = { onRunHealth(device.id) },
            onWithdrawRelay = { onWithdrawRelay(device) },
            onExpand = { onExpand(device.id) },
            onRevokeDevice = { onRevokeDevice(device) },
            onForgetDevice = { onForgetDevice(device) },
            onRepairDevice = { onRepairDevice(device) },
            onRevokeToken = { tokenId -> onRevokeToken(tokenId, device.id) },
            integrationAccess = integrationAccess,
        )
    }

    LazyColumn(
        Modifier.fillMaxWidth(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(OmSpacing.lg),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.md),
    ) {
        item("stats") { DevicesStatsBar(devices) }
        if (updatable.isNotEmpty() || care.health != null) {
            item("fleet") {
                FleetActions(
                    updatable = updatable.size,
                    healthOffered = care.health != null,
                    asking = care.asking,
                    onUpdateAll = { onUpdate(updatable) },
                    onRunHealth = { onRunHealth(null) },
                )
            }
        }
        // A notice about one device is rendered in that device's card instead:
        // the only affordance that can refuse — Forget, on a revoked device —
        // lives in a group the user had to scroll to and expand, so a banner
        // pinned to the top of the list would paint off-screen.
        notice?.takeIf { it.deviceId == null }?.let { n ->
            item("notice") { NoticeBanner(n, onDismissNotice) }
        }

        grouped.thisDevice?.let { device ->
            item("h-this") { GroupHeader("This device", null) }
            item("c-${device.id}") {
                card(device, true)
            }
        }

        item("h-live") { GroupHeader("Live connections", grouped.live.size) }
        if (grouped.live.isEmpty()) {
            item("connected-empty") {
                Text("No other live connections right now.", fontSize = 12.sp, color = OmTheme.colors.textMuted)
            }
        } else {
            items(grouped.live, key = { "l-${it.id}" }) { device ->
                card(device, false)
            }
        }

        if (grouped.other.isNotEmpty()) {
            item("h-other") {
                OtherDevicesToggle(grouped.other.size, showOther) { showOther = !showOther }
            }
            if (showOther) {
                items(grouped.other, key = { "o-${it.id}" }) { device ->
                    card(device, false)
                }
            }
        }

        item("footer") {
            Text(
                "Tap a device to see its credentials.",
                fontSize = 11.sp,
                color = OmTheme.colors.textMuted,
                modifier = Modifier.padding(top = OmSpacing.sm),
            )
        }
    }
}

@Composable
private fun GroupHeader(title: String, count: Int?) {
    val c = OmTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(top = OmSpacing.sm),
    ) {
        Text(
            title.uppercase(),
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.5.sp,
            color = c.textMuted,
        )
        if (count != null) CountPill(count)
    }
}

@Composable
private fun CountPill(n: Int) {
    val c = OmTheme.colors
    Text(
        n.toString(),
        fontSize = 11.sp,
        fontWeight = FontWeight.Medium,
        color = c.textSecondary,
        modifier = Modifier
            .clip(CircleShape)
            .background(c.bgTertiary)
            .padding(horizontal = 7.dp, vertical = 1.dp),
    )
}

@Composable
private fun OtherDevicesToggle(count: Int, expanded: Boolean, onToggle: () -> Unit) {
    val c = OmTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .clickable { onToggle() }
            .padding(top = OmSpacing.sm),
    ) {
        Icon(
            if (expanded) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(16.dp),
        )
        Text(
            "OTHER DEVICES",
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.5.sp,
            color = c.textMuted,
        )
        CountPill(count)
    }
}

@Composable
private fun NoticeBanner(notice: DevicesViewModel.Notice, onDismiss: () -> Unit) {
    val c = OmTheme.colors
    val tint = if (notice.ok) c.success else c.danger
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(tint.copy(alpha = 0.10f))
            .border(1.dp, tint.copy(alpha = 0.4f), RoundedCornerShape(OmRadius.medium))
            .clickable { onDismiss() }
            .padding(OmSpacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(notice.text, fontSize = 12.sp, color = tint, modifier = Modifier.weight(1f))
    }
}

/** The refusal, in the card that produced it. */
@Composable
private fun CardFailure(text: String) {
    val c = OmTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.danger.copy(alpha = 0.10f))
            .border(1.dp, c.danger.copy(alpha = 0.4f), RoundedCornerShape(OmRadius.medium))
            .padding(OmSpacing.sm),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            Icons.Outlined.Warning,
            contentDescription = null,
            tint = c.danger,
            modifier = Modifier.size(14.dp),
        )
        Text(text, fontSize = 12.sp, color = c.danger, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun DevicesStatsBar(devices: List<DeviceRecord>) {
    val live = DeviceGrouping.liveConnectionCount(devices)
    val revoked = DeviceGrouping.revokedCount(devices)
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        StatChip(devices.size, if (devices.size == 1) "device" else "devices")
        StatChip(live, if (live == 1) "live connection" else "live connections")
        if (revoked > 0) StatChip(revoked, "revoked")
    }
}

@Composable
private fun StatChip(value: Int, label: String) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            value.toString(),
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = c.textPrimary,
            style = TextStyle(fontFeatureSettings = "tnum"),
        )
        Text(label, fontSize = 12.sp, color = c.textMuted)
    }
}

// --- Device card (header + expandable token list) --------------------------

@Composable
fun DeviceCard(
    device: DeviceRecord,
    tokens: Loadable<List<TokenRecord>>?,
    isThis: Boolean = false,
    /**
     * Why the last action on this device failed, rendered under the header so
     * the message lands where the action was taken rather than at the top of a
     * list the card may be scrolled far below.
     */
    failure: String? = null,
    /** The device's latest health check; null when the gateway has none to give. */
    health: DeviceDoctorEntry? = null,
    /** A health check is being asked for, so no other can be. */
    asking: Boolean = false,
    /** The program that depends on this device staying paired. */
    managed: ManagedInstallation? = null,
    /** Null when the gateway would not command this device to update. */
    onUpdate: (() -> Unit)? = null,
    onRunHealth: () -> Unit = {},
    onWithdrawRelay: () -> Unit = {},
    onExpand: () -> Unit = {},
    onRevokeDevice: () -> Unit = {},
    onForgetDevice: () -> Unit = {},
    onRepairDevice: () -> Unit = {},
    onRevokeToken: (String) -> Unit = {},
    startExpanded: Boolean = false,
    /** The instant the card's relative times ("just now", "5m ago") are measured from. */
    now: Long = System.currentTimeMillis(),
    /** Given where this phone may choose an integration's access level. */
    integrationAccess: IntegrationAccess? = null,
) {
    val c = OmTheme.colors
    var expanded by remember { mutableStateOf(startExpanded) }
    val enrollment = device.enrollment
    val notices = remember(device) { deviceNotices(device) }

    // Trigger the lazy token fetch the first time the row opens.
    LaunchedEffect(expanded) {
        if (expanded) onExpand()
    }

    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.large))
            .background(c.bgSecondary)
            .border(
                if (isThis) 1.5.dp else 1.dp,
                if (isThis) c.accent else c.border,
                RoundedCornerShape(OmRadius.large),
            )
            .clickable { expanded = !expanded }
            .padding(OmSpacing.md),
    ) {
        DeviceHeader(
            device,
            expanded,
            menu = DeviceActions.menu(device, isThis, canUpdate = onUpdate != null, keptPaired = managed != null),
            isThis = isThis,
            onUpdate = { onUpdate?.invoke() },
            onRevokeDevice = onRevokeDevice,
            onForgetDevice = onForgetDevice,
            onRepairDevice = onRepairDevice,
        )
        enrollment?.let(::deviceJoinLabel)?.let {
            Spacer(Modifier.height(OmSpacing.sm))
            DeviceJoinRow(it)
        }
        if (notices.isNotEmpty()) {
            Spacer(Modifier.height(OmSpacing.sm))
            DeviceNotices(notices, expanded, onUpdate)
        }
        failure?.let {
            Spacer(Modifier.height(OmSpacing.sm))
            CardFailure(it)
        }
        AnimatedVisibility(visible = expanded) {
            Column {
                Spacer(Modifier.height(OmSpacing.md))
                androidx.compose.material3.HorizontalDivider(thickness = 1.dp, color = c.borderLight)
                Spacer(Modifier.height(OmSpacing.md))
                DeviceTimesRow(device, isThis = isThis, now = now)
                Spacer(Modifier.height(OmSpacing.sm))
                Text(
                    device.id,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = c.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!device.revoked && device.versionState == "behind") {
                    Spacer(Modifier.height(OmSpacing.sm))
                    CardNote(stringResource(R.string.device_care_version_behind))
                }
                managed?.let {
                    Spacer(Modifier.height(OmSpacing.sm))
                    CardNote(managedReason(it).show())
                }
                health?.let {
                    Spacer(Modifier.height(OmSpacing.md))
                    DeviceHealth(it, asking = asking, now = now, onRun = onRunHealth)
                }
                if (device.isPhone) {
                    Spacer(Modifier.height(OmSpacing.md))
                    DeviceNotifications(device, now = now, onWithdraw = onWithdrawRelay)
                }
                Spacer(Modifier.height(OmSpacing.md))
                // A revoked integration keeps its row only to be taken off its level.
                if (integrationAccess != null && device.kind == INTEGRATION_KIND && (!device.revoked || device.accessLevelId != null)) {
                    IntegrationLevelRow(device, integrationAccess)
                    Spacer(Modifier.height(OmSpacing.md))
                }
                TokenSection(tokens, now = now, revocable = managed == null, onRevokeToken = onRevokeToken)
                // The pointer sits under the loaded list, never beside the
                // spinner or an error; a revoked device can take no new
                // credential, so it gets no pointer at all.
                if (!device.revoked && tokens is Loadable.Content) {
                    Spacer(Modifier.height(OmSpacing.sm))
                    CliCredentialsFootnote()
                }
            }
        }
    }
}

@Composable
private fun CardNote(text: String) {
    Text(text, fontSize = 12.sp, lineHeight = 16.sp, color = OmTheme.colors.textSecondary)
}

@Composable
private fun DeviceHeader(
    device: DeviceRecord,
    expanded: Boolean,
    menu: List<DeviceMenuItem>,
    isThis: Boolean = false,
    onUpdate: () -> Unit = {},
    onRevokeDevice: () -> Unit = {},
    onForgetDevice: () -> Unit = {},
    onRepairDevice: () -> Unit = {},
) {
    val c = OmTheme.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
        Icon(
            DeviceKindMeta.icon(device.kind),
            contentDescription = null,
            tint = c.textSecondary,
            modifier = Modifier.size(20.dp),
        )
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    device.name,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = c.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (isThis) ThisDeviceBadge()
                if (device.revoked) RevokedBadge()
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(DeviceKindMeta.label(device.kind), fontSize = 11.sp, color = c.textMuted)
                val integration = device.capabilities?.agentIntegration
                val host = device.capabilities?.hostname
                if (integration != null) {
                    Text(
                        "· ${agentHarnessLabel(integration.harness)}",
                        fontSize = 11.sp,
                        color = c.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else if (!host.isNullOrBlank()) {
                    Text(
                        "· $host",
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        color = c.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
                if (!device.revoked && !device.version.isNullOrBlank()) {
                    Text("· ${device.version}", fontSize = 11.sp, color = c.textMuted, maxLines = 1, modifier = Modifier.testTag("device.version"))
                }
            }
            StatusLabel(device, isThis = isThis)
        }
        DeviceMenu(menu) { action ->
            when (action) {
                DeviceAction.Update -> onUpdate()
                DeviceAction.Repair -> onRepairDevice()
                DeviceAction.Revoke -> onRevokeDevice()
                DeviceAction.Forget -> onForgetDevice()
            }
        }
        Icon(
            if (expanded) Icons.Outlined.KeyboardArrowUp else Icons.Outlined.KeyboardArrowDown,
            contentDescription = null,
            tint = c.textMuted,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun ThisDeviceBadge() {
    val c = OmTheme.colors
    Text(
        "THIS DEVICE",
        fontSize = 9.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.3.sp,
        color = c.accent,
        modifier = Modifier
            .clip(CircleShape)
            .border(1.dp, c.accent.copy(alpha = 0.5f), CircleShape)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** Revocation keeps the row: the only thing left to do with it is forget it. */
@Composable
private fun RevokedBadge() {
    val c = OmTheme.colors
    Text(
        "REVOKED",
        fontSize = 9.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 0.3.sp,
        color = c.danger,
        modifier = Modifier
            .clip(CircleShape)
            .border(1.dp, c.danger.copy(alpha = 0.5f), CircleShape)
            .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

/** Every action on the device, from the one list [DeviceActions.menu] gives. */
@Composable
private fun DeviceMenu(items: List<DeviceMenuItem>, perform: (DeviceAction) -> Unit) {
    val c = OmTheme.colors
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.size(28.dp).testTag("devices.actions")) {
            Icon(Icons.Outlined.MoreVert, contentDescription = "Device actions", tint = c.textMuted, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (item in items) {
                DropdownMenuItem(
                    text = { Text(item.action.title.show(), color = if (item.action.destructive) c.danger else Color.Unspecified) },
                    enabled = item.enabled,
                    onClick = { open = false; perform(item.action) },
                )
            }
        }
    }
}

/** Revocation first, then current-client activity, live transport for others, then last activity. */
@Composable
private fun StatusLabel(device: DeviceRecord, isThis: Boolean) {
    val c = OmTheme.colors
    val activeNow = !device.revoked && (isThis || device.online == true)
    val fg = when {
        device.revoked -> c.danger
        activeNow -> c.success
        else -> c.textMuted
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(fg))
        val path = when (device.connectionPath) {
            "local" -> dev.omnesis.android.transport.routing.GatewayConnectionPath.LOCAL
            "relay" -> dev.omnesis.android.transport.routing.GatewayConnectionPath.RELAY
            "reconnecting" -> dev.omnesis.android.transport.routing.GatewayConnectionPath.RECONNECTING
            else -> null
        }
        if (!device.revoked && path != null) dev.omnesis.android.ui.common.GatewayConnectionPill(path)
        else Text(
            DeviceGrouping.statusLine(device, isCurrent = isThis),
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = fg,
            maxLines = 1,
        )
    }
}

@Composable
private fun DeviceTimesRow(device: DeviceRecord, isThis: Boolean, now: Long) {
    Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        MetaPair("Paired", TimeFormat.relative(device.pairedAt, now))
        MetaPair(
            "Last activity",
            if (isThis) "now" else device.lastSeenAt?.let { TimeFormat.relative(it, now) } ?: "not recorded",
        )
    }
}

@Composable
private fun MetaPair(label: String, value: String) {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(label, fontSize = 10.sp, color = c.textMuted)
        Text(value, fontSize = 12.sp, color = c.textSecondary)
    }
}

// --- Token section ---------------------------------------------------------

@Composable
private fun TokenSection(tokens: Loadable<List<TokenRecord>>?, now: Long, revocable: Boolean, onRevokeToken: (String) -> Unit) {
    val c = OmTheme.colors
    when (tokens) {
        null, Loadable.Loading -> LoadingRows(count = 2, label = "Loading tokens…")
        is Loadable.Error -> Text(
            "Couldn't load tokens",
            fontSize = 12.sp,
            color = c.warning,
        )
        is Loadable.Content -> {
            if (tokens.value.isEmpty()) {
                Text("No tokens", fontSize = 12.sp, color = c.textMuted)
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
                    Text(
                        "CREDENTIALS",
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 0.6.sp,
                        color = c.textMuted,
                    )
                    tokens.value.forEach { TokenRow(it, now = now, revocable = revocable, onRevoke = { onRevokeToken(it.id) }) }
                }
            }
        }
    }
}

/**
 * Where to get another credential. The app only lists and revokes them;
 * credentials with custom scopes are issued from the CLI.
 */
@Composable
private fun CliCredentialsFootnote() {
    val c = OmTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text("Extra credentials are issued from the CLI:", fontSize = 11.sp, color = c.textMuted)
        Text(
            "omnesis tokens create --device <device> --scopes …",
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
            color = c.textMuted,
        )
    }
}

@Composable
private fun TokenRow(token: TokenRecord, now: Long, revocable: Boolean, onRevoke: () -> Unit) {
    val c = OmTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(OmRadius.medium))
            .background(c.bgTertiary)
            .padding(OmSpacing.sm),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Icons.Outlined.VpnKey, contentDescription = null, tint = c.textMuted, modifier = Modifier.size(12.dp))
            val labelled = !token.name.isNullOrBlank()
            Text(
                if (labelled) token.name!! else "unlabeled",
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = if (labelled) c.textPrimary else c.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                "Revoke",
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (revocable) c.danger else c.textMuted,
                modifier = Modifier.clickable(enabled = revocable) { onRevoke() }.padding(start = 6.dp),
            )
        }
        if (token.scopes.isNotEmpty()) {
            ScopeChipRow(token.scopes)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
            Text("created ${TimeFormat.relative(token.createdAt, now)}", fontSize = 10.sp, color = c.textMuted)
            Text("used ${TimeFormat.relative(token.lastUsedAt ?: 0L, now)}", fontSize = 10.sp, color = c.textMuted)
        }
    }
}

/**
 * Wrapped row of scope chips. Scope strings are the gateway's canonical
 * vocabulary (`read`, `admin`, `write:*`, `write:<type>`, …) — rendered
 * verbatim so the labels match the portal's `ScopeChip`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ScopeChipRow(scopes: List<String>) {
    val c = OmTheme.colors
    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        scopes.forEach { scope ->
            val admin = scope == "admin" || scope.startsWith("admin:")
            Text(
                scope,
                fontSize = 10.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Medium,
                color = if (admin) c.accentHover else c.textSecondary,
                modifier = Modifier
                    .clip(RoundedCornerShape(OmRadius.small))
                    .background(if (admin) c.accent.copy(alpha = 0.15f) else c.bgSecondary)
                    .border(1.dp, c.border, RoundedCornerShape(OmRadius.small))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
    }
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

/**
 * How a device came to join, under its name. It only says so: a device that joined with the
 * Omnesis account has the same actions as any other, in its menu.
 */
@Composable
private fun DeviceJoinRow(label: String) {
    Text(
        label,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        color = OmTheme.colors.textSecondary,
        // Lines up with the name, past the kind icon.
        modifier = Modifier.padding(start = 20.dp + OmSpacing.sm).testTag("device.joined"),
    )
}

/** How a device joined, in the words the Devices screen uses, or null when it was paired with a code or QR. */
internal fun deviceJoinLabel(enrollment: DeviceEnrollmentRecord): String? = when (enrollment.method) {
    // A device that joined by signing in reads the same whatever the sign-in was.
    "automatic" -> "Joined with Omnesis account"
    "approved" -> "Approved"
    else -> null
}

/** The sign-in a waiting device used, as one word beside its kind. */
internal fun deviceSignInMethod(signIn: String?): String? = when (signIn) {
    "google" -> "Google"
    "apple" -> "Apple"
    "passkey" -> "Passkey"
    else -> null
}

private fun agentHarnessLabel(harness: String): String = when (harness.lowercase()) {
    "openclaw" -> "OpenClaw"
    "hermes" -> "Hermes"
    else -> harness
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
        Text("No devices", style = MaterialTheme.typography.titleSmall, color = c.textPrimary)
        Spacer(Modifier.height(4.dp))
        Text(
            "Paired phones, collectors, and CLI sessions show up here once they connect to the gateway.",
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
