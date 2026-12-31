// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.settings

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Science
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.omnesis.android.AppVersionInfo
import dev.omnesis.android.R
import dev.omnesis.android.share.ShareSettingsSection
import dev.omnesis.android.designsystem.components.OmSpinner
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.distribution.DistributionSettingsSection
import dev.omnesis.android.feature.activitysegments.ui.ActivitySegmentsSettingsSection
import dev.omnesis.android.feature.appusage.ui.AppUsageSettingsSection
import dev.omnesis.android.feature.health.ui.HealthSettingsSection
import dev.omnesis.android.feature.photos.ui.PhotosSettingsSection
import dev.omnesis.android.setup.ui.LocalOpenModels
import dev.omnesis.android.session.GatewayNotices
import dev.omnesis.android.setup.ui.LocalOpenPhoneSetupStep
import dev.omnesis.android.transport.PermissionHealthEntry
import dev.omnesis.android.transport.PushHealth
import dev.omnesis.android.transport.ws.DeviceSocket
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.transport.ws.GatewayConnectionStatus
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.DisclosureRow
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetPage
import dev.omnesis.android.ui.common.GroupedSwitch
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.NotificationHealthBanner
import dev.omnesis.android.ui.common.NotificationSetupBanner
import dev.omnesis.android.ui.common.NotificationSetupIssue
import dev.omnesis.android.ui.common.PermissionHealthBanner
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.common.PushHealthBanner
import dev.omnesis.android.ui.common.TextAfterIcon
import dev.omnesis.android.ui.common.ValueRow
import dev.omnesis.android.ui.common.hairlineFrom
import dev.omnesis.android.ui.common.notificationSetupIssue
import dev.omnesis.android.ui.models.modelReason
import dev.omnesis.android.ui.phonesetup.PhoneSetupSettingsSection
import dev.omnesis.android.ui.settings.gateway.gatewayNoticeText
import kotlinx.coroutines.launch

const val MOBILE_PRIVACY_POLICY_URL = "https://omnesis.dev/mobile-privacy-policy"
const val NOTIFICATION_SETUP_URL = "https://omnesis.dev/docs/notifications#setup"

fun openMobilePrivacyPolicy(context: Context) {
    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(MOBILE_PRIVACY_POLICY_URL)))
}

