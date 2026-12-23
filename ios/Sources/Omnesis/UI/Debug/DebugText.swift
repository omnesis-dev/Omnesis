// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of the Debug area, each written once. A figure goes in already formatted for the reader.
enum DebugText {
    static let active = String(localized: "Active")
    static let activity = String(localized: "Activity")
    static let activitySub = String(localized: "Background jobs and performance")
    static let actors = String(localized: "Who acts")
    static let all = String(localized: "All")
    static let allKinds = String(localized: "All kinds")
    static let allReasons = String(localized: "All reasons")
    static let allStatuses = String(localized: "Any status")
    static let allTiers = String(localized: "All tiers")
    static let alreadyKnown = String(localized: "Already known")
    static let attempts = String(localized: "Attempts")
    static let available = String(localized: "Available")
    static let avgMs = String(localized: "Avg ms")
    static let awaitingContent = String(localized: "Awaiting content")
    static let awaitingRetry = String(localized: "Awaiting retry")
    static let awaitingUrgency = String(localized: "Awaiting urgency verdict")
    static let backlog = String(localized: "Backlog")
    static let batches = String(localized: "Batches")
    static let behavioralNotes = String(localized: "Behavioral notes")
    static let behavioralNotesEmpty = String(localized: "No behavioral notes yet")
    static let behavioralNotesHint = String(localized: "Working preferences and lessons guide future runs.")
    static let blockedBy = String(localized: "Blocked by")
    static let bootDrained = String(localized: "Everything has been read")
    static let bootOff = String(localized: "Reading is paused")
    static let bootPause = String(localized: "Pause reading")
    static let bootResume = String(localized: "Resume reading")
    static let bootRunning = String(localized: "Reading now")
    static let bootStart = String(localized: "Start reading")
    static let bootStartBody = String(localized: """
    The Brain works through your older documents with the model you assigned. This can use many tokens. \
    A daily limit in the Brain settings still applies.
    """)
    static let bootStartTitle = String(localized: "Start reading your history?")
    static let bootUnstarted = String(localized: "Nothing read yet")
    static let bootWaiting = String(localized: "Waiting to continue")
    static let brain = String(localized: "Brain")
    static let brainSub = String(localized: "Runs, knowledge, decisions and spend")
    static let brainTask = String(localized: "Task")
    static let briefNoItems = String(localized: "No items.")
    static let briefWaiting = String(localized: "The ranked items below are waiting to be sent.")
    static let byWork = String(localized: "By kind of work")
    static let cachedShare = String(localized: "Read from cache")
    static let cadence = String(localized: "Cadence")
    static let cadenceContinuous = String(localized: "continuous")
    static let cadenceOnDemand = String(localized: "on-demand")
    static let cadenceWake = String(localized: "when there is work")
    static let calendar = String(localized: "Calendar")
    static let calendarEmpty = String(localized: "No dates in this period")
    static let calendarSub = String(localized: "Dates found in your data")
    static let calibration = String(localized: "Calibration")
    static let calibrationHint = String(localized: "How often a note was right, against how sure the Brain was.")
    static let cancel = String(localized: "Cancel")
    static let caughtUp = String(localized: "caught up")
    static let checkAll = String(localized: "Check all computers")
    static let claims = String(localized: "Claims")
    static let compiles = String(localized: "Compiles running")
    static let completed = String(localized: "Completed")
    static let confidence = String(localized: "Confidence")
    static let connections = String(localized: "Connections")
    static let consequence = String(localized: "Consequence")
    static let cpu = String(localized: "CPU (of 1 core)")
    static let created = String(localized: "Created")
    static let createdByRun = String(localized: "Created by run")
    static let data = String(localized: "Data")
    static let dataSub = String(localized: "Tables, columns and recent rows")
    static let dateScanned = String(localized: "Date-scanned")
    static let day = String(localized: "Day")
    static let deadlineAny = String(localized: "Any time")
    static let decayChecks = String(localized: "Decay checks")
    static let decisionModel = String(localized: "Decision model")
    static let decisions = String(localized: "Decisions")
    static let delete = String(localized: "Delete")
    static let deliveries = String(localized: "Deliveries today")
    static let depthMean = String(localized: "Mean (window)")
    static let depthNow = String(localized: "Current depth")
    static let depthPeak = String(localized: "Peak (window)")
    static let details = String(localized: "Details")
    static let deviceFailed = String(localized: "The check did not finish")
    static let deviceNotRun = String(localized: "Not checked yet")
    static let devicePending = String(localized: "Waiting for it to connect")
    static let deviceRunning = String(localized: "Running…")
    static let didNothing = String(localized: "Nothing matched yet")
    static let documents = String(localized: "Documents")
    static let due = String(localized: "Due")
    static let earliest = String(localized: "Earliest")
    static let engine = String(localized: "Engine")
    static let engineHealthy = String(localized: "The watch runtime is evaluating normally.")
    static let engineStalled = String(localized: "The engine has stopped reading new events.")
    static let error = String(localized: "Error")
    static let evalP50 = String(localized: "Evaluation p50")
    static let evalP95 = String(localized: "Evaluation p95")
    static let eventLoop = String(localized: "Event loop p99")
    static let expectedError = String(localized: "Expected calibration error")
    static let failed = String(localized: "Failed")
    static let failed24h = String(localized: "Failed in 24 hours")
    static let failure = String(localized: "Failure")
    static let filterTables = String(localized: "Filter tables…")
    static let finalAnswer = String(localized: "Final answer")
    static let findDocument = String(localized: "Find a document or a person")
    static let finished = String(localized: "Finished")
    static let fired = String(localized: "Fired")
    static let firstSweep = String(localized: "first sweep in progress")
    static let gap = String(localized: "Gap")
    static let gated = String(localized: "Skipped by the decision model")
    static let gatedNote = String(localized: "The decision model judged this not worth a run, so no agent ran.")
    static let gatewaySection = String(localized: "This gateway")
    static let gcPauses = String(localized: "GC pauses (window)")
    static let graph = String(localized: "Graph")
    static let graphCollapse = String(localized: "Merge duplicates")
    static let graphDepth = String(localized: "Depth")
    static let graphFanout = String(localized: "Limit per item")
    static let graphHideAttachment = String(localized: "Hide people on attachments")
    static let graphMentions = String(localized: "Show mentions")
    static let graphOptions = String(localized: "Options")
    static let graphStartHint = String(localized: "Search by title or content, or paste a document ID or a web address.")
    static let graphSub = String(localized: "How documents and people connect")
    static let graphTruncated = String(localized: "Some connections are not shown. Lower the depth or raise the limit per item.")
    static let graphUnresolved = String(localized: "No documents matched any of the URLs you provided.")
    static let groupActivity = String(localized: "Activities & visits")
    static let groupAllDay = String(localized: "All day & due")
    static let groupMentions = String(localized: "Date mentions")
    static let groupSpanning = String(localized: "Longer periods")
    static let groupTimed = String(localized: "Timed")
    static let growing = String(localized: "This backlog is still growing.")
    static let health = String(localized: "Health")
    static let healthSub = String(localized: "Checks of the gateway and your other computers")
    static let healthy = String(localized: "Everything looks healthy")
    static let heap = String(localized: "Heap used / total")
    static let history = String(localized: "History")
    static let historyRead = String(localized: "Reading your history")
    static let historySaved = String(localized: "History & saved")
    static let importance = String(localized: "Importance")
    static let inFlight = String(localized: "In-flight")
    static let ingest = String(localized: "Ingest (last 14 days)")
    static let inputUnavailable = String(localized: "The question was not kept.")
    static let inputs = String(localized: "Inputs")
    static let insertHint = String(localized: "Tap a table or a column to add its name to the query.")
    static let interest = String(localized: "What interests you")
    static let interested = String(localized: "Interested")
    static let involved = String(localized: "Involved")
    static let items = String(localized: "Items")
    static let jobs = String(localized: "Jobs")
    static let journalEvents = String(localized: "Events kept")
    static let journalHead = String(localized: "Head sequence")
    static let judge = String(localized: "Judge")
    static let judgeCalls = String(localized: "Judge calls today")
    static let judgeQuestions = String(localized: "What the judge was asked")
    static let judgedInput = String(localized: "What it was asked")
    static let judgedOutput = String(localized: "What it answered")
    static let kind = String(localized: "Kind")
    static let kindAppointment = String(localized: "Appointment")
    static let kindDeadline = String(localized: "Deadline")
    static let kindDocNote = String(localized: "Document notes")
    static let kindEvent = String(localized: "Event")
    static let kindExpiry = String(localized: "Expires")
    static let kindLoop = String(localized: "Tasks")
    static let kindPersonNote = String(localized: "People notes")
    static let kindReminder = String(localized: "Reminder")
    static let kindRoot = String(localized: "Summary")
    static let kindVisit = String(localized: "Visit")
    static let kindWiki = String(localized: "Pages")
    static let knowledge = String(localized: "Knowledge")
    static let lastDecayCheck = String(localized: "Last decay check")
    static let lastEvaluated = String(localized: "Last evaluated")
    static let lastTick = String(localized: "Last tick")
    static let latest = String(localized: "Latest")
    static let liveEmpty = String(localized: "Waiting for matching data. No keys or timers are active.")
    static let liveState = String(localized: "What it holds now")
    static let loadMore = String(localized: "Load more")
    static let lookup = String(localized: "Try a subject")
    static let lookupHint = String(localized: "See what the Brain would compare a suggestion about this with.")
    static let loopLedger = String(localized: "Ledger")
    static let loopScheduled = String(localized: "Scheduled checks")
    static let maintenance = String(localized: "Maintenance")
    static let meanStated = String(localized: "Mean stated")
    static let measure = String(localized: "Count what is left")
    static let mentionsHidden = String(localized: "Dates in mail judged not worth recording are hidden.")
    static let mentionsHint = String(localized: "Dates found in document text; they may not describe an event or an obligation.")
    static let model = String(localized: "Model")
    static let month = String(localized: "Month")
    static let monthsTitle = String(localized: "Your history, month by month")
    static let moreChecks = String(localized: "Additional recorded checks are not shown.")
    static let morningBrief = String(localized: "Morning brief")
    static let na = String(localized: "N/A")
    static let needsReview = String(localized: "Needs review")
    static let next = String(localized: "Next period")
    static let noActivity = String(localized: "No recent row activity.")
    static let noBrief = String(localized: "No morning brief has been sent yet.")
    static let noChecks = String(localized: "No applicable checks")
    static let noComputers = String(localized: "No other computer can run a check.")
    static let noConnections = String(localized: "No connections recorded")
    static let noJobs = String(localized: "No background jobs registered.")
    static let noJudgement =
        String(localized: "No recorded judgement is associated with this work. This does not establish that a gate was bypassed.")
    static let noLedger = String(localized: "No ledger entries.")
    static let noLimit = String(localized: "No daily limit")
    static let noLoopObservations = String(localized: "No observations relate to this task.")
    static let noMatch = String(localized: "Nothing similar is recorded.")
    static let noRecent = String(localized: "Run a query to build history")
    static let noRequests = String(localized: "No requests recorded in this window.")
    static let noRows = String(localized: "The query returned no rows.")
    static let noRowsYet = String(localized: "No rows yet.")
    static let noSaved = String(localized: "No saved queries")
    static let noSupportingDoc = String(localized: "No supporting document is linked to this entry.")
    static let noTables = String(localized: "No tables yet")
    static let noTranscript = String(localized: "No transcript was kept for this run.")
    static let noWatches = String(localized: "No watches yet")
    static let noWouldPush = String(localized: "No observation would have pushed.")
    static let noneQueued = String(localized: "None queued.")
    static let notInterested = String(localized: "Not interested")
    static let notMeasured = String(localized: "Not measured yet.")
    static let notSet = String(localized: "Not set")
    static let nothing = String(localized: "Nothing here yet")
    static let obsDropped = String(localized: "Dropped")
    static let obsHeld = String(localized: "Held")
    static let obsLive = String(localized: "Live")
    static let obsOpen = String(localized: "Open")
    static let obsShipped = String(localized: "Shipped")
    static let observations = String(localized: "Observations")
    static let observed = String(localized: "Observed outcome")
    static let offerAgain = String(localized: "Offer again")
    static let openConversation = String(localized: "Open the conversation")
    static let openDocument = String(localized: "Open document")
    static let openInSql = String(localized: "Open in SQL")
    static let openInTasks = String(localized: "Open in Tasks")
    static let openLoops = String(localized: "Open tasks")
    static let openObservations = String(localized: "Open observations")
    static let openPerson = String(localized: "Open person")
    static let originAgent = String(localized: "Agent")
    static let originAll = String(localized: "All")
    static let originAnnotation = String(localized: "Agent interpretation")
    static let originMention = String(localized: "Date written in a document")
    static let originMentions = String(localized: "Mentions")
    static let originProjection = String(localized: "Source record")
    static let originSource = String(localized: "Source")
    static let otherComputers = String(localized: "Other computers")
    static let owner = String(localized: "Owner")
    static let p99Ms = String(localized: "P99 ms")
    static let partialMetrics = String(localized: "Scheduler snapshot unavailable.")
    static let pass = String(localized: "Pass")
    static let paused = String(localized: "Paused")
    static let pendingEmpty = String(localized: "No inputs remain in this pending group.")
    static let pendingWork = String(localized: "Waiting work")
    static let performance = String(localized: "Performance")
    static let person = String(localized: "Person")
    static let precision = String(localized: "Precision")
    static let precisionDay = String(localized: "Calendar day")
    static let precisionInstant = String(localized: "Exact time")
    static let precisionRange = String(localized: "Date range")
    static let precisionYear = String(localized: "Year")
    static let previous = String(localized: "Previous period")
    static let primaryKey = String(localized: "Primary key")
    static let processHealth = String(localized: "Process health")
    static let processing = String(localized: "Processing document")
    static let progress = String(localized: "Progress")
    static let prompt = String(localized: "Prompt")
    static let query = String(localized: "Query")
    static let queryBusy = String(localized: "The gateway is busy. Try again in a moment.")
    static let queryName = String(localized: "Name")
    static let queryTimeout = String(localized: "The query took too long and was stopped.")
    static let queued = String(localized: "Queued")
    static let raw = String(localized: "Raw JSON")
    static let rawText = String(localized: "Raw text")
    static let readPage = String(localized: "Read synthesis and claim evidence")
    static let readable = String(localized: "Readable")
    static let reason = String(localized: "Reason")
    static let reasonChange = String(localized: "Evidence changed")
    static let reasonDiscovery = String(localized: "New evidence")
    static let reasonReview = String(localized: "Review due")
    static let reasonRoot = String(localized: "Summary update")
    static let reasonUpgrade = String(localized: "Format upgrade")
    static let recent = String(localized: "Recent")
    static let recentRows = String(localized: "Recent rows")
    static let recentRuns = String(localized: "Recent runs")
    static let record = String(localized: "Record")
    static let recurrences = String(localized: "Recurrences")
    static let refsFrom = String(localized: "References from this page")
    static let refsTo = String(localized: "References to this page")
    static let rejected = String(localized: "Not supported")
    static let relatedEntries = String(localized: "Related entries")
    static let relatedLoops = String(localized: "Related tasks")
    static let relativeNote =
        String(localized: "This relative expression was resolved using the document's own date, rather than today's date.")
    static let relevantUntil = String(localized: "Relevant until")
    static let remaining = String(localized: "Still to read")
    static let request = String(localized: "What you asked for")
    static let results = String(localized: "Results")
    static let retiredNote = String(localized: "Retained history of a removed outcome; this is not an active obligation.")
    static let retrying = String(localized: "Retrying")
    static let routes = String(localized: "Slowest requests")
    static let rows = String(localized: "Rows")
    static let rss = String(localized: "RSS")
    static let run = String(localized: "Run")
    static let runAgain = String(localized: "Run again")
    static let runners = String(localized: "Scheduler · per-runner queue health")
    static let running = String(localized: "Running…")
    static let runningChecks = String(localized: "Running diagnostics…")
    static let runs = String(localized: "Runs")
    static let samples = String(localized: "Samples")
    static let save = String(localized: "Save")
    static let saveCurrent = String(localized: "Save current")
    static let saveQuery = String(localized: "Save query")
    static let saved = String(localized: "Saved")
    static let scanCaughtUp = String(localized: "The scan has caught up")
    static let scheduled = String(localized: "Scheduled")
    static let schema = String(localized: "Schema")
    static let score = String(localized: "Score")
    static let searchEntries = String(localized: "Search entries…")
    static let searchSignals = String(localized: "Search loaded signals")
    static let shareCsv = String(localized: "Share as CSV")
    static let shareJson = String(localized: "Share as JSON")
    static let signals = String(localized: "Signals")
    static let sortDeadline = String(localized: "Soonest deadline")
    static let sortImportance = String(localized: "Highest importance")
    static let sortUpdated = String(localized: "Recently updated")
    static let source = String(localized: "Source")
    static let spend = String(localized: "Spend and budget")
    static let sql = String(localized: "SQL")
    static let sqlSub = String(localized: "Query the gateway's databases")
    static let stale = String(localized: "Could not refresh. This is the last result.")
    static let staleBody = String(localized: "Supporting information has changed. Treat this page as provisional until it is reviewed.")
    static let starterQueries = String(localized: "Starter queries")
    static let starved = String(localized: "Waiting too long")
    static let stateDisabled = String(localized: "Off")
    static let stateErroring = String(localized: "Failing")
    static let stateIdle = String(localized: "Idle")
    static let stateRunning = String(localized: "Running")
    static let status = String(localized: "Status")
    static let statusDecayed = String(localized: "Decayed")
    static let statusDeleted = String(localized: "Deleted")
    static let statusDismissed = String(localized: "Dismissed")
    static let statusDone = String(localized: "Done")
    static let statusResolved = String(localized: "Resolved")
    static let statusRetired = String(localized: "Retired")
    static let statusSnoozed = String(localized: "Snoozed")
    static let steps = String(localized: "Steps")
    static let stopped = String(localized: "Stopped")
    static let storeAnalytics = String(localized: "Analytics (DuckDB)")
    static let storeSqlite = String(localized: "SQLite")
    static let supportingDocs = String(localized: "Supporting documents")
    static let tables = String(localized: "Tables")
    static let threshold = String(localized: "Threshold")
    static let ticksHour = String(localized: "Ticks/h")
    static let tier = String(localized: "Priority")
    static let tierImmediate = String(localized: "Now (priority)", defaultValue: "Now")
    static let tierRoutine = String(localized: "Routine")
    static let tierSoon = String(localized: "Soon")
    static let timing = String(localized: "Timing")
    static let title = String(localized: "Debug")
    static let today = String(localized: "Today")
    static let todaySpend = String(localized: "Today")
    static let tokens = String(localized: "Tokens")
    static let toolCalls = String(localized: "Tool calls")
    static let topTasks = String(localized: "Scheduler · top tasks by p99 exec")
    static let transcript = String(localized: "Transcript")
    static let trigger = String(localized: "Started by")
    static let unavailable = String(localized: "Unavailable")
    static let unknown = String(localized: "Unknown")
    static let unsupportedBody = String(localized: "Update Omnesis on the computer that runs the gateway, then open this screen again.")
    static let unsupportedTitle = String(localized: "Not available on this gateway")
    static let untitledDocument = String(localized: "Untitled document")
    static let unverified = String(localized: "Not verified")
    static let upcoming = String(localized: "Upcoming")
    static let updated = String(localized: "Updated")
    static let userSla = String(localized: "Scheduler · user-priority SLA")
    static let verdict = String(localized: "Verdict")
    static let verified = String(localized: "Verified")
    static let violations = String(localized: "Violations / N")
    static let warning = String(localized: "Warning")
    static let watchGone = String(localized: "This install has no watch with that id.")
    static let watches = String(localized: "Watches")
    static let watchesSub = String(localized: "Engine state and what each watch did")
    static let week = String(localized: "Week")
    static let whatItDid = String(localized: "What it has done")
    static let when = String(localized: "When")
    static let why = String(localized: "Why")
    static let win15m = String(localized: "15 min")
    static let win1h = String(localized: "1 hour")
    static let win1m = String(localized: "1 min")
    static let win5m = String(localized: "5 min")
    static let withheld = String(localized: "Withheld suggestions")
    static let wouldPush = String(localized: "Would have pushed")
    static let wouldPushAt = String(localized: "Would push")
    static let wouldPushHint = String(localized: """
    Observations noted at the top consequence level with a deadline before the next morning brief. \
    Omnesis sends no same-day push; this log records when one would have fired.
    """)
    static let writerQueue = String(localized: "Writer-worker queue")
}

