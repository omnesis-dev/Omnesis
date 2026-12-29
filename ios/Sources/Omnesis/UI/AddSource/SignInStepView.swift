// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Whatever a running sign-in asks for, drawn from the kind of step and the
/// source's own words.
struct SignInStepView: View {
    let signIn: SourceSignIn
    let providerName: String
    /// The computer the source runs on.
    let machine: String?
    /// The source being signed in to, once it is known.
    let offer: SourceOffer?
    /// What the person should know under the title, such as the account this is for.
    var context: [String] = []
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
            if signIn.isReconnecting {
                AddSourceNote(tone: .warning, text: AddSourceCopy.reconnecting)
            }
            step
            if let status = signIn.status { AddSourceLead(text: status) }
            if let note = signIn.note { AddSourceWorking(text: note) }
            if let problem = signIn.answerProblem { AddSourceNote(tone: .danger, text: problem) }
        }
        .environment(\.signInHeader, SignInHeader(offer: offer, context: context))
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                signIn.readNow()
                Task { await signIn.visit.enterForeground() }
            case .background: signIn.visit.enterBackground()
            default: break
            }
        }
        // The sign-in page opened in another browser ends here too.
        .onOpenURL { signIn.receive($0) }
    }

    @ViewBuilder
    private var step: some View {
        switch signIn.step {
        case .starting:
            providerHeading
            AddSourceWorking(text: AddSourceCopy.starting)
        case .waiting(let message):
            providerHeading
            AddSourceWorking(text: message ?? AddSourceCopy.waiting)
        case .finishing(let message):
            providerHeading
            AddSourceWorking(text: message ?? AddSourceCopy.codeSubmitted)
        case .page(let page):
            SignInPageStep(
                signIn: signIn,
                page: page,
                providerName: providerName,
                machine: machine ?? AddSourceCopy.loopbackMachine
            )
            .id(page.url)
        case .scan(let code):
            SignInScanStep(code: code, providerName: providerName)
        case .code(let question):
            SignInCodeStep(signIn: signIn, question: question).id(question.id)
        case .fields(let question):
            SignInFieldsStep(signIn: signIn, question: question).id(question.id)
        case .widget(let widget):
            SourceWidgetStep(signIn: signIn, widget: widget, origins: offer?.widgetOrigins ?? .init())
        case .unsupported(let title, let instructions):
            SignInStepHeading(title: title.isEmpty ? AddSourceCopy.signInTo(providerName) : title, instructions: instructions)
            AddSourceNote(tone: .warning, text: AddSourceCopy.unsupportedStep)
        }
    }

    /// Stands over a step that has no title of its own.
    private var providerHeading: some View {
        SignInStepHeading(title: AddSourceCopy.signInTo(providerName), instructions: nil)
    }
}

/// What a running sign-in adds to the title of each of its steps, which is the
/// only title on the page.
struct SignInHeader {
    var offer: SourceOffer?
    var context: [String] = []
}

extension EnvironmentValues {
    /// Nil outside a running sign-in, where the page has a header of its own.
    @Entry var signInHeader: SignInHeader?
}