@Composable
fun SettingsScreen(
    onClose: () -> Unit,
    onUnpaired: () -> Unit,
    focusedSourceId: String? = null,
    onRepair: () -> Unit = {},
    onOpenLab: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    onOpenDevices: () -> Unit = {},
    onOpenPolicies: () -> Unit = {},
    onOpenOmnesisAccount: () -> Unit = {},
    onOpenGatewaySettings: () -> Unit = {},
    onOpenAccessAuthorization: () -> Unit = {},
    onOpenAccessHome: () -> Unit = {},
    onOpenPhoneSetup: () -> Unit = {},
    onOpenPhoneSetupStep: (String) -> Unit = {},
    vm: SettingsViewModel = hiltViewModel(),
) {
    val labAvailable by vm.labAvailable.collectAsStateWithLifecycle()
    val mode by vm.appearanceMode.collectAsStateWithLifecycle()
    val gateway by vm.gateway.collectAsStateWithLifecycle()
    val connection by vm.connection.collectAsStateWithLifecycle()
    val pushHealth by vm.pushHealth.collectAsStateWithLifecycle()
    val permissionHealth by vm.permissionHealth.collectAsStateWithLifecycle()
    val notificationHealth by vm.notificationHealth.collectAsStateWithLifecycle()
    val phoneSetupSummary by vm.phoneSetupSummary.collectAsStateWithLifecycle()
    val phoneSetupReady by vm.phoneSetupReady.collectAsStateWithLifecycle()
    val backgroundSyncing by vm.backgroundSyncing.collectAsStateWithLifecycle()
    val pushPlan by vm.pushPlan.collectAsStateWithLifecycle()
    val pushRegistrationFailed by vm.pushRegistrationFailed.collectAsStateWithLifecycle()
    val voice by vm.voice.collectAsStateWithLifecycle()
    val modelHealth by vm.modelHealth.collectAsStateWithLifecycle()
    val omnesisAccountOffered by vm.omnesisAccountOffered.collectAsStateWithLifecycle()
    val accessLevelEditing by vm.accessLevelEditing.collectAsStateWithLifecycle()
    val gatewayNotices by vm.gatewayNotices.collectAsStateWithLifecycle()
    val visiblePermissionHealth = permissionHealthForFocus(permissionHealth, focusedSourceId)
    val notificationIssue = notificationSetupIssue(vm.pushConfigured, pushPlan, notificationHealth, pushRegistrationFailed)
    val context = LocalContext.current
    var languageMode by remember { mutableStateOf(AppLocaleManager.currentMode(context)) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        vm.refreshPermissions()
        languageMode = AppLocaleManager.currentMode(context)
    }
    val notificationPermissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        vm.onNotificationPermissionAnswered()
    }
    // Android's unused-app restrictions screen must be started for a result; the answer is re-read on return.
    val backgroundSyncingLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        vm.refreshPermissions()
    }
    // A source card's "Set up" opens the phone setup flow on that source's page.
    CompositionLocalProvider(LocalOpenPhoneSetupStep provides onOpenPhoneSetupStep, LocalOpenModels provides onOpenModels) {
        SettingsContent(
            gateway = gateway,
            connection = connection,
            mode = mode,
            languageMode = languageMode,
            onSetLanguage = { selected ->
                languageMode = selected
                AppLocaleManager.setMode(context, selected)
            },
            appVersion = vm.appVersion,
            onClose = onClose,
            onSetAppearance = vm::setAppearance,
            onSaveUrl = vm::updateUrl,
            onUnpair = { vm.unpair(onUnpaired) },
            // repair() wipes the token and flips SessionManager to Unpaired; RootScreen then swaps
            // the pairing surface forward. onRepair lets the host dismiss any settings overlay.
            onRepair = { vm.repair(); onRepair() },
            labAvailable = labAvailable,
            onOpenLab = onOpenLab,
            onOpenModels = onOpenModels,
            modelsNeedAttention = modelHealth.needsAttention,
            onOpenDevices = onOpenDevices,
            onOpenPolicies = onOpenPolicies,
            onOpenAccessAuthorization = onOpenAccessAuthorization,
            onOpenAccessHome = onOpenAccessHome.takeIf { accessLevelEditing },
            onOpenPrivacyPolicy = { openMobilePrivacyPolicy(context) },
            voice = voice,
            onSetTranscribeOnGateway = vm::setTranscribeOnGateway,
            omnesisAccountOffered = omnesisAccountOffered,
            onOpenOmnesisAccount = onOpenOmnesisAccount,
            onOpenGatewaySettings = onOpenGatewaySettings,
            onOpenNotificationSettings = { vm.openNotificationSettings(context) },
            gatewayNotices = gatewayNotices,
            notices = settingsNotices(
                notification = notificationIssue?.let { issue ->
                    {
                        if (issue == NotificationSetupIssue.PERMISSION) {
                            // Android's side of delivery: asks for the permission while Android still would, then opens its settings.
                            NotificationHealthBanner(
                                status = notificationHealth,
                                onTurnOn = if (vm.notificationPromptAvailable()) {
                                    { notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) }
                                } else {
                                    null
                                },
                            ) { vm.openNotificationSettings(context) }
                        } else {
                            NotificationSetupBanner(
                                issue = issue,
                                appId = vm.pushAppId,
                                onRetry = vm::retryPushSetup,
                                onHelp = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(NOTIFICATION_SETUP_URL))) },
                            )
                        }
                    }
                },
                permissions = visiblePermissionHealth.takeIf { shown -> focusedSourceId != null || shown.any { it.actionable.isNotEmpty() } }?.let { shown ->
                    {
                        if (shown.any { it.actionable.isNotEmpty() }) {
                            PermissionHealthBanner(shown, vm::sourceLabel, initiallyOpen = focusedSourceId != null) { sourceId, capabilityId ->
                                vm.repairPermission(context, sourceId, capabilityId)
                            }
                        } else {
                            GroupedRow(stringResource(R.string.settings_permissions_resolved), icon = Icons.Outlined.CheckCircle, iconColor = OmTheme.colors.success)
                        }
                    }
                },
                delivery = pushHealth.takeUnless { PushHealth.isHealthy(it.snapshot) }?.let { health ->
                    {
                        DisclosureRow(
                            stringResource(R.string.settings_notice_delivery),
                            icon = Icons.Outlined.WarningAmber,
                            iconColor = OmTheme.colors.warning,
                        ) {
                            GroupedContent {
                                PushHealthBanner(
                                    snapshot = health.snapshot,
                                    retryPhase = health.retryPhase,
                                    labelForSourceId = vm::sourceLabel,
                                    unitLabelForSourceId = vm::sourceUnitLabel,
                                    onRetry = vm::retryDelivery,
                                    onDiscardUndelivered = vm::discardUndelivered,
                                )
                            }
                        }
                    }
                },
            ),
            phoneSection = {
                PhoneSetupSettingsSection(
                    summary = phoneSetupSummary,
                    setupReady = phoneSetupReady,
                    backgroundSyncing = backgroundSyncing,
                    onOpenSetup = onOpenPhoneSetup,
                    onOpenBackgroundSettings = {
                        vm.backgroundSyncingIntent()?.let { intent -> backgroundSyncingLauncher.launch(intent) }
                    },
                )
            },
            // All health specifics live in :feature-health; the app just mounts the section.
            watchSection = { WatchSettingsSection() },
            shareSection = { ShareSettingsSection() },
            healthSection = { HealthSettingsSection() },
            // Distribution-specific sources are supplied only by the artifact that ships them.
            distributionSection = { DistributionSettingsSection() },
            // And for app usage — everything specific lives in :feature-app-usage.
            appUsageSection = { AppUsageSettingsSection() },
            // And for activity segments — everything specific lives in :feature-activity-segments.
            activitySegmentsSection = { ActivitySegmentsSettingsSection() },
            // And for photos — everything specific lives in :feature-photos.
            photosSection = { PhotosSettingsSection() },
        )
    }
}

