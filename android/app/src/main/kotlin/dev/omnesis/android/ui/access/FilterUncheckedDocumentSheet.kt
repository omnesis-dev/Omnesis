// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
package dev.omnesis.android.ui.access

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.omnesis.android.R
import dev.omnesis.android.transport.dto.DocumentDetail
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.document.DocumentDetailContent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext

/** The canonical document body, read through the inspector's captured owner, without write or external-link actions. */
@Composable
internal fun FilterUncheckedDocumentSheet(session: FilterEditorSession, sourceId: String, id: String, onClose: () -> Unit) {
    val current by session.currentPairing.collectAsState(initial = session.isCurrent())
    var state by remember(session, sourceId, id) { mutableStateOf<Loadable<DocumentDetail>>(Loadable.Loading) }
    var retry by remember(session, sourceId, id) { mutableIntStateOf(0) }
    LaunchedEffect(session, sourceId, id, retry, current) {
        state = Loadable.Loading
        if (!current) return@LaunchedEffect
        state = try {
            val document = session.document(id)
            coroutineContext.ensureActive()
            check(session.isCurrent() && document.sourceId == sourceId) { "Gateway pairing or source changed. Reopen this filter." }
            Loadable.Content(document)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { coroutineContext.ensureActive(); Loadable.Error(error) }
    }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = AccessUi.colors.background) {
            if (current) DocumentDetailContent(state, onBack = onClose, onRetry = { retry++ }, readOnly = true)
            else AccessTaskScaffold(
                title = stringResource(R.string.access_filter_unchecked_title), question = stringResource(R.string.access_filter_pairing_changed),
                primary = stringResource(R.string.access_action_close), enabled = true, onPrimary = onClose,
                leading = stringResource(R.string.access_action_back), onLeading = onClose,
            ) { }
        }
    }
}