/// The source's own title and instructions above a step.
struct SignInStepHeading: View {
    let title: String?
    let instructions: String?
    @Environment(\.signInHeader) private var header
    @ScaledMetric(relativeTo: .title2) private var iconSize: CGFloat = 32

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let title {
                HStack(alignment: .top, spacing: Theme.Spacing.md) {
                    if let offer = header?.offer { SourceOfferIcon(offer: offer, size: iconSize) }
                    Text(title)
                        .font((header == nil ? Font.title3 : .title2).weight(.semibold))
                        .foregroundStyle(Theme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        // A title of one line stands at the middle of the icon.
                        .frame(minHeight: header == nil ? nil : iconSize)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            if let context = header?.context, !context.isEmpty {
                VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                    ForEach(context, id: \.self) { AddSourceLead(text: $0) }
                }
                .padding(.bottom, Theme.Spacing.sm)
            }
            if let instructions { MarkdownView(text: instructions, bodySize: 15) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A page to sign in on, in a browser.
private struct SignInPageStep: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let providerName: String
    let machine: String

    var body: some View {
        SignInStepHeading(
            title: page.title ?? AddSourceCopy.signInTo(providerName),
            instructions: page.instructions
        )
        if page.waitsOnComputer(comesBack: signIn.comesBack) {
            SignInOnComputer(signIn: signIn, page: page, machine: machine)
        } else {
            SignInHere(signIn: signIn, page: page, machine: machine)
        }
    }
}

/// A sign-in opened on this phone, which goes on by itself once it is through.
struct SignInHere: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    @State var isStuck = false
    @State var isPasting = false
    @State private var goesElsewhere = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        // Pasting has its own button for the page, and there is only ever one.
        if !(isStuck && isPasting) {
            opening
        }
        if signIn.visit.phase == .open {
            AddSourceWorking(text: AddSourceCopy.waiting)
        }
        if signIn.unsentCode != nil {
            if signIn.isSending {
                AddSourceWorking(text: AddSourceCopy.submitting)
            } else {
                Button(AddSourceCopy.tryAgain) { Task { await signIn.sendCaughtCode() } }
                    .buttonStyle(GroupedConfirmButtonStyle())
            }
        }
        if page.acceptsPaste || page.otherWay != nil || !page.ways.isEmpty {
            AddSourceFold(title: AddSourceCopy.notBack, isOpen: $isStuck) {
                SignInWays(title: AddSourceCopy.waysTitle, signIn: signIn, page: page, machine: machine, isPasting: $isPasting)
            }
        }
        if page.finishesOnCollector {
            AddSourceFold(title: AddSourceCopy.signInElsewhere(machine), isOpen: $goesElsewhere) {
                VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                    AddSourceLead(text: AddSourceCopy.loopbackScreenWaits(machine))
                    SignInLink(url: page.url, isMain: false)
                }
            }
        }
    }

    @ViewBuilder
    private var opening: some View {
        if page.route == nil {
            Button(AddSourceCopy.openSignIn) {
                if let address = page.opening {
                    openURL(address)
                }
            }
            .buttonStyle(GroupedConfirmButtonStyle())
            AddSourceLead(text: AddSourceCopy.returnHere)
        } else if signIn.visit.phase == .notOpened || signIn.visit.phase == .closed {
            let isClosed = signIn.visit.phase == .closed
            AddSourceLead(text: isClosed ? AddSourceCopy.pageClosed : AddSourceCopy.pageOpensHere)
            Button(isClosed ? AddSourceCopy.openAgain : AddSourceCopy.openSignIn) {
                Task { await signIn.openPage() }
            }
            .buttonStyle(GroupedConfirmButtonStyle())
        }
    }
}

/// A sign-in whose last page only loads on the collector's own computer. The
/// link can go there, or the last page's address can be pasted here.
struct SignInOnComputer: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    @State var isPasting = false

    var body: some View {
        SignInWays(title: AddSourceCopy.waysToChoose, signIn: signIn, page: page, machine: machine, isPasting: $isPasting)
        if !isPasting {
            AddSourceLead(text: AddSourceCopy.loopbackScreenWaits(machine))
            SignInLink(url: page.url, isMain: true)
            AddSourceWorking(text: AddSourceCopy.loopbackWaiting(machine))
        }
    }
}

/// The ways a sign-in can come back, with the one in use marked. A tap on another
/// way starts the sign-in over at once; pasting unfolds what it needs under the list.
private struct SignInWays: View {
    /// Stands over the list when there is something to choose.
    let title: String
    let signIn: SourceSignIn
    let page: SignInStep.Page
    let machine: String
    @Binding var isPasting: Bool

    var body: some View {
        let options = page.options(
            waitsOnComputer: page.waitsOnComputer(comesBack: signIn.comesBack),
            phone: UIDevice.current.userInterfaceIdiom == .pad ? AddSourceCopy.wayTablet : AddSourceCopy.wayPhone,
            machine: machine
        )
        VStack(alignment: .leading, spacing: Theme.Spacing.lg) {
            AddSourceGroup(options, title: options.count > 1 ? title : nil) { option in
                SignInWayRow(option: option, isPasting: isPasting) { choose(option) }
            }
            if isPasting {
                SignInPasteForm(signIn: signIn, page: page)
            }
        }
    }

