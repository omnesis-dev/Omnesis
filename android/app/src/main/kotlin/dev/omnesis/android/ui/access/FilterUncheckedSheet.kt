// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.clickable
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.LoadingRows
import dev.omnesis.android.transport.dto.*
import dev.omnesis.android.ui.document.DocumentRowPicture
import dev.omnesis.android.ui.document.ListRowPicture
import dev.omnesis.android.ui.document.PicturesFor
import dev.omnesis.android.ui.document.rowPicture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext

/** Read-only pages for one immutable draft, with captured-owner document inspection and no selection changes. */
@Composable
internal fun FilterUncheckedSheet(session: FilterEditorSession, policy: SourceFilter, onClose: () -> Unit) {
    val current by session.currentPairing.collectAsState(initial = session.isCurrent())
    var opened by remember(session, policy) { mutableStateOf<String?>(null) }
    var records by remember(session, policy) { mutableStateOf<List<FilterUncheckedRecord>>(emptyList()) }
    var cursor by remember(session, policy) { mutableStateOf<String?>(null) }
    var next by remember(session, policy) { mutableStateOf<String?>(null) }
    var loading by remember(session, policy) { mutableStateOf(true) }
    var failure by remember(session, policy) { mutableStateOf<String?>(null) }
    var retry by remember(session, policy) { mutableIntStateOf(0) }
    LaunchedEffect(session, policy, cursor, retry, current) {
        if (!current) { records = emptyList(); opened = null; next = null; return@LaunchedEffect }
        loading = true; failure = null
        try {
            val page = session.unchecked(policy, cursor)
            coroutineContext.ensureActive()
            check(session.isCurrent()) { "Gateway pairing changed. Reopen this filter." }
            records = ((if (cursor == null) emptyList() else records) + page.items).distinctBy { it.id }
            next = page.nextCursor?.takeUnless { it == cursor }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { coroutineContext.ensureActive(); failure = accessManagementError(error, reading = true) }
        finally { loading = false }
    }
    AccessFullscreenDialog(onDismissRequest = onClose) {
        Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = AccessUi.colors.background) {
            AccessTaskScaffold(
                title = stringResource(R.string.access_filter_inspect), question = stringResource(R.string.access_filter_unchecked_title),
                primary = stringResource(R.string.access_action_done), enabled = true, onPrimary = onClose,
                leading = stringResource(R.string.access_action_close), onLeading = onClose, scrollable = false,
            ) {
                if (!current) AccessNotice(stringResource(R.string.access_filter_pairing_changed), error = true)
                else PicturesFor(records.mapTo(mutableSetOf()) { it.id }) {
                    LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                        items(records, key = { it.id }) { record ->
                            Row(
                                Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) { if (session.isCurrent()) opened = record.id }.padding(vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                DocumentRowPicture(rowPicture(record.id), ListRowPicture)
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        record.title, style = AccessType.RowTitle, color = AccessUi.colors.primary,
                                        maxLines = 2, overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(stringResource(if (record.reason == "older") R.string.access_filter_unchecked_older else R.string.access_filter_unchecked_unknown),
                                        style = AccessType.RowSecondary, color = AccessUi.colors.secondary)
                                }
                            }
                            AccessDivider()
                        }
                        if (loading) item { LoadingRows(label = stringResource(R.string.access_state_loading)) }
                        failure?.let { message -> item {
                            AccessNotice(message, error = true)
                            AccessTextAction(stringResource(R.string.access_action_try_again)) { retry++ }
                        } }
                        if (!loading && failure == null && records.isEmpty()) item {
                            AccessNotice(stringResource(R.string.access_filter_unchecked_empty))
                        }
                        if (!loading && failure == null && next != null) item {
                            AccessTextAction(stringResource(R.string.access_filter_load_more)) { cursor = next }
                        }
                    }
                }
            }
        }
    }
    opened?.takeIf { current }?.let { id -> FilterUncheckedDocumentSheet(session, policy.sourceId, id) { opened = null } }
}
