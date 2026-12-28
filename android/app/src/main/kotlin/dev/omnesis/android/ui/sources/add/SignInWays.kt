// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmSpacing
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.transport.sourcesetup.SignInStep
import dev.omnesis.android.transport.sourcesetup.SignInWay
import dev.omnesis.android.ui.access.AccessPrimaryButton
import dev.omnesis.android.ui.common.DisclosureHead
import dev.omnesis.android.ui.common.GroupedContent
import dev.omnesis.android.ui.common.GroupedOutcome
import dev.omnesis.android.ui.common.GroupedRow
import dev.omnesis.android.ui.common.GroupedSecondaryButton
import dev.omnesis.android.ui.common.GroupedSection
import dev.omnesis.android.ui.common.GroupedTextField
import dev.omnesis.android.ui.common.LinkRow
import dev.omnesis.android.ui.common.RowGroup
import kotlinx.coroutines.launch

/**
 * The ways the sign-in on [page] can come back, one row for each, and pasting its last address at the
 * end. Picking another way starts the sign-in over on it. What the picked row asks for stands under the
 * list: the way to the [collector]'s computer where the last page loads only there, or the paste box.
 */
@Composable
internal fun SignInWays(signIn: SourceSignIn, page: SignInStep.Page, collector: String, isPasting: Boolean, onPaste: (Boolean) -> Unit) {
    val c = OmTheme.colors
    val finishesElsewhere = page.finishesOnCollector && !signIn.comesBack
    // With no list of ways, the computer the last page loads on is still one to pick.
    val isUnlisted = page.ways.isEmpty()
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.lg)) {
        Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.sm)) {
            // Where the last page loads elsewhere the list is the step itself, not a way out of one that failed.
            val title = if (finishesElsewhere) R.string.add_source_ways_title_elsewhere else R.string.add_source_ways_title
            Text(stringResource(title), Modifier.semantics { heading() }, style = SetupBody, color = c.textSecondary)
            GroupedSection {
                page.ways.forEach { way ->
                    val name = way.name(collector, isCaught = signIn.catchesLoopback)
                    if (way.isCurrent) {
                        WayInUse(name, way.address, isMarked = !isPasting)
                    } else {
                        LinkRow(
                            name,
                            way.address,
                            value = if (way.isPassedOver) stringResource(R.string.add_source_way_passed_over) else null,
                        ) { signIn.goThrough(way) }
                    }
                }
                if (isUnlisted && finishesElsewhere) WayInUse(collector, isMarked = !isPasting)
                if (isUnlisted && signIn.otherWay != null) {
                    LinkRow(stringResource(R.string.add_source_other_way), onClick = signIn::goAnotherWay)
                }
                if (page.acceptsPaste) {
                    DisclosureHead(
                        stringResource(R.string.add_source_paste_yourself),
                        open = isPasting,
                        caption = stringResource(R.string.add_source_paste_yourself_body),
                    ) { onPaste(!isPasting) }
                }
            }
        }
        if (isPasting) PasteForm(signIn, page.url) else if (finishesElsewhere) CollectorHandover(page.url, collector)
    }
}

/** The way the sign-in is on, which a tap has nothing to do for. */
@Composable
private fun WayInUse(name: String, address: String? = null, isMarked: Boolean) = GroupedRow(
    name,
    address,
    value = if (isMarked) stringResource(R.string.add_source_way_current) else null,
    modifier = Modifier.semantics(mergeDescendants = true) {},
    valueColor = OmTheme.colors.accent,
)

/** What to call a way: a sign-in that ends on `localhost` ends on this phone, or on the [collector]'s computer. */
@Composable
private fun SignInWay.name(collector: String, isCaught: Boolean): String = when (kind) {
    SignInWay.Kind.GATEWAY -> stringResource(R.string.add_source_way_gateway)
    SignInWay.Kind.PAGE -> stringResource(R.string.add_source_way_page)
    SignInWay.Kind.LOOPBACK -> if (isCaught) stringResource(R.string.add_source_way_phone) else collector
}

/** Sends the person to the collector's own computer with the link, and waits. */
@Composable
private fun CollectorHandover(url: String, collector: String) {
    val clipboard = LocalClipboardManager.current
    var isCopied by rememberSaveable { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        SetupLead(stringResource(R.string.add_source_loopback_screen_waits, collector))
        AccessPrimaryButton(stringResource(R.string.add_source_copy_link), enabled = true) {
            clipboard.setText(AnnotatedString(url))
            isCopied = true
        }
        if (isCopied) GroupedOutcome(stringResource(R.string.add_source_link_copied), failed = false)
        SetupWorking(stringResource(R.string.add_source_loopback_waiting, collector))
    }
}

/** Opens the page in the phone's browser, and takes the address of its last page, or the code in it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PasteForm(signIn: SourceSignIn, url: String) {
    val scope = rememberCoroutineScope()
    val browser = LocalUriHandler.current
    // The code is a credential while it lasts, so it is not written to saved state.
    var text by remember { mutableStateOf("") }
    val send = { scope.launch { signIn.submitCode(text) }; Unit }
    // The keyboard leaves room for the field alone, so what sends the address is brought above it.
    val submit = remember { BringIntoViewRequester() }
    val isReady = text.isNotBlank()
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(isReady, keyboard) {
        if (!isReady) return@LaunchedEffect
        withFrameNanos {} // Places the button for the room there is now.
        submit.bringIntoView()
    }
    Column(verticalArrangement = Arrangement.spacedBy(OmSpacing.md)) {
        AccessPrimaryButton(stringResource(R.string.add_source_open_in_browser), enabled = true) { browser.openWebPage(url) }
        RowGroup {
            row {
                GroupedContent {
                    GroupedTextField(
                        label = stringResource(R.string.add_source_paste_label),
                        value = text,
                        onChange = { text = it },
                        placeholder = stringResource(R.string.add_source_paste_placeholder),
                        onSend = send,
                    )
                }
            }
        }
        GroupedSecondaryButton(
            stringResource(if (signIn.isSending) R.string.add_source_submitting else R.string.add_source_continue),
            Modifier.bringIntoViewRequester(submit),
            enabled = !signIn.isSending && isReady,
            onClick = send,
        )
    }
}
