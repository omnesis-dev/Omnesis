// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.ui.state.ToggleableState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.annotation.StringRes
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.transport.ResyncNotOffered
import dev.omnesis.android.transport.dto.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/**
 * The second step of a filter: the content of one account to match, field by field. Each field the account offers is a
 * tab. A field that can take entries lists its choices, which can be ticked as soon as they are listed, a count still
 * being worked out showing a spinner until it arrives. A field that cannot yet says why in the gateway's words, with
 * the one action that helps where there is one, and refreshes by itself.
 */
@Composable
internal fun SourceFilterPicker(
    source: AccessSourceInstance, gateway: FilterEditorGateway, onClose: () -> Unit,
    capability: String = "answer", initialSelection: List<FilterRef> = emptyList(),
    state: SourceFilterPickerState? = null, icon: SourceIconModel = SourceIconModel(), nameFor: (String) -> String? = { null },
    onBack: (() -> Unit)? = null, onSelectionChange: ((List<FilterRef>) -> Unit)? = null, selected: (List<FilterRef>) -> Unit,
) {
    val colors = AccessUi.colors
    val compact = WindowInsets.ime.getBottom(LocalDensity.current) > 0 || LocalDensity.current.fontScale > 1.3f
    val session = remember(gateway) { gateway.editorSession() }
    val hints by session.hints.collectAsState()
    val loaded = rememberFilterEditor(session, source.id)
    val editor = loaded.editor
    val picker = remember(source.id, capability) { state ?: SourceFilterPickerState() }
    val tabs = editor?.takeIf { it.matchesReady }?.fields.orEmpty()
    LaunchedEffect(editor, tabs.map { it.field }) { if (editor != null) picker.settle(tabs) }
    val originalOrder = remember(source.id, capability) { initialSelection.map(::filterRefKey).withIndex().associate { it.value to it.index } }
    var refs by remember(source.id, capability) { mutableStateOf(initialSelection) }
    var viewing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val field = tabs.firstOrNull { it.field == picker.field }
    val ready = field?.state?.ready == true
    fun setRefs(value: List<FilterRef>) {
        val selection = value.distinctBy(::filterRefKey).sortedBy { originalOrder[filterRefKey(it)] ?: Int.MAX_VALUE }
        refs = selection; onSelectionChange?.invoke(selection)
    }
    fun isSelected(option: FilterOption) = option.selectedCount(refs) == option.selectionRefs.size
    fun isPartial(option: FilterOption) = option.selectedCount(refs) in 1 until option.selectionRefs.size
    fun toggle(option: FilterOption) = setRefs(toggleFilterOption(refs, option))
    fun back() { if (picker.enteringIdentifier) picker.enteringIdentifier = false else (onBack ?: onClose)() }
    val addresses = field?.identifiers.orEmpty().takeIf { field?.capability == FilterRef.PERSON && ready }.orEmpty()
    val withinLimits = SourceFilter.empty(source.id, NEW_ACCESS_LEVEL_ID, capability).copy(rules = listOf(FilterRule(refs, "hide"))).withinLimits
    var checking by remember { mutableStateOf(false) }
    val genericAddressMessage = stringResource(R.string.access_filter_address_invalid)
    val alreadySelectedMessage = stringResource(R.string.access_filter_address_already_selected)
    // The gateway reads a typed address into its standard form, or says why it cannot.
    fun addAddress() {
        val type = picker.identifierType.takeIf { it in addresses } ?: return
        val typed = picker.typed
        if (typed.isBlank() || checking) return
        checking = true
        scope.launch {
            try {
                val result = session.identifier(type, typed)
                if (picker.typed != typed) return@launch
                val identifier = result.identifier
                when {
                    identifier == null -> picker.identifierError = result.error ?: genericAddressMessage
                    refs.any { identifier in it.identifiers.orEmpty() } -> picker.identifierError = alreadySelectedMessage
                    else -> {
                        setRefs(refs + FilterRef.person(identifier.value, listOf(identifier)))
                        picker.typed = ""; picker.identifierError = null; picker.enteringIdentifier = false
                    }
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { picker.identifierError = accessManagementError(error, reading = true) }
            finally { checking = false }
        }
    }
    LaunchedEffect(picker.field, field?.identifiers) {
        if (picker.identifierType !in field?.identifiers.orEmpty()) picker.identifierType = field?.identifiers?.firstOrNull().orEmpty()
    }
    val page = picker.page
    LaunchedEffect(session, picker.location, page.cursor, page.retry, page.poll, ready) {
        if (!ready) return@LaunchedEffect
        // A page already listed is read again only to refresh its counts, and keeps what it lists meanwhile.
        val refreshing = page.loaded && page.loadedCursor == page.cursor
        if (refreshing && page.polled == page.poll) return@LaunchedEffect
        val token = Any(); page.request = token
        val asked = page.poll
        if (!refreshing) { page.loading = true; if (!page.loaded) page.listState.scrollToItem(0) }
        try {
            val value = session.options(source.id, picker.field, picker.query, picker.parent, picker.device, if (refreshing) null else page.cursor)
            coroutineContext.ensureActive()
            if (page.request !== token) return@LaunchedEffect
            val listed = page.options
            page.options = if (refreshing && listed != null) value.copy(items = mergeFilterOptions(listed.items, value.items), nextCursor = if (page.cursor == null) value.nextCursor else listed.nextCursor)
                else value.copy(items = mergeFilterOptions(if (page.cursor == null) emptyList() else listed?.items.orEmpty(), value.items))
            picker.learnCounts(value.items)
            page.loaded = true; page.loadedCursor = page.cursor; page.error = null
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { coroutineContext.ensureActive(); if (!refreshing) page.error = accessManagementError(error, reading = true) }
        finally { page.polled = asked; if (page.request === token) page.loading = false }
    }
    // The opened item's own count is read again from the listing it appears in until it is known.
    val opened = picker.current?.takeIf { field?.tree == true }
    val openedPending = opened != null && picker.countOf(opened) == null
    LaunchedEffect(session, picker.location, page.poll, openedPending, ready) {
        if (!ready || !openedPending || opened == null) return@LaunchedEffect
        val (parentId, device) = picker.currentParent
        try {
            var cursor: String? = null
            var pages = 0
            do {
                val listing = session.options(source.id, picker.field, "", parentId, device, cursor)
                picker.learnCounts(listing.items)
                if (listing.items.any { filterRefKey(it.ref) == filterRefKey(opened.ref) }) break
                cursor = listing.nextCursor
            } while (cursor != null && ++pages < MAX_PARENT_PAGES)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { /* The next poll asks again. */ }
    }
    val pendingCounts = picker.options?.retryAfterMs ?: ACCESS_REFRESH_INTERVAL_MILLIS.takeIf { openedPending }
    AccessAutoRefresh(ready && !picker.enteringIdentifier && page.loaded && pendingCounts != null && page.error == null, pendingCounts ?: ACCESS_REFRESH_INTERVAL_MILLIS) { page.poll++ }
    val title = capabilityTitle(capability)
    val account = source.accountName(nameFor)
    AccessFullscreenDialog(onDismissRequest = ::back) {
        Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = colors.background) {
            AccessTaskScaffold(
                title = if (compact && !picker.enteringIdentifier) "$title · ${account.source}" else stringResource(R.string.access_filter_title, title),
                question = stringResource(if (picker.enteringIdentifier) addAddressLabel(addresses) else R.string.access_filter_question_choose),
                primary = stringResource(if (picker.enteringIdentifier) R.string.access_filter_address_add else R.string.access_filter_review),
                enabled = ready && (if (picker.enteringIdentifier) picker.typed.isNotBlank() && !checking else refs.isNotEmpty() && withinLimits),
                onPrimary = { if (picker.enteringIdentifier) addAddress() else selected(refs) },
                leading = stringResource(R.string.access_action_back), onLeading = ::back, onCancel = onClose, scrollable = picker.enteringIdentifier || editor?.matchesReady != true,
                compactHeader = compact && !picker.enteringIdentifier, busy = checking,
                account = { AccessAccountLine(account, icon) },
            ) {
                if (editor?.matchesReady != true) {
                    FilterPreparation(loaded, session, source.id, account.source)
                } else if (picker.enteringIdentifier) {
                    if (addresses.size > 1) {
                        AccessKindTabs(addresses.map { it to stringResource(addressTitle(it)) }, picker.identifierType) { picker.identifierType = it; picker.typed = ""; picker.identifierError = null }
                        AccessGap(16.dp)
                    }
                    AccessSectionHeading(stringResource(addressTitle(picker.identifierType)))
                    AccessGap(AccessUi.HeadingGap)
                    AccessTextField(picker.typed, { picker.typed = it; picker.identifierError = null }, label = stringResource(addressTitle(picker.identifierType)), error = picker.identifierError)
                    if (picker.identifierError == null) {
                        AccessGap(12.dp)
                        Text(stringResource(if (picker.identifierType == "phone") R.string.access_filter_address_phone_hint else R.string.access_filter_address_exact_hint),
                            style = AccessType.RowSecondary, color = colors.secondary)
                    }
                } else {
                    if (tabs.size > 1) {
                        AccessKindTabs(tabs.map { it.field to it.title }, picker.field, picker::chooseField)
                        AccessGap(16.dp)
                    }
                    if (field != null) {
                        AccessTextField(picker.query, { picker.query = it }, label = field.searchPrompt, search = true)
                        AccessGap(8.dp)
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(pluralStringResource(R.plurals.access_filter_selected_count, refs.size, refs.size), style = AccessType.RowSecondary.copy(fontWeight = FontWeight.SemiBold), color = colors.primary, modifier = Modifier.weight(1f))
                            AccessTextAction(stringResource(R.string.access_filter_view_selected), enabled = refs.isNotEmpty(), alignment = Alignment.CenterEnd) { viewing = true }
                        }
                        if (!withinLimits) Text(filterLimitMessage(), style = AccessType.RowSecondary, color = colors.danger, modifier = Modifier.padding(bottom = 8.dp))
                        val browsing = field.tree && picker.query.isBlank()
                        if (field.tree) {
                            FolderLocation(field.rootLabel(editor.showDeviceLevel), picker.ancestors.map { it.shortLabel ?: it.label }, picker::goToAncestor)
                            field.insideText?.let { Text(it, style = AccessType.RowSecondary, color = colors.secondary, modifier = Modifier.padding(bottom = 4.dp)) }
                            AccessGap(4.dp)
                        }
                        picker.error?.let { Text(it, style = AccessType.RowSecondary, color = colors.danger); AccessTextAction(stringResource(R.string.access_action_try_again)) { page.retry++ } }
                        if (picker.loading && picker.options == null) Box(Modifier.padding(vertical = 12.dp)) { LoadingRows(label = stringResource(R.string.access_state_loading)) }
                        val options = picker.options?.items.orEmpty()
                        val current = opened
                        val more = picker.options?.nextCursor
                        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = picker.listState) {
                            if (addresses.isNotEmpty()) item { AccessAddRow(stringResource(addAddressLabel(addresses))) { picker.enteringIdentifier = true } }
                            if (current != null) item(key = "current-folder") {
                                val label = if (current.ref.isDevice) stringResource(R.string.access_filter_select_this_device)
                                    else stringResource(R.string.access_filter_select_this, (field.levelNoun(current.depth) ?: field.noun).one)
                                ChoiceRow(label, isSelected(current), picker.countOf(current), last = options.isEmpty() && addresses.isEmpty(), partial = isPartial(current)) { toggle(current) }
                            }
                            itemsIndexed(options, key = { _, item -> filterRefKey(item.ref) }) { index, item ->
                                ChoiceRow(if (browsing) item.shortLabel ?: item.label else item.label, isSelected(item), item.count, detail = item.ancestorHint().takeIf { field.tree && !browsing } ?: personAddressText(item.ref), partial = isPartial(item),
                                    last = index == options.lastIndex && more == null,
                                    open = if (item.hasChildren == true) { { picker.open(item) } } else null) { toggle(item) }
                            }
                            if (!picker.loading && picker.error == null && options.isEmpty() && current == null) item { Text(stringResource(if (picker.query.isBlank()) R.string.access_filter_choices_empty else R.string.access_filter_choices_no_match, field.noun.many), style = AccessType.RowSecondary, color = colors.secondary, modifier = Modifier.padding(vertical = 16.dp)) }
                            if (more != null) item { AccessTextAction(stringResource(R.string.access_filter_load_more), Modifier.fillMaxWidth().padding(vertical = 6.dp), enabled = !picker.loading) { page.cursor = more } }
                        }
                    }
                }
            }
        }
    }
    if (viewing) AccessDialog(title = stringResource(R.string.access_filter_selected_title), confirm = stringResource(R.string.access_action_done), onConfirm = { viewing = false }, onDismiss = { viewing = false }) {
        if (refs.isEmpty()) Text(stringResource(R.string.access_filter_nothing_selected), style = AccessType.Subtitle, color = colors.secondary)
        refs.forEachIndexed { index, ref ->
            AccessSelectedFilterRow(ref, source.id, editor.fieldOf(ref), hints, last = index == refs.lastIndex) { setRefs(refs.filterNot { filterRefKey(it) == filterRefKey(ref) }) }
        }
    }
}

/** How many pages of its parent's listing are read to find an opened item's count. */
private const val MAX_PARENT_PAGES = 20

internal val FilterEditor.matchesReady: Boolean
    get() = connected && resync == null && fields.isNotEmpty() && fields.all { it.state.ready }

/** Gate the whole account, including typed addresses, until every field can be used. */
@Composable
internal fun FilterPreparation(loaded: FilterEditorState, session: FilterEditorSession, id: String, source: String) {
    val editor = loaded.editor
    var requested by remember(session, id) { mutableStateOf(false) }
    var unavailable by remember(session, id) { mutableStateOf(false) }
    if (unavailable) {
        AccessNotice(stringResource(R.string.access_filter_resync_unavailable), error = true)
        AccessTextAction(stringResource(R.string.access_filter_refresh)) {
            unavailable = false
            loaded.retry()
        }
        return
    }
    if (editor == null) {
        val failure = loaded.failure
        if (failure == null) LoadingRows(label = stringResource(R.string.access_state_loading))
        else {
            AccessNotice(accessManagementError(failure, reading = true), error = true)
            AccessTextAction(stringResource(R.string.access_action_try_again), onClick = loaded.retry)
        }
        return
    }
    val blocked = editor.fields.map { it.state }.filterNot { it.ready }
    val resync = editor.resync?.fieldState ?: blocked.firstOrNull { it.status == FilterFieldState.RESYNCING }
        ?: blocked.firstOrNull { it.status == FilterFieldState.NEEDS_RESYNC }
    AccessAutoRefresh(requested && resync?.status == FilterFieldState.NEEDS_RESYNC) { loaded.refresh() }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (resync != null) {
            AccessSectionHeading(stringResource(R.string.access_filter_preparation))
            if (resync.status == FilterFieldState.NEEDS_RESYNC) {
                Text(stringResource(R.string.access_filter_wait), style = AccessType.RowSecondary, color = AccessUi.colors.secondary)
            }
            FilterFieldStateBlock(resync, source) {
                try {
                    session.resync(id)
                    requested = true
                    loaded.refresh()
                } catch (_: ResyncNotOffered) {
                    unavailable = true
                }
            }
        } else {
            editor.profileText?.let { AccessNotice(it) }
            blocked.distinctBy { it.text }.forEach { FilterFieldStateBlock(it, source) {} }
        }
    }
}

