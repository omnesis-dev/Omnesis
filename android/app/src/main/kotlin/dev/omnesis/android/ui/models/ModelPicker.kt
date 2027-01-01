// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.client.IMAGE_CAPTIONER_ROLE
import dev.omnesis.android.transport.dto.BackendConfig
import dev.omnesis.android.transport.dto.CapabilityMeta
import dev.omnesis.android.transport.dto.CatalogEntry
import dev.omnesis.android.transport.dto.ImageCaptionsStatus
import dev.omnesis.android.transport.dto.ImageSearchStatus
import dev.omnesis.android.transport.dto.ModelBehaviorValues
import dev.omnesis.android.transport.dto.ModelPending
import dev.omnesis.android.transport.dto.ModelsOverview
import dev.omnesis.android.transport.dto.RecentModelEntry
import dev.omnesis.android.transport.dto.SystemInfo
import dev.omnesis.android.ui.common.ActionRow
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSearchField
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedSheet
import dev.omnesis.android.ui.common.GroupedSheetPage
import dev.omnesis.android.ui.common.PickRow
import dev.omnesis.android.ui.settings.gateway.Confirm
import dev.omnesis.android.ui.settings.gateway.NoteRow
import dev.omnesis.android.ui.settings.gateway.ShareBar
import dev.omnesis.android.ui.settings.gateway.Tone
import java.util.Locale
import kotlin.math.floor

/**
 * Chooses the model of one capability. The first page has the model in use with what can be set about it, the models
 * used recently, and the providers; a provider opens a page of its own in the same sheet, with its models.
 *
 * `previewSelectedBackend` / `previewSearch` choose the page that is on screen first.
 */
