// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.components.NoticeAnswer
import dev.omnesis.android.designsystem.components.NoticeGroup
import dev.omnesis.android.designsystem.components.NoticeSeverity
import dev.omnesis.android.designsystem.components.NoticeSheetBody
import dev.omnesis.android.designsystem.components.NoticeUi
import dev.omnesis.android.designsystem.components.SourceIconModel
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.transport.ResyncOffer
import dev.omnesis.android.transport.client.HistoryImportEvent
import dev.omnesis.android.transport.dto.DeviceCurrency
import dev.omnesis.android.transport.dto.DeviceRecord
import dev.omnesis.android.transport.dto.HistoryImportSpec
import dev.omnesis.android.transport.dto.OmnesisJson
import dev.omnesis.android.transport.dto.ResyncMode
import dev.omnesis.android.transport.dto.SourceActionAnswer
import dev.omnesis.android.transport.dto.SourceCurrency
import dev.omnesis.android.transport.dto.SourceSyncMember
import dev.omnesis.android.transport.dto.SourceSyncOutcome
import dev.omnesis.android.transport.dto.SourceWatermark
import dev.omnesis.android.transport.dto.WebCapturePause
import dev.omnesis.android.transport.dto.WebCapturePolicy
import dev.omnesis.android.transport.dto.WebCaptureScreenshots
import dev.omnesis.android.ui.common.Loadable
import dev.omnesis.android.ui.sources.DeviceChoice
import dev.omnesis.android.ui.sources.HistoryImportPhase
import dev.omnesis.android.ui.sources.HistoryImportSheetBody
import dev.omnesis.android.ui.sources.HostChange
import dev.omnesis.android.ui.sources.HostChangeSheetBody
import dev.omnesis.android.ui.sources.MemberState
import dev.omnesis.android.ui.sources.ResyncMembers
import dev.omnesis.android.ui.sources.ResyncSheetBody
import dev.omnesis.android.ui.sources.SourceAboutContent
import dev.omnesis.android.ui.sources.SourceActionNote
import dev.omnesis.android.ui.sources.SourceActionResult
import dev.omnesis.android.ui.sources.SourceAdminUi
import dev.omnesis.android.ui.sources.SourceDetailAction
import dev.omnesis.android.ui.sources.SourceDetailContent
import dev.omnesis.android.ui.sources.SourceDetailUi
import dev.omnesis.android.ui.sources.SourceHostDeviceUi
import dev.omnesis.android.ui.sources.WaitingAnswers
import dev.omnesis.android.ui.sources.WebCaptureContent
import dev.omnesis.android.ui.sources.WebCaptureNote
import dev.omnesis.android.ui.sources.WebCaptureUi
import dev.omnesis.android.ui.sources.add.NextSetup
import dev.omnesis.android.ui.sources.add.SourcePageSetup
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Managing a source that already exists: its devices, one device's resync, its history import, and page capture. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class SourceAdminScreenshotTest {
    private fun both(name: String, content: @Composable () -> Unit) = listOf(false to "light", true to "dark").forEach { (dark, suffix) ->
        captureRoboImage(filePath = "src/test/roborazzi/${name}_$suffix.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) { content() }
            }
        }
    }

    private fun sheet(name: String, content: @Composable () -> Unit) = both(name) {
        Surface(color = OmTheme.colors.bgPrimary) { Box(Modifier.fillMaxWidth().padding(top = 24.dp)) { content() } }
    }

    private val studio = DeviceChoice("dev_studio", "studio-mac")
    private val travel = DeviceChoice("dev_travel", "travel-laptop")
    private val home = DeviceChoice("dev_home", "home-server")
    private val spec = OmnesisJson.decodeFromString<HistoryImportSpec>(
        """{"label":"Import message history","description":"Reads a phone backup once and merges its older messages.","fields":[
        {"key":"kind","label":"Backup type","type":"select","required":true,"options":[{"value":"folder","label":"Backup folder"}]},
        {"key":"path","label":"Backup folder","type":"directory","required":true,"help":"The folder that holds the backup."}]}""",
    )
    private val shared = SourceAdminUi(
        sharesHosts = true, members = listOf(studio, travel), join = listOf(home), detachDeletes = true,
        memberModes = ResyncMode.entries, historyImport = spec,
    )

    private fun detail(admin: SourceAdminUi, hosts: List<SourceHostDeviceUi>, result: SourceActionResult? = null) = SourceDetailUi(
        sourceId = "notes:local", label = "Notes", accountId = "local", icon = SourceIconModel(fallbackInitial = "N"), type = "notes",
        hostDevices = hosts, syncState = "synced", lastSyncAt = "2026-01-06T08:55:00Z", percentIndexed = 100.0,
        progressPercent = null, progressMessage = null, admin = admin, result = result,
    )

    @Test fun a_source_two_devices_share() = both("source_admin_shared") {
        val note = SourceActionNote(
            SourceActionNote.Kind.Answered(
                SourceActionAnswer.Sync(SourceSyncOutcome(results = listOf(SourceSyncMember(studio.id, ok = true, triggered = 1)))),
            ),
            mapOf(studio.id to studio.name),
        )
        val hosts = listOf(
            SourceHostDeviceUi(studio.id, studio.name, state = MemberState.Synced, lastSyncAt = "2026-01-06T08:55:00Z"),
            SourceHostDeviceUi(travel.id, travel.name, state = MemberState.Offline),
        )
        SourceDetailContent(Loadable.Content(detail(shared, hosts, SourceActionResult(SourceDetailAction.Sync, note))), onBack = {}, onRetry = {}, onOpenRecent = {})
    }

    /** A failure, a sign-in to renew, long names and every row a source can have, on a page tall enough for all of it. */
    private val busy = detail(
        shared.copy(capturesPages = true),
        listOf(
            SourceHostDeviceUi(
                studio.id, "Maya's studio workstation upstairs", state = MemberState.NeedsSignIn,
                notices = listOf(NoticeUi(NoticeSeverity.ERROR, "Sign-in needed", detail = "Example Mail stopped accepting this sign-in on Monday.")),
            ),
            SourceHostDeviceUi(travel.id, travel.name, state = MemberState.Synced, lastSyncAt = "2026-01-06T08:55:00Z"),
        ),
        SourceActionResult(SourceDetailAction.Pause, error = "Couldn't reach Omnesis. Check the connection and try again."),
    ).copy(
        label = "Example Mail and Calendar Archive", accountId = "maya.reeves.archive@example.com", syncState = "needs-auth",
        percentIndexed = 64.0, settingsAvailable = true, setup = SourcePageSetup(NextSetup.Account),
    )

    @Composable
    private fun BusyDetail() =
        SourceDetailContent(Loadable.Content(busy), onBack = {}, onRetry = {}, onOpenRecent = {}, importRunning = true, onSignInAgain = {})

    @Config(qualifiers = "w411dp-h1500dp-xxhdpi")
    @Test fun a_busy_source() = both("source_detail_busy") { BusyDetail() }

    @Config(qualifiers = "w411dp-h2400dp-xxhdpi")
    @Test fun a_busy_source_in_large_text() = both("source_detail_busy_large_text") {
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 2f)) { BusyDetail() }
    }

    @Test fun about_a_source() = both("source_about") {
        val coverage = OmnesisJson.decodeFromString<SourceWatermark>(
            """{"sourceId":"notes:local","guarantee":"snapshot","semanticTimeThrough":"2026-01-06T08:00:00Z",
            "observedAt":"2026-01-06T08:55:00Z","committedAt":"2026-01-06T08:55:00Z"}""",
        )
        SourceAboutContent(Loadable.Content(busy.copy(coverage = Loadable.Content(coverage))), onBack = {})
    }

    private val stopped = detail(
        SourceAdminUi(members = listOf(studio)),
        listOf(
            SourceHostDeviceUi(
                studio.id, studio.name,
                notices = listOf(
                    NoticeUi(
                        NoticeSeverity.WARNING, "Holding up 1 watch", since = "2026-01-05T18:00:00Z",
                        detail = "“Reply from Maya” has passed a deadline and waits to hear from this source before deciding.",
                    ),
                    NoticeUi(
                        NoticeSeverity.WARNING, "It has stopped reporting", since = "2026-01-02T09:00:00Z",
                        detail = "Nothing has been read from it for much longer than is usual, so newer data may be missing.",
                    ),
                ),
            ),
        ),
    )

    private val quietNotice = NoticeUi(
        NoticeSeverity.WARNING, "Is this device still in use?", since = "2026-01-05T09:00:00Z",
        detail = "It has sent nothing for two weeks. Omnesis still waits for it, so nothing that depends on this source can be sure " +
            "that everything has arrived.",
        steps = listOf("Open Omnesis on the device to let it catch up.", "Or choose in Sources to stop waiting for it."),
        answers = listOf(NoticeAnswer.KEEP_WAITING, NoticeAnswer.STOP_WAITING),
    )

    private val quiet = detail(
        shared,
        listOf(
            SourceHostDeviceUi(studio.id, studio.name, state = MemberState.Synced, lastSyncAt = "2026-01-20T09:00:00Z"),
            SourceHostDeviceUi(travel.id, travel.name, state = MemberState.Offline, notices = listOf(quietNotice)),
        ),
    ).copy(
        currency = listOf(
            DeviceCurrency(studio.id, SourceCurrency("vouched", "2026-01-20T09:00:00Z", "2026-01-20T08:00:00Z")),
            DeviceCurrency(travel.id, SourceCurrency("read", "2026-01-05T09:00:00Z")),
        ),
    )

    @Test fun a_stopped_source_with_a_held_watch() = both("source_stopped") {
        SourceDetailContent(Loadable.Content(stopped), onBack = {}, onRetry = {}, onOpenRecent = {})
    }

    @Test fun a_device_to_pair_again() = both("source_reconnect") {
        val lost = DeviceRecord(travel.id, travel.name, "collector", revokedAt = 1, needsPairing = true)
        val hosts = listOf(
            SourceHostDeviceUi(studio.id, studio.name, state = MemberState.Synced, lastSyncAt = "2026-01-20T09:00:00Z"),
            SourceHostDeviceUi(
                travel.id, travel.name, state = MemberState.NeedsReconnecting,
                notices = listOf(NoticeUi(NoticeSeverity.ERROR, "This device needs to be paired again")),
            ),
        )
        SourceDetailContent(Loadable.Content(detail(shared, hosts).copy(reconnects = listOf(lost))), onBack = {}, onRetry = {}, onOpenRecent = {})
    }

    @Test fun a_device_that_went_quiet() = both("source_quiet_device") {
        SourceDetailContent(Loadable.Content(quiet), onBack = {}, onRetry = {}, onOpenRecent = {})
    }

    /** The device's own notices: the question with its answers, then the one left once Omnesis stopped waiting. */
    @Test fun answering_in_the_notice_sheet() = sheet("source_quiet_device_sheet") {
        val setAside = NoticeUi(
            NoticeSeverity.INFO, "Not waiting for this device", since = "2026-01-05T09:00:00Z",
            detail = "It counts again as soon as it reports.", answers = listOf(NoticeAnswer.WAIT_AGAIN),
        )
        val groups = listOf(
            NoticeGroup(travel.name, listOf(quietNotice), deviceId = travel.id),
            NoticeGroup(home.name, listOf(setAside), deviceId = home.id),
        )
        NoticeSheetBody("Notes", groups, deviceHeadings = true) { _, notice ->
            WaitingAnswers(notice.answers, enabled = true, running = false, failure = null, onAnswer = {})
        }
    }

    @Test fun about_a_source_that_says_how_current_it_is() = both("source_about_current") {
        SourceAboutContent(Loadable.Content(quiet), onBack = {})
    }

    @Test fun a_source_one_device_hosts() = both("source_admin_one_device") {
        val admin = SourceAdminUi(canSync = false, members = listOf(studio), move = listOf(home), capturesPages = true)
        SourceDetailContent(
            Loadable.Content(detail(admin, listOf(SourceHostDeviceUi(studio.id, studio.name))).copy(setup = SourcePageSetup(NextSetup.Device))),
            onBack = {}, onRetry = {}, onOpenRecent = {},
        )
    }

    @Test fun adding_a_device() = sheet("source_host_join") {
        HostChangeSheetBody(HostChange.Join, "Notes", shared.copy(join = listOf(home, DeviceChoice("d", "attic-pi"))), {}, {})
    }

    @Test fun removing_a_device_that_takes_its_data() = sheet("source_host_detach") {
        HostChangeSheetBody(HostChange.Detach, "Notes", shared, {}, {}, initial = travel.id)
    }

    @Test fun moving_to_another_device() = sheet("source_host_move") {
        val admin = SourceAdminUi(members = listOf(studio), move = listOf(home))
        HostChangeSheetBody(HostChange.Move, "Notes", admin, {}, {}, initial = home.id)
    }

    @Test fun resyncing_one_device() = sheet("source_resync_one_device") {
        ResyncSheetBody(
            "Notes", ResyncOffer.Choice(ResyncMode.entries), brainNote = false, onConfirm = {}, onCancel = {},
            initialMode = ResyncMode.FROM_SCRATCH, members = ResyncMembers(shared.members, shared.memberModes), initialDeviceId = travel.id,
        )
    }

    private fun import(name: String, phase: HistoryImportPhase, values: Map<String, String> = emptyMap()) = sheet("source_import_$name") {
        HistoryImportSheetBody(spec, "studio-mac", phase, {}, {}, {}, initialValues = values)
    }

    @Test fun importing_history_from_a_folder() = import("form", HistoryImportPhase.Form, mapOf("kind" to "folder", "path" to "/backups/maya"))

    @Test fun importing_history_running() =
        import("running", HistoryImportPhase.Running(HistoryImportEvent.Progress("Reading messages", 1240, 5200)))

    @Test fun importing_history_done() = import("done", HistoryImportPhase.Done(4100, 1080, 20))

    @Test fun importing_history_failed() =
        import("failed", HistoryImportPhase.Failed(HistoryImportPhase.Reason.Said("The folder holds no backup.")))

    @Test fun page_capture() = both("page_capture") {
        val policy = WebCapturePolicy(
            excludedDomains = listOf("bank.example.com", "health.example.org"), screenshots = WebCaptureScreenshots(enabled = true),
        )
        WebCaptureContent(Loadable.Content(WebCaptureUi(policy, note = WebCaptureNote.Excluded("bank.example.com", 12))))
    }

    @Test fun page_capture_paused() = both("page_capture_paused") {
        val policy = WebCapturePolicy(pause = WebCapturePause(), screenshots = WebCaptureScreenshots(available = false))
        WebCaptureContent(
            Loadable.Content(WebCaptureUi(policy, error = "Pair a browser before changing its capture settings")),
            initialInput = "not a domain",
        )
    }
}