/**
 * Why a field cannot take new entries yet, in the gateway's words, where its choices would be: with the button that
 * resyncs the account when that is what it needs, a bar while the resync runs, and a spinner during an account's first
 * read or while its list is on its way. A state this app does not know shows the gateway's text.
 */
@Composable
internal fun FilterFieldStateBlock(state: FilterFieldState, source: String, onResync: suspend () -> Unit) {
    val colors = AccessUi.colors
    val scope = rememberCoroutineScope()
    var confirming by remember(state.status) { mutableStateOf(false) }
    var starting by remember(state.status) { mutableStateOf(false) }
    var started by remember(state.status) { mutableStateOf(false) }
    var failed by remember(state.status) { mutableStateOf(false) }
    val text = state.text ?: stringResource(R.string.access_filter_field_unavailable)
    Column(Modifier.fillMaxWidth().background(colors.surface, RoundedCornerShape(14.dp)).padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite },
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // A first read has no total to measure against: its count is in the sentence, beside a spinner.
        val firstRead = state.status == FilterFieldState.RESYNCING && state.total == null
        if (state.status == FilterFieldState.LIST_PENDING || firstRead) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AccessSpinner(18.dp)
                Text(text, style = AccessType.Subtitle, color = colors.primary, modifier = Modifier.weight(1f))
            }
        } else Text(text, style = AccessType.Subtitle, color = colors.primary)
        val total = state.total
        if (state.status == FilterFieldState.RESYNCING && total != null) {
            AccessProgressBar(if (total > 0) (state.processed ?: 0).toFloat() / total else 0f)
        }
        // Once asked for, the resync is shown starting until the gateway reports it running.
        if (state.status == FilterFieldState.NEEDS_RESYNC && (starting || started)) AccessProgressLine(stringResource(R.string.access_filter_resyncing, source))
        else if (state.status == FilterFieldState.NEEDS_RESYNC) {
            AccessSecondaryButton(stringResource(R.string.access_filter_resync, source)) {
                confirming = true
            }
            if (confirming) AccessDialog(
                title = stringResource(R.string.access_filter_resync, source),
                confirm = stringResource(R.string.access_filter_start),
                dismiss = stringResource(R.string.access_action_cancel),
                onDismiss = { confirming = false },
                onConfirm = {
                    if (!confirming || starting) return@AccessDialog
                    confirming = false
                    starting = true
                    failed = false
                    scope.launch {
                        try { onResync(); started = true }
                        catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { failed = true }
                        finally { starting = false }
                    }
                },
            ) { Text(stringResource(R.string.access_filter_duration), style = AccessType.Subtitle, color = colors.primary) }
            if (failed) Text(stringResource(R.string.access_filter_resync_failed), style = AccessType.RowSecondary, color = colors.danger)
        }
    }
}

