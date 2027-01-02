// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.PrivacySubscriptionFiring
import dev.omnesis.android.transport.dto.PrivacyWatchInstructions
import dev.omnesis.android.transport.dto.PrivacyWatchPrefer
import dev.omnesis.android.transport.dto.SubscriptionFiringDetail
import dev.omnesis.android.transport.dto.WatchApprovalRecord
import dev.omnesis.android.transport.dto.WatchAskConnection
import dev.omnesis.android.transport.dto.WatchCompileEntryDto
import dev.omnesis.android.transport.dto.WatchCompileRecord
import dev.omnesis.android.transport.dto.WatchDeliveryReceipt
import dev.omnesis.android.transport.dto.WatchDisclosureDto
import dev.omnesis.android.transport.dto.WatchDrift
import dev.omnesis.android.transport.dto.WatchDriftEntry
import dev.omnesis.android.transport.dto.WatchFiringDeliveryDto
import dev.omnesis.android.transport.dto.WatchFiringDocumentDto
import dev.omnesis.android.transport.dto.WatchFiringDto
import dev.omnesis.android.transport.dto.WatchFiringEstimate
import dev.omnesis.android.transport.dto.WatchFiringItem
import dev.omnesis.android.transport.dto.WatchHook
import dev.omnesis.android.transport.dto.WatchHookResponse
import dev.omnesis.android.transport.dto.WatchPage
import dev.omnesis.android.transport.dto.WatchPageDelivery
import dev.omnesis.android.transport.dto.WatchRecordDto
import dev.omnesis.android.transport.dto.WatchRestampReport
import dev.omnesis.android.transport.dto.WatchRoute
import dev.omnesis.android.transport.dto.WatchRouteTest
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.watches.WatchAction
import dev.omnesis.android.ui.watches.WatchActionResult
import dev.omnesis.android.ui.watches.WatchCompileRecordContent
import dev.omnesis.android.ui.watches.WatchCompileUi
import dev.omnesis.android.ui.watches.WatchConfirmDialog
import dev.omnesis.android.ui.watches.WatchDeliveryContent
import dev.omnesis.android.ui.watches.WatchDestinationChoice
import dev.omnesis.android.ui.watches.WatchDetailContent
import dev.omnesis.android.ui.watches.WatchDetailUiState
import dev.omnesis.android.ui.watches.WatchFiringContent
import dev.omnesis.android.ui.watches.WatchFiringRow
import dev.omnesis.android.ui.watches.WatchFiringUi
import dev.omnesis.android.ui.watches.WatchHistoryContent
import dev.omnesis.android.ui.watches.WatchHistoryUi
import dev.omnesis.android.ui.watches.WatchHookEditor
import dev.omnesis.android.ui.watches.WatchManageUi
import dev.omnesis.android.ui.watches.WatchesContent
import dev.omnesis.android.ui.watches.WatchesRestampUi
import dev.omnesis.android.ui.watches.WatchesUiState
import java.util.TimeZone
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Managing a watch: its page, where its firings go, its history and one firing. Invented data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class WatchPageScreenshotTest {
    private val zone = TimeZone.getDefault()

    @Before fun pinTimeZone() = TimeZone.setDefault(TimeZone.getTimeZone("UTC"))

    @After fun restoreTimeZone() = TimeZone.setDefault(zone)

    private fun both(name: String, content: @Composable () -> Unit) {
        capture("$name-dark", dark = true, content = content)
        capture("$name-light", dark = false, content = content)
    }

    private fun capture(name: String, dark: Boolean, fontScale: Float = 1f, content: @Composable () -> Unit) =
        captureRoboImage(filePath = "src/test/roborazzi/$name.png") {
            val density = LocalDensity.current
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalDensity provides Density(density.density, fontScale),
            ) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }

    private val start = 1_900_000_000_000

    private val disclosure = WatchDisclosureDto(
        authoredBy = "integration",
        subscriptionId = "sub_studio",
        status = "active",
        integrationName = "Studio assistant",
        instruction = "Read the invoice and draft a reply on its thread.",
        interpretation = "An email or a message carries an invoice that is not paid yet.",
    )

    private val page = WatchPage(
        id = "w_invoice",
        name = "invoice-due",
        status = "active",
        label = "Invoice due",
        request = "Tell me when an invoice I have not paid arrives",
        addedAt = start,
        compileRunId = "run_1",
        disclosure = disclosure,
        approval = WatchApprovalRecord("approved", "owner", start, start + 300_000),
        delivery = WatchPageDelivery(
            route = WatchRoute("webhook", host = "agent.example.com"),
            firingEstimate = WatchFiringEstimate(2.3, "nominations"),
        ),
    )

    private val record = WatchRecordDto(
        id = "w_invoice", name = "invoice-due", status = "active", label = "Invoice due",
        request = page.request, firings = 1, delivery = "agent-wake", disclosure = disclosure,
    )

    private val caught = WatchFiringDto(
        seq = 41,
        firedAt = "2030-03-17T17:46:40.000Z",
        documents = listOf(WatchFiringDocumentDto("d1", "Studio Northstar")),
        items = listOf(
            WatchFiringItem("m1", "d1", at = start, author = "Maya Reeves", excerpt = "Here is the invoice for the March session."),
        ),
    )
    private val sent = PrivacySubscriptionFiring(id = "firing_1", subscriptionId = "sub_studio", createdAt = start, seq = 41)

    private fun detail(page: WatchPage, manage: WatchManageUi) = @Composable {
        WatchDetailContent(
            state = WatchDetailUiState(
                loading = false,
                watch = record.copy(status = page.status, note = page.note),
                page = page,
                disclosure = page.disclosure,
                firings = listOf(caught),
                sentFirings = listOf(sent),
            ),
            onRetry = {},
            manage = manage,
        )
    }

    @Test fun page() {
        both("watch-page-running", detail(page, WatchManageUi(canPause = true)))
        both(
            "watch-page-paused",
            detail(
                page.copy(status = "paused", pausedBy = "agent"),
                WatchManageUi(
                    canPause = true,
                    result = WatchActionResult.Failed(WatchAction.RESUME, GatewayException.NotFound()),
                ),
            ),
        )
        both(
            "watch-page-drifted",
            detail(
                page.copy(
                    status = "paused",
                    stoppedCause = "drifted",
                    drift = WatchDrift(
                        changedEntries = listOf(
                            WatchDriftEntry("", kind = "source", name = "Example Calendar", added = listOf("attachment")),
                            WatchDriftEntry("", kind = "person", name = "Maya Reeves"),
                        ),
                    ),
                ),
                WatchManageUi(canPause = true),
            ),
        )
    }

    @Test fun pageWhoseSourceIsGone() = capture(
        "watch-page-unavailable",
        dark = true,
        content = detail(
            page.copy(
                status = "paused",
                stoppedCause = "drifted",
                drift = WatchDrift(
                    validates = false,
                    diagnostics = listOf("source \"example-invoices\" is not one this install has"),
                ),
            ),
            WatchManageUi(canPause = true),
        ),
    )

    @Test fun pageWithLargeText() = capture("watch-page-large-text", dark = true, fontScale = 1.6f, content = detail(page, WatchManageUi(canPause = true)))

    @Test fun pageWithManyFirings() {
        val titles = listOf(
            "Invoice 204 from Studio Northstar", "Your March statement is ready", "Riverside Estate: final balance",
            "Stellar Sound, two sessions", "Reminder: invoice 198", "Workshop deposit", "Studio Northstar, February",
        )
        capture("watch-page-many-firings", dark = true) {
            WatchDetailContent(
                state = WatchDetailUiState(
                    loading = false,
                    watch = record.copy(firings = titles.size),
                    page = page,
                    disclosure = disclosure,
                    firings = titles.mapIndexed { index, title ->
                        WatchFiringDto(
                            seq = 50 - index,
                            firedAt = "2030-03-${17 - index}T09:1${index}:00.000Z",
                            documents = listOf(WatchFiringDocumentDto("d$index", title)),
                            delivery = WatchFiringDeliveryDto(kind = "agent-wake", delivered = if (index == 2) 0 else 1, attempted = 1),
                        )
                    },
                ),
                onRetry = {},
                manage = WatchManageUi(canPause = true),
            )
        }
    }

    private val signed = WatchHook(
        id = "h1", format = "signed", host = "hooks.example.com", url = "https://hooks.example.com/omnesis",
        lastDeliveryAt = start, previousSecretSigning = true,
    )
    private val connections = listOf(WatchAskConnection("g2", "Workspace assistant"))

    @Test fun delivery() {
        both("watch-delivery-app") {
            WatchDeliveryContent(
                page,
                WatchManageUi(
                    canEditHook = true,
                    hook = WatchHookResponse(),
                    result = WatchActionResult.RouteTested(
                        WatchRouteTest(page.delivery?.route, listOf(WatchRouteTest.Result("agent.example.com", delivered = true))),
                    ),
                ),
            )
        }
        val own = page.copy(delivery = WatchPageDelivery(WatchRoute("watch_hook", host = "hooks.example.com", format = "signed")))
        both("watch-delivery-secret") {
            WatchDeliveryContent(
                own,
                WatchManageUi(canEditHook = true, hook = WatchHookResponse(signed), secret = "whsec_ZXhhbXBsZS1zaWduaW5nLXNlY3JldA"),
            )
        }
        both("watch-delivery-suspended") {
            WatchDeliveryContent(
                own.copy(delivery = WatchPageDelivery(WatchRoute("watch_hook", format = "claude_task", suspended = true))),
                WatchManageUi(
                    canEditHook = true,
                    hook = WatchHookResponse(
                        WatchHook(
                            id = "h2", format = "claude_task", triggerId = "trig_example", askGrantId = "g2",
                            suspended = true, lastError = "HTTP 401",
                        ),
                        connections,
                    ),
                ),
            )
        }
        both("watch-delivery-older-gateway") { WatchDeliveryContent(page, WatchManageUi(hook = WatchHookResponse())) }
    }

    @Test fun hookEditor() {
        listOf(WatchDestinationChoice.CLAUDE_TASK, WatchDestinationChoice.SIGNED).forEach { choice ->
            both("watch-hook-editor-${choice.name.lowercase()}") {
                WatchHookEditor(
                    app = "Studio assistant", hook = null, askConnections = connections, ui = WatchManageUi(canEditHook = true),
                    onSave = {}, onUseApp = {}, initialChoice = choice,
                )
            }
        }
        both("watch-hook-editor-older-gateway") {
            WatchHookEditor(
                app = "Studio assistant", hook = signed, askConnections = connections, ui = WatchManageUi(),
                onSave = {}, onUseApp = {},
            )
        }
    }

    @Test fun removal() = capture("watch-page-remove", dark = false) {
        WatchConfirmDialog(
            title = stringResource(R.string.watch_remove_title),
            message = stringResource(R.string.watch_remove_message),
            confirm = stringResource(R.string.watch_remove),
            onConfirm = {},
            onDismiss = {},
        )
    }

    @Test fun historyAndCompile() {
        both("watch-history") {
            WatchHistoryContent(
                page,
                WatchHistoryUi(
                    PrivacyWatchInstructions("Read the invoice and draft a reply on its thread.", PrivacyWatchPrefer.FRESH_RUN),
                    Loadable.Content(emptyList()),
                ),
            )
        }
        both("watch-compile-record") {
            WatchCompileRecordContent(
                WatchCompileUi(
                    record = Loadable.Content(
                        WatchCompileRecord(
                            request = page.request, status = "completed", model = "example/compiler-large", startedAt = start,
                            attempts = listOf(WatchCompileRecord.Attempt("a1", 1), WatchCompileRecord.Attempt("a2", 2)),
                        ),
                    ),
                    attempt = "a2",
                    entries = Loadable.Content(
                        listOf(
                            WatchCompileEntryDto(seq = 0, kind = "request", text = "Watch for unpaid invoices."),
                            WatchCompileEntryDto(seq = 1, kind = "tool_call", text = "probe documents about invoices"),
                            WatchCompileEntryDto(seq = 2, kind = "reply", text = "Two kinds of message carry an invoice."),
                        ),
                    ),
                ),
            )
        }
    }

    @Test fun firing() {
        both("watch-firing") {
            WatchFiringContent(
                WatchFiringRow(caught, sent),
                page,
                WatchFiringUi(
                    rowId = "seq:41",
                    detail = SubscriptionFiringDetail(
                        id = "firing_1",
                        subscriptionId = "sub_studio",
                        connection = SubscriptionFiringDetail.Connection(
                            WatchDeliveryReceipt("handled", deliveredAt = start + 4_000, handledAt = start + 60_000),
                            route = "webhook",
                        ),
                        answerTasks = listOf(
                            SubscriptionFiringDetail.AnswerTask("t1", "c1", "What does the invoice ask for?", "released", start + 60_000),
                        ),
                    ),
                ),
            )
        }
        both("watch-firing-ledger-only") {
            WatchFiringContent(
                WatchFiringRow(WatchFiringDto(seq = 12, firedAt = "2030-03-17T17:46:40.000Z"), null),
                WatchPage(id = "w_clock", request = "Tell me when nobody confirms the venue by Friday"),
                WatchFiringUi("seq:12"),
            )
        }
    }

    @Test fun listNotices() {
        both("watches-notices") {
            WatchesContent(
                state = WatchesUiState(
                    loading = false,
                    compilerMissing = true,
                    restamp = WatchesRestampUi(report = WatchRestampReport(2, 1, 1)),
                    watches = listOf(
                        record.copy(status = "paused", stoppedCause = "drifted"),
                        record.copy(id = "w_done", label = "Venue confirmed", status = "retired"),
                    ),
                ),
                onOpenWatch = {},
                onRetry = {},
            )
        }
    }
}
