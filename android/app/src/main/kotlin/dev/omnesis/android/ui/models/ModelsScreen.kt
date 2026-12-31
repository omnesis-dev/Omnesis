// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.DocumentScanner
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Numbers
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingStyle
import dev.omnesis.android.designsystem.components.LoadingView
import dev.omnesis.android.designsystem.components.ProviderLogos
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.ActiveDownload
import dev.omnesis.android.transport.dto.BackendConfig
import dev.omnesis.android.transport.dto.BackendStatus
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.CatalogEntry
import dev.omnesis.android.transport.dto.CodexBackendStatus
import dev.omnesis.android.transport.dto.CodexModelStatus
import dev.omnesis.android.transport.dto.DownloadProgress
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.InferenceOverview
import dev.omnesis.android.transport.dto.ManifestEntry
import dev.omnesis.android.transport.dto.ModelBehaviorValues
import dev.omnesis.android.transport.dto.ModelDisplay
import dev.omnesis.android.transport.dto.ModelHealthWarning
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.RecentModelEntry
import dev.omnesis.android.transport.dto.ResolvedAssignment
import dev.omnesis.android.transport.dto.SystemInfo
import dev.omnesis.android.transport.ws.DeviceSocket.ConnectionState
import dev.omnesis.android.ui.common.GatewayErrorView
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.settings.gateway.GatewaySettingsScaffold
import dev.omnesis.android.ui.settings.gateway.GroupedColumn
import dev.omnesis.android.ui.settings.gateway.number
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.delay

@Composable
fun ModelsScreen(
    connection: ConnectionState,
    onBack: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenBackends: () -> Unit = {},
    vm: ModelsViewModel = hiltViewModel(),
    decisionVm: DecisionSetupViewModel = hiltViewModel(),
    picturesVm: PictureModelsViewModel = hiltViewModel(),
    pendingVm: ModelPendingViewModel = hiltViewModel(),
) {
    BackHandler(onBack = onBack)
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner, vm) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                vm.refreshHealth()
                delay(15_000)
            }
        }
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val system by vm.system.collectAsStateWithLifecycle()
    val notice by vm.notice.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val outside by vm.outside.collectAsStateWithLifecycle()
    val starting by vm.starting.collectAsStateWithLifecycle()
    val picker by vm.picker.collectAsStateWithLifecycle()
    val recent by vm.recent.collectAsStateWithLifecycle()
    val logos by vm.logos.collectAsStateWithLifecycle()
    val behaviorError by vm.behaviorError.collectAsStateWithLifecycle()
    val behaviorStatus by vm.behaviorStatus.collectAsStateWithLifecycle()
    val behaviorEpoch by vm.behaviorEpoch.collectAsStateWithLifecycle()
    val imageSearch by vm.imageSearch.collectAsStateWithLifecycle()
    val pictures by picturesVm.state.collectAsStateWithLifecycle()
    if (picker == IMAGE_EMBEDDER_ROLE || picker == IMAGE_CAPTIONER_ROLE) {
        LaunchedEffect(lifecycleOwner, picturesVm) {
            lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { picturesVm.follow() }
        }
    }
    val pending by pendingVm.state.collectAsStateWithLifecycle()
    FollowModelPending(pendingVm, (state as? Loadable.Content)?.value?.inference?.assignments, imageSearch, pictures)
    val pictureActions = remember(picturesVm, vm) {
        PictureModelActions(
            catalog = picturesVm.catalog,
            describeWith = { option, existing -> vm.assign(IMAGE_CAPTIONER_ROLE, option, describeExisting = existing) },
            redescribe = picturesVm::redescribeAll,
            retryFailed = picturesVm::retryFailed,
            describeExisting = picturesVm::describeExisting,
            includeOlder = picturesVm::includeOlder,
            stopOlder = picturesVm::stopOlder,
            readAgain = picturesVm::readAgain,
            deleteCopies = picturesVm::deleteCopies,
        )
    }
    val decision by decisionVm.state.collectAsStateWithLifecycle()
    LaunchedEffect(decisionVm) { decisionVm.changes.collect(vm::decisionChanged) }
    val decisionActions = remember(decisionVm, vm) {
        DecisionActions(
            onOpened = decisionVm::opened,
            onSave = decisionVm::save,
            onVerify = decisionVm::verify,
            onProbe = decisionVm::probe,
            onRemove = decisionVm::remove,
            onClear = { vm.clear(DecisionSetup.ROLE) },
        )
    }
    ProviderLogos(logos) { ModelsContent(
        state = state,
        connection = connection,
        system = system,
        notice = notice,
        busy = busy,
        pickerRole = picker,
        recent = recent,
        onBack = onBack,
        onRetry = vm::load,
        onOpenSettings = onOpenSettings,
        onOpenBackends = onOpenBackends,
        onOpenPicker = vm::openPicker,
        onClosePicker = vm::closePicker,
        onAssign = { role, option -> vm.assign(role, option) },
        onClear = vm::clear,
        onInstall = vm::install,
        onCancelDownload = vm::cancelDownload,
        onUninstall = vm::uninstall,
        onAddBackend = vm::addBackend,
        onSaveBehavior = vm::saveBehavior,
        onBudgetBehavior = vm::saveBudgetBehavior,
        behaviorError = behaviorError?.takeIf { it.role == picker }?.text,
        behaviorStatus = behaviorStatus?.takeIf { it.role == picker }?.text,
        behaviorEpoch = behaviorEpoch,
        onDismissNotice = vm::dismissNotice,
        decision = decision,
        decisionActions = decisionActions,
        imageSearch = imageSearch,
        pictures = pictures,
        pictureActions = pictureActions,
        pending = pending,
        starting = starting,
        outside = outside,
        onAllowOutside = vm::allowOutsideServices,
    ) }
}