/** What keeps this phone from delivering or notifying, one row each; null when nothing does. */
private fun settingsNotices(
    notification: (@Composable () -> Unit)?,
    permissions: (@Composable () -> Unit)?,
    delivery: (@Composable () -> Unit)?,
): (@Composable () -> Unit)? {
    val rows = listOfNotNull(notification, permissions, delivery)
    return if (rows.isEmpty()) null else ({ rows.forEach { it() } })
}

internal fun permissionHealthForFocus(
    entries: List<PermissionHealthEntry>,
    focusedSourceId: String?,
): List<PermissionHealthEntry> =
    if (focusedSourceId == null) entries else entries.filter { it.sourceId == focusedSourceId }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsContent(
    gateway: SettingsViewModel.GatewayInfo?,
    connection: ConnectionState,
    mode: AppearanceMode,
    /**
     * What this build reports about itself. Passed in rather than read from
     * `BuildConfig` here so the screen stays free of the application module's
     * generated identity — and so a golden render quotes a fixed sample
     * instead of whatever version the machine recording it happened to build.
     */
    appVersion: AppVersionInfo,
    onClose: () -> Unit,
    onSetAppearance: (AppearanceMode) -> Unit,
    onSaveUrl: (String) -> String?,
    onUnpair: () -> Unit,
    languageMode: AppLanguageMode? = null,
    onSetLanguage: (AppLanguageMode) -> Unit = {},
    onRepair: () -> Unit = {},
    labAvailable: Boolean = false,
    onOpenLab: () -> Unit = {},
    onOpenModels: () -> Unit = {},
    modelsNeedAttention: Boolean = false,
    onOpenDevices: () -> Unit = {},
    onOpenPolicies: () -> Unit = {},
    onOpenAccessAuthorization: () -> Unit = {},
    /** Opens the access-level editor; null hides the row on a gateway that does not offer it to phones. */
    onOpenAccessHome: (() -> Unit)? = {},
    onOpenPrivacyPolicy: () -> Unit = {},
    /** The gateway-dictation switch; null hides the Voice section. */
    voice: VoiceSettingsState? = null,
    onSetTranscribeOnGateway: (Boolean) -> Unit = {},
    /** The gateway has Omnesis account settings; shows the row that opens them. */
    omnesisAccountOffered: Boolean = false,
    onOpenOmnesisAccount: () -> Unit = {},
    onOpenGatewaySettings: () -> Unit = {},
    onOpenNotificationSettings: () -> Unit = {},
    /** What waits on the gateway's own settings pages. */
    gatewayNotices: GatewayNotices = GatewayNotices(),
    /** Rows about what keeps this phone from delivering or notifying; null when there is nothing to say. */
    notices: (@Composable () -> Unit)? = null,
    /** Rows after the phone's sources: background syncing, and reopening phone setup. */
    phoneSection: @Composable () -> Unit = {},
    /** A paired Wear OS watch, drawn under Voice because its recordings follow the same gateway dictation. */
    watchSection: @Composable () -> Unit = {},
    healthSection: @Composable () -> Unit = {},
    distributionSection: @Composable () -> Unit = {},
    appUsageSection: @Composable () -> Unit = {},
    activitySegmentsSection: @Composable () -> Unit = {},
    photosSection: @Composable () -> Unit = {},
    shareSection: @Composable () -> Unit = {},
) {
    val c = OmTheme.colors
    var showUnpairConfirm by remember { mutableStateOf(false) }
    var choosingLanguage by remember { mutableStateOf(false) }
    var showRepairConfirm by remember { mutableStateOf(false) }
    var showRecovery by remember { mutableStateOf(false) }
    var editingUrl by remember { mutableStateOf(false) }

    Scaffold(
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.titleMedium, color = c.textPrimary) },
                actions = {
                    TextButton(onClick = onClose) {
                        Text(stringResource(R.string.settings_done), style = MaterialTheme.typography.bodyLarge, color = c.accent)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(containerColor = c.bgPrimary),
            )
        },
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .background(c.bgPrimary)
                .padding(OmSpacing.lg),
            verticalArrangement = Arrangement.spacedBy(OmSpacing.xl),
        ) {
            notices?.let { GroupedSection(rows = it) }

            if (gateway != null) {
                GroupedSection {
                    GatewayIdentity(
                        gateway,
                        editing = editingUrl,
                        onEditingChange = { editingUrl = it },
                        onChange = { showRecovery = true },
                        onSave = onSaveUrl,
                    )
                    GroupedContent { ConnectionRowLabel(connection, gateway.usesDirectRouting, onFix = { showRecovery = true }) }
                    if (omnesisAccountOffered) {
                        LinkRow(stringResource(R.string.settings_nav_account), icon = Icons.Outlined.AccountCircle, onClick = onOpenOmnesisAccount)
                    }
                }

                GroupedSection(stringResource(R.string.settings_section_assistants)) {
                    if (onOpenAccessHome != null) {
                        LinkRow(stringResource(R.string.settings_nav_access), icon = Icons.Outlined.Key, onClick = onOpenAccessHome)
                    } else {
                        LinkRow(stringResource(R.string.settings_nav_access_code), icon = Icons.Outlined.Key, onClick = onOpenAccessAuthorization)
                    }
                    // The rules an answer is judged by sit beside the grants that name them.
                    LinkRow(stringResource(R.string.settings_nav_policies), icon = Icons.Outlined.Description, onClick = onOpenPolicies)
                }

                GroupedSection(stringResource(R.string.settings_section_gateway)) {
                    GroupedRow(
                        stringResource(R.string.settings_nav_models),
                        if (modelsNeedAttention) stringResource(R.string.settings_models_attention_cd) else null,
                        Icons.Outlined.ViewInAr,
                        captionColor = c.warning,
                        opensPage = true,
                        onClick = onOpenModels,
                    )
                    LinkRow(stringResource(R.string.settings_nav_devices), icon = Icons.Outlined.Devices, onClick = onOpenDevices)
                    GroupedRow(
                        stringResource(R.string.gateway_settings_gateway_settings),
                        gatewayNoticeText(gatewayNotices),
                        Icons.Outlined.Dns,
                        captionColor = if (gatewayNotices.storage == GatewayNotices.Storage.NORMAL) c.accent else c.warning,
                        opensPage = true,
                        onClick = onOpenGatewaySettings,
                    )
                    if (labAvailable) LinkRow(stringResource(R.string.settings_nav_lab), icon = Icons.Outlined.Science, onClick = onOpenLab)
                }
            }

            GroupedSection(stringResource(R.string.settings_section_sources)) {
                listOf(healthSection, distributionSection, appUsageSection, activitySegmentsSection, photosSection).forEach { source ->
                    Column(Modifier.hairlineFrom(TextAfterIcon).padding(horizontal = OmSpacing.lg)) { source() }
                }
                phoneSection()
            }

            GroupedSection(stringResource(R.string.settings_section_appearance), stringResource(R.string.settings_appearance_hint)) {
                GroupedContent {
                    Choices(AppearanceMode.entries, mode, onSetAppearance) {
                        when (it) {
                            AppearanceMode.SYSTEM -> stringResource(R.string.settings_appearance_system)
                            AppearanceMode.LIGHT -> stringResource(R.string.settings_appearance_light)
                            AppearanceMode.DARK -> stringResource(R.string.settings_appearance_dark)
                        }
                    }
                }
            }

            GroupedSection {
                languageMode?.let {
                    LinkRow(stringResource(R.string.settings_section_language), icon = Icons.Outlined.Language, value = it.title()) { choosingLanguage = true }
                }
                LinkRow(stringResource(R.string.settings_section_notifications), icon = Icons.Outlined.Notifications, onClick = onOpenNotificationSettings)
            }

            shareSection()

            voice?.let { VoiceSection(it, onSetTranscribeOnGateway, onOpenModels) }

            watchSection()

            AboutSection(appVersion, onOpenPrivacyPolicy)

            if (gateway != null) {
                GroupedSection(stringResource(R.string.settings_section_connection)) {
                    ActionRow(stringResource(R.string.settings_action_repair)) { showRepairConfirm = true }
                    ActionRow(stringResource(R.string.settings_action_unpair), danger = true) { showUnpairConfirm = true }
                }
            }
        }
    }

    if (choosingLanguage && languageMode != null) {
        GroupedSheet(onDismiss = { choosingLanguage = false }) {
            LanguagePage(languageMode) {
                choosingLanguage = false
                onSetLanguage(it)
            }
        }
    }

    if (showUnpairConfirm) {
        AlertDialog(
            onDismissRequest = { showUnpairConfirm = false },
            containerColor = c.bgSecondary,
            title = { Text(stringResource(R.string.settings_unpair_title), color = c.textPrimary) },
            text = {
                Text(
                    stringResource(R.string.settings_unpair_message),
                    color = c.textSecondary,
                )
            },
            confirmButton = {
                TextButton(onClick = { showUnpairConfirm = false; onUnpair() }) {
                    Text(stringResource(R.string.settings_action_unpair), color = c.danger)
                }
            },
            dismissButton = { TextButton(onClick = { showUnpairConfirm = false }) { Text(stringResource(R.string.settings_cancel), color = c.accent) } },
        )
    }

    if (showRepairConfirm) {
        AlertDialog(
            onDismissRequest = { showRepairConfirm = false },
            containerColor = c.bgSecondary,
            title = { Text(REPAIR_CONFIRM_TITLE, color = c.textPrimary) },
            text = { Text(REPAIR_CONFIRM_BODY, color = c.textSecondary) },
            confirmButton = {
                TextButton(onClick = { showRepairConfirm = false; onRepair() }) {
                    Text(stringResource(R.string.settings_repair_confirm), color = c.accent)
                }
            },
            dismissButton = { TextButton(onClick = { showRepairConfirm = false }) { Text(stringResource(R.string.settings_cancel), color = c.accent) } },
        )
    }

    if (showRecovery && gateway != null) {
        GatewayRecoveryDialog(
            copy = gatewayRecoveryCopy(gateway.tlsMode),
            onEditAddress = { showRecovery = false; editingUrl = true },
            // The dialog already explained what re-pairing does, so it starts without a second confirmation.
            onRepair = { showRecovery = false; onRepair() },
            onDismiss = { showRecovery = false },
        )
    }
}

