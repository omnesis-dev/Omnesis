// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Who the owner is, asked once the library has no owner: the account the library can tell is
/// theirs when there is one, as the portal's "Is <address> you?" does, and always a way to choose a
/// different person, address or number. The answer applies at once; the owner's own page under
/// People then reads "You".
@MainActor @Observable
final class DesktopOwnerQuestion {
    enum State: Equatable {
        /// Not known yet, or the library could not be asked.
        case unknown
        /// The library already knows who the owner is.
        case answered
        /// No owner yet; `candidate` is the address the library suggests, when it can tell.
        case asking(candidate: String?)
        /// The owner just answered; `personId` is their own page.
        case saved(personId: String, name: String)
    }

    private(set) var state: State
    private(set) var saving = false
    fileprivate(set) var failure: String?
    /// The suggestions the owner put off, as the portal remembers a dismissed one.
    private var deferred: Set<String>
    private let defaults: UserDefaults

    init(state: State = .unknown, defaults: UserDefaults = .standard) {
        self.state = state
        self.defaults = defaults
        deferred = Set(defaults.stringArray(forKey: Self.deferredKey) ?? [])
    }

    private static let deferredKey = "dev.omnesis.desktop.ownerQuestionDeferred"

    /// Whether the card shows: asking about a suggestion the owner has not put off, or just saved.
    var showsCard: Bool {
        switch state {
        case let .asking(candidate): !isDeferred(candidate)
        case .saved: true
        case .unknown, .answered: false
        }
    }

    /// Whether the library has no owner yet, so the People page offers a quiet way to say who.
    var needsOwner: Bool {
        if case .asking = state { return true }
        return false
    }

    /// A library without people has nobody to choose, so without a suggestion the question waits for the first ones.
    func asks(people: Int) -> Bool {
        if case .asking(candidate: nil) = state { return people > 0 }
        return true
    }

    func load(context: DesktopAPIContext) async {
        do {
            let state = try await context.perform { api -> State in
                let client = SearchClient(baseURL: api.connection.url, token: api.connection.token, session: api.transport)
                let stats = try await client.peopleStats()
                if stats.selfDetected { return .answered }
                let suggestion: Suggestion = try await api.request("GET", "admin/self/candidate")
                return .asking(candidate: suggestion.candidate?.email)
            }
            guard !Task.isCancelled else { return }
            if case .saved = self.state, state == .answered { return }
            self.state = state
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return }
            desktopLibraryLog.error("Who the owner is could not be read: \(String(describing: error), privacy: .private)")
        }
    }

    /// Says who the owner is: a person, or an address or number. Returns the owner's own page.
    @discardableResult
    func answer(_ choice: Choice, context: DesktopAPIContext) async -> String? {
        guard !saving else { return nil }
        saving = true
        failure = nil
        defer { saving = false }
        do {
            let saved: Saved = try await context.perform { api in
                try await api.request("PUT", "admin/self", body: choice.body)
            }
            let identity = saved.identity
            state = .saved(personId: saved.personId, name: identity.name ?? identity.emails.first ?? identity.phones.first ?? "you")
            return saved.personId
        } catch {
            guard !DesktopPlainFailure.isCancellation(error) else { return nil }
            if case .refusal(400, _, _)? = error as? DesktopAPIError, case .phone = choice {
                failure = "Check the phone number and include the country code."
            } else {
                failure = DesktopPlainFailure.message(error, fallback: "That could not be saved. Try again.")
            }
            return nil
        }
    }

    /// Puts off the suggestion, as the portal's Dismiss does; the People page still offers to choose.
    func deferSuggestion() {
        guard case let .asking(candidate) = state else { return }
        deferred.insert(candidate ?? "")
        defaults.set(deferred.sorted(), forKey: Self.deferredKey)
    }

    private func isDeferred(_ candidate: String?) -> Bool {
        deferred.contains(candidate ?? "")
    }

    enum Choice: Equatable {
        case person(String)
        case email(String)
        case phone(String)

        /// What the owner typed: an address when it has an @, a number otherwise.
        static func typed(_ text: String) -> Choice? {
            let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !value.isEmpty else { return nil }
            if value.contains("@") {
                guard value.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil else { return nil }
                return .email(value)
            }
            // The gateway checks the numbering plan for the region.
            guard value.filter(\.isNumber).count >= 4, !value.contains(where: \.isLetter) else { return nil }
            return .phone(value)
        }

        var body: [String: Any] {
            switch self {
            case let .person(id): ["personId": id]
            case let .email(value): ["email": value]
            case let .phone(value): ["phone": value]
            }
        }
    }

    private struct Suggestion: Decodable {
        struct Candidate: Decodable { let email: String }
        let candidate: Candidate?
    }

    private struct Saved: Decodable {
        struct Identity: Decodable {
            let name: String?
            let emails: [String]
            let phones: [String]
        }

        let personId: String
        let identity: Identity

        enum CodingKeys: String, CodingKey {
            case personId
            case identity = "self"
        }
    }
}

/// The question itself, on the People and Setup pages.
struct DesktopOwnerQuestionCard: View {
    @Environment(DesktopStore.self) private var store
    let question: DesktopOwnerQuestion
    /// Opens the page for choosing someone else.
    let choose: () -> Void
    /// Opens the owner's own page once they answered.
    let openOwnPage: (String, String) -> Void

