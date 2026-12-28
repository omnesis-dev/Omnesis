// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/// The words the person was writing when their library closed. They return when the same library opens
/// again, and never reach another one.
struct DesktopUnsent {
    /// A question in the Ask composer, with the conversation it was written in.
    struct Question {
        let conversation: String?
        let text: String
    }

    let owner: String
    var question: Question?
    var note: DesktopNotesModel.Unsent?
    var instructions: Instructions?

    /// Standing instructions not saved yet, with the saved words they were written over.
    struct Instructions: Equatable {
        let text: String
        let saved: String
    }
}
