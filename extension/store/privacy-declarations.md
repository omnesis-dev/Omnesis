# Chrome Web Store privacy declarations

These answers describe the packaged extension. Re-check them against the Chrome Web Store dashboard wording when submitting.

## Single purpose

Help users capture, annotate and return to browser-openable content through their paired Omnesis gateway. Automatic capture and submitted notes go directly to that gateway; optional Find searches its index and opens source links.

Page notes and Find are experimental and hidden unless the paired gateway runs with `OMNESIS_EXPERIMENTAL=1`. Existing credentials cannot bypass that gateway gate. Compatible experimental gateways automatically authorize the features for an already paired browser; no separate portal approval or additional Chrome permission is needed for notes, saved-note editing, or basic search. Automatic page capture remains available by default.

## Permission justifications

- `identity`: opens the Omnesis account sign-in window and returns its result to this extension. Google and passkey authentication run on Omnesis web pages; this permission does not read the Google account signed into Chrome.
- `storage`: stores the gateway pairing, a copy of the gateway's capture settings (pause, excluded domains, the page-screenshot switch, pages deleted for good), bounded retry queues (including any page screenshots waiting to upload), a record of which page text each uploaded screenshot was taken of, note drafts, Find queries and result state, and delivery status locally in the extension profile.
- `unlimitedStorage`: lets the bounded retry queue and staged page handoffs survive a temporary gateway outage when their combined content exceeds Chrome's normal local-storage quota. The extension still applies fixed byte and item limits.
- `alarms`: wakes the Manifest V3 service worker to retry queued delivery and refresh health while Chrome is running.
- `scripting`: registers and repairs the capture content script after the user grants optional HTTPS page access. The popup uses that same optional host grant to explain whether the current HTTPS page is being watched.
- `activeTab`: reads the current page context and selected passage after the user explicitly invokes Tell Omnesis.
- `contextMenus`: offers Tell Omnesis for the current page or selected text when the paired gateway advertises compatible notes support and experimental mode.
- `sidePanel`: hosts the note composer alongside the current page.
- `tabs`: lets Find compare source links against the URLs of open tabs across the profile automatically. Matching happens locally; the tab list is not sent to the gateway. Chrome requests this permission at installation or upgrade.
- `favicon`: displays site icons through Chrome’s local favicon service automatically. Chrome grants this permission at installation or upgrade; Find does not request another permission while searching. Missing icons use a fallback.
- `search`: when the paired gateway does not offer Find, text submitted after the `om` keyword goes to the browser's default search engine, as the address bar says before Enter, instead of being discarded. A query typed while Find is available is never sent there.
- Optional `https://*/*` host access: reads rendered HTTPS pages after an explicit Chrome permission prompt. It is optional at installation, requested during pairing, and removed on unpair. Incognito is disabled.