@Composable
fun ModelPickerContent(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    system: SystemInfo? = null,
    currentlyConfigured: Boolean,
    busy: Boolean = false,
    notice: ModelsViewModel.Notice? = null,
    onDismissNotice: () -> Unit = {},
    recent: List<RecentModelEntry> = emptyList(),
    onPick: (ModelManagement.PickerOption) -> Unit = {},
    onClear: () -> Unit = {},
    onInstall: (String) -> Unit = {},
    onCancelDownload: (String) -> Unit = {},
    onUninstall: (String) -> Unit = {},
    onAddBackend: (String, BackendConfig) -> Unit = { _, _ -> },
    onSaveBehavior: (String, ModelBehaviorValues) -> Unit = { _, _ -> },
    onBudgetBehavior: (String, ModelBehaviorValues?) -> Unit = { _, _ -> },
    behaviorError: String? = null,
    behaviorStatus: String? = null,
    behaviorEpoch: Int = 0,
    imageSearch: ImageSearchStatus? = null,
    pictures: PictureModelsUi = PictureModelsUi(),
    pictureActions: PictureModelActions = PictureModelActions(),
    /** What waits for this capability's model; null when the gateway does not say. */
    pending: ModelPending? = null,
    /** Its model was just chosen and is still loading. */
    starting: Boolean = false,
    previewSelectedBackend: String? = null,
    previewSearch: String = "",
) {
    // The provider whose page is on screen; null on the first page.
    var provider by remember { mutableStateOf(previewSelectedBackend) }
    var showAddSheet by remember { mutableStateOf(false) }
    // A model that would receive the small copies elsewhere, waiting for a yes.
    var remoteImageModel by remember { mutableStateOf<ModelManagement.PickerOption?>(null) }
    // A model that would describe the pictures, waiting for the owner to agree.
    var describingModel by remember { mutableStateOf<ModelManagement.PickerOption?>(null) }
    // A model that would search from now on, waiting for a yes.
    var searchModel by remember { mutableStateOf<ModelManagement.PickerOption?>(null) }
    val applyAndReturn: (ModelManagement.PickerOption) -> Unit = { option ->
        provider = null
        onPick(option)
    }
    val pickAndReturn: (ModelManagement.PickerOption) -> Unit = { option ->
        val recipient = imageCopiesRecipient(option, overview)
        when {
            cap.role == IMAGE_EMBEDDER_ROLE && recipient != null -> remoteImageModel = option
            cap.role == IMAGE_CAPTIONER_ROLE -> describingModel = option
            cap.role == EMBEDDER_ROLE && !ModelManagement.isPicked(option, cap.role, overview) -> searchModel = option
            else -> applyAndReturn(option)
        }
    }
    val outcome: @Composable () -> Unit = { notice?.let { NoticeCard(it.text, it.ok, onDismissNotice) } }
    val back = { provider = null }

    // Each page keeps its own place.
    key(provider) {
        val runtime = ModelManagement.nativeRuntimes(cap.role, overview).firstOrNull { it.id == provider }
        val backend = ModelManagement.pickerBackends(cap.role, overview).firstOrNull { it.providerId == provider }
        when {
            runtime != null -> NativeRuntimePage(runtime, busy, back) { pickAndReturn(ModelManagement.nativeOption(runtime)) }
            backend != null -> GroupedSheetPage(
                backend.title,
                detail = backend.url?.takeIf { it.isNotBlank() }?.let(ModelManagement::displayHost),
                mark = shieldMark(backend.confidential),
                onBack = back,
            ) {
                outcome()
                ProviderModels(cap, overview, system, backend, busy, previewSearch, pickAndReturn, onInstall, onCancelDownload, onUninstall)
            }
            else -> GroupedSheetPage(modelRoleTitle(cap), detail = modelRoleDescription(cap)) {
                outcome()
                ModelInUse(
                    cap,
                    overview,
                    starting,
                    busy,
                    behaviorError,
                    behaviorStatus,
                    behaviorEpoch,
                    onSaveBehavior,
                    onBudgetBehavior,
                )
                val search = imageSearch?.takeIf { cap.role == IMAGE_EMBEDDER_ROLE && it.phase != ImageSearchStatus.Phase.UNKNOWN }
                val captions = pictures.captions?.takeIf { cap.role == IMAGE_CAPTIONER_ROLE && it.phase != ImageCaptionsStatus.Phase.UNKNOWN }
                // The pages about pictures say what waits among the rest of their status.
                if (pending != null && search == null && captions == null) {
                    ModelPendingSection(
                        pending, modelRoleTitle(cap),
                        needsOwner = modelReasonRes(overview.inference.assignments[cap.role]?.reasonCode) != null,
                    )
                }
                search?.let {
                    ImageSearchProgress(
                        it, offersOlder = !pictures.older.isNullOrEmpty(), pending = pending,
                        // Asked of a gateway that says what it keeps; an older one has no such route.
                        onReadAgain = pictureActions.readAgain.takeIf { pictures.copies != null },
                        changing = pictures.changingCopies,
                        outcome = pictures.copiesOutcome,
                    )
                }
                if (cap.role == IMAGE_EMBEDDER_ROLE) {
                    if (!currentlyConfigured) ImageModelSteps()
                    PictureCopiesSection(pictures, pictureActions.catalog, pictureActions.deleteCopies)
                }
                captions?.let {
                    ImageCaptionsProgress(
                        it, pictures.changingCaptions,
                        pictureActions.redescribe, pictureActions.retryFailed, pictureActions.describeExisting,
                        error = pictures.captionsError,
                        pending = pending,
                    )
                }
                if (cap.role == IMAGE_EMBEDDER_ROLE || (cap.role == IMAGE_CAPTIONER_ROLE && currentlyConfigured)) {
                    OlderPicturesSection(
                        pictures.older, pictures.asking, pictures.olderError,
                        pictureActions.catalog, pictureActions.includeOlder, pictureActions.stopOlder,
                        modelChosen = currentlyConfigured || pictures.describes,
                        recipients = pictureRecipients(imageSearch, pictures.captions),
                    )
                }
                RecentlyUsed(cap.role, overview, recent, busy, pickAndReturn)
                Providers(cap, overview, busy, onOpen = { provider = it }, onAddBackend = { showAddSheet = true })
                ClearAssignment(cap, overview, currentlyConfigured, busy, onClear)
            }
        }
    }

    remoteImageModel?.let { option ->
        RemoteImageModelDialog(
            recipient = imageCopiesRecipient(option, overview) ?: option.label,
            onConfirm = { remoteImageModel = null; applyAndReturn(option) },
            onDismiss = { remoteImageModel = null },
        )
    }

    searchModel?.let { option ->
        Confirm(
            title = stringResource(R.string.models_search_confirm_title, option.label),
            text = stringResource(R.string.models_search_confirm_body),
            action = stringResource(R.string.models_search_confirm_action),
            danger = false,
            onDismiss = { searchModel = null },
        ) { applyAndReturn(option) }
    }

    describingModel?.let { option ->
        DescribeImagesDialog(
            model = option.label,
            recipient = imageCopiesRecipient(option, overview),
            images = pictures.captions?.images ?: 0,
            describeExisting = pictures.captions?.describeExisting ?: true,
            sources = pictures.captions?.sources.orEmpty().map(pictureActions.catalog::familyLabel),
            onConfirm = { existing ->
                describingModel = null
                provider = null
                pictureActions.describeWith(option, existing)
            },
            onDismiss = { describingModel = null },
        )
    }

    if (showAddSheet) {
        GroupedSheet({ showAddSheet = false }) {
            AddBackendForm(
                // A model role is served by an OpenAI-compatible API: `presets` holds only providers with one.
                presets = overview.presets,
                onAdd = { name, config ->
                    showAddSheet = false
                    onAddBackend(name, config)
                },
                onCancel = { showAddSheet = false },
            )
        }
    }
}