/** What separates the entries of a folder location; a symbol, not a word. */
private const val LOCATION_SEPARATOR = "›"

/** One choice: a tick box, its name, how many records it matches (a spinner while counted), and for a folder with subfolders a way in. */
@Composable
private fun ChoiceRow(label: String, checked: Boolean, count: Long?, last: Boolean, detail: String? = null, partial: Boolean = false, open: (() -> Unit)? = null, toggle: () -> Unit) {
    val colors = AccessUi.colors
    val openDescription = stringResource(R.string.access_filter_open, label)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).triStateToggleable(state = if (partial) ToggleableState.Indeterminate else if (checked) ToggleableState.On else ToggleableState.Off, role = Role.Checkbox, onClick = toggle).padding(vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AccessCheckMark(checked, partial = partial)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(label, style = AccessType.RowTitle.copy(fontWeight = FontWeight.Normal), color = colors.primary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (detail != null) Text(detail, style = AccessType.RowSecondary, color = colors.secondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                if (count != null) AccessMatchCount(count) else AccessSpinner()
            }
            if (open != null) Box(Modifier.size(44.dp).clickable(role = Role.Button, onClick = open).semantics { contentDescription = openDescription }, contentAlignment = Alignment.CenterEnd) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = colors.secondary, modifier = Modifier.size(22.dp))
            }
        }
        if (!last) AccessDivider(34.dp)
    }
}

