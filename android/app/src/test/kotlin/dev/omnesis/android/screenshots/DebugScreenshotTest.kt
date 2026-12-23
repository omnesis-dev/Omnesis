// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.sources.SourceCatalog
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.transport.dto.DeviceDoctorEntry
import dev.omnesis.android.transport.dto.DoctorReport
import dev.omnesis.android.transport.dto.debug.BackgroundJob
import dev.omnesis.android.transport.dto.debug.BackgroundJobs
import dev.omnesis.android.transport.dto.debug.BootstrapBacklog
import dev.omnesis.android.transport.dto.debug.BootstrapStatus
import dev.omnesis.android.transport.dto.debug.BootstrapTimeline
import dev.omnesis.android.transport.dto.debug.BrainBudget
import dev.omnesis.android.transport.dto.debug.BrainInterest
import dev.omnesis.android.transport.dto.debug.BrainNotes
import dev.omnesis.android.transport.dto.debug.BrainObservation
import dev.omnesis.android.transport.dto.debug.BrainPulse
import dev.omnesis.android.transport.dto.debug.BrainRun
import dev.omnesis.android.transport.dto.debug.BrainRunDetail
import dev.omnesis.android.transport.dto.debug.BrainTaskDetail
import dev.omnesis.android.transport.dto.debug.BrainTranscript
import dev.omnesis.android.transport.dto.debug.CalendarEntry
import dev.omnesis.android.transport.dto.debug.CalibrationReport
import dev.omnesis.android.transport.dto.debug.CatalogTable
import dev.omnesis.android.transport.dto.debug.CatalogTableDetail
import dev.omnesis.android.transport.dto.debug.DebugJson
import dev.omnesis.android.transport.dto.debug.DebugStore
import dev.omnesis.android.transport.dto.debug.DebugWatchDefinition
import dev.omnesis.android.transport.dto.debug.DebugWatches
import dev.omnesis.android.transport.dto.debug.DocumentGraph
import dev.omnesis.android.transport.dto.debug.GatewayMetrics
import dev.omnesis.android.transport.dto.debug.JudgeExchange
import dev.omnesis.android.transport.dto.debug.KnowledgeBatch
import dev.omnesis.android.transport.dto.debug.KnowledgeConnection
import dev.omnesis.android.transport.dto.debug.KnowledgeItem
import dev.omnesis.android.transport.dto.debug.KnowledgeNode
import dev.omnesis.android.transport.dto.debug.KnowledgeRevision
import dev.omnesis.android.transport.dto.debug.KnowledgeStatus
import dev.omnesis.android.transport.dto.debug.MorningBrief
import dev.omnesis.android.transport.dto.debug.PendingWork
import dev.omnesis.android.transport.dto.debug.ProcessVitals
import dev.omnesis.android.transport.dto.debug.SchedulerMetrics
import dev.omnesis.android.transport.dto.debug.SpendRow
import dev.omnesis.android.transport.dto.debug.SqlResult
import dev.omnesis.android.transport.dto.debug.TableActivity
import dev.omnesis.android.transport.dto.debug.TaskLedgerEntry
import dev.omnesis.android.transport.dto.debug.WatchPath
import dev.omnesis.android.transport.dto.debug.WatchReport
import dev.omnesis.android.transport.dto.debug.WatchState
import dev.omnesis.android.transport.dto.debug.WouldPush
import dev.omnesis.android.ui.debug.ActivityTab
import dev.omnesis.android.ui.debug.BatchFilter
import dev.omnesis.android.ui.debug.BrainCalibrationContent
import dev.omnesis.android.ui.debug.BrainDecisionsContent
import dev.omnesis.android.ui.debug.BrainHistoryContent
import dev.omnesis.android.ui.debug.BrainInterestContent
import dev.omnesis.android.ui.debug.BrainKnowledgeContent
import dev.omnesis.android.ui.debug.BrainKnowledgeNodeContent
import dev.omnesis.android.ui.debug.BrainMaintenanceContent
import dev.omnesis.android.ui.debug.BrainMorningBriefContent
import dev.omnesis.android.ui.debug.BrainNotesContent
import dev.omnesis.android.ui.debug.BrainObservationContent
import dev.omnesis.android.ui.debug.BrainObservationsContent
import dev.omnesis.android.ui.debug.BrainOverviewContent
import dev.omnesis.android.ui.debug.BrainRunContent
import dev.omnesis.android.ui.debug.BrainRunsContent
import dev.omnesis.android.ui.debug.BrainSpendContent
import dev.omnesis.android.ui.debug.BrainTaskContent
import dev.omnesis.android.ui.debug.BrainTranscriptContent
import dev.omnesis.android.ui.debug.BrainWouldPushContent
import dev.omnesis.android.ui.debug.CalendarActions
import dev.omnesis.android.ui.debug.CalendarWindow
import dev.omnesis.android.ui.debug.CalendarZoom
import dev.omnesis.android.ui.debug.DebugAction
import dev.omnesis.android.ui.debug.DebugActivityContent
import dev.omnesis.android.ui.debug.DebugCalendarContent
import dev.omnesis.android.ui.debug.DebugCalendarState
import dev.omnesis.android.ui.debug.DebugDataContent
import dev.omnesis.android.ui.debug.DebugGraphContent
import dev.omnesis.android.ui.debug.DebugHealthContent
import dev.omnesis.android.ui.debug.DebugHubContent
import dev.omnesis.android.ui.debug.DebugList
import dev.omnesis.android.ui.debug.DebugLoad
import dev.omnesis.android.ui.debug.DebugNav
import dev.omnesis.android.ui.debug.DebugSection
import dev.omnesis.android.ui.debug.DebugSqlContent
import dev.omnesis.android.ui.debug.DebugSqlState
import dev.omnesis.android.ui.debug.DebugTableContent
import dev.omnesis.android.ui.debug.DebugWatchContent
import dev.omnesis.android.ui.debug.DebugWatchesContent
import dev.omnesis.android.ui.debug.GraphActions
import dev.omnesis.android.ui.debug.GraphPosition
import dev.omnesis.android.ui.debug.GraphStart
import dev.omnesis.android.ui.debug.LocalDebugZone
import dev.omnesis.android.ui.debug.PendingWorkContent
import dev.omnesis.android.ui.debug.PerformanceReading
import dev.omnesis.android.ui.debug.RetiredTaskContent
import dev.omnesis.android.ui.debug.SpendReading
import dev.omnesis.android.ui.debug.SqlActions
import dev.omnesis.android.ui.debug.TaskListActions
import dev.omnesis.android.ui.debug.TaskLists
import dev.omnesis.android.ui.debug.sortedForAttention
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The Debug screens, over the invented answers in `debug-samples.json`. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h1400dp-xxhdpi")
class DebugScreenshotTest {
    private val samples = DebugJson.parseToJsonElement(
        requireNotNull(javaClass.classLoader!!.getResource("debug-samples.json")).readText(),
    ).jsonObject
    private val nav = DebugNav()
    private val catalog = SourceCatalog()