extension DebugText {
    static func backlogN(_ value: String) -> String {
        String(localized: "Waiting: \(value)")
    }

    static func behindN(_ value: String) -> String {
        String(localized: "Catching up: \(value) new items")
    }

    static func budgetMs(_ value: String) -> String {
        String(localized: "Budget: \(value) ms")
    }

    static func cadenceDrip(_ first: String, _ second: String) -> String {
        String(localized: "\(first) active · \(second) idle")
    }

    static func cadenceEvery(_ value: String) -> String {
        String(localized: "every \(value)")
    }

    static func calendarCapped(_ value: String) -> String {
        String(localized: "Showing the first \(value) entries — narrow the view to see them all.")
    }

    static func checksN(_ value: String) -> String {
        String(localized: "Checks: \(value)")
    }

    static func confidenceN(_ value: String) -> String {
        String(localized: "Agent confidence: \(value)")
    }

    static func coverageN(_ value: String) -> String {
        String(localized: "Coverage: \(value)")
    }

    static func deadlineAround(_ value: String) -> String {
        String(localized: "Around \(value)")
    }

    static func deadlineBy(_ value: String) -> String {
        String(localized: "By \(value)")
    }

    static func deadlineOn(_ value: String) -> String {
        String(localized: "On \(value)")
    }

