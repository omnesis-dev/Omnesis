// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One automatic change on the gateway's current day. A task can occur
/// several times, even if it isn't scheduled for this journal page.
public struct AutomaticTaskChange: Decodable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let event: TaskEvent
}

public struct TaskViewPage: Decodable, Equatable, Sendable {
    public let view: String
    public let day: String
    public let tasks: [TaskRecord]
    public let counts: TaskCounts
    public let automaticChanges: [AutomaticTaskChange]
    public let automaticChangeCount: Int

    public init(view: TaskViewKind, day: String, tasks: [TaskRecord], counts: TaskCounts = .init()) {
        self.view = view.rawValue
        self.day = day
        self.tasks = tasks
        self.counts = counts
        automaticChanges = []
        automaticChangeCount = 0
    }

    private enum CodingKeys: String, CodingKey { case view, day, tasks, counts, automaticChanges, automaticChangeCount }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        view = try values.decodeIfPresent(String.self, forKey: .view) ?? ""
        day = try values.decodeIfPresent(String.self, forKey: .day) ?? ""
        tasks = try values.decodeIfPresent([TaskRecord].self, forKey: .tasks) ?? []
        counts = try values.decodeIfPresent(TaskCounts.self, forKey: .counts) ?? .init()
        automaticChanges = try values.decodeIfPresent([AutomaticTaskChange].self, forKey: .automaticChanges) ?? []
        automaticChangeCount = try values.decodeIfPresent(Int.self, forKey: .automaticChangeCount) ?? automaticChanges.count
    }
}