/** The outside services given the pictures, to search or describe them, whichever model's page is open. */
private fun pictureRecipients(search: ImageSearchStatus?, captions: ImageCaptionsStatus?): List<String> = listOfNotNull(
    search?.recipient?.takeIf { search.phase != ImageSearchStatus.Phase.OFF },
    captions?.recipient?.takeIf { captions.phase != ImageCaptionsStatus.Phase.OFF },
).filter { it.isNotBlank() }

/** What the two picture models' pages can ask for. */
class PictureModelActions(
    val catalog: SourceCatalog = SourceCatalog(),
    /** Assign the model that describes pictures, saying whether those already there are described too. */
    val describeWith: (ModelManagement.PickerOption, describeExisting: Boolean) -> Unit = { _, _ -> },
    val redescribe: () -> Unit = {},
    /** Describe only the pictures the model failed on. */
    val retryFailed: () -> Unit = {},
    /** Describe the pictures from before the model was chosen after all. */
    val describeExisting: () -> Unit = {},
    val includeOlder: (sourceId: String) -> Unit = {},
    val stopOlder: (sourceId: String) -> Unit = {},
    /** Have the image search model read every small copy again. */
    val readAgain: () -> Unit = {},
    val deleteCopies: (sourceId: String) -> Unit = {},
)

/** Whether a model answers, or was just chosen and is still loading. */
internal fun modelStatus(starting: Boolean, unavailable: Boolean): Int = when {
    starting -> R.string.models_starting
    unavailable -> R.string.models_unavailable
    else -> R.string.gateway_settings_available
}