    static func eligible(_ value: String) -> String {
        String(localized: "Eligible \(value)")
    }

    static func etaPace(_ first: String, _ second: String) -> String {
        String(localized: "~\(first) at \(second)/day")
    }

    static func eventN(_ value: String) -> String {
        String(localized: "event \(value)")
    }

    static func failingN(_ value: String) -> String {
        String(localized: "Failing: \(value)")
    }

    static func firingsN(_ value: String) -> String {
        String(localized: "Fired: \(value)")
    }

    static func graphStats(_ first: String, _ second: String) -> String {
        String(localized: "Items: \(first) · Connections: \(second)")
    }

    static func labelledN(_ first: String, _ second: String) -> String {
        String(localized: "Labelled: \(first) of \(second)")
    }

    static func lagN(_ value: String) -> String {
        String(localized: "lag \(value) docs")
    }

    static func lastDaysN(_ value: String) -> String {
        String(localized: "Last \(value) days")
    }

    static func measuredAt(_ value: String) -> String {
        String(localized: "Measured \(value).")
    }

    static func mergedN(_ value: String) -> String {
        String(localized: "Duplicates merged: \(value)")
    }

    static func noBriefDay(_ value: String) -> String {
        String(localized: "No morning brief was sent for \(value).")
    }

    static func ofLimit(_ first: String, _ second: String) -> String {
        String(localized: "\(first) of \(second)")
    }