    private func choose(_ option: SignInOption) {
        switch option.action {
        case .startOver(let skip): signIn.signInAnotherWay(without: skip)
        case .paste: withAnimation(.snappy(duration: 0.2)) { isPasting.toggle() }
        case .stay, .useComputer: break
        }
    }
}

/// One way in the list. The one in use is not a button: a chevron marks the rows a tap does something for.
private struct SignInWayRow: View {
    let option: SignInOption
    let isPasting: Bool
    let action: () -> Void

    var body: some View {
        switch option.action {
        case .stay, .useComputer:
            row(value: isPasting ? nil : AddSourceCopy.wayCurrent, valueColor: Theme.accent)
        case .startOver:
            tappable(value: option.isPassedOver ? AddSourceCopy.wayPassedOver : nil)
        case .paste:
            tappable(isOpen: isPasting)
                .accessibilityValue(isPasting ? String(localized: "Expanded") : String(localized: "Collapsed"))
        }
    }

    private func tappable(value: String? = nil, isOpen: Bool? = nil) -> some View {
        Button(action: action) {
            HStack(spacing: Theme.Spacing.md) {
                row(value: value)
                GroupedChevron(isOpen: isOpen)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func row(value: String? = nil, valueColor: Color = Theme.textSecondary) -> some View {
        GroupedRow(title: option.title, caption: option.detail, value: value, valueColor: valueColor)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Takes the sign-in's link to another computer.
private struct SignInLink: View {
    let url: String
    let isMain: Bool
    @State private var isCopied = false

    var body: some View {
        if isMain {
            copy.buttonStyle(GroupedConfirmButtonStyle())
        } else {
            copy.buttonStyle(GroupedSecondaryButtonStyle())
        }
        if isCopied {
            Label(AddSourceCopy.linkCopied, systemImage: "checkmark")
                .font(.footnote)
                .foregroundStyle(Theme.success)
        }
    }

    private var copy: some View {
        Button(AddSourceCopy.copyLink) {
            UIPasteboard.general.string = url
            isCopied = true
        }
    }
}

/// Opens the page in the phone's own browser, and takes the address of its
/// last page or the code in it.
private struct SignInPasteForm: View {
    let signIn: SourceSignIn
    let page: SignInStep.Page
    @State private var text = ""
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            if page.finishesOnCollector {
                AddSourceLead(text: AddSourceCopy.lastPageBlank)
            }
            Button(AddSourceCopy.openInBrowser) {
                if let address = page.opening {
                    openURL(address)
                }
            }
            .buttonStyle(GroupedConfirmButtonStyle())
            AddSourceGroup([0], id: \.self) { _ in
                AddSourceTextInput(label: AddSourceCopy.pasteLabel, placeholder: AddSourceCopy.pastePlaceholder, text: $text)
                    .submitLabel(.send)
                    .onSubmit(send)
            }
            Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.proceed, action: send)
                .buttonStyle(GroupedSecondaryButtonStyle())
                .disabled(signIn.isSending || text.trimmed.isEmpty)
        }
    }

    private func send() {
        Task { await signIn.submitCode(text) }
    }
}

extension SignInStep.Page {
    /// The address to open in a browser, when it is one a browser can open.
    fileprivate var opening: URL? {
        route?.opening ?? (SignInAddress.isWebPage(url) ? URL(string: url) : nil)
    }
}

/// A code another app has to scan.
private struct SignInScanStep: View {
    let code: SignInStep.Code
    let providerName: String

    var body: some View {
        SignInStepHeading(
            title: code.title ?? AddSourceCopy.scanWith(providerName),
            instructions: code.instructions ?? (code.title == nil ? AddSourceCopy.linkedDevices(providerName) : nil)
        )
        QRCodeView(payload: code.data, side: 240)
            .accessibilityLabel(code.title ?? AddSourceCopy.scanWith(providerName))
            .frame(maxWidth: .infinity)
        AddSourceLead(text: AddSourceCopy.qrSamePhone)
        if let image = QRCodeImage.make(from: code.data) {
            let picture = Image(uiImage: image)
            ShareLink(
                item: picture,
                preview: SharePreview(code.title ?? AddSourceCopy.scanWith(providerName), image: picture)
            ) { Text(AddSourceCopy.shareCode) }
                .buttonStyle(GroupedSecondaryButtonStyle())
        }
        Button(AddSourceCopy.copyCode) { UIPasteboard.general.string = code.data }
            .frame(maxWidth: .infinity, minHeight: 44)
            .tint(Theme.accent)
    }
}

/// A code the provider sent the person.
private struct SignInCodeStep: View {
    let signIn: SourceSignIn
    let question: SignInStep.Question
    @State private var code: String
    @State private var problem: String?

    init(signIn: SourceSignIn, question: SignInStep.Question) {
        self.signIn = signIn
        self.question = question
        _code = State(initialValue: question.challenge.prefill["code"] ?? "")
    }

    var body: some View {
        SignInStepHeading(title: question.challenge.title, instructions: question.challenge.instructions)
        AddSourceGroup([0], id: \.self) { _ in
            VStack(alignment: .leading, spacing: 6) {
                TextField(question.challenge.title, text: $code)
                    .font(.title3.monospacedDigit())
                    .textContentType(.oneTimeCode)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onSubmit(send)
                if let problem { AddSourceProblem(text: problem) }
            }
        }
        Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.proceed, action: send)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(signIn.isSending || code.trimmed.isEmpty)
    }

    private func send() {
        let code = code.trimmed
        guard !code.isEmpty else { return }
        guard code.matches(pattern: question.challenge.pattern) else {
            problem = question.challenge.patternHint ?? AddSourceCopy.paramInvalid
            return
        }
        problem = nil
        Task { await signIn.answer(question, with: ["code": code]) }
    }
}

/// Values the provider wants typed in.
private struct SignInFieldsStep: View {
    let signIn: SourceSignIn
    let question: SignInStep.Question
    @State private var values: [String: String]
    @State private var problems: [String: String] = [:]