/** The model that does this now, whether it answers, and what can be set about it. */
@Composable
private fun ModelInUse(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    starting: Boolean,
    busy: Boolean,
    error: String?,
    status: String?,
    resetEpoch: Int,
    onSave: (String, ModelBehaviorValues) -> Unit,
    onBudgetChange: (String, ModelBehaviorValues?) -> Unit,
) {
    val settings = overview.modelSettings[cap.role]
    val saved = settings?.assignment?.takeIf { it.isNotBlank() }
    val display = overview.assignmentDisplays[cap.role]?.takeIf { it.configured }
    val assignment = overview.inference.assignments[cap.role]
    val reason = modelReason(assignment?.reason, assignment?.reasonCode)
    val editable = saved != null && ModelBehaviorPresentation.supportsAssignment(cap.role, assignment?.kind)
    val info = saved?.let { overview.modelControls[it] }
    if (display == null && saved == null) {
        // What was chosen for it, or what it falls back to, cannot be used.
        if (reason != null && assignment?.kind == "unresolved") GroupedSection { NoteRow(reason, Tone.WARNING) }
        if (error != null) GroupedSection { NoteRow(error, Tone.DANGER) }
        return
    }
    GroupedSection(header = stringResource(R.string.models_in_use)) {
        val unavailable = !starting && (assignment?.kind == "unresolved" || (assignment?.available ?: display?.available) == false)
        val brand = info?.providerId?.takeIf { info.source == "models.dev" } ?: display?.providerId ?: "http"
        val name = display?.modelName?.takeIf { it.isNotBlank() } ?: saved.orEmpty()
        val source = modelSourceLabel(cap, overview)
        GroupedRow(
            name,
            caption = display?.providerLabel?.takeIf { it.isNotBlank() } ?: saved?.takeIf { it != name },
            value = stringResource(modelStatus(starting, unavailable)),
            valueColor = if (unavailable) OmTheme.colors.warning else null,
            modifier = Modifier.testTag("model-in-use"),
            titleMark = shieldMark(display?.confidential == true),
            note = reason.takeIf { !starting },
            leading = { RowBrand(brand) },
            extra = source?.let { { Text(it, style = MaterialTheme.typography.bodySmall, color = OmTheme.colors.textMuted) } },
        )
        if (editable) {
            ModelBehaviorControlsSection(settings, info, busy, error, status, resetEpoch, onSave, onBudgetChange)
        } else if (error != null) {
            NoteRow(error, Tone.DANGER)
        }
    }
}

/** Models this capability had before. A tap goes back to one. */
@Composable
private fun RecentlyUsed(
    role: String,
    overview: ModelsOverview,
    entries: List<RecentModelEntry>,
    busy: Boolean,
    onPick: (ModelManagement.PickerOption) -> Unit,
) {
    val usable = entries.mapNotNull { entry -> ModelManagement.recentPickerOption(role, entry)?.let { entry to it } }
    if (usable.isEmpty()) return
    GroupedSection(header = stringResource(R.string.models_recently_used)) {
        usable.forEach { (entry, option) ->
            PickRow(
                option.label,
                selected = ModelManagement.isPicked(option, role, overview),
                enabled = !busy,
                caption = entry.providerLabel.ifBlank { null },
                titleMark = shieldMark(option.confidential),
                modifier = Modifier.testTag("model-recent-${option.id}"),
            ) { onPick(option) }
        }
    }
}

@Composable
private fun Providers(cap: CapabilityMeta, overview: ModelsOverview, busy: Boolean, onOpen: (String) -> Unit, onAddBackend: () -> Unit) {
    val backends = ModelManagement.pickerBackends(cap.role, overview)
    val runtimes = ModelManagement.nativeRuntimes(cap.role, overview)
    GroupedSection(header = stringResource(R.string.models_providers)) {
        if (backends.isEmpty() && runtimes.isEmpty()) NoteRow(stringResource(R.string.models_no_providers))
        runtimes.forEach { runtime ->
            GroupedRow(
                runtime.name,
                stringResource(if (runtime.available) R.string.models_native_built_in else R.string.models_native_needs_setup),
                Icons.Outlined.Laptop,
                opensPage = true,
                onClick = { onOpen(runtime.id) },
            )
        }
        backends.forEach { backend ->
            GroupedRow(
                backend.title,
                caption = backend.url?.takeIf { it.isNotBlank() }?.let(ModelManagement::displayHost)
                    ?: pluralStringResource(R.plurals.models_count, backend.optionCount, backend.optionCount),
                titleMark = shieldMark(backend.confidential),
                leading = { RowBrand(backend.providerId) },
                opensPage = true,
                onClick = { onOpen(backend.providerId) },
            )
        }
        ActionRow(stringResource(R.string.backends_add), icon = Icons.Outlined.Add, enabled = !busy, onClick = onAddBackend)
    }
}