    private inline fun <reified T> sample(name: String): T = DebugJson.decodeFromJsonElement(samples.getValue(name))
    private inline fun <reified T> loaded(name: String): DebugLoad<T> = DebugLoad(sample<T>(name))
    private fun <T> listed(items: List<T>, more: Boolean = false) = DebugList(items, DebugLoad(Unit), "next".takeIf { more })

    /** Renders one screen in both themes. */
    private fun both(name: String, screen: @Composable () -> Unit) = listOf("light" to false, "dark" to true).forEach { (theme, dark) ->
        captureRoboImage(filePath = "src/test/roborazzi/debug-$name-$theme.png") {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalDebugZone provides ZoneOffset.UTC) {
                OmnesisTheme(darkTheme = dark) { screen() }
            }
        }
    }

    @Test fun hub() = both("hub") { DebugHubContent(DebugSection.entries, nav) }

    @Test fun health() = both("health") {
        DebugHealthContent(loaded<DoctorReport>("doctor"), loaded<List<DeviceDoctorEntry>>("fleet"), true, false, nav, {}, {})
    }

    @Test fun calendarWeek() = both("calendar-week") { Calendar(CalendarZoom.Week) }

    @Test fun calendarMonth() = both("calendar-month") { Calendar(CalendarZoom.Month) }

    @Composable
    private fun Calendar(zoom: CalendarZoom) = DebugCalendarContent(
        DebugCalendarState(LocalDate.of(2027, 1, 13), zoom, load = DebugLoad(CalendarWindow(sample<List<CalendarEntry>>("calendar"), mentionsHidden = true))),
        catalog,
        nav,
        CalendarActions(),
    )

    @Test fun sql() = both("sql") {
        DebugSqlContent(
            DebugSqlState(DebugStore.Sqlite, "SELECT title, author, created_at FROM documents LIMIT 3", result = sample<SqlResult>("sql"), tables = sample<List<CatalogTable>>("tables")),
            nav,
            SqlActions(),
        )
    }

    @Test fun sqlBusy() = both("sql-busy") {
        DebugSqlContent(DebugSqlState(error = GatewayException.ServerError(503, "The queue is full", code = "QUEUE_FULL")), nav, SqlActions())
    }

    @Test fun data() = both("data") { DebugDataContent(DebugStore.Sqlite, loaded<List<CatalogTable>>("tables"), catalog, nav, {}, {}) }

    @Test fun table() = both("table") {
        DebugTableContent(DebugStore.Sqlite, "documents", loaded<CatalogTableDetail>("table"), loaded<TableActivity>("tableActivity"), catalog, nav, {})
    }

    @Test fun jobs() = both("jobs") {
        Activity(ActivityTab.Jobs, DebugLoad(sample<BackgroundJobs>("jobs").jobs.sortedForAttention(), error = IOException("offline")))
    }

    @Test fun performance() = both("performance") {
        Activity(
            ActivityTab.Performance,
            performance = DebugLoad(PerformanceReading(sample<GatewayMetrics>("metrics"), sample<SchedulerMetrics>("scheduler"), sample<ProcessVitals>("vitals"))),
        )
    }

    @Composable
    private fun Activity(
        tab: ActivityTab,
        jobs: DebugLoad<List<BackgroundJob>> = DebugLoad(),
        performance: DebugLoad<PerformanceReading> = DebugLoad(),
    ) = DebugActivityContent(tab, 300, jobs, performance, nav, {}, {}, {})

    @Test fun brain() = both("brain") { BrainOverviewContent(loaded<BrainPulse>("pulse"), sample("runKinds"), nav, {}) }

    @Test fun brainUnsupported() = both("brain-unsupported") {
        BrainOverviewContent(DebugLoad(error = GatewayException.NotFound()), emptyList(), nav, {})
    }

    @Test fun brainRuns() = both("brain-runs") {
        BrainRunsContent(listed(sample<BrainPulse>("pulse").recentSettledRuns, more = true), sample("runKinds"), null, null, nav, {}, {}, {}, {})
    }

    @Test fun brainRun() = both("brain-run") { BrainRunContent(loaded<BrainRunDetail>("run"), sample("runKinds"), nav, {}) }

    @Test fun brainTranscript() = both("brain-transcript") { BrainTranscriptContent(loaded<BrainTranscript>("transcript"), nav, {}) }

    @Test fun brainKnowledge() = both("brain-knowledge") {
        BrainKnowledgeContent(listed(sample<List<KnowledgeItem>>("knowledge")), null, null, nav, {}, {}, {}, {})
    }

    @Test fun brainTasks() = both("brain-tasks") {
        BrainKnowledgeContent(listed(sample<List<KnowledgeItem>>("taskPages")), "loop", null, nav, {}, {}, {}, {})
    }

    @Test fun brainTask() = both("brain-task") {
        BrainTaskContent(
            loaded<BrainTaskDetail>("brainTask"),
            true,
            TaskLists(
                listed(sample<List<BrainObservation>>("observations").take(1)),
                listed(sample<List<BrainRun>>("taskScheduled")),
                listed(sample<List<TaskLedgerEntry>>("taskLedger"), more = true),
            ),
            nav,
            {},
            TaskListActions(),
        )
    }

    @Test fun brainRetiredTask() = both("brain-retired-task") { RetiredTaskContent(loaded<KnowledgeItem>("retired"), nav, {}) }

    @Test fun brainPendingWork() = both("brain-pending-work") {
        PendingWorkContent(sample<KnowledgeStatus>("knowledgeStatus").work.first(), listed(sample<List<PendingWork>>("pendingWork")), nav, {}, {})
    }

    @Test fun brainPage() = both("brain-page") {
        BrainKnowledgeNodeContent(
            loaded<KnowledgeNode>("page"),
            listed(sample<List<KnowledgeConnection>>("connections")),
            loaded<List<KnowledgeRevision>>("revisions"),
            nav,
            {},
            {},
        )
    }

    @Test fun brainObservations() = both("brain-observations") {
        BrainObservationsContent(listed(sample<List<BrainObservation>>("observations")), "open", nav, {}, {}, {})
    }

    @Test fun brainObservation() = both("brain-observation") { BrainObservationContent(loaded("observation"), nav, {}) }

    @Test fun brainMaintenance() = both("brain-maintenance") {
        BrainMaintenanceContent(loaded<KnowledgeStatus>("knowledgeStatus"), listed(sample<List<KnowledgeBatch>>("batches")), BatchFilter(), nav, {}, {}, {})
    }

    @Test fun brainDecisions() = both("brain-decisions") {
        BrainDecisionsContent(listed(sample<BrainRunDetail>("run").knowledgeDecisions), nav, {}, {})
    }

    @Test fun brainHistory() = both("brain-history") {
        BrainHistoryContent(loaded<BootstrapStatus>("bootstrap"), loaded<BootstrapTimeline>("timeline"), DebugLoad(), DebugAction(), true, nav, {}, {}, {}, {}, {})
    }

    @Test fun brainBacklog() = both("brain-backlog") {
        BrainHistoryContent(
            loaded<BootstrapStatus>("countingBootstrap"), loaded<BootstrapTimeline>("timeline"), loaded<BootstrapBacklog>("backlog"),
            DebugAction(), true, nav, {}, {}, {}, {}, {},
        )
    }

    @Test fun brainSpend() = both("brain-spend") {
        BrainSpendContent(DebugLoad(SpendReading(14, sample<List<SpendRow>>("spend"), sample<BrainBudget>("budget"))), nav, {})
    }

    @Test fun brainInterest() = both("brain-interest") {
        BrainInterestContent(loaded<BrainInterest>("interest"), loaded("lookup"), DebugAction(), true, nav, {}, {}, {})
    }

    @Test fun brainMorningBrief() = both("brain-morning-brief") {
        BrainMorningBriefContent(loaded<MorningBrief>("morningBrief"), null, nav, {}, {}, {})
    }

    @Test fun brainWouldPush() = both("brain-would-push") { BrainWouldPushContent(loaded<List<WouldPush>>("wouldPush"), nav, {}) }

    @Test fun brainNotes() = both("brain-notes") { BrainNotesContent(loaded<BrainNotes>("notes"), nav, {}) }

    @Test fun brainCalibration() = both("brain-calibration") { BrainCalibrationContent(loaded<CalibrationReport>("calibration"), nav, {}) }

    @Test fun watches() = both("watches") { DebugWatchesContent(loaded<WatchReport>("watchReport"), loaded<DebugWatches>("watches"), nav, {}) }

    @Test fun watch() = both("watch") {
        DebugWatchContent(
            loaded<DebugWatchDefinition>("watch"),
            loaded<WatchState>("watchState"),
            loaded<List<WatchPath>>("watchHistory"),
            loaded<List<JudgeExchange>>("judge"),
            nav,
            {},
        )
    }

    @Test fun graphStart() = both("graph-start") {
        DebugGraphContent(
            GraphPosition(),
            DebugLoad(listOf(GraphStart.Person("p1", "Maya Reeves"), GraphStart.Document("d1", "Boat hire for the regatta", "notes:local"))),
            DebugLoad(),
            catalog,
            nav,
            GraphActions(),
        )
    }

    @Test fun graph() = both("graph") {
        DebugGraphContent(GraphPosition(GraphStart.Document("d1")), DebugLoad(), loaded<DocumentGraph>("graph"), catalog, nav, GraphActions())
    }
}