/**
 * `connection` is accepted for call-site parity with the other tab screens but,
 * matching the iOS Models view, it is intentionally not surfaced here (no
 * connection pill on the Models top bar). The capability list is reached as a
 * child of Settings, so its leading affordance returns there.
 */
@Suppress("UNUSED_PARAMETER")
@Composable
fun ModelsContent(
    state: Loadable<ModelsOverview>,
    connection: ConnectionState,
    system: SystemInfo? = null,
    notice: ModelsViewModel.Notice? = null,
    busy: Boolean = false,
    pickerRole: String? = null,
    recent: List<RecentModelEntry> = emptyList(),
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpenSettings: () -> Unit = {},
    onOpenBackends: () -> Unit = {},
    onOpenPicker: (String) -> Unit = {},
    onClosePicker: () -> Unit = {},
    onAssign: (String, ModelManagement.PickerOption) -> Unit = { _, _ -> },
    onClear: (String) -> Unit = {},
    onInstall: (String) -> Unit = {},
    onCancelDownload: (String) -> Unit = {},
    onUninstall: (String) -> Unit = {},
    onAddBackend: (String, BackendConfig) -> Unit = { _, _ -> },
    onSaveBehavior: (String, String, ModelBehaviorValues) -> Unit = { _, _, _ -> },
    onBudgetBehavior: (String, String, ModelBehaviorValues?) -> Unit = { _, _, _ -> },
    behaviorError: String? = null,
    behaviorStatus: String? = null,
    behaviorEpoch: Int = 0,
    onDismissNotice: () -> Unit = {},
    decision: DecisionUiState = DecisionUiState(),
    decisionActions: DecisionActions = DecisionActions(),
    imageSearch: ImageSearchStatus? = null,
    pictures: PictureModelsUi = PictureModelsUi(),
    pictureActions: PictureModelActions = PictureModelActions(),
    /** What waits for each model, by role; empty when the gateway does not say. */
    pending: Map<String, ModelPending> = emptyMap(),
    /** Capabilities whose model was just chosen and is still loading. */
    starting: Set<String> = emptySet(),
    outside: OutsideServicesChoice = OutsideServicesChoice(),
    onAllowOutside: (Boolean) -> Unit = {},
) {
    var decisionOpen by remember { mutableStateOf(false) }
    GatewaySettingsScaffold(stringResource(R.string.models_title), onBack) { modifier ->
        when (state) {
            Loadable.Loading -> LoadingView(modifier, style = LoadingStyle.Cards, label = stringResource(R.string.models_loading))
            is Loadable.Error -> GatewayErrorView(
                context = "load models",
                error = state.throwable,
                onRetry = onRetry,
                onOpenSettings = onOpenSettings,
                modifier = modifier,
            )
            is Loadable.Content -> GroupedColumn(modifier) {
                notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) }
                ModelHealthWarnings(state.value)
                CapabilityRows(
                    overview = state.value,
                    pending = pending,
                    starting = starting,
                    enabled = !busy,
                    onOpenPicker = onOpenPicker,
                    onOpenDecision = {
                        decisionOpen = true
                        decisionActions.onOpened()
                    },
                )
                GroupedSection {
                    LinkRow(
                        stringResource(R.string.backends_title),
                        stringResource(R.string.models_backends_caption),
                        Icons.Outlined.Dns,
                        onClick = onOpenBackends,
                    )
                }
                OutsideServicesSection(state.value, outside, onAllowOutside)
            }
        }
    }

    val overview = (state as? Loadable.Content)?.value
    val cap = overview?.capabilities?.firstOrNull { it.role == pickerRole && it.configurableOnDevice }
    if (overview != null && cap != null) {
        GroupedSheet(onClosePicker) {
            ModelPickerContent(
                cap = cap,
                overview = overview,
                system = system,
                currentlyConfigured = ModelManagement.isConfigured(overview.inference.assignments[cap.role]),
                busy = busy,
                notice = notice,
                onDismissNotice = onDismissNotice,
                recent = recent,
                onPick = { onAssign(cap.role, it) },
                onClear = { onClear(cap.role) },
                onInstall = onInstall,
                onCancelDownload = onCancelDownload,
                onUninstall = onUninstall,
                onAddBackend = onAddBackend,
                onSaveBehavior = { assignment, values -> onSaveBehavior(cap.role, assignment, values) },
                onBudgetBehavior = { assignment, values -> onBudgetBehavior(cap.role, assignment, values) },
                behaviorError = behaviorError,
                behaviorStatus = behaviorStatus,
                behaviorEpoch = behaviorEpoch,
                imageSearch = imageSearch,
                pictures = pictures,
                pictureActions = pictureActions,
                pending = pending[cap.role],
                starting = cap.role in starting,
            )
        }
    }

    val decisionCap = overview?.let { o -> o.capabilities.firstOrNull { DecisionSetup.isConfigurable(it, o) } }
    if (decisionOpen && overview != null && decisionCap != null) {
        GroupedSheet({ decisionOpen = false }) {
            DecisionSetupContent(
                cap = decisionCap,
                overview = overview,
                ui = decision,
                starting = decisionCap.role in starting,
                actions = decisionActions.copy(
                    onClear = {
                        decisionOpen = false
                        decisionActions.onClear()
                    },
                ),
            )
        }
    }
}

