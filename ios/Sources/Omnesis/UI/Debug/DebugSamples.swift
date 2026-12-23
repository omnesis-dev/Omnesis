// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG
import Foundation

/// Invented answers of a gateway, for the previews and snapshots of the Debug screens.
enum DebugSamples {
    /// The answer kept under `name`, read the way the app reads one from a gateway.
    static func read<T: Decodable>(_ name: String, as _: T.Type = T.self) -> T {
        guard let answers = try? JSONDecoder().decode([String: JSONValue].self, from: Data(json.utf8)),
              let data = try? JSONEncoder().encode(answers[name]),
              let value = try? JSONDecoder().decode(T.self, from: data)
        else { fatalError("The Debug sample \(name) does not read as \(T.self)") }
        return value
    }

    private static let json = #"""
    {
    "doctor": {"ok": false, "summary": {"errors": 1, "warnings": 1}, "checks": [{"id": "db", "section": "Storage", "status": "pass",
    "message": "Database opens and passes its integrity check"}, {"id": "disk", "section": "Storage", "status": "warn", "message":
    "12 GB free on the data volume", "hint": "Free some space, or move the data folder to a larger volume."}, {"id": "tls",
    "section": "Network", "status": "fail", "message": "The certificate expires tomorrow", "hint":
    "Run omnesis tls renew on the gateway computer."}, {"id": "push", "section": "Network", "status": "not-applicable", "message":
    "Private notifications are not set up"}]},
    "fleet": [{"deviceId": "a", "name": "Studio laptop", "online": true, "state": "complete", "completedAt":
    "2027-01-13T09:30:00.000Z", "report": {"ok": true, "summary": {"errors": 0, "warnings": 0}, "checks": [{"id": "x", "section":
    "Sync", "status": "pass", "message": "Every source synced in the last hour"}]}}, {"deviceId": "b", "name": "Office desktop",
    "online": false, "state": "pending", "detail": "It will run when the computer connects."}, {"deviceId": "c", "name":
    "Kitchen tablet", "state": "not-applicable", "detail": "This device does not collect anything."}],
    "calendar": [{"id": "1", "label": "Q4 budget review", "origin": "projection", "kind": "event", "precision": "instant", "start":
    "2027-01-13T10:00:00.000Z", "endExclusive": "2027-01-13T11:00:00.000Z", "allDay": false, "status": "active"}, {"id": "2",
    "label": "Marathon entry closes", "origin": "annotation", "kind": "deadline", "precision": "day", "start":
    "2027-01-13T00:00:00.000Z", "endExclusive": "2027-01-14T00:00:00.000Z", "allDay": true, "status": "active", "annotation": {
    "documentIds": ["d1"], "confidence": 0.82}}, {"id": "3", "label": "Riverside Estate visit", "origin": "projection", "kind":
    "visit", "precision": "instant", "start": "2027-01-13T15:00:00.000Z", "endExclusive": "2027-01-13T16:10:00.000Z", "allDay": false,
    "status": "active"}, {"id": "4", "label": "next Tuesday", "origin": "mention", "kind": "mention", "precision": "day", "start":
    "2027-01-12T00:00:00.000Z", "endExclusive": "2027-01-13T00:00:00.000Z", "allDay": true, "status": "active", "mention": {
    "documentId": "d2", "text": "next Tuesday", "relative": true}}, {"id": "5", "label": "Team offsite", "origin": "projection",
    "kind": "event", "precision": "range", "start": "2027-01-14T00:00:00.000Z", "endExclusive": "2027-01-17T00:00:00.000Z", "allDay":
    true, "status": "active"}, {"id": "6", "label": "Exhibition season", "origin": "projection", "kind": "event", "precision":
    "range", "start": "2027-01-01T00:00:00.000Z", "endExclusive": "2027-04-01T00:00:00.000Z", "allDay": true, "status": "active"}],
    "sql": {"columns": ["title", "author", "created_at", "kind", "words", "language"], "rows": [["Boat hire for the regatta",
    "Maya Reeves", "2027-01-11", "email", 212, "en"], ["Studio Northstar floor plan", null, "2027-01-10", "file", 1840, "en"], [
    "Notes from the budget review", "David Lin", "2027-01-08", "note", 96, "en"]], "rowCount": 3, "timing": 4.21, "truncated": true,
    "rowCap": 3},
    "tables": [{"tableName": "documents", "recordCount": 18240, "columns": [{"name": "id", "type": "TEXT"}, {"name": "title", "type":
    "TEXT", "description": "The document's title"}, {"name": "created_at", "type": "INTEGER"}], "description":
    "Every indexed document"}, {"tableName": "health_daily", "displayName": "Daily health", "sourceId": "wellness:local",
    "recordCount": 1096, "columns": [{"name": "id", "type": "TEXT"}, {"name": "title", "type": "TEXT", "description":
    "The document's title"}, {"name": "created_at", "type": "INTEGER"}], "description":
    "One row per day of steps, sleep and heart rate"}, {"tableName": "document_links", "recordCount": 40211, "columns": [{"name":
    "id", "type": "TEXT"}, {"name": "title", "type": "TEXT", "description": "The document's title"}, {"name": "created_at", "type":
    "INTEGER"}]}],
    "table": {"catalog": {"tableName": "documents", "recordCount": 18240, "columns": [{"name": "id", "type": "TEXT"}, {"name":
    "title", "type": "TEXT", "description": "The document's title"}, {"name": "created_at", "type": "INTEGER"}], "description":
    "Every indexed document", "primaryKey": ["id"], "earliestDate": "2019-04-02", "latestDate": "2027-01-13", "exampleQueries": [
    "SELECT count(*) FROM documents"]}, "sampleColumns": ["id", "title", "created_at"], "sampleRows": [["doc-1",
    "Boat hire for the regatta", 1799686800000], ["doc-2", "Studio Northstar floor plan", 1799600400000]]},
    "tableActivity": {"days": 14, "points": [{"day": "2026-12-31", "count": 4}, {"day": "2027-01-01", "count": 9}, {"day":
    "2027-01-02", "count": 0}, {"day": "2027-01-03", "count": 12}, {"day": "2027-01-04", "count": 30}, {"day": "2027-01-05", "count":
    22}, {"day": "2027-01-06", "count": 8}, {"day": "2027-01-07", "count": 7}, {"day": "2027-01-08", "count": 15}, {"day":
    "2027-01-09", "count": 41}, {"day": "2027-01-10", "count": 18}, {"day": "2027-01-11", "count": 6}, {"day": "2027-01-12", "count":
    20}, {"day": "2027-01-13", "count": 11}]},
    "jobs": {"jobs": [{"id": "a", "displayName": "Link extraction", "description": "Finds the addresses each document mentions",
    "cadence": {"mode": "drip", "activeMs": 2000, "idleMs": 300000}, "observation": {"state": "idle", "inFlight": false,
    "lastTickAt": "2027-01-13T09:30:00.000Z", "avgTickMs": 12.4, "p99TickMs": 88, "ticksLastHour": 120, "progress": {"kind": "queue",
    "remaining": 0}, "lastError": null}}, {"id": "b", "displayName": "Attachment text", "description":
    "Reads the text inside attached files", "cadence": {"mode": "wake-driven"}, "observation": {"state": "running", "inFlight": true,
    "lastTickAt": "2027-01-13T09:30:00.000Z", "avgTickMs": 12.4, "p99TickMs": 88, "ticksLastHour": 120, "progress": {"kind":
    "queue", "remaining": 1240, "oldestPendingMs": 5400000, "processedSinceBoot": 880}, "lastError": null}}, {"id": "c",
    "displayName": "Duplicate finder", "description": "Compares documents that look alike", "cadence": {"mode": "periodic",
    "intervalMs": 300000}, "observation": {"state": "idle", "inFlight": false, "lastTickAt": "2027-01-13T09:30:00.000Z", "avgTickMs":
    12.4, "p99TickMs": 88, "ticksLastHour": 120, "progress": {"kind": "scan", "coverage": 0.62}, "lastError": {"message":
    "The model that compares documents did not answer"}}}, {"id": "d", "displayName": "Watch evaluation", "description":
    "Runs each watch over new documents", "cadence": {"mode": "continuous"}, "observation": {"state": "disabled", "inFlight": false,
    "lastTickAt": "2027-01-13T09:30:00.000Z", "avgTickMs": 12.4, "p99TickMs": 88, "ticksLastHour": 120, "progress": null,
    "lastError": null}}]},
    "metrics": {"routes": [{"route": "POST /search", "callerKind": "user", "count": 48, "totalP50": 84, "totalP95": 420, "totalP99":
    1310, "errorCount": 0}, {"route": "GET /documents/:id", "callerKind": "app", "count": 210, "totalP50": 3, "totalP95": 12,
    "totalP99": 31, "errorCount": 2}], "writerQueue": {"currentDepth": 2, "peakDepth": 37, "meanDepth": 4.3, "samples": [{"ts": 0,
    "depth": 1}, {"ts": 1, "depth": 2}, {"ts": 2, "depth": 5}, {"ts": 3, "depth": 3}, {"ts": 4, "depth": 9}, {"ts": 5, "depth": 14},
    {"ts": 6, "depth": 37}, {"ts": 7, "depth": 21}, {"ts": 8, "depth": 8}, {"ts": 9, "depth": 4}, {"ts": 10, "depth": 2}, {"ts": 11,
    "depth": 1}, {"ts": 12, "depth": 3}, {"ts": 13, "depth": 6}, {"ts": 14, "depth": 2}]}},
    "scheduler": {"userSla": {"p50": 2, "p95": 19, "p99": 48, "violations": 3, "count": 5120, "budgetMs": 50}, "perRunner": [{
    "runner": "writer", "utilization": 0.41, "inFlight": 1, "queueDepthByPriority": {"user": 0, "realtime": 2, "background": 11},
    "queueAgeMaxByPriority": {"background": 7200}}, {"runner": "reader", "utilization": 0.08, "inFlight": 0}], "perTask": [{"name":
    "search.hybrid", "runner": "reader", "count": 48, "p99": 380}]},
    "vitals": {"eventLoop": {"current": {"p99Ms": 11.2}, "samples": [{"p99Ms": 9}, {"p99Ms": 10}, {"p99Ms": 12}, {"p99Ms": 40}, {
    "p99Ms": 11}, {"p99Ms": 10}, {"p99Ms": 13}, {"p99Ms": 22}, {"p99Ms": 11}]}, "cpu": {"current": {"totalPct": 34}}, "memory": {
    "current": {"rssBytes": 1610612736, "heapUsedBytes": 536870912, "heapTotalBytes": 805306368}}, "gc": {"windowCount": 41,
    "windowTotalMs": 212}},
    "pulse": {"counts": {"queuedRuns": 3, "openLoops": 7, "openObservations": 2, "failedRuns24h": 1}, "runningRuns": [{"id": "r0",
    "kind": "synthesis", "status": "pending", "attempts": 1, "trigger": {"type": "knowledge-maintenance"}, "enqueuedAt":
    "2027-01-13T08:00:00.000Z", "running": true, "lastAttemptAt": "2027-01-13T09:28:00.000Z"}], "upcomingRuns": [{"id": "r9", "kind":
    "daily", "status": "pending", "attempts": 0, "trigger": {"type": "schedule"}, "enqueuedAt": "2027-01-13T08:00:00.000Z",
    "fireAt": "2099-01-14T07:00:00.000Z"}], "recentSettledRuns": [{"id": "r1", "kind": "synthesis", "status": "completed",
    "attempts": 1, "trigger": {"type": "knowledge-maintenance"}, "enqueuedAt": "2027-01-13T08:00:00.000Z", "completedAt":
    "2027-01-13T09:02:00.000Z", "usage": {"promptTokens": 48210, "completionTokens": 1312, "toolCalls": 9}}, {"id": "r2", "kind":
    "data", "status": "completed", "attempts": 1, "trigger": {"type": "email"}, "enqueuedAt": "2027-01-13T08:00:00.000Z",
    "completedAt": "2027-01-13T08:47:00.000Z", "gateVerdict": "skip"}, {"id": "r3", "kind": "synthesis", "status": "failed",
    "attempts": 1, "trigger": {"type": "knowledge-maintenance"}, "enqueuedAt": "2027-01-13T08:00:00.000Z", "completedAt":
    "2027-01-13T08:12:00.000Z", "lastError": "The model provider did not answer for two minutes."}]},
    "runKinds": [{"kind": "synthesis", "label": "Synthesis"}, {"kind": "data", "label": "Data"}, {"kind": "daily", "label": "Daily"}],
    "run": {"run": {"id": "r1", "kind": "synthesis", "status": "completed", "attempts": 1, "trigger": {"type":
    "knowledge-maintenance"}, "enqueuedAt": "2027-01-13T08:00:00.000Z", "completedAt": "2027-01-13T09:02:00.000Z", "usage": {
    "promptTokens": 48210, "completionTokens": 1312, "toolCalls": 9}}, "transcripts": [{"fileName": "t1.json", "attempt": 1,
    "finishedAt": "2027-01-13T09:02:00.000Z"}], "decisions": [{"id": "k1", "purpose": "worth", "verdict": "run", "score": 0.81,
    "threshold": 0.25, "modelId": "example-decider", "createdAt": "2027-01-13T08:59:00.000Z", "subjectDoc": {"id": "d1", "title":
    "Boat hire for the regatta"}, "documentId": "d1", "request": {"question": "Is this worth reading?"}, "response": {"score": 0.81}}],
    "knowledgeDecisions": [{"id": "k2", "purpose": "discovery", "recommendation": "inspect", "score": 1, "threshold": 0.25,
    "createdAt": "2027-01-13T08:58:00.000Z", "subjectRef": {"id": "d1", "title": "Boat hire for the regatta", "kind": "source"}}, {
    "id": "k3", "purpose": "review", "score": 0.2, "createdAt": "2027-01-13T08:41:00.000Z", "subjectRef": {"id": "p1", "title":
    "Spring regatta", "kind": "wiki"}}]},
    "transcript": {"prompt": "Maintain the pages this batch touches.", "outcome": "completed", "model": "example-large", "events": [
    {"type": "agent.thinking.delta", "payload": {"delta":
    "The email confirms the boat hire, so the regatta page needs its new date."}}, {"type": "agent.tool.start", "payload": {
    "toolCallId": "1", "tool": "fetch_document", "args": {"id": "d1"}, "argsSummary": "Boat hire for the regatta"}}, {"type":
    "agent.tool.result", "payload": {"toolCallId": "1", "result": {"kind": "document"}}}, {"type": "agent.text.delta", "payload": {
    "delta": "Updated **Spring regatta** with the confirmed hire on 14 March."}}]},
    "knowledge": [{ "id": "p0", "kind": "root", "title": "Current context", "plainText":
    "The regatta is in March and the boat is booked. The Q4 budget review is on Wednesday.", "updatedAt":
    "2027-01-13T09:02:00.000Z", "validity": "current" }, { "id": "p1", "kind": "wiki", "title": "Spring regatta", "plainText":
    "Crew of four, sailing from the north dock on 14 March.", "updatedAt": "2027-01-13T09:02:00.000Z", "validity": "stale" }, {
    "id": "l1", "kind": "loop", "libraryType": "loop", "title": "Send the crew list to Stellar Sound", "plainText":
    "Waiting for David Lin to confirm the fourth name.", "updatedAt": "2027-01-13T08:10:00.000Z", "validity": "current",
    "canonicalFields": { "state": "open", "importance": 0.7, "deadline": { "type": "by", "date": "2027-01-20" }}}],
    "page": {"id": "p1", "kind": "wiki", "title": "Spring regatta", "markdown":
    "## Boat\n<claim id=\"a\">Hired from the north dock for **14 March**.</claim>\n\n## Crew\n- Maya Reeves\n- David Lin",
    "revision": 2, "validity": "stale", "updatedAt": "2027-01-13T09:02:00.000Z", "createdAt": "2027-01-04T10:00:00.000Z", "claims":
    [{"id": "a", "text": "Hired from the north dock for 14 March.", "verification": "verified"}, {"id": "b", "text":
    "The crew is four people.", "verification": "unverified"}]},
    "connections": [{"id": "1", "direction": "outgoing", "relationship": "supports", "node": {"id": "source:d1", "kind": "source",
    "title": "Boat hire for the regatta"}}, {"id": "2", "direction": "incoming", "relationship": "part-of", "node": {"id": "p2",
    "kind": "loop", "title": "Send the crew list to Stellar Sound"}}],
    "revisions": [{"revision": 2, "plainText": "Hired from the north dock.", "createdAt": "2027-01-13T09:02:00.000Z"}, {"revision":
    1, "plainText": "A boat is needed.", "createdAt": "2027-01-04T10:00:00.000Z"}],
    "observations": [{"id": "o1", "state": "live", "summary": "The boat hire deposit is due before the crew list is final",
    "createdAt": "2027-01-13T08:20:00.000Z"}, {"id": "o2", "state": "held", "summary": "Two calendar entries name the same review",
    "createdAt": "2027-01-13T07:55:00.000Z"}],
    "observation": {"observation": {"id": "o1", "state": "live", "summary":
    "The boat hire deposit is due before the crew list is final", "createdAt": "2027-01-13T08:20:00.000Z", "why":
    "The hire email asks for the deposit by Friday, and one crew name is still open.", "scores": {"consequence": 3, "timing": 2,
    "alreadyKnown": 0.12}, "relevantUntil": "2027-01-15T18:00:00.000Z"}, "relatedLoops": [{"id": "l1", "title":
    "Send the crew list to Stellar Sound", "state": "open"}, {"id": "l2", "title": "Confirm the fourth crew name", "state": "open"}],
    "decisions": [{"id": "k1", "purpose": "worth", "verdict": "run", "score": 0.81, "threshold": 0.25, "modelId": "example-decider",
    "createdAt": "2027-01-13T08:59:00.000Z", "subjectDoc": {"id": "d1", "title": "Boat hire for the regatta"}, "documentId": "d1",
    "request": {"question": "Is this worth reading?"}, "response": {"score": 0.81}}]},
    "knowledgeStatus": { "work": [{ "status": "pending", "tier": "immediate", "reason": "change", "readiness": "pending_content",
    "count": 2, "nextDueAt": 1799830800000}, { "status": "pending", "tier": "routine", "reason": "review", "readiness": null,
    "count": 11, "nextDueAt": 1799910000000}, { "status": "completed", "tier": "soon", "reason": "discovery", "readiness": null,
    "count": 80, "nextDueAt": null}]},
    "batches": [{"id": "b1", "tier": "routine", "status": "completed", "createdAt": "2027-01-13T08:58:00.000Z", "finishedAt":
    "2027-01-13T09:02:00.000Z", "reasons": ["review"]}, {"id": "b2", "tier": "immediate", "status": "failed", "createdAt":
    "2027-01-13T08:05:00.000Z", "reasons": ["change", "discovery"]}],
    "bootstrap": {"mode": "knowledge", "state": "running", "reason": "Reading the most recent documents first.", "startedAt":
    "2027-01-09T08:00:00.000Z"},
    "timeline": {"pending": false, "computedAt": "2027-01-13T06:00:00.000Z", "months": [{"month": "2027-01", "interpretation": {
    "considered": 310, "gated": 90}}, {"month": "2026-12", "interpretation": {"considered": 220, "gated": 60, "pending": 410}}, {
    "month": "2026-11", "interpretation": {"pending": 690}}]},
    "budget": {"usedTokens": 1840000, "usedRuns": 37, "dailyTokens": 5000000, "breakdown": {"cacheHitRate": 0.71}},
    "spend": [{"day": "2027-01-06", "mechanism": "synthesis", "mechanismLabel": "Knowledge maintenance", "runs": 12, "promptTokens":
    300000, "completionTokens": 6000}, {"day": "2027-01-07", "mechanism": "synthesis", "mechanismLabel": "Knowledge maintenance",
    "runs": 12, "promptTokens": 800000, "completionTokens": 16000}, {"day": "2027-01-08", "mechanism": "synthesis", "mechanismLabel":
    "Knowledge maintenance", "runs": 12, "promptTokens": 450000, "completionTokens": 9000}, {"day": "2027-01-09", "mechanism":
    "synthesis", "mechanismLabel": "Knowledge maintenance", "runs": 12, "promptTokens": 900000, "completionTokens": 18000}, {"day":
    "2027-01-10", "mechanism": "synthesis", "mechanismLabel": "Knowledge maintenance", "runs": 12, "promptTokens": 1200000,
    "completionTokens": 24000}, {"day": "2027-01-11", "mechanism": "synthesis", "mechanismLabel": "Knowledge maintenance", "runs": 12,
    "promptTokens": 300000, "completionTokens": 6000}, {"day": "2027-01-12", "mechanism": "synthesis", "mechanismLabel":
    "Knowledge maintenance", "runs": 12, "promptTokens": 700000, "completionTokens": 14000}, {"day": "2027-01-13", "mechanism":
    "synthesis", "mechanismLabel": "Knowledge maintenance", "runs": 12, "promptTokens": 1840000, "completionTokens": 36800}, {"day":
    "2027-01-12", "mechanism": "worth-gate", "promptTokens": 42000, "completionTokens": 900}],
    "interest": {"decisions": [{"id": "i1", "purpose": "task-propose", "verdict": "drop", "score": 0.18, "threshold": 0.3,
    "createdAt": "2027-01-10T12:00:00.000Z"}],
    "counts": {"live": 3, "positive": 2, "negative": 1}, "signals": [{"id": "1", "polarity": 1, "kind": "task", "text":
    "Book the boat for the regatta", "createdAt": "2027-01-13T08:00:00.000Z"}, {"id": "2", "polarity": -1, "kind": "statement",
    "text": "Less about parking receipts", "createdAt": "2027-01-10T12:00:00.000Z"}], "withheld": [{"seq": 41, "loopId": "l9",
    "title": "Archive last year's parking receipts", "at": "2027-01-13T07:10:00.000Z", "note":
    "Close to something you were not interested in."}]},
    "lookup": {"text": "parking", "result": {"negative": [{"text": "Less about parking receipts", "similarity": 0.74}]}},
    "morningBrief": { "sent": { "day": "2027-01-13", "sentAt": "2027-01-13T07:30:00.000Z", "conversationId": "c1" }, "items": [{
    "rank": 1, "observationId": "o1", "observation": { "id": "o1", "state": "shipped", "summary":
    "The boat hire deposit is due before the crew list is final" }}, { "rank": 2, "observationId": "o7", "observation": null}]},
    "wouldPush": [{"id": "o1", "state": "shipped", "summary": "The boat hire deposit is due before the crew list is final",
    "wouldPushAt": "2027-01-12T16:05:00.000Z", "shippedAt": "2027-01-13T07:30:00.000Z", "relevantUntil": "2027-01-15T17:00:00.000Z"}],
    "notes": {"content": "## How to work\n\n- Keep the morning brief to five items.\n- Ask before adding a task."},
    "calibration": { "families": [{ "family": "doc-annotation", "total": 120, "labeled": 34, "ece": 0.08, "bins": [{ "lo": 0.6,
    "hi": 0.7, "n": 9, "empiricalCorrectness": 0.55, "meanConfidence": 0.65, "gap": -0.1}, { "lo": 0.8, "hi": 0.9, "n": 25,
    "empiricalCorrectness": 0.88, "meanConfidence": 0.84, "gap": 0.04}, { "lo": 0.9, "hi": 1, "n": 0}]}]},
    "watchReport": {"journalHead": 88120, "journalEvents": 20400, "health": {"active": 4, "paused": 1, "stopped": {"total": 0},
    "liveness": {"lastEvaluatedAt": "2027-01-13T09:30:00.000Z"}}, "judge": {"loadable": true, "calls": 18}, "decision": {"loadable":
    false, "reason": "No decision model is assigned."}, "delivery": {"attempted": 3, "dailyCap": 50}, "evaluation": {"p50Ms": 4,
    "p95Ms": 31}},
    "watches": {"journalHead": 88120, "watches": [{"id": "w1", "name": "boat-hire", "label": "Boat hire is confirmed", "status":
    "active", "firings": 2, "live": {"cursorSeq": 88120}}, {"id": "w2", "name": "crew-list", "label": "The crew list is late",
    "status": "paused", "firings": 0, "note": "Paused until its definition is checked again.", "live": {"cursorSeq": 87900}}]},
    "watch": {"id": "w1", "name": "boat-hire", "label": "Boat hire is confirmed", "request":
    "Tell me when the boat hire company confirms our booking.", "status": "active", "dsl": {"watch": {"nodes": [{"id": "mail",
    "type": "source.document"}, {"id": "confirms", "type": "judge", "inputs": {"mail": {"role": "arm"}}}]}}},
    "watchState": {"nodes": [{"id": "confirms", "type": "judge", "instances": [{"keyLabel": "north dock", "state": "armed",
    "deadlineAt": "2027-01-20T09:00:00.000Z"}]}], "timers": [{"nodeId": "confirms", "keyLabel": "north dock", "dueAt":
    "2027-01-20T09:00:00.000Z"}]},
    "watchHistory": [{"seq": 88102, "at": "2027-01-13T08:47:00.000Z", "outcome": "fired", "nodes": [{"nodeId": "mail", "verdict":
    "passed"}, {"nodeId": "confirms", "verdict": "yes", "detail": "The email says the booking is confirmed."}], "firings": [{
    "nodeId": "confirms", "documents": [{"id": "d1", "title": "Boat hire for the regatta"}]}]}, {"seq": 88040, "at":
    "2027-01-13T07:30:00.000Z", "outcome": "stopped-early", "nodes": [{"nodeId": "mail", "verdict": "passed"}, {"nodeId": "confirms",
    "verdict": "no"}]}],
    "judge": [{"nodeId": "confirms", "subject": "Boat hire for the regatta", "verdict": "yes", "prompt":
    "Does this email confirm the booking?", "reply": "yes", "ms": 840, "at": "2027-01-13T08:47:00.000Z"}],
    "graph": {"seeds": ["doc:d1"], "truncated": true, "vertices": [{"id": "doc:d1", "kind": "document", "documentId": "d1", "title":
    "Boat hire for the regatta", "sourceId": "notes:local", "documentType": "email"}, {"id": "doc:d2", "kind": "document", "depth":
    1, "documentId": "d2", "title": "Dock map", "sourceId": "notes:local", "documentType": "attachment"}, {"id": "doc:d3", "kind":
    "document", "depth": 1, "documentId": "d3", "title": "Boat hire for the regatta (copy)", "sourceId": "notes:local",
    "documentType": "email"}, {"id": "person:p1", "kind": "person", "depth": 1, "personId": "p1", "canonicalName": "Maya Reeves"}, {
    "id": "person:p2", "kind": "person", "depth": 1, "personId": "p2", "canonicalName": "David Lin"}], "edges": [{"from": "doc:d1",
    "to": "doc:d2", "type": "attachment", "directed": true}, {"from": "doc:d1", "to": "doc:d3", "type": "near-duplicate"}, {"from":
    "doc:d1", "to": "person:p1", "type": "sender"}, {"from": "doc:d1", "to": "person:p2", "type": "mentioned"}]},
    "taskPages": [{ "id": "l1", "kind": "loop", "libraryType": "loop", "title": "Send the crew list to Stellar Sound",
    "plainText": "Waiting for David Lin to confirm the fourth name.", "updatedAt": "2027-01-13T08:10:00.000Z", "validity":
    "current", "canonicalFields": { "state": "open", "importance": 0.7, "deadline": { "type": "by", "date": "2027-01-20" }}}, {
    "id": "l2", "kind": "loop", "libraryType": "loop", "title": "Confirm the fourth crew name", "plainText":
    "Asked on Monday; no answer yet.", "updatedAt": "2027-01-12T17:40:00.000Z", "validity": "stale", "canonicalFields": {
    "state": "snoozed", "importance": 0.4, "deadline": null}}, { "id": "retired-loop:l9", "kind": "loop", "libraryType":
    "retired-loop", "title": "Reserve a berth at the north dock", "plainText": "The berth was confirmed by the hire company.",
    "updatedAt": "2027-01-08T12:00:00.000Z", "validity": null, "canonicalFields": { "state": "done", "importance": 0.6,
    "deadline": { "type": "approximate", "date": "2027-01-10" }, "createdAt": 1799053200000, "retiredAt": 1799409600000,
    "recurrenceCount": 2, "cadenceDays": 7}}],
    "retired": { "id": "retired-loop:l9", "kind": "loop", "libraryType": "retired-loop", "title":
    "Reserve a berth at the north dock", "plainText": "The berth was confirmed by the hire company.", "updatedAt":
    "2027-01-08T12:00:00.000Z", "validity": null, "canonicalFields": { "state": "done", "importance": 0.6, "deadline": { "type":
    "approximate", "date": "2027-01-10" }, "createdAt": 1799053200000, "retiredAt": 1799409600000, "recurrenceCount": 2,
    "cadenceDays": 7}},
    "brainTask": { "loop": { "id": "l1", "createdByRun": "r1", "state": "open", "confidence": 0.86, "importance": 0.7, "title":
    "Send the crew list to Stellar Sound", "description": "The hire company needs all four names before the regatta.",
    "deadline": { "type": "by", "date": "2027-01-20", "note": "before the rehearsal" }, "actors": [{ "id": "p1", "name":
    "Maya Reeves" }], "involved": [{ "id": "p2", "name": "David Lin" }, { "id": "p8", "name": null}], "docs": [{ "id": "d1",
    "title": "Boat hire for the regatta", "sourceType": "notes" }], "blockedBy": [ "l2" ], "createdAt":
    "2027-01-11T09:00:00.000Z", "lastUpdate": "2027-01-13T08:10:00.000Z", "lastDecayCheck": "2027-01-12T06:00:00.000Z",
    "decayCheckCount": 2}, "provenance": { "runId": "r1", "workflow": { "id": "synthesis", "label": "Daily synthesis", "version":
    4}, "modelId": "example-large", "settledAt": "2027-01-11T09:01:00.000Z" }},
    "taskScheduled": [{ "id": "r7", "kind": "loop-check", "status": "pending", "attempts": 0, "loopId": "l1", "fireAt":
    "2027-01-18T06:00:00.000Z" }],
    "taskLedger": [{ "seq": 2, "runId": "r1", "at": "2027-01-13T08:10:00.000Z", "note": "David Lin asked for one more day." }, {
    "seq": 1, "runId": "r1", "at": "2027-01-11T09:00:00.000Z", "note": "Created from the hire email." }],
    "pendingWork": [{ "id": "w1", "nodeId": "source:d1", "subjectRef": { "id": "d1", "title": "Boat hire for the regatta",
    "kind": "source" }, "dueAt": 1799830800000, "decisions": { "items": [{ "id": "k1", "purpose": "worth", "verdict": "run",
    "score": 0.81, "threshold": 0.25, "modelId": "example-decider", "createdAt": "2027-01-13T08:59:00.000Z", "subjectDoc": {
    "id": "d1", "title": "Boat hire for the regatta" }, "documentId": "d1", "request": { "question": "Is this worth reading?" },
    "response": { "score": 0.81}}], "truncated": true}}, { "id": "w2", "nodeId": "p1", "subjectRef": null, "dueAt":
    1799834400000, "decisions": { "items": [], "truncated": false}}],
    "countingBootstrap": { "state": "running", "reason": "Reading the most recent documents first.", "startedAt":
    "2027-01-09T08:00:00.000Z", "settings": { "maxRunsPerDay": 200, "maxRuns": 5000}, "totalEnqueued": 1400},
    "backlog": { "pending": false, "remaining": 1240, "dateScanPending": 0, "dateScanned": 18240, "computedAt":
    "2027-01-13T08:00:00.000Z", "staleAfter": "2099-01-13T09:00:00.000Z" }
    }
    """#
}
#endif