    var body: some View {
        switch question.state {
        case let .asking(candidate):
            DesktopStatusCard(
                kind: .attention,
                title: candidate.map { "Is \($0) you?" } ?? "Who are you in your library?",
                message: "Saying who you are lets Omnesis tell your own messages apart and answer questions about what you sent.",
                icon: AnyView(Image(systemName: "person.crop.circle.badge.questionmark").font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(DesktopTheme.accent))
            ) {
                if let candidate {
                    // The buttons keep their full labels; on a narrow page the message wraps instead.
                    Group {
                        Button("Not Now") { question.deferSuggestion() }
                            .accessibilityIdentifier("owner-question-later")
                        Button("Someone Else…", action: choose)
                            .accessibilityIdentifier("owner-question-choose")
                        Button(question.saving ? "Saving…" : "Yes, That’s Me") {
                            store.apiContext?.run { scope in await question.answer(.email(candidate), context: scope) }
                        }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("owner-question-yes")
                    }
                    .fixedSize()
                } else {
                    Button("Choose…", action: choose).buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("owner-question-choose")
                }
            }
            .disabled(question.saving)
            .accessibilityIdentifier("owner-question")
            if let failure = question.failure { DesktopInlineFailure(message: failure) }
        case let .saved(personId, name):
            DesktopStatusCard(
                kind: .ready,
                title: "Saved: you are \(name)",
                message: "Your own messages now count as yours. Your page under People reads You."
            ) {
                Button("Open Your Page") { openOwnPage(personId, name) }
                    .accessibilityIdentifier("owner-question-open")
            }
            .accessibilityIdentifier("owner-question-saved")
        case .unknown, .answered:
            EmptyView()
        }
    }
}

/// Choosing who the owner is: anyone in the library, or an address or number that is theirs.
struct DesktopOwnerChooserView: View {
    @Environment(DesktopStore.self) private var store
    let question: DesktopOwnerQuestion
    /// The person the owner is now, when they are changing their answer.
    var current: String?
    var context: DesktopAPIContext?
    /// Called with the owner's own page and name once the answer is saved.
    let chosen: (String, String) -> Void
    @State private var people: DesktopPeopleModel
    @State private var query = ""
    @State private var typed = ""
    @State private var choice: PersonSummary?
    @FocusState private var focused: Bool

    @MainActor init(
        question: DesktopOwnerQuestion,
        current: String? = nil,
        context: DesktopAPIContext? = nil,
        people: DesktopPeopleModel? = nil,
        chosen: @escaping (String, String) -> Void
    ) {
        self.question = question
        self.current = current
        self.context = context
        self.chosen = chosen
        _people = State(initialValue: people ?? DesktopPeopleModel())
    }

    var body: some View {
        DesktopPage(title: "Who are you?", subtitle: "Choose yourself, or enter an email address or phone number that’s yours.") {
            if let failure = question.failure { DesktopInlineFailure(message: failure) }
            DesktopSection(title: "Your email address or phone number") {
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    TextField("you@example.com or +1 555 010 0100", text: $typed)
                        .desktopField().frame(maxWidth: 320)
                        .onSubmit(useTyped)
                        .onChange(of: typed) { _, _ in question.failure = nil }
                        .accessibilityIdentifier("owner-typed")
                    Button(question.saving ? "Saving…" : "Use This", action: useTyped)
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(DesktopOwnerQuestion.Choice.typed(typed) == nil || question.saving)
                        .accessibilityIdentifier("owner-typed-use")
                }
                if !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, DesktopOwnerQuestion.Choice.typed(typed) == nil {
                    Text("Enter a complete email address or a phone number with its country code.")
                        .font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                }
            }
            DesktopSection(title: "Or choose yourself") {
                DesktopSearchField(prompt: "Search people", text: $query, focused: $focused, identifier: "owner-search") {}
                    .frame(maxWidth: 420)
                let candidates = people.people.filter { $0.id != current }
                if !people.matches(query: query, context: context) {
                    DesktopLoadingRows(count: 5, style: .people)
                } else if let failure = people.failure {
                    DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                        context?.run { scope in await people.load(query: query, context: scope) }
                    }
                } else if candidates.isEmpty {
                    DesktopEmptyState(symbol: "person.crop.circle.badge.questionmark", title: "No one matches",
                                      message: "Try part of a name, an email address or a phone number, or enter yours above.")
                } else {
                    DesktopRowList(items: candidates) { person in
                        DesktopPersonRow(person: person, sources: []) { choice = person }
                    }
                }
            }
        }
        .disabled(question.saving)
        .task(id: query) {
            guard let context else { return }
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            await people.load(query: query, context: context)
        }
        .confirmationDialog(
            "Are you \(choice?.canonicalName ?? "")?",
            isPresented: Binding(get: { choice != nil }, set: { if !$0 { choice = nil } }),
            titleVisibility: .visible,
            presenting: choice
        ) { person in
            Button("Yes, That’s Me") { save(.person(person.id)) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Your own messages will count as yours. You can change this later on your page under People.")
        }
    }

    private func useTyped() {
        guard let choice = DesktopOwnerQuestion.Choice.typed(typed) else { return }
        save(choice)
    }

    private func save(_ choice: DesktopOwnerQuestion.Choice) {
        guard let context else { return }
        context.run { scope in
            await question.answer(choice, context: scope)
            if case let .saved(personId, name) = question.state { chosen(personId, name) }
        }
    }
}
