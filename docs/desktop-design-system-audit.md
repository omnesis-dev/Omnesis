# Desktop design verification audit

Read [the design system](desktop-design-system.md) for the actual component and token conventions.

This ledger separates implemented presentation from measured evidence. A test or
preview's existence does not establish that its current implementation passed.
Keep all application behavior, required setup, permission repair, authorization
and explicit confirmation semantics intact while changing presentation.

## Evidence levels

- Logic tests check token resolution and meaningful behavior without claiming a rendered window.
- Component rasters check composed content; they do not establish visible native chrome or active controls.
- Owned window captures require the exact app/window owner, real geometry, current appearance and active-state assertions.
- External UI and assistive technology checks establish keyboard and VoiceOver behavior separately.

A failed capture remains a failure. Do not replace it with a component raster,
remove foreground assertions, widen functional deadlines or infer permission or
session causes from a capture error.

## Current refinement evidence

The native application and both test products compiled at source
`778549e850ab4bc30710959b9b8102ab9306a4d9`. Its local hosted run executed
410 methods with 165 failures, three of them unexpected. These comprised 161
active-window assertions, Return readiness, document paragraph containment and
pixel mapping, and a source-settings key-readiness timeout. These remain failed checks.
The external suite executed seven methods with one intentional diagnostic skip
and six assertions failing across two menu methods and the Welcome audit.

The ordinary cold Storage mount passed through its real HTTP connection,
including the recordings-review GET and required notice. The original minimum
Settings fixture also satisfied its exact seven-GET contract; its fourteen
activity assertions still failed. This verifies the notice lifecycle correction
without qualifying those inactive captures. A new mounted restore-result
regression drives the public restore flow through scripted bridge replies. It
executed in both appearances: the actual review GET, full copy and control
containment passed. Its proposed viewport differed from the production view's
declared 680-by-650-point size, and its activity assertions failed. The corrected
fixture uses that declared size. Model and retention explanations now sit with
their existing actions. The corrected fixture passed its size, full-copy,
control containment, model-action order, HTTP and context checks in both
appearances; its two active-window assertions still failed. Both original
images were inspected. This test does not establish encrypted restore or
native startup authority.

The document failure was visible in the original image: a 680-by-138-point
sheet exposed its title but clipped the loaded paragraph below its 40-point
viewport. Direct content-height observation replaces the preference relay,
retaining natural compact sizing and the 360-point maximum. The unchanged
Search regression then completed its paragraph containment, pixel mapping,
rendering and dismissal checks: its captured sheet was 680 by 212 points with
a 114-point body viewport and the complete paragraph visible. Its two
active-window assertions still failed. The full reader matrix and active
qualification remain open; no settling wait or containment assertion was
removed.

The coherent Core fixture correction passed all 351 cases in 92.238 seconds,
including intentional parent termination, cancellation, reader ownership,
sampler output and runtime/snapshot lease tests. Already-stopped launched
Foundation processes supply termination metadata instead of entering another
unbounded wait. Live cleanup keeps bounded exit observations and retains
uncertain owners and readers. This qualifies the tested Core source, not every
platform or the underlying Foundation stall cause.

The Welcome audit records the element behind every issue. On Apple silicon it
reported four, all window chrome rather than Welcome content: an inner group of
the zoom button with a parent/child mismatch, the application's Touch Bar
without a description, and two unnamed groups, the SwiftUI window host around
the whole content and its title-bar strip. The plain AppKit control window,
now audited on both architectures, reports the first two identically. Naming
the outermost product view only nested a new group inside the unnamed host, so
the host is outside the app's view tree. The audit tolerates exactly these four
signatures (`PlatformChromeAuditIssue`), records each as a platform issue, and
still fails on any other issue; the AppKit control tolerates only the two it
reproduces. That the two SwiftUI groups are platform behaviour rests on this
evidence, not on a SwiftUI control window. Menu failures still require
further focus and event qualification. Visual acceptance and the final affected
gate remain open.

## Unqualified follow-ups

The XCUITest bundle runs on the Apple silicon desktop job only. On the hosted
Intel runner, every UI query times out before reaching any window, the plain
AppKit control included, so the Intel job builds the app and runs every hosted
test without its UI tests, and the Intel external AX diagnostic keeps running
without failing the run.

Sheets that carry native toolbars (Source Settings, Add a source, source repair,
move and access setup) now size to an ideal height that may shrink. On the
hosted 1024×768 display, the Source Settings sheet was capped at the screen's
677 pt while its content stayed a fixed 650 pt, which clipped the title and the
Done bar; on a larger display the same sheet measured fully inside.
`SourceSettingsSheetLayoutTests` measures the title and Done inside the real
sheet in both appearances; the short-display result rests on hosted CI.

Search now preserves the gateway's typed human error message, distinguishes an
unauthorized connection from a missing search grant, and uses a content-free
fallback for unknown errors. The two mounted HTTP regressions in
`DesktopSearchFailureTests` cover error copy, explicit retry and library
replacement. With identical test bytes they fail against the previous Search
projection (each waits for the human message after the request was sent, and
times out) and pass against the current one. A failing run now reports its
phase and whether the caught error was a wait timeout, because XCTest can
surface a later `Gestures.GesturePhaseQueue` teardown error instead.

A Search error now replaces the results area in its own scroll view instead of
sitting above an empty results list. `DesktopSearchLongErrorLayoutTests` serves
a 40-line gateway message at the 860×600 Library minimum. In the light
appearance it measured the message overflowing and wrapping without horizontal
scrolling, starting inside its viewport below the query field, reaching its end
by scrolling, and the query field and Search button staying in place. The
captures, the dark appearance and the explicit retry did not run: the session
was locked, and screen capture refused to start. Visual acceptance of the long
error remains open.