/** What keeps failing, one group for each, with the sentence about how a warning ends said once. */
@Composable
internal fun ModelHealthWarnings(overview: ModelsOverview) {
    val warnings = overview.inference.health.warnings
    warnings.forEachIndexed { index, warning ->
        val capability = overview.capabilities.firstOrNull { it.role == warning.role }?.let { modelRoleTitle(it) } ?: warning.role
        GroupedSection(footer = stringResource(R.string.models_health_footer).takeIf { index == warnings.lastIndex }) {
            GroupedRow(
                stringResource(R.string.models_health_failed, capability),
                warning.assignment,
                Icons.Outlined.WarningAmber,
                titleColor = OmTheme.colors.warning,
                iconColor = OmTheme.colors.warning,
                iconOnTop = true,
                extra = { HealthWarningDetail(warning) },
            )
        }
    }
}

@Composable
private fun HealthWarningDetail(warning: ModelHealthWarning) {
    val c = OmTheme.colors
    val last = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(warning.lastFailedAt))
    Text(warning.message, style = MaterialTheme.typography.bodyMedium, color = c.textPrimary, modifier = Modifier.padding(vertical = OmSpacing.xs))
    Text(
        stringResource(R.string.models_health_count, number(warning.consecutiveFailures), last),
        style = MaterialTheme.typography.bodySmall,
        color = c.textSecondary,
    )
}

