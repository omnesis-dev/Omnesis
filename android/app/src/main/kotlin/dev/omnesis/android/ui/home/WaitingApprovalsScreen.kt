// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.home

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.access.AccessNotice
import dev.omnesis.android.ui.common.GroupedPage
import dev.omnesis.android.ui.common.PageHeader
import dev.omnesis.android.ui.common.PullToRefresh
import dev.omnesis.android.ui.common.RowGroup
import java.text.NumberFormat
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Approvals waiting: one row per kind of decision that waits for the owner, with how many wait.
 * Each opens the place that decides it.
 */
@Composable
fun WaitingApprovalsScreen(
    waiting: WaitingApprovals,
    onOpenMenu: () -> Unit,
    onOpen: (WaitingApprovalKind) -> Unit,
    onRefresh: suspend () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val refresh by rememberUpdatedState(onRefresh)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(Unit) { refresh() }
    // Requests that could not be read are read again while the page is open.
    LaunchedEffect(waiting.failed, lifecycle) {
        if (!waiting.failed) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(RETRY_MILLIS)
                refresh()
            }
        }
    }
    WaitingApprovalsContent(
        waiting = waiting,
        onOpenMenu = onOpenMenu,
        onOpen = onOpen,
        refreshing = refreshing,
        onRefresh = {
            scope.launch {
                refreshing = true
                try {
                    refresh()
                } finally {
                    refreshing = false
                }
            }
        },
    )
}

private const val RETRY_MILLIS = 20_000L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WaitingApprovalsContent(
    waiting: WaitingApprovals,
    onOpenMenu: () -> Unit = {},
    onOpen: (WaitingApprovalKind) -> Unit = {},
    refreshing: Boolean = false,
    onRefresh: () -> Unit = {},
) {
    val c = OmTheme.colors
    Scaffold(
        containerColor = c.bgPrimary,
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(stringResource(R.string.approvals_waiting)) },
                navigationIcon = {
                    IconButton(onClick = onOpenMenu) {
                        Icon(Icons.Outlined.Menu, contentDescription = stringResource(R.string.notes_open_menu), tint = c.accent)
                    }
                },
                colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                    containerColor = c.bgPrimary,
                    scrolledContainerColor = c.bgPrimary,
                ),
            )
        },
    ) { padding ->
        PullToRefresh(refreshing = refreshing, onRefresh = onRefresh, modifier = Modifier.padding(padding)) {
            GroupedPage {
                val entries = waiting.entries
                if (waiting.failed) {
                    Box(Modifier.testTag("approvals.unread")) { AccessNotice(stringResource(R.string.approvals_unread), error = true) }
                } else if (entries.isEmpty()) {
                    PageHeader(stringResource(R.string.approvals_empty_title), detail = stringResource(R.string.approvals_empty_body))
                }
                RowGroup {
                    entries.forEach { (kind, count) ->
                        link(
                            text(kind.title),
                            value = NumberFormat.getIntegerInstance().format(count),
                            modifier = Modifier.testTag("approvals.${kind.name.lowercase()}"),
                        ) { onOpen(kind) }
                    }
                }
            }
        }
    }
}