Caller-only session observations compiled and serialized their documented
Boolean fields in an unchanged document capture. The inquiries succeeded, while
the original two activity assertions failed. These fields do not prove a lock,
permission or activation cause. The final combined source still requires the
affected gate; the interrupted validation run is not a passing gate. Long Search
error reachability also needs an actual rendered measurement before any layout
fix or acceptance claim.

## Earlier measured checkpoints

Preceding source `624b6cda49f34272c25403f0fcf4f51c0747aab0` passed all 351
portable Core cases on hosted ARM. The application suite executed 405 methods;
four methods failed with 18 assertions. Ten assertions came from two newly added
accessibility contrast fixtures targeting detached AppKit view wrappers rather
than represented cells. Six came from the new minimum Settings containment
helper, and two from the new Escape fixture's Done-button frame check. The
whole application suite remains failed.

The original eight-state AI form method passed. All sixteen native top/end
images and their ownership receipts were inspected: fresh controls fit and
restored forms expose lower provider controls through real scrolling. The
contrast variants use an injected preference, not an observed OS setting or a
numerical contrast measurement. Its separate production-form metadata case
observed both pickers with native static-title associations in Light and Dark.
The component images were inspected separately. The contrast-fixture correction
mounts real controls and checks their represented cells, preserving role,
unique identity, explicit-label authority and selected-value rejection. Its
earlier local execution failed before querying any cell role: its cached facts
showed a visible mounted window without an active app or key window.
The correction removes focus prerequisites only from these
read-only metadata fixtures, retaining exact mounted control/tree identity,
positive frames, title authority, role checks and deadlines. Capture and keyboard
readiness are unchanged. All four corrected focused metadata methods passed at
source `45e9718d125e7160a4a41af3ca869b814cd1b6c7`. This establishes those mounted
native-name contrasts, independently of active-window or keyboard qualification.

The current phone matrix passed all sixteen cases. All sixteen native images
were inspected: every active or many-device case contains the complete QR and
quiet zone, and all four issuance-error cases now show the rendered error
initially. That error is a generic Swift failure: the fixture derives its
expectation from the same nonlocalized error enum instead of requiring the
server explanation. Long server-message presentation therefore remains
unverified. The follow-up displays the typed human error envelope, retains
existing safe local and security guidance, and uses an operation-specific
fallback for raw or unknown failures. Both new owned HTTP methods passed,
covering human envelopes, safe fallbacks and security refusals. The independent
long-message matrix subsequently executed. Its four error images were inspected:
the actual long message starts in the initial clip, with the header and footer
intact and continuation available through scrolling. Their active-window receipts
failed; these images remain unqualified. Eight current long account-move
images were also inspected: the complete move
consequence is initially visible, including the paused notice in all four
paused-source cases. These results qualify only the rendered fixture sizes and
states, not physical phone scanning or the entire Devices workflow.

All four local/remote access component images were inspected. Remote recovery
names the collecting computer without local macOS app-attribution instructions;
local recovery retains the warning and repair controls. No actual permission
grant or native-window qualification is claimed by this component fixture.

Twelve current minimum Settings native captures were inspected: General,
Privacy and AI at their initial and end positions in both appearances. Required
startup guidance, full privacy explanations and lower form actions are visible
or reachable through the real scroll surface. Native tabs occupy titlebar
chrome outside the content layout rectangle. Checking those tabs against the
body-only rectangle is incorrect; the follow-up uses the exact owned window
frame for tabs and retains all body, clip, screen-fit and scroll assertions.
The six generic failures did not record individual frames, so attributing all
six to that call remains an inference until the correction passes. A separate
minimum fixture now covers Backups, Memory and Storage through their real HTTP
reads and native tabs. Backups intentionally retains the lower recovery
service’s genuine unavailable-runtime state; it does not claim a working local
recovery catalogue. All twelve additional top/end images were inspected alongside
twelve new General/Privacy/AI images. No further clipping defect was observed,
but every receipt failed activity and on-screen requirements. The expanded
Settings test also found that the initial recordings-review GET never arrived.
That assertion remains intact. The prepared correction moves the notice's
existing lifecycle onto its caller's nonempty Form or verified restore-result
container, keeping a hidden notice absent from the Form's rows and retaining context and
cancellation guards. The first isolated cold-mount attempt compiled but never
launched its test app. The later request-delivery result and remaining
restore-container geometry requirement are recorded above.

