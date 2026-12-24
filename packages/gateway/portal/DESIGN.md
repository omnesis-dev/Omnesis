# Portal design contract

The portal is an operating interface: help the owner find information, understand collection health and control access. Preserve the existing identity, compact expert tools and complete configuration. Refine typography, spacing and controls while preserving established layouts, explanatory copy and gateway contracts.

## Theme roles

`css/tokens.css` owns both palettes and common geometry. The browser-local appearance preference is System, Light or Dark; explicit choices win over the system and are applied before paint.

- Canvas frames content. Surface holds readable content. Inset groups supporting information. Inputs and popups have their own roles.
- Hover is temporary; selection persists. Keyboard focus remains visible: text fields change their existing rounded border, while buttons and navigation retain a focus ring. Composite composers use their outer border without a second outline inside.
- Accent is a link/identity color. Filled actions use action-primary with on-action, including hover. Do not pair fixed white text with arbitrary accent colors.
- Feedback uses a semantic text, soft surface and border together. A label or icon carries the meaning in addition to color.
- Progress percentages contrast independently against the unfilled track and the filled region; remove text shadows rather than relying on them for legibility.
- Necessary field boundaries use border-control. Quiet separators are structural, not a substitute for a distinguishable field.
- Document, source, editor and graph colors retain their established meaning. Source identity and unit names come from descriptors.

Normal text must clear 4.5:1 on its actual surface, including muted functional text. Action, state and control-boundary pair tests cover shared roles; inspect actual alpha and inheritance in rendered states too.

## Hierarchy and layout

Use the shared spacing, type and control-height tokens. Titles name the task; supporting text stays within a readable measure. Keep dense tables compact with tabular figures, clear headers and accessible actions. Expert detail is available through disclosure rather than duplicated as long introductory prose.

Every route uses the same mobile navigation shell. Keep the primary task above the fold, contain wide data locally and preserve accessible navigation/focus at intermediate widths as well as phone and desktop.

Settings retains its horizontal top tabs, opens Config by default, and keeps every detail URL available. The structured configuration form stays expanded with complete field search. Models opens with cloud inference at the left and Configure backends at the right of one row, as the other tabs place their actions, and retains its capability card grid and full explanatory text; roles remain visible together without an advanced disclosure. Theme and shared control improvements preserve these established layouts. Sources prioritizes health and operations, with collection suggestions below the list and dismissible in this browser.

## Shared behavior

- `Modal` and `dialog-focus.js` own focus entry, containment, Escape, stack ownership and restoration. Domain operations retain their cancellation policy. A polling render must not reset focus.
- `RowActionMenu` owns placement and keyboard lifecycle. Domain views supply labels, disabled explanations, destructive state and actions.
- `TabBar` renders route links with current-page semantics when supplied a URL, and pressed buttons for local display choices. Browser shortcuts remain native.
- `PageState` and `Loading` give read boundaries a consistent structure. Domain copy distinguishes no data, no matches, unavailable capability, missing record and request failure. Offer local retry and retain context; diagnostics are secondary.
- Search announces request completion without rereading rows. Routes set meaningful titles and move focus deliberately on destination changes.
- Capture drafts stay in the current browser tab and origin, are cleared on logout, and preserve retry receipts. A late response must not erase a newer draft.

The page stylesheet is `style.css`; `workspace.css` applies the shared visual roles and imports focused workspace styles. Add to existing roles before introducing new local literals or a parallel component implementation.

## Verification

Use isolated synthetic data for screenshots. Inspect both themes and phone/desktop sizes, populated/empty/loading/error states, keyboard paths and long content. Screenshot generation alone is not visual verification. Run relevant behavior tests and the repository's affected checks for the exact final tree. No test or screenshot workflow needs personal data or production services.