/**
 * Where the tree's list is: its [root] ("All folders") and each item opened below it. The last entry is the current
 * location and is plain text; an entry before it goes up to that item.
 */
@Composable
private fun FolderLocation(root: String, trail: List<String>, goTo: (Int) -> Unit) {
    val colors = AccessUi.colors
    val entries = listOf(root) + trail
    Column(Modifier.padding(top = 8.dp)) {
        Text(stringResource(R.string.access_filter_location), style = AccessType.Small, color = colors.secondary)
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
            entries.forEachIndexed { index, label ->
                if (index > 0) Text(LOCATION_SEPARATOR, style = AccessType.RowTitle, color = colors.muted, modifier = Modifier.padding(horizontal = 8.dp))
                if (index == entries.lastIndex) {
                    val currentDescription = stringResource(R.string.access_filter_location_current, label)
                    Text(label, style = AccessType.RowTitle, color = colors.primary, modifier = Modifier.semantics { contentDescription = currentDescription })
                } else Text(label, style = AccessType.RowTitle, color = colors.accent,
                    modifier = Modifier.clickable(role = Role.Button, onClickLabel = stringResource(R.string.access_filter_location_go_up, label)) { goTo(index - 1) }.padding(vertical = 12.dp))
            }
        }
    }
}

@StringRes
private fun addressTitle(type: String): Int = when (type) {
    "phone" -> R.string.access_filter_address_phone
    "email" -> R.string.access_filter_address_email
    "domain" -> R.string.access_filter_address_domain
    else -> R.string.access_filter_address_other
}