@Composable
private fun ClearAssignment(cap: CapabilityMeta, overview: ModelsOverview, currentlyConfigured: Boolean, busy: Boolean, onClear: () -> Unit) {
    val fallback = cap.defaultModelRole
    val canClear = if (fallback != null && cap.role in overview.modelSettings) {
        overview.modelSettings[cap.role]?.assignment != null
    } else {
        currentlyConfigured
    }
    if (!canClear) return
    GroupedSection(footer = stringResource(R.string.image_captions_clear_note).takeIf { cap.role == IMAGE_CAPTIONER_ROLE }) {
        ActionRow(
            if (fallback == null) {
                stringResource(R.string.models_clear_assignment)
            } else {
                stringResource(R.string.models_use_default, ModelManagement.roleLabel(fallback))
            },
            enabled = !busy,
            danger = fallback == null,
            onClick = onClear,
        )
    }
}

/** What one provider has for this capability. */
@Composable
private fun ProviderModels(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    system: SystemInfo?,
    backend: ModelManagement.PickerBackend,
    busy: Boolean,
    initialSearch: String,
    onPick: (ModelManagement.PickerOption) -> Unit,
    onInstall: (String) -> Unit,
    onCancelDownload: (String) -> Unit,
    onUninstall: (String) -> Unit,
) {
    var search by remember { mutableStateOf(initialSearch) }
    val options = ModelManagement.pickerOptions(cap.role, overview, forProviderId = backend.providerId, search = search)
    val local = if (backend.providerId == "local") {
        ModelManagement.localModelRows(cap.role, overview, system)
            .filter { ModelManagement.fuzzyMatchFields(listOf(it.entry.name, it.entry.id), search) }
    } else {
        emptyList()
    }
    GroupedSearchField(search, stringResource(R.string.models_search)) { search = it }
    when {
        local.isNotEmpty() -> LocalModels(cap, overview, local, busy, onPick, onInstall, onCancelDownload, onUninstall)
        options.isEmpty() -> GroupedSection {
            NoteRow(stringResource(if (search.isBlank()) R.string.models_none_for_capability else R.string.models_none_match))
        }
        else -> GroupedSection {
            options.forEach { option ->
                PickRow(
                    option.label,
                    selected = ModelManagement.isPicked(option, cap.role, overview),
                    enabled = !busy,
                    modifier = Modifier.testTag("model-option-${option.id}"),
                ) { onPick(option) }
            }
        }
    }
    if (backend.isHttp) AnotherModel(backend.providerId, busy, onPick)
}

/** A model id typed by hand: the gateway accepts any that the backend serves, listed here or not. */
@Composable
private fun AnotherModel(backendKey: String, busy: Boolean, onPick: (ModelManagement.PickerOption) -> Unit) {
    var typed by remember { mutableStateOf("") }
    val model = typed.trim()
    GroupedSection(header = stringResource(R.string.models_another_model)) {
        FormField(
            stringResource(R.string.models_model_id),
            typed,
            placeholder = stringResource(R.string.models_model_id_placeholder),
        ) { typed = it }
        ActionRow(stringResource(R.string.models_use_this_model), enabled = !busy && model.isNotEmpty()) {
            onPick(
                ModelManagement.PickerOption(
                    id = "$backendKey/$model",
                    providerId = backendKey,
                    label = model,
                    detail = backendKey,
                    apply = ModelManagement.Apply.Assign(value = "$backendKey/$model"),
                ),
            )
        }
    }
}