/**
 * One dialog for both ways into recovery: the address row's Change and the connection row's Fix
 * connection. A pairing whose address may be edited offers the inline editor beside re-pairing.
 */
@Composable
internal fun GatewayRecoveryDialog(
    copy: GatewayRecoveryCopy,
    onEditAddress: () -> Unit,
    onRepair: () -> Unit,
    onDismiss: () -> Unit,
) {
    val c = OmTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = c.bgSecondary,
        title = { Text(copy.title, color = c.textPrimary) },
        text = { Text(copy.body, color = c.textSecondary) },
        confirmButton = {
            Row {
                if (copy.offersAddressEdit) {
                    TextButton(onClick = onEditAddress) { Text("Edit address", color = c.accent) }
                }
                TextButton(onClick = onRepair) { Text("Re-pair", color = c.accent) }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = c.accent) } },
    )
}

@Composable
private fun AppLanguageMode.title(): String = if (this == AppLanguageMode.AUTO) stringResource(R.string.settings_language_auto) else label

/** The languages the app can speak, each by its own name. */
@Composable
internal fun LanguagePage(selected: AppLanguageMode, onPick: (AppLanguageMode) -> Unit) =
    GroupedSheetPage(stringResource(R.string.settings_section_language), detail = stringResource(R.string.settings_language_hint)) {
        GroupedSection {
            AppLanguageMode.entries.forEach { PickRow(it.title(), selected = it == selected) { onPick(it) } }
        }
    }