    init(signIn: SourceSignIn, question: SignInStep.Question) {
        self.signIn = signIn
        self.question = question
        _values = State(initialValue: question.challenge.prefill)
    }

    var body: some View {
        SignInStepHeading(title: question.challenge.title, instructions: question.challenge.instructions)
        AddSourceGroup(question.challenge.fields) { field in
            SourceFormFieldRow(
                field: field,
                value: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }),
                problem: problems[field.name]
            )
        }
        Button(signIn.isSending ? AddSourceCopy.submitting : AddSourceCopy.proceed, action: send)
            .buttonStyle(GroupedConfirmButtonStyle())
            .disabled(signIn.isSending)
    }

    private func send() {
        problems = question.challenge.fields.reduce(into: [:]) { problems, field in
            let value = (values[field.name] ?? "").trimmed
            if field.required, value.isEmpty {
                problems[field.name] = AddSourceCopy.paramRequired(field.label)
            } else if !value.isEmpty, !value.matches(pattern: field.pattern) {
                problems[field.name] = field.patternHint ?? AddSourceCopy.paramInvalid
            }
        }
        guard problems.isEmpty else { return }
        Task { await signIn.answer(question, with: values) }
    }
}

/// A sign-in that did not go through, and what can be done about it.
struct SignInFailedView: View {
    let problem: SourceSignIn.Problem
    let canChangeCredentials: Bool
    let host: any SignInHost

    var body: some View {
        AddSourceNote(
            tone: problem.isDeclined ? .neutral : .danger,
            title: problem.message,
            details: [problem.remedy, problem.wait.map(AddSourceCopy.tryAgainIn)].compactMap { $0 }
        )
        if canChangeCredentials {
            Button(AddSourceCopy.enterAgain) { host.changeCredentials() }
                .buttonStyle(GroupedConfirmButtonStyle())
            Button(AddSourceCopy.signInAgain) { host.retrySignIn() }
                .buttonStyle(GroupedSecondaryButtonStyle())
        } else {
            Button(problem.isDeclined ? AddSourceCopy.tryAgain : AddSourceCopy.signInAgain) { host.retrySignIn() }
                .buttonStyle(GroupedConfirmButtonStyle())
        }
    }
}
#endif