    static func oldestN(_ value: String) -> String {
        String(localized: "Oldest waiting: \(value)")
    }

    static func possibleDeadlinesN(_ value: String) -> String {
        String(localized: "Possible deadlines: \(value)")
    }

    static func processedN(_ value: String) -> String {
        String(localized: "\(value) processed since boot")
    }

    static func readOf(_ first: String, _ second: String) -> String {
        String(localized: "\(first) of \(second) read")
    }

    static func recountAvailable(_ value: String) -> String {
        String(localized: "Recount available \(value)")
    }

    static func revisionN(_ value: String) -> String {
        String(localized: "Revision \(value)")
    }

    static func rowCap(_ value: String) -> String {
        String(localized: "Server-side row cap of \(value) hit. Add a tighter LIMIT or WHERE clause to see the rest.")
    }

    static func rowN(_ value: String) -> String {
        String(localized: "Row \(value)")
    }

    static func rowsMs(_ first: String, _ second: String) -> String {
        String(localized: "Rows: \(first) · \(second) ms")
    }

    static func scanGrowing(_ value: String) -> String {
        String(localized: """
        \(value) documents have not been scanned for dates yet. A document with no extracted dates cannot \
        qualify, so it is not counted here — as the scan finishes, more documents enter the backlog. A \
        falling number now is not progress.
        """)
    }

    static func tokensInOut(_ first: String, _ second: String) -> String {
        String(localized: "\(first) in · \(second) out")
    }

    static func transcriptAttemptN(_ value: String) -> String {
        String(localized: "Transcript, attempt \(value)")
    }

    static func warningsN(_ value: String) -> String {
        String(localized: "Warnings: \(value)")
    }
}