/** One of a few choices, side by side. */
@Composable
private fun <T> Choices(options: List<T>, selected: T, onSelect: (T) -> Unit, label: @Composable (T) -> String) {
    val c = OmTheme.colors
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { index, option ->
            SegmentedButton(
                selected = option == selected,
                onClick = { onSelect(option) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                icon = {},
                colors = SegmentedButtonDefaults.colors(
                    activeContainerColor = c.accent.copy(alpha = 0.16f),
                    activeContentColor = c.accent,
                    activeBorderColor = c.border,
                    inactiveContainerColor = Color.Transparent,
                    inactiveContentColor = c.textSecondary,
                    inactiveBorderColor = c.border,
                ),
            ) { Text(label(option)) }
        }
    }
}

/**
 * The gateway's name and address. Where the pairing lets the address be edited, Edit opens the inline editor; a
 * system-trusted one offers Change, which [onChange] answers with the recovery dialog, because its credentials go
 * only to the origin its certificate was verified for.
 */
@Composable
private fun GatewayIdentity(
    gateway: SettingsViewModel.GatewayInfo,
    editing: Boolean,
    onEditingChange: (Boolean) -> Unit,
    onChange: () -> Unit,
    onSave: (String) -> String?,
) {
    val c = OmTheme.colors
    val currentUrl = gateway.url
    var draft by remember(currentUrl, editing) { mutableStateOf(currentUrl) }
    var error by remember { mutableStateOf<String?>(null) }
    if (!editing) {
        GroupedRow(
            gateway.name,
            currentUrl,
            trailing = {
                if (gatewayRecoveryCopy(gateway.tlsMode).offersAddressEdit) {
                    TextButton(onClick = { error = null; onEditingChange(true) }) { Text(stringResource(R.string.settings_gateway_url_edit), color = c.accent) }
                } else {
                    TextButton(onClick = onChange) { Text("Change address", color = c.accent) }
                }
            },
        )
    } else {
        GroupedContent {
            Text(gateway.name, style = MaterialTheme.typography.bodyLarge, color = c.textPrimary)
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                placeholder = { Text(stringResource(R.string.settings_gateway_url_placeholder)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth(),
            )
            error?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.labelSmall,
                    color = c.danger,
                    modifier = Modifier.padding(top = OmSpacing.xs),
                )
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { error = null; onEditingChange(false) }) { Text(stringResource(R.string.settings_cancel), color = c.accent) }
                TextButton(onClick = {
                    error = onSave(draft)
                    if (error == null) onEditingChange(false)
                }, enabled = draft.isNotBlank()) {
                    Text(stringResource(R.string.settings_save), color = c.accent)
                }
            }
        }
    }
}