/** The models that run on the gateway's computer: those it has, then those it can download. */
@Composable
private fun LocalModels(
    cap: CapabilityMeta,
    overview: ModelsOverview,
    rows: List<ModelManagement.LocalModelRow>,
    busy: Boolean,
    onPick: (ModelManagement.PickerOption) -> Unit,
    onInstall: (String) -> Unit,
    onCancelDownload: (String) -> Unit,
    onUninstall: (String) -> Unit,
) {
    var removing by remember { mutableStateOf<CatalogEntry?>(null) }
    val (installed, others) = rows.partition { it.state == ModelManagement.LocalModelState.Installed }
    if (installed.isNotEmpty()) {
        GroupedSection(header = stringResource(R.string.models_on_gateway)) {
            installed.forEach { row ->
                val option = localUseOption(cap.role, row)
                PickRow(
                    row.entry.name,
                    selected = ModelManagement.isPicked(option, cap.role, overview),
                    enabled = !busy,
                    caption = localMetaLine(row.entry),
                    note = fitNote(row),
                    modifier = Modifier.testTag("model-option-${option.id}"),
                    trailing = {
                        // Its symbol ends where the other rows' values do.
                        IconButton(onClick = { removing = row.entry }, enabled = !busy, modifier = Modifier.offset(x = 14.dp)) {
                            Icon(
                                Icons.Outlined.Delete,
                                stringResource(R.string.models_remove_named, row.entry.name),
                                tint = if (busy) OmTheme.colors.textMuted else OmTheme.colors.danger,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    },
                ) { onPick(option) }
            }
        }
    }
    if (others.isNotEmpty()) {
        GroupedSection(header = stringResource(R.string.models_to_download)) {
            others.forEach { row -> DownloadableRow(row, busy, { onInstall(row.entry.id) }, { onCancelDownload(row.entry.id) }) }
        }
    }
    removing?.let { entry ->
        Confirm(
            title = stringResource(R.string.models_remove_title, entry.name),
            text = stringResource(R.string.models_remove_text),
            action = stringResource(R.string.models_remove),
            onDismiss = { removing = null },
        ) { onUninstall(entry.id) }
    }
}

@Composable
private fun DownloadableRow(row: ModelManagement.LocalModelRow, busy: Boolean, onInstall: () -> Unit, onCancel: () -> Unit) {
    val c = OmTheme.colors
    val percent = (row.state as? ModelManagement.LocalModelState.Downloading)?.percent
    // At large text sizes a button beside the name leaves no room for either.
    val actionBelow = LocalDensity.current.fontScale > 1.3f
    val action: @Composable () -> Unit = {
        // The words line up with the text over them, or end where the other rows' values do.
        TextButton(
            onClick = if (percent == null) onInstall else onCancel,
            enabled = !busy,
            modifier = Modifier.offset(x = if (actionBelow) (-12).dp else 12.dp),
        ) {
            val label = stringResource(if (percent == null) R.string.models_install else R.string.settings_cancel)
            Text(label, color = if (busy) c.textMuted else if (percent == null) c.accent else c.textSecondary)
        }
    }
    GroupedRow(
        row.entry.name,
        caption = localMetaLine(row.entry),
        note = fitNote(row).takeIf { !actionBelow },
        extra = if (percent == null && !actionBelow) null else ({
            percent?.let {
                Text(
                    stringResource(R.string.models_downloading, it),
                    style = MaterialTheme.typography.bodySmall,
                    color = c.textSecondary,
                )
                ShareBar(it / 100f)
            }
            if (actionBelow) {
                fitNote(row)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.warning) }
                action()
            }
        }),
        trailing = action.takeIf { !actionBelow },
    )
}

private fun fitNote(row: ModelManagement.LocalModelRow): String? =
    row.fitWarnings.joinToString("\n") { it.text }.ifEmpty { null }

/** Uses a downloaded model for this capability. */
private fun localUseOption(capabilityRole: String, row: ModelManagement.LocalModelRow): ModelManagement.PickerOption {
    val catalogRole = ModelManagement.catalogRole(capabilityRole) ?: capabilityRole
    return ModelManagement.PickerOption(
        id = "local/${row.entry.id}",
        providerId = "local",
        label = row.entry.name,
        detail = "Local · downloaded",
        apply = ModelManagement.Apply.Activate(
            catalogId = row.entry.id,
            catalogRole = catalogRole,
            capabilityRole = capabilityRole,
        ),
    )
}

@Composable
private fun localMetaLine(entry: CatalogEntry): String = buildList {
    if (entry.recommended == true) add(stringResource(R.string.models_recommended))
    add(ModelManagement.formatBytes(entry.sizeBytes))
    entry.params?.takeIf { it.isNotBlank() }?.let(::add)
    entry.quant?.takeIf { it.isNotBlank() }?.let(::add)
    entry.minRamGb?.let { ram ->
        val size = if (ram == floor(ram)) ram.toInt().toString() else String.format(Locale.US, "%.1f", ram)
        add(stringResource(R.string.models_ram_needed, size))
    }
}.joinToString(" · ")