/** What models are used for, each with the model that does it now. */
@Composable
private fun CapabilityRows(
    overview: ModelsOverview,
    pending: Map<String, ModelPending>,
    starting: Set<String>,
    enabled: Boolean,
    onOpenPicker: (String) -> Unit,
    onOpenDecision: () -> Unit,
) {
    val (cognition, core) = overview.capabilities.partition { it.section == "cognition" }
    if (overview.capabilities.isEmpty()) return
    GroupedSection {
        (core + cognition).forEach { cap ->
            CapabilityRow(
                cap,
                overview,
                pending[cap.role],
                cap.role in starting,
                enabled,
                // Null for a role this app cannot configure.
                onTap = when {
                    cap.configurableOnDevice -> ({ onOpenPicker(cap.role) })
                    DecisionSetup.isConfigurable(cap, overview) -> onOpenDecision
                    else -> null
                },
            )
        }
    }
}

@Composable
private fun CapabilityRow(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    pending: ModelPending?,
    starting: Boolean,
    enabled: Boolean,
    onTap: (() -> Unit)?,
) {
    val c = OmTheme.colors
    val assignment = overview.inference.assignments[cap.role]
    val display = overview.assignmentDisplays[cap.role]?.takeIf { it.configured }
    val failing = overview.inference.health.warnings.any { it.role == cap.role }
    val unresolved = cap.defaultModelRole != null && assignment?.kind == "unresolved" && !assignment.reason.isNullOrBlank()
    val state = if (failing || unresolved) ModelManagement.CapabilityState.WARN else ModelManagement.state(assignment)
    val starts = starting && !failing && !unresolved && state == ModelManagement.CapabilityState.WARN
    val warns = state == ModelManagement.CapabilityState.WARN && !starts
    val behavior = overview.modelSettings[cap.role]
        ?.takeIf { ModelBehaviorPresentation.supportsAssignment(cap.role, assignment?.kind) }
        ?.let { ModelBehaviorPresentation.summary(it, overview.modelControls[it.assignment]) }
    val portalOnly = stringResource(R.string.models_configure_in_portal).takeIf { onTap == null }
    val model = display?.takeIf { state != ModelManagement.CapabilityState.OFF }?.let { listOf(it.providerLabel, it.modelName).filter(String::isNotBlank).joinToString(" · ") }
    val quiet = listOfNotNull(modelSourceLabel(cap, overview), behavior).joinToString(" · ").ifEmpty { null }
    val waiting = pending?.let { modelPendingLine(it) }
    val quietLines = listOfNotNull(quiet, portalOnly.takeIf { model != null })
    GroupedRow(
        modelRoleTitle(cap),
        caption = model ?: portalOnly,
        icon = ModelCapabilityIcon.icon(cap.icon),
        value = stringResource(
            when {
                starts -> R.string.models_starting
                state == ModelManagement.CapabilityState.ON -> R.string.gateway_settings_on
                state == ModelManagement.CapabilityState.WARN -> R.string.models_needs_attention
                else -> R.string.models_not_configured
            },
        ),
        valueColor = if (warns) c.warning else null,
        // A role this app cannot configure is read as one thing, like the rows that are tapped.
        modifier = if (onTap == null) Modifier.semantics(mergeDescendants = true) {} else Modifier,
        captionMark = shieldMark(model != null && display.confidential),
        note = assignment?.reason?.takeIf { warns && it.isNotBlank() },
        enabled = enabled,
        opensPage = onTap != null,
        extra = {
            waiting?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textSecondary) }
            quietLines.forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = c.textMuted) }
        },
        onClick = onTap,
    )
}

// Watch compiler already followed Agent before gateways advertised fallbackRole.
internal val CapabilityMeta.defaultModelRole: String?
    get() = fallbackRole ?: if (role == "watch-compiler") "agent" else null