/**
 * Gateway dictation: whether Tell Omnesis notes carry their audio for the
 * gateway to transcribe. This setting applies to every paired device.
 * The whole row is the switch, so TalkBack reads its label with its state.
 */
@Composable
internal fun VoiceSection(
    voice: VoiceSettingsState,
    onSetTranscribeOnGateway: (Boolean) -> Unit,
    onOpenModels: () -> Unit,
) {
    GroupedSection(stringResource(R.string.settings_section_voice), stringResource(R.string.settings_voice_hint)) {
        val changeable = voice.canChange && !voice.saving
        GroupedRow(
            stringResource(R.string.settings_voice_transcribe),
            modifier = Modifier.toggleable(voice.transcribeOnGateway, changeable, Role.Switch, onSetTranscribeOnGateway),
            trailing = {
                if (voice.saving) OmSpinner(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                GroupedSwitch(voice.transcribeOnGateway, changeable)
            },
        )
        modelReason(voice.blockedReason, voice.blockedCode)?.let { reason ->
            GroupedRow(
                reason,
                stringResource(R.string.settings_voice_blocked_fallback),
                Icons.Outlined.WarningAmber,
                iconColor = OmTheme.colors.warning,
            )
            LinkRow(stringResource(R.string.settings_nav_models), icon = Icons.Outlined.ViewInAr, onClick = onOpenModels)
        }
        voice.notice?.let { VoiceNote(it, OmTheme.colors.textSecondary) }
        voice.error?.let { VoiceNote(stringResource(R.string.settings_voice_error, it), OmTheme.colors.danger) }
    }
}

@Composable
private fun VoiceNote(text: String, color: Color) =
    GroupedContent { Text(text, style = MaterialTheme.typography.bodySmall, color = color) }

/**
 * Every version this build can state about itself: the product version it was
 * cut from, the store's counter that separates two uploads of that version,
 * and the socket protocol a gateway either speaks or refuses. Last on the
 * screen, where a settings screen conventionally puts what it is rather than
 * what it does.
 *
 * Its own composable so a golden can render it alone: at the foot of a screen
 * this long it would otherwise never reach the captured viewport.
 */
@Composable
internal fun AboutSection(appVersion: AppVersionInfo, onOpenPrivacyPolicy: () -> Unit = {}) {
    GroupedSection(stringResource(R.string.settings_section_about)) {
        ValueRow(stringResource(R.string.settings_about_version), appVersion.version)
        ValueRow(stringResource(R.string.settings_about_build), appVersion.build)
        ValueRow(stringResource(R.string.settings_about_wire_protocol), appVersion.wireProtocol.toString())
        LinkRow(stringResource(R.string.settings_about_privacy_policy), onClick = onOpenPrivacyPolicy)
    }
}

/**
 * Live device-socket state as an icon + title, ported from the iOS `GatewayConnectionRow`. A
 * temporary state says recovery is automatic; the wording comes from [GatewayConnectionStatus].
 * Where pairing again can help, Fix connection calls [onFix].
 */
@Composable
private fun ConnectionRowLabel(connection: ConnectionState, routed: Boolean, onFix: () -> Unit) {
    val c = OmTheme.colors
    val status = GatewayConnectionStatus.of(connection)
    val titleColor = when (status.tone) {
        GatewayConnectionStatus.Tone.SUCCESS -> c.success
        GatewayConnectionStatus.Tone.WARNING -> c.warning
        GatewayConnectionStatus.Tone.PROGRESS, GatewayConnectionStatus.Tone.WAITING -> c.textSecondary
    }
    Column(
        Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(OmSpacing.xs),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(OmSpacing.sm),
        ) {
            when (status.tone) {
                GatewayConnectionStatus.Tone.SUCCESS ->
                    Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = titleColor, modifier = Modifier.size(18.dp))
                GatewayConnectionStatus.Tone.PROGRESS ->
                    OmSpinner(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = titleColor)
                GatewayConnectionStatus.Tone.WAITING ->
                    Icon(Icons.Outlined.WifiOff, contentDescription = null, tint = titleColor, modifier = Modifier.size(18.dp))
                GatewayConnectionStatus.Tone.WARNING ->
                    Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = titleColor, modifier = Modifier.size(18.dp))
            }
            Text(status.title, style = MaterialTheme.typography.bodyMedium, color = titleColor)
            if (connection is ConnectionState.Connected) {
                connection.connectionPath?.let { dev.omnesis.android.ui.common.GatewayConnectionPill(it) }
            } else if (routed && (connection is ConnectionState.Reconnecting ||
                    connection == ConnectionState.Connecting || connection == ConnectionState.Authenticating)) {
                dev.omnesis.android.ui.common.GatewayConnectionPill(dev.omnesis.android.transport.routing.GatewayConnectionPath.RECONNECTING)
            }
        }
        status.explanation?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.textMuted)
        }
        status.diagnostic?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = c.textMuted)
        }
        if (status.offersRecovery) {
            TextButton(
                onClick = onFix,
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = OmSpacing.xs),
            ) {
                Text("Fix connection", style = MaterialTheme.typography.bodyMedium, color = c.accent)
            }
        }
    }
}