All five ordinary external UI methods passed on current hosted ARM. A separate
current Intel comparison passed its standard AppKit and Omnesis queries in one
method (48.868 seconds). This does not replace the Intel product suite or explain
the preceding source’s timeout. The hosted Escape method reached its guarded key events, retained the busy sheet and
completed dismissal, but failed both Done-frame containment assertions. Its
local run instead stopped before sending any key event because the attached
sheet did not become the key window. These are distinct failures; neither
establishes a permission, signing or session cause. Bounded observations retain
all event authority and readiness requirements. A separate Return fixture sends
one local key event through the actual focused composer and requires exactly
one scripted HTTP submission and completion. Its first native attempt failed at
an unidentified readiness predicate; no successful key dispatch is established.
A separately named external Welcome test now invokes Apple's native
[accessibility audit](<https://developer.apple.com/documentation/xcuiautomation/xcuiapplication/performaccessibilityaudit(for:_:)>)
for sufficient descriptions, parent/child relationships and actions. It requires
the actual incomplete Debug app's Welcome and runtime refusal, without starting
setup, suppressing issues or changing system settings. Execution is pending;
this narrow audit does not establish VoiceOver interaction or whole-app
accessibility. The subsequent external runner failed to initialize automation
before running any audit or product UI method; no specific operating-system,
permission or signing cause was established. VoiceOver remains unverified.

The subsequent hosted application run executed 409 methods with 164 failures:
158 active-window assertions, five unexpected readiness errors, and the missing
recordings-review GET assertion. Those failures remain explicit. All 28 selected
Settings and long-error images were inspected with receipts that failed activity
checks; apparent layout fit does not establish successful native qualification.

At source `624b6cda49f34272c25403f0fcf4f51c0747aab0`, local full unit,
typecheck and lint jobs passed. Both selected E2E phases passed: 97 files with
394 cases, then six serial files with 91 cases. The affected coordinator returned
143 independently of those passing child jobs, so this is not a complete
affected-gate pass; the final coherent source still needs its own gate.

The current package attempt passed compiled staged encrypted analytics restore
and the raw runtime smoke. Assembly returned, but assembled-runtime smoke did
not return before the existing command deadline. Whole package qualification
remains failed. A separate analytics cache now retains verified engine code
outside disposable package scratch, with owned canonical private directories,
same-device checks and guards against either overlap direction. Every package
still performs full qualification. Five focused script suites passed all 125
cases, including real temporary-filesystem retirement, verification, fresh
staging and tamper refusal. Modeled native headers in that regression are not an
executed database engine; a real warm-cache package result remains pending.

The cancelled Intel Core run last recorded a parent-kill fixture entering process
join; its exact blocking cause remains unknown. Source inspection independently
found that the fixture's replacement worker lacked its own cleanup owner. The
corrected fixture registers and drains that exact replacement. Its safe control
failed the intended two assertions and completed teardown; the corrected case
passed on ARM. A later full Core attempt reached its existing command deadline.
Its retained lifecycle callback named the controller/exclusive-erase case, and
an owned XCTest stack sample located asynchronous fixture teardown inside
Foundation's unbounded process wait. This is a distinct case from the replacement
worker regression; the underlying Foundation stall cause remains unproved.
The general fixture join now uses its existing strict five-second asynchronous
drain to observe the same launched Foundation object's exit before reading its
termination metadata or retiring readers. Timeout and cancellation retain the
unconfirmed fixture. The focused controller case passed. All 351 cases then
executed, with two assertions failing in one positive sampler control: sampling
started but produced no report before its existing deadline. That whole Core
verdict was failed; the later coherent Core run passed as recorded above. Intel
qualification of the fixture correction remains pending.

These are scoped results. The complete Settings family, display-scale, pointer,
keyboard, VoiceOver, system accessibility preferences and installed-app
qualification remain open. Only the separately recorded documentation acceptance
item is complete.

## Acceptance ledger

The rows below distinguish partial component evidence from final acceptance. Update
individual rows with exact source, test result and inspected artifact evidence;
do not mark the ledger complete from a passing subset.

| Area                                           | Required evidence                                                      | Useful existing fixture families                                               | Current verification                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 1. Objective                                   | Whole native redesign preserving behavior                              | DesktopTheme; DesktopRenderTests                                               | Implemented; partial component evidence; acceptance open                                                    |
| 2. Overall design philosophy                   | Quiet native productivity aesthetic                                    | Native NavigationSplitView/Form/Settings/NSMenu                                | Light/Dark components inspected; native shell open                                                          |
| 3. Scope and implementation constraints        | Inspect/reuse architecture; presentation-only changes                  | Native view and AppKit adapter inventory with shared adaptive foundations      | Source reviewed; full behavioral gate open                                                                  |
| 4. Color philosophy                            | Neutral semantic palettes; System default, Light/Dark live updates     | DesktopAppearance, adaptive DesktopTheme and owned-window adapter              | a0c7 palette and live appearance tests passed; full native matrix open                                      |
| 5. Surface hierarchy and visual depth          | Four restrained surface levels                                         | DesktopCardStyle/DesktopGroupBoxStyle                                          | Component hierarchy inspected; native materials open                                                        |
| 6. Native macOS window integration             | Native chrome/toolbars/materials and native controls                   | DesktopOwnedWindowChrome; minimum-library/settings; hosted sources/resize      | a0c7 minimum Library and fitted Settings window checks passed; full matrix open                             |
| 7. Sidebar design                              | Compact integrated sidebar/neutral selection/modest brand              | DesktopRootView.libraryNavigation; ready-sidebar                               | Source and row presence checked; native painting/selection open                                             |
| 8. Main content layout                         | Content-specific widths and responsive margins                         | Shared reading/form width tokens; onboarding and native settings layouts       | Empty Ask composition passed; full layout matrix open                                                       |
| 9. Typography system                           | System semantic typography, restrained weights, readable metadata      | System fonts throughout; literal-font inventory                                | Terms wrap and three-state heading regression passed; full type matrix open                                 |
| 10. Spacing system                             | 4pt spacing + meaningful grouping and density                          | VStack/HStack/Form existing primitives                                         | Representative component spacing inspected; remaining states open                                           |
| 11. Corner radius system                       | Small consistent radii; native shapes                                  | DesktopButtonStyle, grouped sections and shared Radius tokens                  | Component radii inspected; native window and 2× open                                                        |
| 12. Borders, separators and shadows            | Subtle borders/separators/shadows, sharp1x/2x                          | Card stroke1/2; native chrome test framework                                   | Logical focus contrast corrected; complete native focus proof open                                          |
| 13. Iconography                                | SF Symbols/brand asset consistent sizes; labelled icon controls        | BrandAssetTests; MenuBarImageTests; toolbar identifiers/help                   | Brand/components inspected; full native input proof open                                                    |
| 14. Buttons                                    | Primary/secondary/ghost/destructive coherent control states            | DesktopButtonStyle; existing action tests                                      | a0c7 Light/Dark action, disabled and input-focus checks passed; full state matrix open                      |
| 15. Inputs and form controls                   | Native neutral inputs/labels/errors; focus                             | Native TextField/SecureField/Picker/Toggle; SourceSetup/Connections tests      | Onboarding label/action cases passed; complete input state matrix open                                      |
| 16. Composer and large text entry components   | Refined bounded composer; stable multiline/focus/readability           | AskView; ChatLayoutTests; AskState; HostedChatFlow; Intents                    | Empty Ask Light/Dark composition passed; active chat open                                                   |
| 17. Empty states                               | Intentional factual empty states                                       | Render ask/search/devices/sources empty; ContentUnavailableView                | Representative empty states inspected; full state matrix open                                               |
| 18. Lists and rows                             | Shared scanable rows; subtle hover vs selection; keyboard actions      | Native List sources/devices/search/history; source policy tests                | Selected source states exercised; keyboard/hover/selection open                                             |
| 19. Cards and grouped content                  | Selective cards/flat settings                                          | GroupBox globally DesktopGroupBoxStyle                                         | Flat sections inspected; native material integration open                                                   |
| 20. Settings and configuration interfaces      | Orderly native settings, actual options retained                       | SettingsView7tabs; minimum-settings; prerequisite-order tests                  | a0c7 fitted Settings native tabs, scrolling and repair checks passed; full settings matrix open             |
| 21. Status indicators and feedback             | Compact factual status/errors/progress; important requirements visible | SetupBanner/StoreRefresh/PrerequisiteMonitor/SourceHealth tests                | Representative truthful states inspected; full error/progress matrix open                                   |
| 22. Popovers, menus and dialogs                | Native popovers/menus/dialogs, safe defaults                           | omnesisSheet; NSOpenPanel/NSSavePanel; StatusMenuTests; restore/recovery flows | Recovery/removal components inspected; true sheet geometry open                                             |
| 23. Interaction state system                   | Reusable rest/hover/pressed/selected/focus/disabled/loading/error      | DesktopButtonStyle; native List/Form; source actions                           | a0c7 Light/Dark mounted action/input-focus checks passed; pointer/pressed/full keyboard open                |
| 24. Animation and motion                       | Purposeful motion; respect Reduce Motion                               | No explicit animation/withAnimation/scaleEffect in current product inventory   | Source reviewed; native accessibility preferences remain open                                               |
| 25. Responsive desktop layout                  | Resizable desktop, min/typical/wide/fullscreen and scale resilience    | 860x600 minimum Library;720x600 fitted Settings; Ask resize; source sheets     | a0c7 minimum Library/fitted Settings passed at1×; full minimum/resize/fullscreen/2× matrix open             |
| 26. Accessibility                              | AA contrast; VoiceOver/keyboard/system a11y, noncolor state            | desktopContrast env; ask-increased-contrast; AX driver/action tests            | a0c7 logical role contrast passed; representative calibrated helper AA; full rendered/assistive checks open |
| 27. Brand identity                             | Existing brand; limited accent and no visual cliches                   | Vector OmnesisMark/MenuMark BrandAssetTests                                    | Unboxed light/dark template inspected; native sidebar open                                                  |
| 28. Design system architecture                 | Simple centralized reusable design primitives                          | Theme/Controls/omnesisSheet/NativeChrome existing seams                        | Shared foundations implemented and source-reviewed                                                          |
| 29. Design system documentation                | Practical implementation-specific docs                                 | macos/README.md and docs/desktop.md                                            | Independent documentation/source audit passed; whole-app conformance open                                   |
| 30. Component previews and visual verification | Development-only previews of needed variants/states                    | DesktopDesignPreviews shared-control variants plus root/source/server previews | Partial component rasters inspected; full verification matrix open                                          |
| 31. Performance and implementation quality     | Responsive native implementation, efficient scroll, no heavy effects   | Native List/LazyVStack; Ask scroll ownership tests; NSViewRepresentable seams  | Source reviewed; full-state responsiveness remains open                                                     |
| 32. Visual anti-patterns to eliminate          | Remove listed visual anti-patterns without hiding functionality        | Theme/Root/Card/Controls/font/color inventory                                  | Neutral components inspected; native shell acceptance open                                                  |
| 33. Reference mockup interpretation            | Interpret reference as aesthetic only                                  | Existing destination6/settings7 and real provider metadata                     | Reference used without adding mockup-only features                                                          |
| 34. Implementation approach                    | Audit→foundations→shell→components→all screens→verify→docs             | This baseline inventory and semantic native tests                              | Audit/foundations/shell/screens implemented; verification ongoing                                           |
| 35. Acceptance criteria                        | All acceptance categories fulfilled with honest evidence               | Existing source/test apparatus, current activation diagnosis                   | Not accepted; measured gaps remain                                                                          |
| 36. Design decision-making principles          | Correctness/native/a11y before minimalism                              | Required setup, permission repair, saved artifact/consent tests                | Behavior-preserving source review complete; full gates open                                                 |
| 37. Expected final deliverables                | Implemented result and concise final proof/limitations/docs            | Implemented redesign and this scoped evidence ledger                           | Implemented; final delivery pending complete evidence                                                       |

## Current source and execution order

Adaptive semantic colors, the System/Light/Dark preference, shared type/spacing/
radius/control tokens and shell migration are implemented. The independent
palette oracle uses appearance-specific expected values rather than reading
expected colors from production tokens. The renderer isolates preferences and
invokes callbacks exactly twice for explicit light and dark; System transitions
are separate tests. Scoped results below do not establish whole-app acceptance.

Suggested admitted hosted selectors, in this order:

1. `DesktopDesignSystemTests`: independent palette rejection, role contrast,
   private preference updates, inherited System transitions and owned control semantics.
2. `DesktopColorReferenceTests`: native/SwiftUI bitmap and whole-window pipeline
   calibration, including black/white/ink, alpha and wrong-input rejection.
3. `DesktopRenderTests`: application shell, welcome/setup, empty Ask, fitted main
   and settings windows, mandatory repairs and existing error states.
4. `DesktopSourceSetupTests`, `CollectionAccessFlowTests`,
   `DesktopConnectionsTests`, `NearbyConnectionTests`: real source/permission/
   approval/error flows, including provider-owned guide states.
5. `DesktopHostedChatFlowTests`, `DesktopAskStateTests`,
   `DesktopSearchDocumentTests`, `DesktopIntentsTests`: populated conversation,
   scrolling, sources/documents, focus and preserved no-auto-send behavior.
6. Settings-specific recovery/restore/update/storage/model and status-menu
   suites, followed by the full affected gate and external UI/assistive checks.

Selectors describe scope, not authorization to bypass admission, prerequisites,
source freezing or full affected validation. Rendered active-window failures
remain separate from logic checks and cannot be treated as visual acceptance.
All required screen families and unperformed preference/display/keyboard/
VoiceOver checks remain in the ledger even if an early selector passes.

## Measured results and remaining gaps

### Scoped a0c7 Intel CI results

The Intel job for source `a0c7f4ba22b4607090bb9f64bd179f12eb30c954`
(run 46084092859, job 140789895107, artifact 15241483487) completed all seven
`DesktopDesignSystemTests`, both `DesktopColorReferenceTests` and all 26
`DesktopRenderTests` methods successfully. These terminal results supersede the
earlier local capture failures described below for those exact method scopes;
they do not erase the failures in those earlier runs.

The foundation checks prove the independent palette oracle, logical role contrast,
private preference changes on the same window, live inherited System changes,
explicit preference isolation, and mounted controls in both appearances. Actual
native accessible actions, enabled/disabled roles, owned text-editor focus,
multiline containment and separate adjacent actions passed. This is not complete
keyboard traversal, pointer-state or VoiceOver qualification.

Owned receipts for `design-controls`, `design-multiline-controls`,
`minimum-library` and `minimum-settings` in both appearances record successful
image writing, exact window/process ownership, active/key/frontmost status,
on-screen presence and matching canvas. The minimum Library and fitted Settings
checks retain native chrome/control containment, required-repair reachability,
and actual Settings tab actions and form scrolling. The eight native-window images for these four paired cases were inspected:
focused filled input, enabled/disabled buttons, naturally wrapped multiline row,
ordinary minimum Sources and fitted Settings with readable tabs and reachable
repair actions. Their chrome is active in the receipts and visible in the images.
This inspection is limited to those artifacts. The color-reference receipt
records backing scale 1 and validates both cache and native-window samples.
The increased-contrast Ask case remains component evidence, as its capture scope
explicitly states; it does not establish OS preference or full-screen qualification.

These results belong to the a0c7 source, not subsequent follow-ups. At the later
reviewed revision, Theme, Appearance, tokens, renderer and the three suites remain
byte-identical; Controls adds only textual Link presentation. At that checkpoint,
new Link, error, startup, source-picker, scroll and intent follow-ups had not yet
been validated. The next subsection records their later scoped results.
The subsequent section-inset and dialog-spacing migration uses existing shared
tokens, and the General form keeps the Appearance picker's persistent label
without repeating it as a section heading. These presentation refinements also
require inspection of their own rendered output.
The same Intel job contains one Core failure, four other hosted failures and five
external-UI failures. It is not a full native pass. Full screen/state/display-scale,
keyboard/VoiceOver, pointer and packaged-app acceptance remain open.

### Scoped 0b23 follow-ups

Source `0b23cac0acf1b87596b50ee38b7f3eb428a0cded` executed in Intel job
140821414762 of run 46094023828 (artifact 15244176021). All 14 onboarding UX,
14 automatic-startup and 50 source-setup methods passed. The inspected 26
component images (13 Light/Dark pairs) show distinguishable textual links, error explanations before
retry, factual historical-source guidance without an empty picker, and startup
action hierarchy. These are component and mounted-control proofs, not packaged
permission or whole-window qualification.

Inspection also found that checking and unavailable startup states still used
copy implying startup was disabled or unapproved. Their correction retains the
required prerequisite while describing its status as unverified; the revised
copy and explicit per-status expectations await new native verification.

Both gesture-driven scroll cases and one retired-context intent case still
failed; the no-wheel streaming control passed across its complete size/growth
matrix. Gesture receipts show live scrolling continued after the fixture's
packet-delivery checkpoint. Preparation now requires the owned live-scroll end
within the existing deadline, retaining the subsequent physical assertions.
The intent diagnostic identifies a readiness-predicate deadline, not an HTTP
timeout; further fixed-label clause facts retain its original checks. These
follow-ups need execution before any failure is considered resolved.

The Intel Core suite passed all 334 tests, while its hosted suite had three
failed methods and all five external UI queries failed. This remains a failing
native job; neither successful components nor Core establish full acceptance.

Additional source and device actions now carry contextual accessibility names.
Reauthentication names its already-resolved reporting computer, including a
single legacy report without a device ID; ambiguous reports gain no inferred
repair action. Source settings binds Escape to its existing Done action while
retaining the busy guard. The subsequent Intel source-health and source-setup
suites passed, including the mounted contextual repair actions. Physical Escape
and VoiceOver behavior remain unverified.

The automatic recovery-copy confirmation now bounds its variable details in a
scrolling area while retaining compact short content. The heading, explicit
consent and original actions stay outside that area. New actual-window fixtures
exercise compact and long valid previews, the native scroll extent, reachable
footer controls and consent without removal. The subsequent attached-sheet
execution and inspected captures are recorded below; the ordinary fixture's
viewport correction still needs execution.

Runtime interaction sheets also bound long messages and choices while keeping
comparison codes beside their original warning and approval. The existing Cancel
and browser-completion actions stay reachable. Compact, long and code-only body
fixtures use the production presenter in both appearances. Their code compiled;
native execution and capture inspection remain pending.

Recovery protection bounds its variable states and full errors while keeping
the heading and existing dismissal action visible. Recovery code masking,
save confirmations, expiry and cancellation guards remain intact. Eighteen
paired cases mount the actual recovery view through the shared sheet wrapper
with status requests disabled. These qualify neither the production root's
status request nor file dialogs or runtime cancellation. Their code compiled;
native execution and capture inspection of this follow-up remain pending.

Account-move consent keeps a compact heading and fixed actions, with complete
account, destination and permission details in a bounded scrolling body. The
move action's accessible name includes the destination. Sixteen paired wrapper
cases cover long names and access requirements, enabled and paused sources,
busy controls and keeping the current connection without dispatching a move,
at Library and fitted Settings parent sizes.
Their code compiled; native execution and capture inspection remain pending. These
fixtures do not qualify source discovery or the production setup presenter.

Phone pairing keeps its title and Done/Create actions outside bounded variable
content. Sixteen paired wrapper cases cover compact, active-code, large-roster
and issuance-error states at Library and fitted Settings sizes. The cases use
an owned HTTP fixture and require the issued code's withdrawal after Done;
they do not qualify real phone redemption or Devices navigation. Their code
compiled; native execution and capture inspection remain pending.

Removal keeps the current state's actions outside bounded details. Erase-mode
plan matching, confirmations and system cleanup guards are unchanged. Sixteen
paired wrapper cases cover compact states, complete long errors, completed
removal and pending key cleanup at Library and fitted Settings sizes. The cases
never invoke removal, Login Items changes or Trash. Their compilation, native
execution and capture inspection remain pending.

The subsequent Intel run passed all 338 Core tests and both physical-scroll
cases after the completed-gesture precondition. Its production-attached recovery
copy test passed; four owned compact/long Light/Dark sheet captures were
inspected with matching active, key, frontmost and on-screen receipts. These show
the bounded details with consent and actions outside the scroller. The ordinary
window fixture failed eight viewport assertions by shrinking to the dialog's
natural height. Its test-only host now keeps the requested outer viewport,
with the original assertions and privacy regressions preserved; execution of
that correction is pending. Intent and external accessibility failures remain
unresolved, so this is not a passing native job or complete design acceptance.

Draft action callbacks now bind their observed context and request before
changing the chat or consuming a queued action. Eight non-window cases use the
actual production handler and real Store/Router/Chat APIs, with refused HTTP and
runtime startup disabled. The old-behavior control executed all eight cases:
five stale-callback cases failed with 23 assertions while three valid cases
passed. The fixed snapshot passed all eight, with zero failures or skips
(510.1s queue wait / 297.6s run; test suite 0.248s). These are non-window state
results, including execution under a reported screen shield.
This addresses stale observed identities; it does not establish the cause of
the mounted retired-question mismatch or an outgoing view's lifetime ownership.

The document reader keeps its full selectable title and content in one bounded
reading surface, with loading/error feedback before the title and Done/Open
original outside the scroller. Sixteen real-HTTP wrapper cases cover short,
long, error and held-loading states in both appearances and parent sizes;
initial status and final title-line geometry are explicit assertions. At
`619d367ae`, the Intel hosted document-reader method passes all sixteen cases.
All sixteen owned-window state receipts confirm the expected appearance and
active, visible owner; eight representative Light/Dark images were inspected
for the short, long, error and loading states at the narrower parent size.
These establish the attached reader wrapper, not navigation from Search,
physical keyboard or VoiceOver behavior, or complete design acceptance.

### Current hosted qualification findings

At `619d367ae`, Intel completes all 342 portable Core tests successfully. The
hosted application run executes 390 methods and fails six: the retired-question
intent case, four sheet layout methods and the runtime prompt layout method.
Four sheet fixtures allow their placeholder parent content to shrink to its
natural text size. Their explicit test-parent size corrections retain the
original geometry and containment assertions. The prompt fixture queries an
identifier that differs from its decoded final choice identifier; the corrected
query uses that real choice. Corrected native execution remains outstanding.
The phone method also throws a timeout whose boundary remains unlocalized;
the parent-size correction does not establish that timeout is resolved.

The same Intel source passes
`DesktopHostedChatFlowTests.testActualAskControlsStreamCompleteAndCancelThroughHTTP`
(15.263s). Five native window captures were inspected: completed Light/Dark,
minimum-size Dark, held streaming, and the source inspector open at minimum
size. They show the neutral composer, readable bounded conversation, real stop
control and a separate readable source column. Earlier messages can be above the
scroll viewport; a cropped top message in a scrolled capture does not establish
lost content. This is scripted HTTP and mounted-window evidence, not installed
account enrollment or complete interaction/accessibility acceptance.

Six additional native window images were inspected independently and by the
implementation reviewer: the Setup sidebar, minimum-size Sources window and
General settings tab in Light/Dark. Their owned-window receipts confirm active,
visible captures. The neutral surfaces, original modest brand and compact
native navigation are coherent in these fixtures. The settings pair contains
different repair ordering and is not an independently reset state matrix; it
also does not cover the other settings tabs. Native sidebar chrome is provided
by NavigationSplitView rather than a custom bordered container.

The mounted intent case reproduced separately with all control requests
returned, its pending request consumed and its current composer empty. Its
synthetic predicate-deadline error was not an HTTP timeout. Ask now resolves
its context outside the state-owning content and gives that content an immutable
context and matching identity. This prevents an outgoing chat from re-reading a
successor context and consuming its draft. The unchanged mounted retirement
scenario then passes (4.896s), including current-question retention after the
retired request completes. Both runs compile and execute the real view; no
assertion or functional deadline was relaxed. This establishes the selected
regression, not the complete intent, chat or accessibility matrix.

The external accessibility control fails its first standard AppKit label query
before querying Omnesis. No successful external control result or specific
permission, signing, lock-state or operating-system cause is established. The
ARM job reaches its overall timeout during portable tests. Its last lifecycle
callback names a data-lease test, but a last callback does not establish an
exclusive active operation or its cause. The retained Node sample belongs to a
fixture process, not the test process. Neither native job is a complete pass.

A later full Core run completes all 342 cases but fails the existing positive
sampler control at its fixed deadline (82.2s queue wait / 294.3s run). The
sampler is physically joined after termination; its empty output does not
identify the collection or reporting boundary. The controller case passes
(2.770s), both native operation-selection checks pass, and both retained
operation journals reach teardown return. Their final records lack a case
identity, so individual journal attribution is not inferred from sequence counts
or durations. The failed Core run remains failed and under investigation.

### Source follow-ups and earlier local evidence

A further inspection of the retained Light/Dark native test artifacts identified
four presentation corrections: historical sources show a factual empty state
instead of an empty computer picker; textual links use the semantic accent and
an underline; onboarding errors explain the failure before the retry action;
and background repair promotes retry only after startup is observed enabled.
The corrections retain native link activation, existing authorization checks
and explicit setup actions. Regression cases exercise the actual mounted
controls, including disabled links and both appearances. Their executed scope
is recorded above; later copy and spacing refinements remain unverified.
These additions do not establish complete visual acceptance.

Scroll-target observations and a bounded intent-retirement failure journal
distinguish outstanding native test failures without changing production scroll
decisions, relaxing assertions or extending deadlines. The intent fixture also
waits for its existing owned-editor focus condition before asserting readiness.
These are diagnostic and test-observation changes, not evidence that the
underlying native failures have been resolved.

The app and hosted test bundle compiled for the scoped native runs below.
`DesktopOnboardingUXTests` passed all eleven methods with zero failures in its latest
selected run. This includes complete terms copy and bounded wrapping, persistent
labels, required setup and repair actions, and the three distinct Waiting states.
The Waiting regressions retain the exact copy/action/fit contract and compare
public accessibility text-range geometry, using the already-checked full label
or value as text authority. All ten preceding methods remain intact. The
disconnected and stopped states share a leading axis with their headings and
actions; actual accessibility frames verify their compact grouping in both
appearances. Paired component images were inspected after that refinement.
Inspected Light/Dark terms components show the full final sentence. A joined-account
presentation fixture is robustness coverage, not evidence that production joined
enrollment uses the home-account consent route.

An earlier local seven-method `DesktopDesignSystemTests` run passed five methods,
including both previously failing live preference/System transitions. Two methods
still failed at native ScreenCaptureKit capture. Thus actual inherited native
appearance and SwiftUI color-scheme transitions passed their scoped assertions;
this is not a seven-method pass or complete native interaction qualification.
The initial focus-contrast and undersized-probe findings were corrected, but
unperformed keyboard/pointer states remain open.

An earlier local 26-method render run passed 18 methods and failed eight, producing
40 component rasters. Its eight native capture failures remained failures; three
additional banner assertions misclassified a broad accessibility container as a
content column. The corrected check uses the actual label/action envelope while
keeping containment, native-control, action and detail-position assertions.
Capture reported ScreenCaptureKit error -3811; no permission or session cause was
established. Additional visibility facts do not change capture behavior.

The visible-window helper caches its component image, runs its validation
callback, then captures the native window. In that earlier local run, the first Aqua control-action,
input-focus and multiline-layout subphases therefore executed before capture
failed; failure prevented the second appearance and final cumulative assertions.
These subphases are partial evidence, not a passing test or active-window proof.
A cached component also precedes state changes made in its callback, so it is not
an independently reset filled-state screenshot.

The explanatory backup-recovery text was measured in representative component
images after conversion from each embedded ICC profile to sRGB. Corrected Light
and Dark normal-text contrast ratios were approximately 6.88:1 and 8.88:1; the
old Light sample was approximately 2.80:1. Raw device RGB was not a valid WCAG
measurement. These calibrated results establish those specific text/background
samples, not every one of the 38 changed explanatory Text sites, control states,
physical displays or native materials. Native control/disabled styling was not
repainted by those Text-only substitutions.

The previous affected gate did not pass. Its full unit phase exposed an absent
ignored, pinned DuckDB extension asset, and the run was cancelled rather than
reported green. After restoring that exact existing cache artifact without
changing public source, the focused offline repair suites passed 51 tests with
four existing skips across two files (55 total outcomes). The earlier separate
full production typecheck and scoped lint passed; neither proves completion of
the cancelled affected gate, nor qualifies the newer native follow-ups. A fresh
authoritative affected gate remains required for the final coherent source.

Representative Light/Dark components were inspected for typography, brand,
composition, statuses, forms and removal/recovery presentation. Native sidebar
materials and tabs omitted by component caching establish neither a product
rendering defect nor successful integration. The a0c7 scoped native-window results
above supersede the earlier local capture failures for those exact cases. Remaining
live appearance/control states, keyboard/VoiceOver, pointer states, real sheet
geometry and the full size/display-scale matrix remain open. No full native or
full affected-gate pass is claimed.

The subsequent inline-answer audit found that Dark accent versus body text was
approximately 1.82:1, so color alone did not distinguish a Markdown link. The
prepared answer now adds an underline only to parsed link ranges, preserving
URLs, emphasis and literal fenced code. Four focused hosted methods passed;
paired prepared-inline Text components were inspected in Light and Dark. This
qualifies that component, not full answer lifecycle, native chrome or keyboard
and VoiceOver operation.

The subsequent portable Core run passed all 350 methods, including the diagnostic
privacy and owned-process sampling controls. The diagnostic follow-up observes
bounded joined-tool progress without publishing raw stderr or extending sampling
budgets. That scoped pass does not explain an earlier sampler deadline or the
separate hosted ARM deadline.

The newer package run still failed, now localized to analytics schema reconstruction.
Its compiler inventory omitted JSON, which the existing constraint reader needs.
The build now links JSON from the pinned database source, and existing actual-engine
qualification probes require its list-to-JSON operation with runtime autoload and
install disabled. Full custom-engine build, compiled restore and current affected
validation remain pending for this correction.

The newer Intel hosted run passed 390 of 391 application methods. All 66
retained window receipts in the affected sheet families matched their own
active, key, frontmost, on-screen window. Seven representative originals were
inspected directly and eight independently. The phone method stopped after two
of its 16 cases: its active scan code was clipped on arrival, and its withdrawal
wait expired after successful status replies without a recorded DELETE. A
separate mounted control reproduced both assertions without native capture.

The scan code is now placed before the platform controls and download links,
keeping its existing size, quiet zone and 320-point scrolling body. Full native
clip containment is required before manual scrolling. Another controlled test
reproduced a code being minted after Done when an already-admitted connection
lookup returned. The presentation now owns and cancels that producer and starts
its close operation before dismissal. The mounted ordinary/long-roster behavior,
held-lookup cancellation and same-parent/context reopening methods passed. The
reopen case created and withdrew two distinct codes with the same library epoch.
Both prepared component rasters were inspected directly and independently: the
full code and quiet zone remain visible with the title and actions intact.

The four-method phone class still failed overall: the original 16-case visual
method stopped at its first ScreenCaptureKit `-3811` capture failure. No native
capture, Dark/compact matrix or physical scan result is established by the new
component rasters. This remains a visual qualification gap; no permissions,
signing, screen-lock or OS cause was proved.

The expanded Core suite passed all 351 methods, including the exact third-case
operation-journal selection and fixed-phase privacy checks. The new hosted ARM
callback identifies the admitted scrub case, not its blocked operation; that
failure remains unresolved. The package's JSON-enabled engine compiled, but its
qualification run was interrupted by SIGTERM. No sender or complete packaged
restore result was established. The older affected run was superseded after its
full unit and typecheck passes; a complete final-source affected gate is still
required.

## Coverage dimensions

Use supported minimum windows, a typical laptop window and a wide fitted window.
The main window currently declares an 860 × 600 point minimum; settings declares
640 × 500 points. Existing 1080 × 740 and 720 × 600 point fixtures are useful
starting points. Cover fullscreen, expanded/collapsed sidebar, long labels,
scrollable lists, multiline content, native sheets and default/cancel actions.
Record actual backing scale for 1× and 2× evidence; resizing a bitmap is not a
physical display test.

Capture explicit light and dark appearances and separately change the app-local
System test environment in the same owned window. Use private `UserDefaults`
stores and local environment overrides; tests must not write the operator's
appearance or accessibility settings. Record native effective appearance and
resolved colors, rather than relying on screenshot filenames.

Shared controls need default, hover, pressed, selected, focus, disabled and
applicable loading/error cases. Require normal text contrast of at least 4.5:1,
large text at least 3:1, and readable control boundaries/focus. Include Increase
Contrast, Reduce Motion and Reduce Transparency. Native progress must remain
truthful and meaningful status must include text or shape, not color alone.

AX action dispatch does not establish keyboard tab order or VoiceOver navigation.
Check Tab/Shift-Tab, Space, Return, Escape, existing shortcuts, menu navigation,
labels, roles, values and logical order separately. Never request production
permissions from a visual fixture.

## Fixture ownership

Existing snapshot callbacks run once per appearance. State-changing callbacks
must account for each appearance or use independent fixtures. A System transition
case must not repeat setup, authentication, authorization or destructive actions
merely to obtain another screenshot. Keep exact action-count and no-auto-send
assertions.

Start with the full screen-family matrix, then apply environment combinations to
high-risk shell, long conversation, source list, settings and modal cases. This
avoids an unnecessary full Cartesian product while retaining every screen's real
populated, loading, empty, error and required-repair states. Unperformed native
window or assistive-technology checks remain explicit limitations.
