# Chrome Web Store listing

## Name

Omnesis

## Summary

Capture pages, add notes and find browser-openable content through your paired Omnesis gateway.

## Description

Omnesis adds the readable web pages you choose to browse to your private Omnesis index.

Connect with a pairing code from your gateway. If you have an invite-only Omnesis account, you can also sign in with Google or a passkey, choose a gateway, and approve this browser from a device you already use by comparing the displayed code. Enter the name shown in Chrome's profile menu, grant Chrome access to HTTPS pages, and browse normally. After a page remains focused long enough to count as a visit, the extension extracts readable Markdown, its title and normalized URL, then sends them directly to the paired gateway. It also records the visit time, focused dwell duration, stable paired-browser device ID, and the profile name you entered so visits remain attributable across Chrome profiles; one-per-URL page metadata names the profile whose capture most recently changed that snapshot. Pages in private windows, sign-in and payment pages, and pages on domains you exclude are never captured. Exclusions and the capture pause are stored on your gateway and shared by every browser paired with it; you can unpair at any time.

Optionally, and off by default, the paired browsers can also save a screenshot of the visible part of each captured page as its preview. The setting is shared by every paired browser. Screenshots are not redacted the way text is, are taken only of the active tab of a focused window, and are deleted with their page. Turning them on asks Chrome for access to all sites in that browser, which Chrome requires for screenshots.

The extension stores its scoped pairing credential, a copy of the gateway's capture settings and a bounded retry queue in Chrome local extension storage. It has no advertising, analytics or crash-reporting SDK. Browsing data goes only to the gateway the user deliberately selects; if that gateway is operated by the developer, the developer receives the data as its operator. The page-capture token is limited to `write:web` and cannot read the Omnesis corpus. Experimental notes and Find use separate credentials described below.

Tell Omnesis and Find are experimental, hidden unless your gateway runs with OMNESIS_EXPERIMENTAL=1. On supported gateways with that flag enabled, Tell Omnesis is enabled automatically for a paired browser to write a note about the current page or a selected passage. Open it from the extension popup, the page's right-click menu, or Alt + Shift + N (Control + Command + T on macOS). The native side panel keeps the page visible while you write. Drafts and unsent notes survive browser restarts; Ctrl/Cmd + Enter saves. Creating notes uses a separate `notes:create` credential and never broadens the page-capture token. Tell Omnesis also lists notes associated with the page and lets you edit their text with a separate `notes:update` credential; the original page and quotation remain attached. Older gateways continue capturing pages and do not offer notes.

Find returns browser-openable results from your Omnesis data, including captured pages, Gmail and Notion. Find is enabled automatically for a paired browser on compatible experimental gateways and uses a separate `read` credential. Type om followed by Space or Tab in Chrome's address bar to search. Submit a query to open full-page Find in a new active tab with matching snippets and favicons. Clicking a result navigates that same tab; Ctrl/Cmd + Enter opens another tab. Chrome grants tab and favicon access at installation or upgrade so open-tab indicators and available site icons work automatically; the tab list stays in your browser. When a decision model is enabled, it chooses direct search or read-only agent research for complex queries. Agent text and ephemeral tool cards use the same components as the gateway portal, followed by structured result cards. Each search is a fresh task without follow-up chat. The popup offers Tell Omnesis with a tooltip showing its configured shortcut. Escape closes the note pane; saving a note closes it automatically.

When you add a source from your gateway's portal and the provider's sign-in ends on a localhost page that cannot open on this computer, the extension passes that one address back to the portal, so you do not have to copy it. It looks only for the sign-in you just started, for at most fifteen minutes, and leaves every other localhost page alone.

An Omnesis gateway with a browser-trusted HTTPS certificate is required.

With a compatible experimental gateway, type om followed by Space or Tab in Chrome's address bar to search Omnesis. Suggestions appear as you type; selecting one navigates the current tab to its source link. Submit the query itself to open full-page Find in a new active tab and show decision-gated search with streamed agent work when needed. Suggestion typing does not invoke the decision model or agent, and text outside Omnesis keyword mode is not sent to your gateway. On a gateway without Find, the address bar says so and Enter searches with Chrome's default search engine instead.

## Category

Productivity

## Language

English

## Privacy policy

https://omnesis.dev/browser-extension-privacy-policy

## Support

contact@omnesis.dev

## License and source

Keep this in step with `sourceAvailability` in `extension/release-contract.json`;
the package's SOURCE.txt is generated from that field, and a listing that links
to a repository the reviewer cannot open contradicts it.

While the repository is private:

GNU Affero General Public License v3.0 or later. The complete source for the
submitted build is provided on request from contact@omnesis.dev.

Once it is public, restore the direct link:

GNU Affero General Public License v3.0 or later. Source: https://github.com/omnesis-dev/Omnesis

## Artwork

Generated by `npm --prefix extension run generate:store-assets`; a test fails if
the pages they are rendered from change afterwards.

- `assets/pairing-and-controls-1280x800.png` — screenshot, the options page.
- `assets/small-promo-tile-440x280.png` — small promo tile.
- `assets/marquee-promo-tile-1400x560.png` — marquee promo tile for the featured
  shelf. Saved without an alpha channel, which the store requires of this one.
- The 128×128 store icon is the extension's own `public/icons/icon-128.png`:
  96×96 of artwork centred on a transparent 128×128 canvas, no drop shadow.

On compatible experimental gateways, `om /search your query` forces direct index retrieval and `om /agent your query` forces agent research, bypassing the routing judgement. Plain `om your query` uses automatic routing. Forced agent research still requires an enabled decision model. Older gateways report unsupported explicit modes; they do not silently change the requested mode. Suggestions always use the index.