/**
 * A version identity for previews and golden renders. The product version and
 * build are invented and fixed, so a release bump does not change what a
 * golden renders; the protocol number is the real one the socket speaks,
 * because that is a number a reader may check against a gateway.
 */
internal fun sampleAppVersion() = AppVersionInfo(
    version = "1.0.0",
    build = "100",
    wireProtocol = DeviceSocket.PROTOCOL_VERSION,
)

// --- previews ---

private fun sampleGateway() = SettingsViewModel.GatewayInfo(
    name = "Studio Northstar", url = "https://gateway.example.com", deviceId = "dev-abc123", scopes = listOf("read", "admin"),
)

@Preview(name = "Settings · light")
@Composable
private fun SettingsPreviewLight() {
    OmnesisTheme(darkTheme = false) {
        SettingsContent(
            gateway = sampleGateway(),
            connection = ConnectionState.Connected("d", "Studio Northstar", listOf("read", "admin")),
            mode = AppearanceMode.LIGHT,
            appVersion = sampleAppVersion(),
            onClose = {}, onSetAppearance = {}, onSaveUrl = { null }, onUnpair = {},
        )
    }
}

@Preview(name = "Settings · dark")
@Composable
private fun SettingsPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        SettingsContent(
            gateway = sampleGateway().copy(url = "https://gateway.tailnet.ts.net:7600"),
            connection = ConnectionState.Reconnecting(
                DeviceSocket.NetworkAvailability.AVAILABLE,
                lastError = "timeout after 5s",
                failedAttemptsOnNetwork = GatewayConnectionStatus.SUSTAINED_FAILURE_ATTEMPTS,
            ),
            mode = AppearanceMode.DARK,
            appVersion = sampleAppVersion(),
            onClose = {}, onSetAppearance = {}, onSaveUrl = { null }, onUnpair = {},
        )
    }
}