// The resolved display may match an explicit override. Only the saved assignment
// distinguishes it from a model inherited from another capability.
@Composable
internal fun modelSourceLabel(cap: CapabilityMeta, overview: ModelsOverview): String? {
    val source = cap.defaultModelRole ?: return null
    val settings = overview.modelSettings[cap.role] ?: return null
    if (settings.assignment != null) return null
    if (overview.assignmentDisplays[cap.role]?.configured != true) return null
    return stringResource(R.string.models_inherited, ModelManagement.roleLabel(source))
}

/**
 * Maps the gateway's Lucide icon slugs (CAPABILITY_METADATA[...].icon) to the
 * nearest Material icon. Generic capability presentation, not source-specific.
 */
object ModelCapabilityIcon {
    fun icon(slug: String): ImageVector = when (slug) {
        "binary" -> Icons.Outlined.Numbers
        "bot" -> Icons.Outlined.SmartToy
        "shield-check" -> Icons.Outlined.Shield
        "mic" -> Icons.Outlined.Mic
        "scan-text" -> Icons.Outlined.DocumentScanner
        "image" -> Icons.Outlined.Image
        else -> Icons.Outlined.SmartToy
    }
}

// --- previews ---

private fun sampleCapabilities() = listOf(
    CapabilityMeta("embedder", "Embedder", "Turns your documents into vectors so search can find things by meaning.", "binary", section = "core"),
    CapabilityMeta("agent", "Agent", "The conversational model that answers questions over your corpus.", "bot", section = "cognition"),
    CapabilityMeta(
        "privacy-reviewer",
        "Privacy reviewer",
        "Checks answers against your privacy policy without using tools before sharing them with external agents. Uses the Agent model unless you choose a different model here.",
        "shield-check",
        section = "core",
        fallbackRole = "agent",
    ),
    CapabilityMeta("transcriber", "Transcriber", "Converts voice notes and audio into searchable text.", "mic", section = "core"),
    CapabilityMeta("ocr", "OCR", "Reads text out of images and scanned PDFs.", "scan-text", section = "core"),
    CapabilityMeta(
        "background-agent",
        "Background agent",
        "Runs background work when the Brain is on in Omnesis Lab. Uses the Agent model unless you choose another model here.",
        "bot",
        experimental = true,
        section = "cognition",
        fallbackRole = "agent",
    ),
    CapabilityMeta(
        "entailment-verifier",
        "Entailment verifier",
        "Checks memory claims against their quoted evidence. Uses the Agent model unless you choose another model here.",
        "shield-check",
        experimental = true,
        section = "cognition",
        fallbackRole = "agent",
    ),
    CapabilityMeta(
        "decision",
        "Decision model",
        "Answers typed questions about a document, such as whether an email is worth recording.",
        "scale",
        section = "cognition",
        backendFamily = "typed-decision",
    ),
)