- Optional `<all_urls>` host access: requested only when the user turns on page screenshots in that browser (an explicit click on the Options page or popup, then Chrome's permission prompt), because Chrome allows `chrome.tabs.captureVisibleTab` only with `<all_urls>` or an `activeTab` invocation, and a screenshot taken at the end of a page's dwell has no invocation. It is used for nothing else: screenshots are taken only of the active tab of a focused window, only of a page the extension captures anyway (HTTPS, not excluded, not a sign-in or password page). Declining it leaves screenshots off in that browser. It is removed on unpair.

- Optional `<all_urls>` host access: requested only when the user turns on page screenshots in that browser (an explicit click on the Options page or popup, then Chrome's permission prompt), because Chrome allows `chrome.tabs.captureVisibleTab` only with `<all_urls>` or an `activeTab` invocation, and a screenshot taken at the end of a page's dwell has no invocation. It is used for nothing else: screenshots are taken only of the active tab of a focused window, only of a page the extension captures anyway (HTTPS, not excluded, not a sign-in or password page). Declining it leaves screenshots off in that browser. It is removed on unpair.

Why the capture script is registered dynamically rather than declared in a static `content_scripts` block: a static block matching `https://*/*` would force Chrome to grant host access at installation time. Registering it through `chrome.scripting` only after the user grants the optional permission keeps host access opt-in, and the registration is removed again on unpair.

Account sign-in requests access only to the account host and the selected gateway host. It does not activate capture. A separate capture setup screen asks for the profile name, explicit capture consent and broad HTTPS access before committing a gateway credential.

## Remote code

No. Every script the extension runs is bundled into the package at build time. The extension loads no remote scripts, evaluates no fetched code, and includes no `eval`-style execution.

## Data handled

- Website content: readable page text converted to Markdown; raw HTML and scripts are not sent. Page pixels are sent only when the user turns on page screenshots, a shared gateway setting that is off by default: then each captured page also uploads one screenshot of the visible viewport, taken after the same five-second focused dwell, only while that tab is the active tab of a focused window and still at the exact address the capture came from, and only after the page confirms it has no password, one-time-code or card field and nothing being typed, downscaled to at most 1280 pixels on its longest side and encoded as WebP (JPEG where WebP is unavailable), at most 512 KB. Screenshots are not redacted the way text is. A screenshot is retaken only when the page text changed, keeps one per page on the gateway, and is deleted with its page.
- Web history: normalized URL, domain, title, visit time, focused dwell duration, stable paired-browser device ID, and the user-entered Chrome profile name for captured pages.
- User-written notes: note text, optional selected passage, page URL/title and capture time/time zone. Drafts and up to 100 unsent notes stay locally until sent; a full queue refuses a new save and preserves the draft. Manual notes and edits are sent only after an explicit save action, separately from automatic capture. The extension lists saved notes associated with the page and edits only their text, retaining the original page context and selected passage. Revision checks prevent silently overwriting concurrent edits.
- Account sign-in: when requested, the extension opens Omnesis account sign-in with Google or a passkey to discover the account’s gateways and request browser enrollment. The settings tab temporarily holds the enrollment key, sign-in proof, discovery credential and callback verification state until setup finishes or the tab is closed or reloaded. The user approves and compares the code on an existing device before the extension redeems its restricted capture grant. Captured pages are not sent to Google for authentication.
- Authentication information: the gateway URL, one-time pairing code, pairing device identity, user-entered Chrome profile name and `write:web` bearer token. On compatible experimental gateways, paired browsers automatically store additional device-bound `notes:create`, `notes:update`, and `read` tokens for creating notes, editing associated notes, and searching Omnesis data. These credentials remain separate from page capture. Chrome does not expose its local profile name to extensions. The pairing code is sent to the selected gateway for redemption; if that request times out it is sent again with the same request identifier so the gateway returns the credential it already issued. The extension keeps only a hash of the code and that identifier, for at most fifteen minutes, never the code itself. The extension's own version number is sent at pairing and with each delivery and periodic gateway check, so the gateway can show which build each paired browser runs; it identifies the extension build, not the user.
- Search: queries sent to the paired gateway and returned titles, snippets and source links. A separate device-bound `read` token allows ordinary search across the index; browser-openable filtering occurs in the extension. The current query, results and bounded agent explanation are retained locally for reopening the panel; tool cards remain transient. The gateway’s configured decision model can route a query to a read-only agent search. The panel displays its decision, streamed text, transient tool activity and structured results. Without an enabled decision model, Find uses ordinary index search. There is no follow-up conversation.
- User activity: delivery status stored locally, and the capture settings (pause, excluded domains, page screenshots) the user edits on the paired gateway through the extension.

Because capture can be enabled on signed-in HTTPS pages, select every Chrome Web Store data-type category that page text may contain: personally identifiable information, health information, financial and payment information, authentication information, personal communications, location, web history, user activity, and website content. Omnesis does not target or infer those sensitive categories; they may be present in a page the user chose to make capturable. The prominent pairing disclosure and optional host-permission prompt occur before capture starts.

## Data use and transfer

While the user is in Chrome's Omnesis keyword mode (`om` followed by Space or Tab), query edits are sent to the paired experimental gateway for search-index suggestions. Preview results stay in memory for that input session; text outside keyword mode is never forwarded. Suggestion typing does not invoke the decision model or agent. Submitting the query itself opens Find and uses its configured decision-gated search.

Data is used only to provide browser capture, page notes, Find, delivery retries, status and user controls. Search queries go to the paired gateway; tab matching stays local. Favicon URLs are not sent to a third-party icon service. Captured data goes directly to the gateway the user chooses. It is not sold, used for advertising, or used for credit or lending. If the selected gateway is operated by the developer, the developer receives the data as its operator. The extension contains no analytics, advertising or crash-reporting SDK.

The paired gateway's operator controls data received by that gateway. Optional inference configured on the gateway can send selected indexed content to the model provider chosen by that operator; this does not happen in the extension itself.

## Certification

The extension's use of data is limited to its disclosed single purpose. It does not use or transfer user data for personalized advertising, sell user data, or use user data for purposes unrelated to browser capture, user-written page notes, and returning to browser-openable indexed content.

The packaged extension complies with the Chrome Web Store User Data Policy, including the Limited Use requirements. Data is transmitted over HTTPS, is not transferred to the developer merely by installing the extension, and is used or transferred only to provide or improve the extension's single disclosed capture, annotation and browser-retrieval purpose. Re-confirm each certification against the current dashboard wording before submission.

The developer does not permit humans to read extension user data. Any exceptional access would be limited to the cases allowed by the Limited Use requirements: the user's affirmative consent for specific data, security or abuse investigation, legal compliance, or internal processing of aggregated and anonymized data. For gateways not operated by the developer, the extension does not provide the developer with a data-access channel.