/** The addresses shown under a known person's name: the first three, joined, and how many more there are. */
internal data class PersonAddresses(val shown: String, val more: Int)

/**
 * The addresses a known person is matched by, for the line under their name: the first three, then how many more.
 * Null for any other entry, and for an address typed by hand, which is already its own name.
 */
internal fun personAddresses(ref: FilterRef): PersonAddresses? {
    val identifiers = ref.identifiers.orEmpty().takeIf { ref.isPerson && it.isNotEmpty() } ?: return null
    if (identifiers.size == 1 && identifiers.single().value == ref.label) return null
    return PersonAddresses(identifiers.take(3).joinToString(", ") { it.value }, (identifiers.size - 3).coerceAtLeast(0))
}

/** [personAddresses] as the line under a person's name: "a, b, c and 2 more". */
@Composable
internal fun personAddressText(ref: FilterRef): String? = personAddresses(ref)?.let {
    if (it.more > 0) pluralStringResource(R.plurals.access_filter_addresses_and_more, it.more, it.shown, it.more) else it.shown
}

/** The action that adds a typed address, naming only the kinds the source accepts: "Add an email, domain or phone number". */
@StringRes
internal fun addAddressLabel(types: List<String>): Int {
    val email = "email" in types
    val domain = "domain" in types
    val phone = "phone" in types
    return when {
        email && domain && phone -> R.string.access_filter_add_email_domain_phone
        email && domain -> R.string.access_filter_add_email_domain
        email && phone -> R.string.access_filter_add_email_phone
        domain && phone -> R.string.access_filter_add_domain_phone
        email -> R.string.access_filter_add_email
        domain -> R.string.access_filter_add_domain
        phone -> R.string.access_filter_add_phone
        else -> R.string.access_filter_add_address
    }
}