internal fun sampleModelsOverview() = ModelsOverview(
    assignmentDisplays = mapOf(
        "embedder" to ModelDisplay("local", "Local", "nomic-embed-text-v1.5", available = true, configured = true),
        "agent" to ModelDisplay("codex", "Codex", "GPT Example Frontier", available = true, configured = true),
        "privacy-reviewer" to ModelDisplay("codex", "Codex", "GPT Example Mini", available = true, configured = true),
        "ocr" to ModelDisplay("http", "Studio Northstar", "dots-ocr", available = false, configured = true),
        "background-agent" to ModelDisplay("codex", "Codex", "GPT Example Frontier", available = true, configured = true),
        "decision" to ModelDisplay("typesafe", "TypeSafe", "jev-example", available = true, configured = true),
    ),
    capabilities = sampleCapabilities(),
    inference = InferenceOverview(
        backends = mapOf(
            "northstar" to BackendStatus(
                type = "http",
                status = "ok",
                url = "http://example.local:9000/v1",
                models = listOf("dots-ocr", "llama-vision-8b"),
                modelRoles = mapOf("dots-ocr" to listOf("ocr"), "llama-vision-8b" to listOf("ocr", "agent")),
                hasApiKey = false,
            ),
        ),
        codex = CodexBackendStatus(
            configured = true,
            status = "ok",
            loggedIn = true,
            models = listOf("gpt-example-frontier", "gpt-example-mini"),
            modelDetails = listOf(
                CodexModelStatus(
                    id = "gpt-example-frontier",
                    name = "GPT Example Frontier",
                    description = "Example Codex model.",
                    recommended = true,
                ),
                CodexModelStatus(id = "gpt-example-mini", name = "GPT Example Mini"),
            ),
            modelRoles = mapOf(
                "gpt-example-frontier" to listOf("agent", "background-agent"),
                "gpt-example-mini" to listOf("agent", "privacy-reviewer", "background-agent"),
            ),
            refreshedAt = "2026-07-03T12:00:00Z",
        ),
        assignments = mapOf(
            "embedder" to ResolvedAssignment("local", available = true),
            "agent" to ResolvedAssignment("codex", available = true),
            "privacy-reviewer" to ResolvedAssignment("codex", available = true),
            "transcriber" to ResolvedAssignment("unresolved"),
            "ocr" to ResolvedAssignment("http", available = false, reason = "Backend unreachable"),
            "background-agent" to ResolvedAssignment("codex", available = true),
            "entailment-verifier" to ResolvedAssignment("unresolved"),
        ),
    ),
    catalog = listOf(
        CatalogEntry("gguf", "nomic-embed-text-v1.5.Q8_0", "nomic-embed-text-v1.5", listOf("embed"), sizeBytes = 274_000_000, minRamGb = 2.0, recommendedRamGb = 4.0, quant = "Q8_0", params = "137M", recommended = true),
        CatalogEntry("gguf", "example-embed-v1.Q4_K_M", "example-embed-v1", listOf("embed"), sizeBytes = 512_000_000, minRamGb = 8.0, recommendedRamGb = 12.0, quant = "Q4_K_M", params = "560M"),
        CatalogEntry("gguf", "example-embed-large.Q8_0", "example-embed-large", listOf("embed"), sizeBytes = 1_200_000_000, minRamGb = 4.0, quant = "Q8_0", params = "1.2B"),
        CatalogEntry("anthropic-api", "anthropic/claude-sonnet-4-6", "Claude Sonnet 4.6", listOf("agent")),
    ),
    installed = listOf(ManifestEntry("nomic-embed-text-v1.5.Q8_0")),
    activeDownloads = listOf(
        ActiveDownload(
            downloadId = "dl-1",
            modelId = "example-embed-v1.Q4_K_M",
            filename = "example-embed-v1.Q4_K_M.gguf",
            progress = DownloadProgress(downloadedBytes = 215_000_000, totalBytes = 512_000_000, speedBytesPerSec = 8_400_000, etaMs = 35_000),
            startedAt = "2026-01-01T00:00:00Z",
        ),
    ),
    presets = samplePresets(),
)

internal fun sampleSystemInfo() = SystemInfo(totalRamGb = 16.0, freeRamGb = 6.0, modelsDirFreeGb = 40.0)

private val previewConnection = ConnectionState.Connected("d", "Gateway", listOf("admin"))

@Preview(name = "Models · capabilities · dark")
@Composable
private fun ModelsPreviewDark() {
    OmnesisTheme(darkTheme = true) {
        ModelsContent(Loadable.Content(sampleModelsOverview()), previewConnection, onBack = {}, onRetry = {})
    }
}

@Preview(name = "Models · capabilities · light")
@Composable
private fun ModelsPreviewLight() {
    OmnesisTheme(darkTheme = false) {
        ModelsContent(Loadable.Content(sampleModelsOverview()), previewConnection, onBack = {}, onRetry = {})
    }
}

@Preview(name = "Models · loading · dark")
@Composable
private fun ModelsPreviewLoadingDark() {
    OmnesisTheme(darkTheme = true) {
        ModelsContent(Loadable.Loading, previewConnection, onBack = {}, onRetry = {})
    }
}
