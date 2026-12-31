# omnesis

## 0.10.7

### Patch Changes

- 4223aaa: When an assistant's sign-in runs out while Omnesis is still working on its question, the assistant is now told that the answer is kept and how to collect it, instead of being told to check the gateway's models. Unexpected failures of an answer are also written to the gateway's log.
- 8532549: Updates `ws` to 8.23.4 and `node-forge` to 1.5.0 for the security advisories published against the earlier versions.
- 9ed96a2: The Mac app offers Sign in again directly on the Sources card when WhatsApp is unlinked, including when an older collector reports the problem. This change is in the source of 0.10.7 only: 0.10.7 has no new Mac installer, so it reaches the Mac app with the next one.
- be5b830: A privacy review that asks again for a detail the reduced answer no longer contains is sent back once to say what is still there, instead of the answer being held or refused. A privacy policy that says in your own words not to hold an answer once it is reduced is now followed even when the agent asked for one of the removed details: the reduced answer is released and says something was left out. A reviewer that allows an answer and repeats its unchanged text is no longer made to decide again. The reviewer is told to remove everything restricted in one pass, and an answer it still needs several passes for is held only after six reductions instead of three.
- 97211d5: When the privacy review of a reduced answer asks for one more detail to be removed, Omnesis now removes it, reviews the answer again and shares it, instead of holding the earlier text for your approval. If the review keeps asking for changes, the answer is held, and its review notes say that the last change was not applied.
- be5b830: When the privacy review asks for a detail to be removed but is not fully confident, Omnesis now removes it and reviews the answer again. It used to hold or refuse the answer with the detail still in it, beside review notes that described the removal as made. An answer is still shared only after a confident review of its final text.
- 29d7c9c: The portal now says when a privacy check was not sure, and shows what it found, instead of saying the check was unavailable. A request that was refused because the check could not run says so instead of saying the check recommended approval.
- be5b830: Privacy reviews no longer hold or refuse an answer for reasons that are not about its content. A reviewer whose findings contradict its own decision is asked once to correct them instead of having the answer held or denied over a label; a review that was accepted stands even when the model's turn then ends badly; and the reviewer is told that a citation's document reference reveals nothing and when to report low confidence. An answer held because earlier turns or the workflow's disclosures changed keeps its reductions and says the true reason, and one the reviewer denied stays denied. "Your password is expiring" is no longer mistaken for a password. Turning off credential approval removes the rule even when it was edited by hand. The audit log shows the draft of the latest attempt, what was removed from an answer that was later refused, and when a held answer was withdrawn because the agent lost access to a source.
- 44ea885: When nobody can approve an agent's request, as with a scheduled brief, one detail that needs approval no longer blocks the whole answer. The privacy review leaves that detail out, sends what your policy allows, and says that something was left out. A policy that forbids shortened answers is still followed.
- 29d7c9c: The privacy reviewer is told how to read a policy that says two things: a rule you wrote in words decides over the decision table for the detail it names, and the stricter of two written rules wins. A detail that needs approval but that the agent did not ask for, such as a venue beside a requested time, is removed instead of holding the whole answer.
- 6ed533e: When the privacy reviewer removes a private detail from a long answer, it no longer replaces the rest with a sentence such as "the other entries are unchanged": a rewrite that drops most of a long answer is sent back once so the reviewer writes out everything that may be sent.
- @omnesis/agent@0.10.7
  - @omnesis/agent-integration@0.10.7
  - @omnesis/cli-shared@0.10.7
  - @omnesis/cloud-relay@0.10.7
  - @omnesis/collector@0.10.7
  - @omnesis/config@0.10.7
  - @omnesis/core@0.10.7
  - @omnesis/eval@0.10.7
  - @omnesis/gateway@0.10.7
  - @omnesis/gateway-client@0.10.7
  - @omnesis/source-sdk@0.10.7
  - @omnesis/types@0.10.7

## 0.10.6

### Patch Changes

- 66a5337: On Mac, Setup now retries unavailable permission checks during startup and opens the relevant privacy settings for local sources. After access is granted, Omnesis requests a sync once and offers Retry sync if the request fails.
- 66a5337: The Mac app can recover when Finder replaces its running background helper. Retrying a local startup now shows local progress.
- 66a5337: The Mac app keeps the title bar and window contents in the selected light or dark appearance when the window refreshes. Choosing System returns both to the Mac’s current appearance.
- 66a5337: The Mac app can quit when an installer volume is busy and can retry an update after a disk image fails to attach without requiring a Mac restart.
- 66a5337: The Mac app checks which recovery action is available after an interrupted install, clears resolved startup errors and resumes checking for new releases after a rollback.
- @omnesis/agent@0.10.6
  - @omnesis/agent-integration@0.10.6
  - @omnesis/cli-shared@0.10.6
  - @omnesis/cloud-relay@0.10.6
  - @omnesis/collector@0.10.6
  - @omnesis/config@0.10.6
  - @omnesis/core@0.10.6
  - @omnesis/eval@0.10.6
  - @omnesis/gateway@0.10.6
  - @omnesis/gateway-client@0.10.6
  - @omnesis/source-sdk@0.10.6
  - @omnesis/types@0.10.6

## 0.10.5

### Patch Changes

- 733eacd: Fix Finish Update in the experimental Mac app when temporary Codex links still point to an earlier version. Updates started by this version leave the encrypted library in place without creating a backup. You can still make one in Settings → Backups. If you are on 0.10.3 or stuck on Finish Update, quit Omnesis and replace it in Applications using the signed DMG for your Mac. Starting an in-app update from 0.10.4 still creates one recovery copy before the new app takes over.
- @omnesis/agent@0.10.5
  - @omnesis/agent-integration@0.10.5
  - @omnesis/cli-shared@0.10.5
  - @omnesis/cloud-relay@0.10.5
  - @omnesis/collector@0.10.5
  - @omnesis/config@0.10.5
  - @omnesis/core@0.10.5
  - @omnesis/eval@0.10.5
  - @omnesis/gateway@0.10.5
  - @omnesis/gateway-client@0.10.5
  - @omnesis/source-sdk@0.10.5
  - @omnesis/types@0.10.5

## 0.10.4

### Patch Changes

- 6ae0c6f: Fix opening verified disk images during updates in the experimental Mac app. If you use the 0.10.3 app, quit it and install this update once by hand. Open the DMG for your Mac from this release and replace Omnesis in Applications. If you installed the cask, run `brew upgrade --cask --greedy omnesis-dev/tap/omnesis`. The fix takes effect for subsequent updates.
- @omnesis/agent@0.10.4
  - @omnesis/agent-integration@0.10.4
  - @omnesis/cli-shared@0.10.4
  - @omnesis/cloud-relay@0.10.4
  - @omnesis/collector@0.10.4
  - @omnesis/config@0.10.4
  - @omnesis/core@0.10.4
  - @omnesis/eval@0.10.4
  - @omnesis/gateway@0.10.4
  - @omnesis/gateway-client@0.10.4
  - @omnesis/source-sdk@0.10.4
  - @omnesis/types@0.10.4

## 0.10.3

### Patch Changes

- bb5b7ed: Omnesis for Mac is an experimental preview. Download the DMG for Apple silicon or Intel from this release, or run `brew install --cask omnesis-dev/tap/omnesis`.
- bb5b7ed: Switching installation methods on a busy Mac now gives launchd more time to start a replacement gateway or collector before reporting a failed restart.
- c7998a7: The WhatsApp source now uses Baileys 7.2.4, which fixes [GHSA-gr39-hf76-ppfv](https://github.com/WhiskeySockets/Baileys/security/advisories/GHSA-gr39-hf76-ppfv): with the earlier version, anyone able to call the linked account could make WhatsApp chat identifiers resolve to a phone number of their choosing. The update does not clear a mapping forged before it was installed.
- Updated dependencies [c7998a7]
  - @omnesis/collector@0.10.3
  - @omnesis/agent@0.10.3
  - @omnesis/agent-integration@0.10.3
  - @omnesis/cli-shared@0.10.3
  - @omnesis/cloud-relay@0.10.3
  - @omnesis/config@0.10.3
  - @omnesis/core@0.10.3
  - @omnesis/eval@0.10.3
  - @omnesis/gateway@0.10.3
  - @omnesis/gateway-client@0.10.3
  - @omnesis/source-sdk@0.10.3
  - @omnesis/types@0.10.3

## 0.10.2

### Patch Changes

- fa37b12: Omnesis for Mac is an experimental preview. Download the DMG for Apple silicon or Intel from this release, or run `brew install --cask omnesis-dev/tap/omnesis`.
- fa37b12: Switching installation methods on a busy Mac now gives launchd more time to start a replacement gateway or collector before reporting a failed restart.
- @omnesis/agent@0.10.2
  - @omnesis/agent-integration@0.10.2
  - @omnesis/cli-shared@0.10.2
  - @omnesis/cloud-relay@0.10.2
  - @omnesis/collector@0.10.2
  - @omnesis/config@0.10.2
  - @omnesis/core@0.10.2
  - @omnesis/eval@0.10.2
  - @omnesis/gateway@0.10.2
  - @omnesis/gateway-client@0.10.2
  - @omnesis/source-sdk@0.10.2
  - @omnesis/types@0.10.2

## 0.10.1

### Patch Changes

- a186af0: On a fresh computer, the installer can now add the signed Omnesis repository and refresh APT with `--method apt`. On Homebrew, `--method brew` works without adding the tap first.
- 4bb0814: On a fresh interactive install, running the installer without arguments now offers the methods available on this machine. Use `--source` to build from source directly.
- a186af0: The npm launcher now starts on Ubuntu when your `~/.local` or `~/.local/share` allows group writes. It uses a private runtime directory without changing permissions on existing folders.
- @omnesis/agent@0.10.1
  - @omnesis/agent-integration@0.10.1
  - @omnesis/cli-shared@0.10.1
  - @omnesis/cloud-relay@0.10.1
  - @omnesis/collector@0.10.1
  - @omnesis/config@0.10.1
  - @omnesis/core@0.10.1
  - @omnesis/eval@0.10.1
  - @omnesis/gateway@0.10.1
  - @omnesis/gateway-client@0.10.1
  - @omnesis/source-sdk@0.10.1
  - @omnesis/types@0.10.1

## 0.10.0

### Minor Changes

- 1e33fad: Sources can now say where each message, call, note entry or turn sits inside a document, who wrote it, when, and what it replies to. The portal and the iPhone and Android apps use this to show a chat day message by message, with reply links that can lead into another document. A watch can look at each new message on its own, so "when Maya messages me" or "when someone mentions me in a group" fires once per message and judges that message's words, not the whole day. Existing watches that would benefit are recompiled automatically. A chat day, file, email body or attachment over a size limit now continues in further parts, up to 1,000 per document, where it used to be cut or skipped. Collectors and apps from earlier versions keep syncing and reading as before; they show documents as plain text and do not split them. After the update, GitHub threads are read again once in full, so their replies and review comments gain the new structure. The Beeper, Kondo, Slack and Discord profiles now describe their message counts per document, and Slack counts a thread reply on the day it was written, so a watch that reads those sources is held for review once after the update: check it on the Watches view and re-stamp it if it is still the watch you want.
- b7f253f: Show available package updates in the portal. Run `omnesis update` locally to upgrade user services through Homebrew, APT or global npm.
- df332f8: Switch a supervised gateway, collector or both between a tagged source checkout, npm, Homebrew and APT with `omnesis update --method`. Prepare the destination first. Omnesis verifies the installation, backs up the gateway and keeps the same profile and paired devices. Updates refuse to move to an older version even with `--force`.
- ae49624: Add a prebuilt Omnesis runtime for Linux and macOS, with packaging for npm, Homebrew and Debian. Use `omnesis setup` to run a gateway, collector or both. The source installer also accepts `--gateway-only`. Service management checks which installation owns the library before changing it.
- cc6ac23: A watch can now react to something being removed. When a source reports an item gone, such as a cancelled calendar event or a deleted message, the gateway records what the item last looked like and the watch journal carries it as a `deleted` document event, alongside `created` and `updated`. A watch matches it by source, type, title, metadata and people; it cannot be combined with a semantic match, because nothing is left to compare against. Removing a source or resyncing it from scratch produces no such events.

### Patch Changes

- 8b8a6b3: After a gateway restart, pushed agent conversations now wait for verified storage capacity before restoring search documents from saved turns. A slow or failed first disk check no longer leaves those conversations missing from search until another restart or message.
- 9da0a17: Android now checks whether the gateway saved sync progress before marking a pass complete. On compatible gateways, a resync can reject progress from an older pass so the phone retries from the new position.
- e6e24e4: Android reports the Health Connect inventory size limit once without incorrectly prompting a full history read.
- e245b0b: Display simple embedded HTML tables in Android document text as inert cells with preserved rows and columns. Keep unsupported or malformed tables visible as text, without executing HTML, loading resources, or turning cell text into Markdown links.
- fa36cfc: The portal's Android app card and the pairing screen offer the stable app on Google Play beside the beta (the tester group and its Google Play opt-in), the same choice the iPhone card offers between the App Store and TestFlight.
- 2b41e12: Show a safe diagnostic reference when Android pairing fails, identifying device preparation, gateway exchange, credential storage, or session startup. Check that a newly created StrongBox encryption key works before using it, and fall back to the ordinary Android Keystore if it does not. Recover a stranded unusable key from a failed first pairing when no encrypted values or legacy migration remain, preserving keys that protect saved data.
- 97ef6a7: Omit experimental conversation recording and its microphone foreground service from Google Play builds while preserving ordinary voice notes and dictation.
- 67b64c4: An answer you approved is now shared once. When an agent asks the same question again, Omnesis reviews it again and asks you again. Before, an agent that reused its own request id, as Claude can do across two chats, got the earlier approved answer back without your approval.
- 3baa173: Distinguish model-provider outages from invalid Answer requests and gateway capacity, and report failed task reads without implying that generation is still pending. Keep explicit same-request retries and privacy-safe error messages.
- cefb30c: Restore Apple account discovery when MobileMeAccounts names no account by reading the macOS accounts database with Full Disk Access. Named sources pause without changing indexed data or sync positions when the account is signed out, unavailable, or ambiguous, and resume when it can be verified again. Existing local sources continue syncing with their original document identities when an email is discovered.
- c076eb8: The approval hook receives every privacy approval an external agent asks for, including watch requests that need the owner's attention, with the reason in the review text, and an agent's task on a watch; device and agent-access approvals stay outside it. A few unreadable older revisions no longer make a stateless watch's firing estimate unknown when they could not push it over the automatic limit. The iOS and Android apps can confirm or remove an agent's task on an approved watch.

  An approval's review text in the approval hook changes on upgrade, so a hook decision on an approval delivered before the upgrade and sent after it is refused with 409, and the hook receives a fresh event to decide instead. Removing an agent's task from the iOS or Android app now names the waiting task, so a task confirmed meanwhile is kept rather than removed.

- af9cfc6: Approve an agent's requests without leaving your conversation. An access level's new "Approve from the agent's app" setting has two switches: cards in chat apps such as ChatGPT and Claude, on by default, and questions in the terminal for agents such as Claude Code, off by default because the agent then waits until you answer there. Either can show the answer itself or only a link to a page in Omnesis, where you read it once you are signed in to the portal or confirm with your passkey. Approving in Omnesis or through your approval service keeps working as before: unless you turn on questions in the terminal, the agent continues as soon as you decide there.

  When a card shows an answer, the agent app receives the held answer and source details before you approve sharing them with the model. Choose a link to keep them on your gateway.

  If you connected ChatGPT before this update, refresh the connection's tools once in ChatGPT's settings and start a new chat to get the cards.

- 0085d8a: See exactly what approving an answer shares. Every place you can approve one now lists the sources released with it, with their titles, dates and links, and shows the answer's formatting instead of raw Markdown.

  The approval hook's review text for an answer is now plain sentences with the question, the reason, the answer and its sources, rather than JSON. The hook also receives a signed `approval.settled` event, without any content, when an approval it was sent is decided elsewhere, expires or changes; a service that does not know the event can refuse it. Because the review text changed, a hook decision on an approval delivered before the upgrade and sent after it is refused with 409, and the hook receives a fresh event to decide instead.

- d3bcbff: The Brain no longer fails knowledge saves after a minute when the `background-agent` role is on Codex or Claude Code. Those backends cut every tool call off at one minute, a limit meant for chat; a knowledge save runs its retrieval checks before it writes and on a large corpus can take longer, so the save failed, its batch stayed unresolved and the run repeated the same work. Background turns on those backends now give a tool thirty minutes, in line with the HTTP and Anthropic backends, which never limited a tool.
- 0a2eb01: An experimental Beeper source, offered when the collector runs with `OMNESIS_EXPERIMENTAL=1`, indexes the chat networks connected in Beeper (LinkedIn, Instagram, Messenger, WhatsApp and more) from the Beeper app's local API. Beeper is the conduit and each network is a source of its own, such as LinkedIn via Beeper, with its own count, schedule, pause and removal: one conversation per chat per day, labelled with its network as `network`, `bridgeType` and a tag, with Beeper labels as further tags and the people in each chat keyed by their Beeper user id, phone number and email, your own messages resolving to you. It signs in with OAuth in the browser asking for Beeper's `read` permission only (and saying so when Beeper grants more), issues nothing but read requests, and reports a closed Beeper as something to open rather than a sign-in to repeat, continuing where it stopped; a network that needs reconnecting inside Beeper is reported on the source while the others keep syncing. A chat that disappears from Beeper never removes what is indexed.
- 7096a73: Chats via Beeper now pick up a reply posted only in a thread, as on Slack or Discord, at the next sync. Beeper leaves such a chat's last activity where it was, so these replies used to wait until someone posted in the chat itself. Each reply names the message it answers, including one on an earlier day.
- b6ff2a5: A collector starting up no longer waits forever on a gateway connection that was accepted but never answered: each start-up check of the gateway gives up after a bounded time and asks again on a fresh connection.
- b6ff2a5: The browser extension keeps an exclusion, pause or screenshot change it has just made when a refresh of its capture settings that started earlier answers afterwards, instead of reverting its copy, and the options page, to the settings the change replaced.
- 9709cf8: Keep the browser extension popup's screenshot switch where it was set while the change is being saved, instead of briefly flipping it back when the popup refreshes, and put it back when the change is refused.
- 33d17d5: Keep source-filter people searches responsive on large accounts by looking up each person's source records through their membership index before reading display names.
- 17bc8bc: With Source filters turned on in Omnesis Lab, source filters for external agents now cover Local Files, Claude Code, Codex and Pi: share only, or hide, a folder and everything beneath it. Files are filed under the folders inside their configured folder, and coding-agent sessions under the project folder they worked in. A session with no recorded directory, or one that worked in two unrelated directories, is hidden whenever a folder filter applies.
- 505a586: On iPhone and iPad, keep a resync request from being overwritten by an earlier sync pass. When the gateway rejects outdated progress, the app stops reading and refreshes its position on the next sync. This protection requires a gateway that checks phone progress against the reset.
- fd64294: On iPhone and iPad, warn before re-pairing that queued source uploads will be discarded and explain how to resync missing Apple Health data in place.
- b2c9167: Keep iPhone and iPad sync progress intact when the app refreshes a source's name and icon. Reopening the app during a resync no longer replaces the pending reset with an empty cursor or marks the source as synced.
- d3bcbff: The Brain's knowledge saves no longer stall for minutes on a claim that contains a `#` or a word such as `some_name`. Before a save, each claim's sentence is searched for related knowledge, and that text was read as a typed query. A `#word` in it became a tag filter, which switched off the ranker's narrowing by document type, so the search ranked the whole corpus, widened, and ended in a scan that could not match, because knowledge pages carry no tags. A word that splits into several tokens was read as a phrase, which the in-memory ranker cannot serve, so the whole query fell back to ranking in SQLite. Both held the shared search workers for minutes, and unrelated searches waited behind them. The related-knowledge search now matches its text as it stands, word by word, and any search with a tag filter keeps narrowing by its source, type and date filters while it ranks.
- 8c39b93: See what Omnesis is doing while an agent waits for an answer. Agent apps that show MCP progress now display the current stage, such as searching your data or checking your privacy policy, without revealing anything the privacy review has not released.
- d3bcbff: Images are read again when the `ocr` role is assigned to an HTTP backend whose API path is not `/v1`, such as the Google preset (`/v1beta/openai`). The image reader called `/v1/chat/completions` on every HTTP backend, so such a backend answered 404 and the image was stored with no text. It now uses the backend's own API path, as every other role does, and picks up a change to a backend's address without a restart.
- 0f8bb2e: When a gateway service is stopped, `omnesis update --backup` now follows the database paths in its service settings and .env file. A missing external database stops the update before it can proceed with an incomplete backup.
- 1eb9cd2: The portal checks that the gateway supports the selected resync mode before sending a request. If the selected device leaves, the dialog closes without resyncing the whole source.
- d942fa8: The portal can show its interface in Italian as well as English. A browser follows its own language preferences until a language is chosen under Settings → Language, which that browser remembers. The new `locale` config key (`auto`, `en` or `it`) sets the default for every browser that has not chosen and is advertised on `GET /status`. Relative times, dates and numbers in the portal follow the chosen language. Text without a translation stays in English.
- 17bc8bc: With Source filters turned on in Omnesis Lab, source filters for external agents now cover GitHub and GitHub Commits: share only, or hide, a repository, or an owner together with every repository it holds. Repositories and owners are followed by GitHub's identifiers, so a rename keeps a filter and a transferred repository moves to its new owner.
- 76936e6: The gateway now rejects stale progress from a phone that sends the sync generation it read before a resync. Older phones can still send progress without a generation.
- 3a58cc0: The OpenClaw and Hermes conversation sources now describe themselves through the gateway, so their settings offer the age limit to change instead of saying no device has described them, and the apps show their names and icons. "Sync every" now shows the five-minute interval a source syncs at when no interval is set for it, its type or all sources.
- d3bcbff: A Slack day now records that someone was @-mentioned even when they also posted that day. Each person was listed once, under the first role seen, and everyone who posts is seen first as a participant, so the mention was dropped. The day now carries one entry per person and role; its text is unchanged. A day synced before this update keeps its old entry until one of its messages changes or the source is resynced.
- 547a2f7: When a collector updates before its gateway, the older gateway may store only the first part of a long Slack day. After the gateway updates, the collector now sends every part again even if no messages changed.

  If the collector has to pause a source while recovering missing document parts, it resumes at the last saved page. Previously a rate limit or timeout could send it back to the start every time.

- 17bc8bc: Access levels get a new editing flow in the portal and the iOS and Android apps, and can now be created and changed from a paired phone. Source filters, which narrow what an access level shares from one account, are an Omnesis Lab experiment: they need experimental mode and Source filters turned on in Settings → Omnesis Lab. Until then the gateway does none of the work filters need: no background indexing, and collectors read no filter lists from your accounts.
- 603de1d: Show each source only the settings that do something for it. A source a phone or the browser extension pushes no longer offers "Sync every" or attachment settings, only the age limit the gateway applies to what it receives. Sources that also fill analytics tables, such as banking, Slack or Paperless, offer the age limit again, and contacts sources no longer offer one. While a source's collector is offline, its settings are shown as that collector last described them.

  Saving settings now behaves as expected in several cases:

  - "Save and resync" reads every affected device again when shared and per-device settings change together.
  - A refused or pending resync is reported beside the saved values instead of as a failed save.
  - A source paused while its settings changed resumes with the new settings.
  - A source's own interval, such as twelve hours for bank accounts, applies unless one is set for that source or its type, including when an interval is set for all sources; clearing "Sync every" returns to it.
  - An account no longer borrows a sibling account's interval.
  - Editing a shared setting of an older source keeps its devices' own folder paths.
  - Google Calendar and the Omamobile sources honour their own age limit.
  - "Sync every" requires a unit.

- 5b22d7e: Every source now has one list of settings, shown and changed in the same place while adding it and afterwards: the portal's **Settings…** in the source's menu, `omnesis sources settings <source>` on the command line, and the source's **Settings** on iPhone and Android. Each setting says where its value comes from and what changing it does: it applies from the next sync, it applies to new items (saving then offers **Save and resync**, which reads the source again in place), or it defines the source and cannot be changed once added. The settings Omnesis gives every source — sync interval, age window, attachments and previews — are listed beside the source's own, and a device's own settings, such as a folder path, under each device. The portal's add form and `omnesis sources add --set` take any of them up front. Nothing stored changes on upgrade. A collector older than its gateway still syncs as before; its settings are shown without saying what changing them does, and an add that gives it settings is refused with a request to update it rather than dropping them. The attachment settings appear only for sources that read attachments. A source's changed sync interval now reschedules it on its collector at once, where before it took effect only after the collector restarted. The portal checks each value as it is typed, and the Add form's fields are labelled for screen readers. Source authors declare `change` (`fixed`, `next-sync` or `resync`) on every setting, and `readsAttachments: true` on a source that reads attachments.
- f75b926: Improve experimental watch body matching, replay estimates, owner approvals, and delivery lifecycle reporting. Keep corpus-derived replay estimates private to owner reviews and watch pages. Include watch delivery in the main Claude Code plugin, unify the portal audit timeline, and strengthen watch approval handling in the iOS and Android apps.
- cc6ac23: A watch's waits no longer stretch, or stop firing altogether, after an unrelated item dated in the future is indexed. The engine's clock moved to each event's own date and never moves back, so one calendar entry for next week, a scheduled send, or a health reading from a device with a wrong date took the clock there, and every wait armed afterwards had its deadline counted from that date instead of from the event that armed it. A reading dated decades out silenced those waits for good. The clock now follows an event to when it happened but never past when the gateway recorded it. An event still keeps its own date for the wait it arms, so a reminder set relative to an appointment is unchanged, and a replay gives the same result as the live run.
- 9da4ae6: Experimental watches: `create_watch` answers at once with the new watch's id and a `compiling` status, and its description says compiling can take minutes and how to follow it with `get_watch`. A retried create for the same request returns the watch already being compiled instead of a second one. Changing a watch while it still compiles says so, and a refused change names its real reason instead of a generic error.
- cc6ac23: A watch on deleted documents that matches literal terms is told those terms can only meet the deleted document's title, since its body is gone. An exact literal match on deletions is refused, because the title alone cannot prove the document contained the term.
- 1dedec1: Experimental watches: each watch has one home in the portal, with Activity, Instructions & approvals, Delivery and Technical tabs and breadcrumbs, and Debug › Watch keeps only engine-wide state. A firing a connected app keeps says "Waiting for" the app (and when a session was last connected) or "Received by" it, with the app's logo and connection name. Audit says who an approved answer is waiting for. Claude Code is told when the owner decides a held answer about a watch firing, and its status line shows at most three watches.
- 1dedec1: Experimental watches: a watch still compiling opens on its own page, which shows the compile live and turns into the watch once compiling ends.
- 1dedec1: Experimental watches: the iOS and Android apps show an agent's requested instruction change and let the owner approve it or keep the current instructions.
- 1dedec1: Experimental watches: lexical recall accepts `match: "regex"`, run by a linear-time matcher with size limits, so a pattern can never stall the gateway. Unsupported patterns are refused with a message naming the fix.
- cd8feda: An agent connection can compile several watches at once: up to three of its own and four across all connections, with any further request waiting its turn and told how many wait ahead of it. The Watches page and the compile transcript show a waiting request, and the transcript names the model that ran the compile. In Claude Code, a watch whose instruction change waits for you reads "active · change awaiting your approval", the plugin's session is no longer warned about another session's closed event stream, and a held answer the session has already collected no longer prompts it again once you approve it.
- 79e147f: Experimental Watches now skip scheduled reminders that fell during a deliberate pause. Missed reminders still run after ordinary gateway downtime.
- cc6ac23: A watch for mail "from someone other than me" now sees automated mail. Omnesis does not make a person out of an address that identifies nobody, such as a no-reply mailbox, so those messages reached watches with no sender at all and a filter on the sender could never match them. A watch event now keeps every role a document named, with no person attached where none was linked, so the message still counts as sent by someone who is not you.
- 7ad567c: The WhatsApp source now runs on Baileys 7.2.0, whose Signal-protocol sessions run in a WebAssembly core and read the session state existing pairings already hold, so no re-pairing is needed. Full-history pairing keeps advertising the native macOS platform WhatsApp requires.
- 7e2f1e7: Prevent false process-cleanup errors on Windows when a delayed event loop has not yet read an already-sent shutdown receipt.
- @omnesis/agent@0.10.0
  - @omnesis/agent-integration@0.10.0
  - @omnesis/cli-shared@0.10.0
  - @omnesis/cloud-relay@0.10.0
  - @omnesis/collector@0.10.0
  - @omnesis/config@0.10.0
  - @omnesis/core@0.10.0
  - @omnesis/eval@0.10.0
  - @omnesis/gateway@0.10.0
  - @omnesis/gateway-client@0.10.0
  - @omnesis/source-sdk@0.10.0
  - @omnesis/types@0.10.0

## 0.9.0

### Minor Changes

- e409eaa: Browser capture skips more private pages and redacts credentials. The extension now skips pages with a one-time-code or payment-card field (including inside open shadow roots), multi-factor, API-key, token, Cloudflare Access and token-link paths, and a built-in list of mail, messaging and password-manager sites that applies before any collector connects. Bearer tokens, JWTs, private keys, API keys with a known prefix, and credential-looking values assigned to a credential's name (`password: …`, `DB_PASSWORD=…`) shown on a page are replaced with `[redacted]` in the browser, and again by the gateway on ingest.

  The gateway independently checks every captured page and visit against URL, host and capture-policy restrictions on ingest and redacts their titles, text, addresses and metadata, including submissions from older extensions. Sensitive-form checks require an updated extension because only the browser can inspect the page DOM; these checks include accessible open shadow roots. Pages and visits stored before this release are left as they are.

- dfd963e: Add an optional HTTPS privacy approval service. A generic review and binary decision contract covers held answers, Watch approvals, and changes to Watch instructions without requiring integrations to understand each approval type. Events use HTTP message signatures; callbacks require a dedicated revocable bearer credential and optionally an Ed25519 signature, with recipient key verification before sensitive delivery. The app and service share the existing atomic approval paths.
- Quo can also index workspace calls with the same API key as messages: participants, status, duration, summaries, transcripts and voicemail when the workspace's plan provides them. Calls are reread over a bounded window to pick up details that arrive later.

  Experimental connected-agent Watches require `OMNESIS_EXPERIMENTAL=1`, the gateway's Watches opt-in and an Answer connection explicitly allowed to keep watches. A capable agent can create and manage its own watches and receive approved firings through a receive-only event stream or an owner-configured hook. Agent-host permissions apply to each agent separately. Approving these new connected-agent watches requires an updated mobile app or the portal; older apps can still handle their existing device-owned watch approvals. Update the gateway and the receive helper together before using this new experimental delivery surface.

  Preserve retained Calendar, Notes and Call Log history across import-age limits by enumerating complete metadata membership during collector upgrades.

  Refresh saved GitHub commits after upgrading so existing commits receive account-owner metadata used by Watch conditions. Re-reading preserves document identities and waits for complete snapshot coverage before reconciling deletions.

  Preserve Gmail draft identities across collector upgrades, edits and in-place resyncs so unchanged drafts deleted for good do not return under a new identity. Retain existing draft namespace identities and protect sent mail when retiring legacy raw draft identities.

  Disabling draft indexing removes tracked drafts without making draft requests. Older untracked copies can remain and may need manual removal.

  Older collectors can discard the added identity tracking. Unrecorded older revision aliases cannot be reconstructed, and deleting a legacy raw draft identity for good can also suppress sent mail that retains that same message id.

  Reconcile an indexed Gmail draft when it is sent or discarded between listing and reading it, while protecting ordinary sent mail. Keep its reconciliation bookmark when a successful reply is unreadable, so a later sync can update or remove the saved draft.

  Preserve raw-message draft identities from released cursors during the first reconciliation after an upgrade, even when mail history has no changes. Only confirmed draft revisions that are not active identity anchors are eligible for raw-copy cleanup; ordinary sent mail is protected.

  Keep previously indexed iMessage history during limited imports, fail safely when inventory queries fail, and avoid scanning empty message ID ranges after a history restore.

  A page screenshot missed because the captured tab was not in view is now taken the next time the tab comes back into view, for up to half an hour and a few tries; navigating the tab elsewhere or closing it drops the shot. Safari on iPhone and iPad takes page screenshots too while they are switched on in the shared capture settings, and the app sends each one after its page.

  Reuse verified HTTP connections in the CLI and collector's paired gateway adapter, and spread out repeated tunnel reconnect attempts during outages. Interrupted requests are never replayed by the adapter.

  Renew authenticated relay routing sessions without interrupting active requests and streams.

  The iPhone and iPad app contains a Safari extension that saves the pages you read in Safari to the Web Pages source, under the same capture settings as the desktop browser extension. It uses the phone's own gateway connection, so it needs no pairing of its own. A resync of Web Pages is now refused whichever device first captured into it, since no device holds a copy of the pages to send again.

  On Windows with an Intel CPU that has AMX, the gateway no longer crashes with a heap corruption error (0xC0000374) when it unloads a local model: after the local decision or completion model's idle timeout, or when swapping or rebuilding with another local embedding model. llama.cpp cannot free a model on such a host, so the gateway keeps each local model it has loaded until it restarts, reuses that copy when the same model is loaded again, and logs this once. Shutting down now completes, closing every store first, but the process can still end with that status as it exits, because Node frees the local embedding model when it ends the thread that holds it.

- d49df41: Tinfoil is a new backend for confidential inference: its models run in attested hardware enclaves, and the gateway verifies the enclave (the processor's attestation report, and its code against the signed release of its public source) before sending anything, then encrypts every request to it, so the provider cannot read prompts, documents, images or audio. A failed verification sends nothing. The backend's row in Settings → Models → Backends shows the verified enclave with its proof and a download of the evidence, and `omnesis backend attestation <name>` prints it. Tinfoil can serve the agent, embedder, OCR, transcriber and decision roles.

### Patch Changes

- **Experimental Watches:** Require every resolved address of an owner-entered plain HTTP watch hook to be private, loopback, link-local or Tailscale. Refuse public mapped IPv4 and other special-purpose addresses before sending; HTTPS remains available for public hooks.

- **Experimental Watches:** Bind Claude watch delivery tickets to their authenticated MCP resource URL. Hold tickets when the configured gateway, path or query changes, preserve legacy pending notices, refuse redirects, and discard issuance results that finish after a session or configuration switch.

- **Experimental Watches:** Hold queued Watch webhook firings when their connection or agent loses Watches access. Recheck current authority after DNS and before starting each request, preserve retry budgets and stale-claim fences while held, and keep other connections delivering behind held batches.

- 1747605: Fix intermittent Android source setup and refresh errors after a gateway connection closes while idle. Handle session changes safely during connection recovery.
- 85b3bee: Keep Android recordings, quick notes, dictated audio and watch captures bound to their original gateway and device pairing across restarts and pairing changes. Retain older unowned captures and uncertain watch deliveries locally instead of sending them to a newly paired gateway. Unsent notes offer text copying, audio recovery and local discard; recovery-only copies never send automatically. Update both watch and phone to resume automatic wearable delivery when the older component cannot preserve capture ownership.
- 3095599: Prevent Android queued-note cleanup from removing audio that is being captured or saved, even when filesystem timestamps appear older than the app's clock. An interrupted sync of older notes leaves the incoming recording intact.
- 2dd5635: Long compressed recordings now decode and transcribe in bounded chunks instead of expanding the whole recording in memory. Local Whisper, transcription servers and audio chat models preserve the recording's complete duration and transcript timing. Conversation speaker separation and voice enrolment also stream bounded parts, preserve their timeline and group voices across the complete clip. Cancellation stops and joins the decoder even while a model processes a chunk; the six-hour processing budget includes decoding, and a recording's decode timeout remains retryable without disabling transcription for later clips.
- 39922c5: Google Calendar and Apple Messages documents now carry what a write-only connector needs to act on an event or a conversation without a read scope, and whether the owner already did. Calendar events gain `eventId` beside the calendar-qualified external id, `recurringEventId`, `etag`, `sequence`, the owner's `selfResponseStatus`, `organizerIsSelf`, `transparency` and `visibility`; a cancelled event is still removed from the index rather than kept. Messages conversations gain `chatGuid`, `selfMessageCount`, `lastMessageFromSelf`, `lastSelfMessageAt`, `unreadCount`, `lastReadAt` and per-message `guid`, `handleId`, `fromSelf`, `isRead`, `isDelivered`, `replyToGuid`, `threadOriginatorGuid`, `dateEdited` and `dateRetracted`, read from newer chat.db columns only where the database has them, and the `rcs` service is declared beside iMessage and SMS. Each field is declared in its source's metadata profile.
- 68b314d: The Claude Code backend no longer fails a turn when the model calls an Omnesis tool by its bare name: Claude Code refuses the call and the model retries with the offered name, up to three times a turn. Each tool result reaches the model within the CLI's output limits, at most 45,000 characters, instead of as a file reference the session cannot read: a large batch keeps its leading entries and names the ones to call again.
- f7b6041: A collector and the CLI can reach a gateway behind Cloudflare Access with a per-machine service token: `omnesis gateway access-token set|show|clear`, the installer's `--access-client-id` and `--access-client-secret-file` for `--collector`, or the `OMNESIS_ACCESS_CLIENT_ID`, `OMNESIS_ACCESS_CLIENT_SECRET` or `OMNESIS_ACCESS_CLIENT_SECRET_FILE`, and `OMNESIS_ACCESS_GATEWAY_URL` variables. The token is saved like the device token and sent only to the gateway it was set for. A refusal by Cloudflare is reported as such. Without a service token nothing changes.
- 0fe3917: Adding a source on a collector that has just connected no longer fails with "Source assignment changed while it was being added; retry the add". A collector now reads as online only once its connection is fully set up and it has been sent the sources it hosts, and it carries out the gateway's requests in the order they were sent, so an older list of its sources can no longer overtake a newer request or list.
- 3e2a66c: A collector whose connection to the gateway was never acknowledged after it sent its greeting now reconnects on a fresh connection after 30 seconds, instead of staying connected but unauthenticated until restarted.
- 51f1848: Keep existing collectors syncing through upgrades and malformed attachments. iMessage history verification skips gaps in message IDs, respects date cutoffs for older databases, and refreshes reactions changed in place. Existing sync positions from older releases are retained; an upgrade verifies history in yielding batches instead of starting over. Collector updates on macOS preserve the installed LaunchAgent's resource class.

  Shared attachment parsers handle long whitespace runs and malformed PowerPoint and Excel files without quadratic work or unbounded column allocation. Office archive decompression is capped, and complex attachment parsing runs in a subprocess with time and JavaScript heap limits that override inherited collector flags so one file cannot freeze the collector's event loop. These protections apply to every source that uses the shared extractor. iMessage, Gmail, Google Drive, Outlook and OneDrive enforce actual content byte limits even when a file's advertised size is smaller.

  Transcriber status checks the runtime as well as installed model weights, reports why it cannot run, and retries unavailable runtime loads. The CLI also uses the runtime verdict offered by older gateways, and existing source transcription retry state remains intact.

  Fresh deletion confirmations continue on quiet syncs for affected Apple sources and OneDrive, so a collector restart or an unchanged source cannot leave confirmed deletions permanently indexed. Transient and authentication failures while downloading Google and Microsoft attachments retain the page for retry instead of silently advancing past it.

  Snapshot-based deletion respects import-only age limits, including pending and replicated deletion evidence. Completed raw inventories can certify membership across all ages, so genuinely removed older items still earn deletion through the normal corroboration and delay safeguards. Filtered or legacy observations cannot borrow that authority, including across collector upgrades and gateway restarts. Narrowing an import window keeps existing history, and configuration changes revoke stale queued deletion work. Membership projection stays off the gateway writer.

  Android Health Connect recovers deletions missed after expired change tokens through complete authorized table inventories, with daily then weekly confirmation. Incomplete permissions, reads or oversized inventories preserve existing rows. Interrupted ordinary history pagination keeps its checkpoint, and health sync and membership encoding run off the UI thread.

- c9aeaab: Organize iOS and Android settings around compact source rows with sync status and refresh controls. Each source opens its own page for controls, what is sent, and how it works. Disabled sources remain visible as Off. Align privacy-policy labels and remove the iOS Health Sample Probe debugging screen.
- 68b314d: A request whose client closed its side before the body was complete is answered with a retryable 408 `REQUEST_BODY_INCOMPLETE`, as a body that stops arriving already is, instead of a bare 400 a phone would count against its batch.
- 9fc63da: Repair private writable homes for installer-managed Docker daemons during updates, including existing installations and unchanged image tags. Preserve custom home settings and mounts, and save the original Compose file before repairing local transcription startup under host account IDs.
- 8e32141: Documents with a preview, such as a captured page's screenshot or an iMessage photo, show it as a thumbnail in search results and recent lists in the portal and the iPhone and iPad app, and at the top of the document. A document with attachments lists them as a row of tiles under its details, each with the file's thumbnail or an icon for its type. The portal's Search page and the app's Search tab have source chips that limit a search to one or more sources by adding or removing a `source:` filter in the query. Text in the iPhone and iPad app follows the system text size. On an iPad or an opened foldable iPhone the app shows its menu as a sidebar, turns to landscape, and shows the agent's Timeline beside the conversation when there is room.
- 6ccc022: A fleet update of an OpenClaw or Hermes integration is no longer left reading "dispatched" for an hour when the gateway restarts while the integration updates. The plugin keeps a result it could not send and reports it, with the update it is running, when it reconnects, and the device's row is settled on that connection: installed when the harness runs the requested build, failed when it has neither an update running nor a result. The plugin also reports failure, and leaves the harness running, when `omnesis update` left its plugin unchanged: an update a plugin runs for itself now exits non-zero when that plugin's refresh fails or the host's update has no such integration to refresh. A gateway or plugin from before this change keeps the previous behaviour.
- 39922c5: Gmail now indexes the owner's unsent drafts, so a write-only connector can see a live draft, including edits made by hand in Gmail, without a Gmail read scope. Each active draft (up to 500) keeps one stable indexed identity across edits: existing namespaced draft identities stay namespaced, while older cursors and newly tracked drafts use their original raw message id. The document carries `extra.isDraft: true`, `extra.draftId`, `threadId`, the RFC 5322 `messageId`, `inReplyTo` and `references`, `direction: sent` and the recipients, subject and body. An edited draft updates its document; sent or discarded drafts are reconciled on the next sync without deleting an ordinary sent message. A mailbox that refuses drafts (403/404) keeps syncing its mail. `isDraft` and `draftId` are declared in the Gmail metadata profile and are absent on every other message. Drafts are indexed by default, including for accounts added before this release; a per-account `indexDrafts` setting (`omnesis config set /sources/gmail:<account>/params/indexDrafts false`) turns them off. Disabling it makes no draft requests and removes tracked drafts on the next sync without touching the mail cursor; older untracked copies can remain and may need manual removal. Setting it back to `true` lists the drafts afresh on the next sync.
- 68b314d: Gmail messages and drafts keep their complete non-transport headers, such as List-Unsubscribe, Auto-Submitted, Precedence and List-Id, in `extra.rawHeaders`. Mail indexed before this change carries them once it is read again, for example by a resync.
- 39922c5: Gmail messages and drafts carry their sender, recipients, Reply-To and labels as structured metadata (`fromAddress`, `toAddresses`, `ccAddresses`, `bccAddresses`, `replyTo`, `gmailLabels`). Drafts keep their established indexed identity, including legacy raw message ids, so adding this metadata does not bypass a permanent deletion by moving the same draft to a new identity. Older untracked duplicate copies cannot always be identified for cleanup.
- 39922c5: Google public holiday calendars sync without a sync token, which Google refuses for them, so their incremental syncs no longer fail with HTTP 410; a token stored earlier for one is dropped.
- 2dd5635: Recover deletions missed while Gmail history or a Google Drive change cursor was unavailable, including older retained documents outside the content import window. Fresh metadata inventories use bounded durable pages, preserve existing document IDs and content backfill, and require ordinary repeated absence confirmation. Large accounts keep constant-size source cursors. Older gateways continue ordinary content and change sync without receiving unsupported deletion authority.

  Keep legacy draft copies until their replacements are admitted. Bind deletion authority to the source instance's captured settings and import policy, and preserve pending inventory pages during capability outages.

- 7ead98d: Require historical upgrade and mixed-version compatibility checks on the exact release commit before tagging or publishing. A daily, manually dispatchable cohort checks actual released state and clients from version 0.7 onward.
- 5f4a300: The gateway no longer shuts down when a source icon's host resolves to an address it cannot reach, such as an IPv6 address on a network without IPv6 routing. The icon download fails and the source is shown without its icon, as for any other failed download. The same applies to the client metadata documents and key sets that external agents' sign-in reads.
- 8e32141: Apple iMessage makes every photo, video and PDF in a conversation a document of its own, holding the file's extracted text or, when there is none, a line saying what the file is, who sent it and when; it links to the message that carried it. The collector makes a small thumbnail of each on the Mac, with `sips` and Quick Look, which the gateway keeps as that document's preview. Thumbnails are on by default; Save previews, under Settings… in the source's menu on the Sources page (`sources.<id>.documentPreviews`), turns them off for new files while keeping those already saved, and turning it back on gives the files synced meanwhile their thumbnails gradually, newest first. What reading a file found is kept in the collector's local iMessage cache and reused while the file is unchanged, so a photo is read once; it is dropped when its message is deleted. When the Mac's Contacts can be read, a handle that exactly one contact card matches shows that name beside it in the conversation's title and on each message line. On an existing install, conversations already synced change gradually after the update rather than in one pass: each sync that brings no new message renders up to 25 earlier days holding photos, videos or PDFs again, newest first, and fewer when those days hold many files; days whose handles gain a contact name are rewritten up to 200 per sync, newest first; and thumbnails of a long history arrive 100 per sync, newest first.
- 5ffa27b: The iMessage source no longer stalls the collector on a long message history. When many conversation days change at once, for example when Messages downloads or offloads attachment files, a sync re-renders at most 200 of them, newest first, and later syncs take the rest. Each conversation's reactions are read once per sync instead of once per day, and the collector keeps answering the gateway between days, so other sources and the Sources page stay responsive. This optimization needs only a collector update, with no gateway update or from-scratch resync. Existing checkpoints resume in place; changes to metadata or attachment state can trigger a bounded background refresh of previously indexed days.
- d8fc8f2: The iMessage source no longer reads the whole message history on every sync. Each sync checks the last week in full, notices deleted messages and conversations anywhere through counts Messages keeps indexed, and checks the older history a share at a time, so on a history of hundreds of thousands of messages a sync with nothing new takes a fraction of a second instead of several seconds, without holding the collector up. The sync position the collector stores is about ten times smaller; on a very long history it could exceed its 32 MB ceiling, which failed every sync. The first sync of a long history no longer renders every conversation day twice, a deleted conversation is removed from search even when nothing new arrives on the Mac, and a data cutoff that moves forward each day no longer makes the next sync re-read everything. Existing checkpoints convert in place, with history verification and a bounded background refresh when metadata or attachment state differs. Moving the collector back to an earlier release can make it reread its iMessage history and reintroduce earlier sync behavior, including deletion risks for limited imports. Prefer forward fixes. A gateway or database downgrade is not safe merely because a collector can read an older cursor; restoring a coherent backup taken before updating is the rollback path.
- cecf54e: Treat an unsupported input codec reported by older bundled FFmpeg builds as an unreadable recording, so it does not trigger a decoder recovery probe or count against transcription model health. Decoder startup and output encoder failures remain runtime failures; cancellation and decode timeouts retain their existing handling.
- 656a59d: On an iPhone or iPad that reaches its gateway through the relay or the home network, a background sync no longer fails with "Could not connect to the server." when the app wakes after iOS suspended it. The app's local route to the gateway is repaired and the request sent again, so Apple Health, Movement and Places keep syncing in the background instead of showing "Last sync failed" until the app is opened.
- 38b5815: Keep offline iOS notes and Watch recordings bound to their original pairing, including across restarts and token rotation. Phone drafts capture their owner before typing or microphone permission waits, so changing pairings before pressing Done cannot retarget a recording or its transcription. Hold captures whose pairing is unknown or different, expose local recovery, and prevent an interrupted upload from deleting retained audio after a pairing change.

  Automatic Watch capture delivery requires both the iPhone and Watch apps to support capture ownership. A new Watch app holds captures locally when paired with an older phone app and displays update guidance. An updated phone retains captures from older Watch builds, and any captures without a recorded owner, in Unsent notes for text copying or audio export. Same-pairing captures retain their owner through phone upgrades and token refreshes; unknown captures are never assigned to the current gateway.

  Keep the sole audio of a phone voice note when a gateway cannot accept it: retry temporary outages, wait for an older or disabled voice capability, and retain oversized recordings for explicit export from Unsent notes. A refused voice upload never silently drops the only recording in these cases.

  An upgraded Watch releases its local copy only after a positive versioned acknowledgement of durable iPhone app custody. Transport completion, failed saves, in-flight duplicates, and delayed legacy replies retain the copy for retry. Legacy unowned text is delivered to a capable phone for local recovery even when its first upgraded flush occurs after ordinary expiry.

  Historical completion markers never count as new custody receipts. Keep expired Watch audio and interrupted or previously seen questions in manual-only local recovery, without re-asking or automatically turning them into notes.

  Bind live and queued Watch text questions to their original pairing too. Keep a durable manual recovery copy before starting a pinned gateway runner. Older unowned, already-seen, expired, or differently paired questions never execute automatically; opening a recovery copy never turns it into a note. An older phone cannot receive the upgraded Watch's owner-protected question until it updates.

  Use a separate protected transport envelope for owner-aware Watch captures. A phone rollback or transfer cannot turn a cached capability flag into permission for an older phone to forward private captures; old receivers cannot dispatch the protected payload, and no old acknowledgement releases the Watch copy.

- 3e90c34: Safari capture on iPhone and iPad now starts on a gateway that asks for your passkey before giving Safari its access: Settings → Safari shows Confirm with passkey, which opens your gateway's own page in the system's sign-in sheet, and your passkey there confirms that one request. This applies once a passkey is confirmed on a linked Omnesis account and the phone reaches the gateway through the relay or joined by signing in; other phones and gateways without an account are unchanged. A gateway older than the app keeps saying it is waiting for a passkey.
- c8ad188: The iPhone app delivers each source's waiting uploads in the order they were queued, whatever the clock says: two pages queued in the same millisecond, or after the phone's clock stepped back, no longer reach the gateway out of order. Uploads already waiting when the app updates keep their place, ahead of everything queued since. Batches the gateway keeps refusing are no longer deleted to make room for newer ones: the phone keeps up to 25 of them (20 MB) for 30 days, a further refused batch waits in the upload queue until the user discards the set-aside data, and the warning on the Sources screen and in Settings says how many wait that way.
- 68b314d: Keyword search on a large corpus no longer falls back to slow on-disk ranking for hours after a burst of indexing. The in-memory keyword index gave up following new and changed chunks once too many piled up, and was only rebuilt by the regular 2%-of-the-corpus or 6-hour checks, so searches took tens of seconds until then. It now asks for a rebuild once its pending changes reach half of what it can hold, and again if it gives up anyway, and the gateway rebuilds promptly, spacing rebuilds by at least as long as the last one took. Each give-up is logged with its reason and numbers.
- 301a9a4: An experimental Kondo source, offered when the collector runs with `OMNESIS_EXPERIMENTAL=1`, indexes LinkedIn direct messages through Kondo's MCP server: one conversation per chat per day, archived chats included, Kondo labels as tags, and the people you message keyed by their LinkedIn member ids, with your own messages resolving to you. It signs in with OAuth in the browser, renews the grant in the background, calls only Kondo's read-only tools, and reports a closed Kondo tab as something to open rather than a sign-in to repeat, continuing where it stopped. Each document carries the chat's `threadKey`, the `inboxProfileId` it was read as, the other members' `participantProfileIds`, and the day's `direction`, `selfMessageCount`, `lastMessageFromSelf` and `lastSelfMessageAt`.
- 0c6f25d: The in-memory keyword index's cap on changed text between rebuilds is now a setting, `search.lexicalIndex.deltaMaxPostings` (default 2000000, from 100000 to 50000000). Past half of it the index rebuilds; past all of it keyword search ranks from disk until the rebuild lands. Each search worker and the main thread hold their own copy at about 20 MB per million postings. Raise it on a corpus where many documents change at once; it takes effect when the gateway restarts. With the setting unset, nothing changes.
- b975be8: Local Files now indexes supported documents inside Git working trees, including repositories selected directly as folders. Git metadata stays excluded, along with secrets, build outputs, dependencies, and unsupported file types. Existing sources discover eligible files on their next sync without a resync.
- e9b972f: Local Files now notices a file saved again within the same filesystem timestamp tick as its last sync, such as an editor replacing the file or a quick second save on a filesystem with whole-second times. Such a change was previously skipped until the file was edited again.
- cecf54e: When Homebrew cannot install or upgrade the required Node runtime on macOS, name the supported manual Node prerequisite before installing Omnesis. Intel Macs may require Node from nodejs.org; update both terminal and service runtime selections before an Omnesis upgrade.
- faff02e: The decision model can judge people-merge suggestions. With `gateway.backfill.mergeCandidates.judge` set to `enforce`, it asks whether both sides are individual people and whether they are the same person, merges clear matches as undoable rules, dismisses clear non-matches (different people, meeting rooms, role mailboxes, platform senders), and leaves the rest for you; `shadow` records its verdicts without acting. The default is `off`, which changes nothing. The cut points are settings under `gateway.backfill.mergeCandidates.judgeThresholds`, and every verdict is recorded in the decision ledger and shown on the portal's merge candidates and merge rules.
- 39922c5: Structured metadata for Google Contacts, Google Drive, GitHub (threads and commits) and Notion.

  - Google Contacts: etag, resourceName, starred, groupResourceNames.
  - Google Drive: fileId, parents, driveId, headRevisionId, version, ownedByMe, canEdit, starred, lastModifyingUserIsMe.
  - GitHub threads: nodeId, headSha, stateReason, assignees, requestedReviewers, bounded comment, review, review-comment and review-thread ids, authorIsSelf, reviewRequestedFromSelf, mentionsSelf. Commits: authorIsSelf. Thread documents re-render once (render version 5).
  - Notion: parentId, dataSourceId, lastEditedTime, archived, inTrash, createdByUserId, lastEditedByUserId, createdBySelf, lastEditedBySelf.
  - Notion fix: database rows parented by a data source no longer lose notionDatabaseId.

- 2f5359a: Open pending privacy reviews promptly in the iOS and Android apps on launch, return, and foreground updates. Notification taps go directly to the named review, and review screens start at the approval controls even for long answers. Remove redundant loading requests and preserve explicit navigation and ongoing decisions during concurrent updates.
- f407e83: Require Node 24.22.1 or newer within Node 24, or Node 26.12.1 or newer, matching mandatory confidential-inference dependencies. Installation preflight also refuses an unsupported Node when npm engine checks are disabled. The installer selects a supported Node before updating; source and package update preflights refuse unsupported targets before changing packages, the checkout, or services. Managed service runtimes are checked alongside the interactive runtime where their selection can be read. Application startup refuses unsupported Node before loading configuration, so older package updaters cannot silently restart an unqualified target. Upgrade Node in both your terminal and service runtime selections before using an older updater.
- 388d79e: The installer and `omnesis update` allow five global-install attempts for publication-lag failures, waiting 30, 60, 120 and 120 seconds between them. These pauses total five and a half minutes, in addition to the time npm itself takes, so a download-server 404 cached for up to five minutes can expire before the final attempt. Unrelated npm failures are still reported immediately.
- 0b91c9c: The installer and `omnesis update` retry publication-lag failures when npm lists a just-published version of Omnesis or a dependency but cannot serve it yet. This includes a missing tarball (404) and dependency metadata that temporarily reports the version as missing (ETARGET). Unrelated npm failures are reported immediately.
- cf4b666: Experimental Omamobile Messages and Phone sources, offered with `OMNESIS_EXPERIMENTAL=1` on a Linux collector, index the SMS conversations and call log the phone's own apps keep: one conversation per contact and day, one call-log document per day, and the `omatel_messages` and `omatel_call_log` tables.
- 68b314d: Single-shot features on the Anthropic API (the entailment verifier and other one-shot completions) now ask each model not to think in the form it accepts, read from the Models API: thinking disabled, thinking between tools only, or, on a model that cannot stop thinking, the lowest effort with room for the answer. A model whose capabilities are unknown is still followed through its refusals. Their token usage is now recorded as spend.
- 39922c5: Gmail, Slack and Quo documents now carry what a write-only connector needs to answer without a read scope on the provider, and whether the owner already did. Gmail messages gain `direction` (sent or received), `unread`, `archived` and `starred` refreshed on every label change, and the RFC 5322 `messageId`, `inReplyTo` and `references` beside `threadId`. Slack days gain `direction`, `selfMessageCount`, `lastMessageFromSelf`, `lastSelfMessageAt`, the `workspaceId` and `channelId`, every `threadTs` and the ones still `unansweredThreadTs`, and `latestTs`. Quo texts gain `fromSelf` and the `quoNumberId` of the line, beside the conversation id in `threadId` and the number in `quoNumber`. Each field is declared in its source's metadata profile.
- 8e32141: The browser extension can save a screenshot of each page it captures, shown as the page's preview in the portal and the apps. It is off by default; one shared setting, on the extension's Options page and popup or in the portal under Settings… in the Web Pages source's menu on the Sources page, turns it on for every paired browser. The shot is the visible part of the page only, taken after the same five-second dwell while the tab is the active tab of a focused window, downscaled to at most 1280 pixels and kept under 512 KB. Screenshots are not redacted the way captured text is. Chrome allows an extension screenshots only with access to all sites, so turning them on asks Chrome for that optional permission in each browser. The gateway keeps one preview per document in its own store (`previews.db`), encrypted when live-storage encryption is enabled, includes it in backups and exports, and deletes it with its document on every delete path. Documents and search results carry an optional `preview` reference to `GET /documents/<id>/preview`.
- 68b314d: `omnesis devices pair --ttl` mints a pairing code that lasts from one minute to two hours, and the gateway refuses a code lifetime outside that range. `omnesis pair --code-file <file>` (or `-` for standard input) redeems a code read from an owner-only file, and the installer's `--collector --code-file <file>` or `OMNESIS_PAIRING_CODE_FILE` keeps the code off every command line.
- cd5380d: The experimental Plaud source, offered when the collector has `OMNESIS_EXPERIMENTAL=1`, now syncs a connected account's recordings. Every sync used to finish with no recordings, because the collector never asked the source for them.
- 39922c5: Quo texts show the name the workspace's Quo contacts give a number beside it, in the title, the From and To lines and on the person, the way iMessage texts show contact names. Texts already indexed are read once more to pick up names.
- 39922c5: A Quo source indexes a Quo (formerly OpenPhone) workspace's text messages through Quo's API with a workspace API key: every number, sent and received, one document per message, grouped by conversation, with the workspace's own side resolving to you.
- 07bb890: Keep portal pages loading through the relay when browsers share a network with other connected devices. Relay connections have room for ordinary browser traffic, and a gateway at its channel limit refuses only the new connection. Interrupted portal downloads show a reload action, and stalled page reads stop waiting and can recover.
- 68b314d: A search the agent gives up on no longer keeps the searches behind it waiting. Searches waiting for a search worker are now withdrawn as soon as their caller gives up, and the next waiting search goes to whichever worker frees first. A search already running finishes in the background and its answer is discarded.
- 39922c5: The Slack session mode reads a missing Slack sign-in a second time before reporting the source signed out.
- 39922c5: A Slack source indexes a Slack workspace with a user token: one document per channel or conversation per day, with its threads, edits and deletions reconciled over a bounded window, and read positions as analytics. Each source is named after its workspace and shows the Slack mark. An experimental session mode, offered only with `OMNESIS_EXPERIMENTAL=1`, reads a workspace the Slack desktop app on a Mac is signed in to.
- 39922c5: `omnesis sources add` no longer fails when the sign-in's event stream drops: it reads the flow's state from the gateway and carries on, and stops once the flow has finished.
- 0ee65c5: `omnesis sql --db sqlite` queries of the document database now run on threads of their own with a time limit, so a long scan no longer holds a read worker the rest of the gateway shares. A query reaching the limit is stopped and answers 504 with advice on narrowing it. The limit is the new `gateway.sql.timeout` setting, 15 seconds by default and held between 1 and 60 seconds; the `OMNESIS_SQL_TIMEOUT_MS` environment variable, in milliseconds, takes precedence over it. Analytics queries, including those sources make, are unchanged. `omnesis sql` waits 65 seconds for an answer by default; `--timeout <seconds>` changes that wait.
- dba08fe: A collector syncing right after the gateway restarts no longer fails with "Storage capacity cannot be verified". The gateway now opens for requests only once it has measured its storage capacity, and a capacity measurement that fails is retried a second later instead of pausing sync until the next scheduled measurement.
- 39922c5: `omnesis sources sync-now` syncs the named sources, or every source of a type, at once and waits for them to finish, joining a run already in progress instead of starting another. It reports each source's outcome and exits non-zero when one did not finish. The gateway serves it as `POST /admin/sync-now`; an older gateway tells the CLI to update it.
- 51f1848: Check the audio decoder before reporting local or HTTP transcription ready, and retry local Whisper loading after its installation or home permissions are repaired. Pending recordings keep their retry state while runtime dependencies are unavailable.
- df8aa7b: Two updates that start at the same moment on a host whose previous update was interrupted no longer fail with a "no such file or directory" error, or both proceed. One clears the interrupted update's lock and runs; the other reports that another update is running, or waits for it when asked to. This applies to `omnesis update`, to a source install's launcher and to the installer.
- 0c6f25d: Watches (experimental) catch up on a backlog much faster. An event no node of a watch could react to now only moves that watch's cursor, and a run of such events shares one write; a watch is evaluated every second while events arrive, reading up to 1000 at a time. What a watch fires, and when, is unchanged.
- 8f361a0: WhatsApp conversations are titled with the contact's name instead of a phone number with hidden digits such as `+1∙∙∙∙∙∙∙∙42`. WhatsApp sends that hidden form for people whose number it keeps private, and a name saved under one of the person's two WhatsApp identities was missed when the chat used the other. A name that arrives after a conversation was indexed now updates its titles in place. A resync of the WhatsApp source retitles conversations indexed before this update.
- d1828ca: WhatsApp stops connecting as soon as WhatsApp refuses the account or the link, instead of retrying it. A refused account (`403 forbidden`, which can mean it is banned or restricted) is treated like an unlinked device: the source says why, and no further login is attempted, across collector restarts and a re-enabled source, until the device is linked again with `omnesis sources reauth whatsapp:<account>`. A link that another connection took over (`440`) stops until the source is turned off and on again, so the two connections do not keep displacing each other. Every other close is still retried with a growing delay. The unlinked-device message now names the re-link command.
- 61fe450: WhatsApp connects with the WhatsApp Web version web.whatsapp.com currently serves, falling back to the version Baileys publishes and then to the bundled one, and looks the version up again when WhatsApp refuses it as too old. Previously a collector restart could leave WhatsApp refusing every connection with a 405 until Baileys published a newer version. When the refusal persists, the source now says that WhatsApp rejected the client version, names it, and what to check.
- Updated dependencies [f407e83]
- Updated dependencies [e6e33f7]
- Updated dependencies [da8c96b]
- Updated dependencies [8e32141]
- Updated dependencies [e65685d]
- Updated dependencies [e65685d]
- Updated dependencies [e65685d]
- Updated dependencies [4d6d5d5]
  - @omnesis/core@0.9.0
  - @omnesis/gateway@0.9.0
  - @omnesis/agent-integration@0.9.0
  - @omnesis/cloud-relay@0.9.0
  - @omnesis/cli-shared@0.9.0
  - @omnesis/collector@0.9.0
  - @omnesis/config@0.9.0
  - @omnesis/eval@0.9.0
  - @omnesis/gateway-client@0.9.0
  - @omnesis/source-sdk@0.9.0
  - @omnesis/types@0.9.0

## 0.8.1

### Patch Changes

- The gateway's Tailscale helper program is built with `golang.org/x/net` 0.62.0, which fixes CVE-2026-78661, a denial of service through crafted HTML input. Release images and source installs both rebuild the helper with it.
- @omnesis/agent-integration@0.8.1
  - @omnesis/cli-shared@0.8.1
  - @omnesis/cloud-relay@0.8.1
  - @omnesis/collector@0.8.1
  - @omnesis/config@0.8.1
  - @omnesis/core@0.8.1
  - @omnesis/eval@0.8.1
  - @omnesis/gateway@0.8.1
  - @omnesis/gateway-client@0.8.1
  - @omnesis/source-sdk@0.8.1
  - @omnesis/types@0.8.1

## 0.8.0

### Minor Changes

- 27e7f9e: The Android app can pair by signing in with your Omnesis account in every build, including the one from Google Play. The pairing screen shows one "Sign in with cloud account" button beside scanning a QR code and entering a code by hand; tapping it asks whether to sign in with Google or with a passkey.
- cbebcdb: The semantic search index keeps one bit per dimension of each passage's vector and ranks by Hamming distance, then re-ranks what it finds with the full vectors stored in the index database. A graph that held floats took about 3 KB a passage in memory; it now takes about 250 bytes, so a corpus of millions of passages fits a few gigabytes instead of tens, and semantic search comes back on installs where it had degraded to keywords. The graph is rebuilt once from the stored embeddings on the first start after the update; nothing is embedded again.
- fc45238: Settings has a Connectivity tab on every gateway: one summary of how devices reach the gateway away from home, a page for each way in, and an optional step-by-step setup. Tailscale already on the gateway machine can be set up from the portal, which runs `tailscale serve` or `tailscale funnel` or shows the command to run; your own domain or reverse proxy is checked before it is saved; and the MCP server can be turned off on any address away from home.
- ae80b1b: An account can take its credential from a self-hosted Nango instead of a sign-in here. `omnesis broker set` points the collector at Nango, `omnesis broker link` binds an account to one or more Nango connections after confirming whose account each is, and `omnesis sources add` then offers that account without asking for a credential. Notion, Google, Outlook, Strava, GitHub, Granola, Lunch Flow, Coinbase and IMAP support it. Each credential the broker hands out is checked against the linked account before it is used, `omnesis broker status` runs the same check, and a brokered account that needs a new sign-in says to sign in again at the broker. Removing a brokered source removes only the link, never the grant.
- a2ec774: The Decision model can now run on any decision model provider, set up from the portal, the iPhone and Android apps, or `omnesis decision`. Pick a provider from the presets — Ollaya or Ollama on this machine, or a hosted decision API (TypeSafe, OpenRouter, Ollama Cloud, Perplexity, Fireworks AI, Baseten, DeepInfra, Vercel AI Gateway, Cloudflare Workers AI, OpenAI, Google AI (Gemini), Microsoft Foundry, Fastino, AI/ML API) or any other System One server — and pick a model; the model lists come from each preset and the models.dev decision catalog. A provider is one backend with one key, serving its OpenAI-compatible API, its decision API, or both: adding OpenAI, Google AI, Fireworks AI or OpenRouter sets up both, and a backend already set up for the agent gains its decision models without asking for the key again (`omnesis decision enable <backend>`). The decision API is the backend's `inference.backends.<key>.decision` block, assigned as `<backend>/<model>` on the stable path. A model is asked one test question when it is saved, so a model the server lacks or a refused key is reported then instead of by every decision failing. Every decision threshold is now a setting, defaulting to the value tuned on TypeSafe Jev: `enrichment.dates.worthThreshold` for email dates in time queries, which re-sorts the emails already judged from their stored scores when it changes, and `brain.thresholds` for each of the Brain's decisions. A model that scores higher or lower than Jev is brought in line by moving them. A chat model answering decisions now asks a few questions at a time instead of all at once.
- 61d78e6: A TypeSafe-compatible endpoint of your own can serve the Decision model: one on this host needs neither an API key nor remote inference, and one elsewhere on your network needs remote inference allowed but no key, while any `typesafe.ai` endpoint still needs its key. In experimental mode, the Decision model can also run on a local GGUF chat model (`local/<file>.gguf`) or an OpenAI-compatible server that returns token log-probabilities, such as llama-server, vLLM or Ollama (`<backend>/<model>`); each question is answered from the probabilities the model gives its one-token answer labels, and a question it cannot answer leaves the decision unanswered, as when TypeSafe is unreachable. Outside experimental mode such an assignment is refused, because every decision threshold was tuned on TypeSafe Jev. `scripts/eval-decision-cassette.mts` measures how often a candidate model agrees with recorded decisions and how much of what they passed it would keep.
- 8d3b6c2: The gateway can join your Tailscale network as a device of its own, with no Tailscale app on its machine: turn it on in **Settings → Tailscale**. It stays off, and writes nothing, until you do. A source install now builds the small Tailscale helper program this needs whenever it installs or updates, with the Go already on the machine or a pinned Go release it downloads from go.dev and checks (about 1.5 GB in the checkout); if that build fails, the install or update completes without the device and says why. The Docker image already includes the program. Its public address for cloud agents is now chosen with the other addresses under **MCP server**.
- 8dedef8: The iPhone app's pairing screen has a **Sign in with cloud account** button beside scanning a QR code and entering a code. It opens a second screen where you choose Google or a passkey. Every build of the app includes it.
- e07c8a5: Keyword search now finds Chinese, Japanese, Korean, Russian and other non-Latin words. The first start after this update rebuilds the keyword index in the background, in small batches that give way to your requests; search keeps answering from the existing index until the new one is complete, the keyword index takes up to twice its usual disk space meanwhile, and a restart resumes the rebuild. Once this release has started, an older release cannot write to that index: if an update rolls back, or you move back to an earlier release, deleting a document fails and new documents are not indexed there until you update again or remove `index.db` and `index.usearch` so it rebuilds the search index.
- e07c8a5: Agents on the gateway's own computer can reach the MCP server at `http://localhost:7601/mcp` (the gateway's port plus one) with no certificate to trust. The gateway listens there on loopback only, by default. If another program already uses that port the gateway starts without it and says so; to free it, set `gateway.localMcp.enabled` to `false` or choose another port with `gateway.localMcp.port` or `OMNESIS_LOCAL_MCP_PORT`.
- 8d3b6c2: Settings → Connectivity → MCP server sets how far the MCP server answers on each address: a Tailscale address can keep it to your Tailscale network or put it on the Internet too, and through Tailscale on this computer that publishes the MCP server alone while the portal and your devices' connections stay on your tailnet, unless you tick **Also reachable from the Internet** for them; keeping part of the gateway off the Internet this way needs Tailscale 1.104 or later on the gateway's computer. Agents on the gateway's own machine can always sign in at its localhost address, and **Connect an agent** offers it when no other address answers MCP. Grok bot is listed with ChatGPT and the Claude apps as an agent that needs an address reachable from the Internet, and a Tailscale address kept to your network says so to all three.
- 5fa4315: The Omnesis account and the cloud connection are now available on every gateway, without setting an environment variable. Settings offers to connect the gateway to an Omnesis account, and `omnesis cloud` is always available in the CLI. A gateway you never connected keeps working as before; opening its Omnesis account page asks the relay only whether new accounts need an invite. A gateway connected earlier, while the setting was on, reconnects with the connection it saved; unlink it under Settings → Connectivity → Omnesis account if you no longer want it.
- 6ac9a17: Add Omnesis Lab to Settings in the portal, iOS and Android apps. Experimental mode reveals independent toggles for Brain, Tasks and Watches; new installs start with these features off, while upgrades preserve existing use. Tasks is now one of these experimental features: a gateway that runs without `OMNESIS_EXPERIMENTAL=1` keeps its tasks but no longer offers Tasks until it is started with the flag and Tasks is turned on in Omnesis Lab, which an existing task history does automatically. Tasks can run without the Brain, and disabling Tasks removes its tools and instructions from every agent. Rename the background agent to Brain and its portal debug route to `/portal/debug/brain`, retaining old links and protocol names for compatibility.
- 5fa4315: Omnesis accounts are invite-only. Creating an account needs an invite link: paste it under Settings → Connectivity → Omnesis account, or run `omnesis cloud connect --invite <link>`. Each invite creates one account and expires, and with an invite you can create your account with a passkey alone, without Google. Signing in to an account you already have needs no invite. Opening an invite link in a browser shows whether it still works.
- 9f9908d: Resync has two modes. In place, now the default in the portal and in `omnesis sources resync`, deletes nothing: the source is read again from the start and each item updates the record already indexed, so records keep their ids, items deleted one by one stay deleted, and the source stays searchable throughout. From scratch — `--from-scratch` in the CLI — is the previous behaviour: everything the source indexed is deleted and imported again. `POST /admin/sources/:id/resync` takes a `mode` and reports the one it applied; a request that names none is resynced from scratch, as before. The iOS and Android apps' Resync action offers the same two modes, in place selected; paired with a gateway that predates the modes, they keep the previous from-scratch resync and its confirmation.
- e07c8a5: **Settings → Storage** shows how much space the gateway and each source take, month by month, and accepts an optional maximum gateway size. Disk protection is always on: when a disk that holds the gateway's stores reaches 95% used space, or has less than 500 MiB available, the gateway pauses syncing, indexing and other work that grows its stores until space clears a small margin; nothing is deleted, and reads and search keep working. A gateway whose disk is already above 95% used stops syncing as soon as it runs this release: free space, or raise `gateway.storage.maxDiskUsedPercent` (at most 99). Settings shows a warning while storage needs attention. Retention of old source data stays off unless you set it.

### Patch Changes

- 70401f9: On the portal's Access page, an address that did not answer the gateway's certificate check is checked again on the next visit instead of being remembered as untrusted for a minute.
- d1e860c: The iOS and Android apps keep a question typed into the Ask screen while the app is still opening at launch. On iOS the words and the keyboard used to vanish when the launch conversation arrived; now the field keeps both, and the words stay with that conversation. When the app was about to reopen your most recent conversation, typing first keeps you in the new one you started instead of swapping the earlier one in.
- ed1773a: A model backend no longer stays "probing" until the gateway restarts when the configuration changes while the gateway is still checking that backend, for example when a device registers its sources just after startup. The roles assigned to that backend become available once the check succeeds.
- 1501c54: `omnesis backup` no longer fails while the backup is still running because one progress check could not reach a busy gateway. The backup runs on the gateway either way, and `omnesis update`'s pre-update backup waits the same way. The command now keeps checking, and still reports a gateway that stays unreachable for five checks in a row.
- b80727f: The gateway prepares its database far faster on every start. Each start rebuilt the index that finds the same attachment saved in two places, which reads every document in full, and re-checked every recorded Brain decision against the source it read. The index is now rebuilt only when it is missing or out of date, and the database records each decision's source as the decision is saved, so the history is checked once, on the first start after the update.
- 26c49d0: With the experimental Brain on, the gateway no longer freezes for several seconds once a day while the Brain looks for colliding tasks, overlapping dates and contradicting notes. That search read through the whole store on the thread every request waits on, and paired every dated note with every other one, years of history included; it now runs on a background reader, pairs only the dates near today, and resolves merged people once per search. It finds exactly the same candidates as before.
- 23a5612: Keep the startup page within the viewport, with a scrollable step list, compact rows, and a horizontal Omnesis wordmark. Progress updates preserve the list's scroll position.
- dca8f32: Settings → Connectivity says when Tailscale on this computer serves the gateway on your Tailscale network only, and not on the Internet.
- 9d051cb: A source install whose update failed and could not roll back no longer stays down until someone runs `omnesis update` on it. When a service manager starts the gateway or collector over such an install and no update is running, the launcher restores the last completed release (its commit, dependencies and build) and the daemon starts on the release it ran before. A restore that fails is tried again no sooner than 15 minutes later. Other commands are still refused until the install is repaired, and the update itself is not applied again.
- ef956c0: Opening a document in the portal or the mobile apps no longer freezes the gateway for seconds on a large corpus. Listing a document's attachments read every document in the store to find the one it was asked about, and held up every other request while it did; it now looks the document up by its id directly, and finds its attachments the same way. The other routes that accept a document id or an id prefix (`omnesis` commands included) use the same lookup. Results are unchanged.
- a809deb: The Brain's daily re-check no longer times out its own verifier calls. A background re-check waits for a free verifier before its 45-second limit starts, a check that gets no answer keeps an unchanged note's verdict, and a note the sweep has queued waits behind the rest of the backlog. A verifier call cancelled before its Codex turn starts no longer runs anyway.
- 8ca6458: The gateway serves a startup progress page before opening its databases and initializing services. Saved portal links open automatically when the gateway is ready. Database preparation runs off the main thread, independent worker pools start in bounded parallel groups, and the portal renders before source metadata finishes loading.
- 96f1345: Switching the embedder to a model served by another machine on the network, with `inference.allowRemoteInference` on, now re-embeds the corpus in the background as intended. The re-embed was refused as if remote inference were off, and search stayed on the previous model.
- 06779ed: "Set it up for me" under Tailscale on this computer no longer replaces another app the computer already serves through Tailscale. It uses the first of ports 443, 8443 and 10000 that is free or already serves the gateway, says which, and runs nothing when all three are taken or Tailscale won't say what it serves.
- 8d3b6c2: Settings → Connectivity, Tailscale on this computer: the setup only moves on once Tailscale does what the box says, unticking it while it still serves the gateway offers **Stop serving this gateway**, as its own page does, which turns the address off again, the check button appears under the command the gateway could not run and the refusal clears once it finds the change done, the page lists where Tailscale sends each port another app holds, and an address on port 8443 or 10000 says that agents such as ChatGPT connect only on port 443, including in the MCP server step, which now names the port. Its address is now one agents sign in through on its own, so it is never saved as the gateway's public address; a public address you saved as that name keeps working as before, and goes when you stop serving it.
- 2a81ec8: Source icons rasterize much faster, which matters most on a Mac. Drawing an SVG icon read every font installed on the machine, once per icon, and sources waited their turn for it when they first synced and the first time the Add Source list opened. An icon now reads the fonts only if it draws text. Icons look the same.
- 77106b9: Indexing catches up across restarts. An unfinished indexing scan now records its position in `index.db` and resumes from it after a stop or a restart, instead of starting over from the first document; an interrupted scan no longer moves the watermark past documents it never reached, and the boot-time reset only applies to a watermark that no complete scan verified. While a backlog drains and nothing else needs the machine, scan pages grow to `indexer.catchUp.maxPageSize` (default 1000) and the pause drops to `indexer.catchUp.minBetweenPageSleep` (default 10ms); a user request in flight, or an `index.db` WAL that checkpoints cannot keep up with, returns the scan to `indexer.pageSize` and `indexer.betweenPageSleep`. `indexer.catchUp.enabled: false` keeps the configured pace on every page. The next page's embedding now starts while the previous page is written. `GET /status` reports the documents without an index row (`index.backlog`) and the scan in progress (`index.scan`: position, documents per second, page size, pause and what is holding it back); `GET /index/stats` reports the same scan and uses its rate for the ETA.
- 876a056: The Docker installer no longer stops at a single failed read of the image registry while it chooses the newest release. A read that gets no answer, or a busy or failing one from the registry, is tried up to four times with a growing pause, and each retry says why. A refused login, a missing repository and an oversized response still stop straight away. When the reads keep failing, the final error names the last cause.
- 92038d8: On macOS, installing or reinstalling the gateway and collector services no longer fails when launchd answers "Operation not permitted" to the request that starts a service it has just registered. The installer used to end in its "start the daemons yourself" mode with the service in fact running. `omnesis service install`, `reload` and `start` now start a newly registered service without first stopping the copy launchd has already started, and treat a refused start as a failure only if the service is not running. Each service also starts about ten seconds sooner, because the copy launchd started is no longer stopped and started again.
- 756f15e: Every local embedding model offered for install now works on long documents. BGE Small, BGE Large, mxbai Embed Large and Multilingual E5 no longer crash the gateway on a chunk longer than 512 tokens: the model reads its first 512 tokens instead. Nomic Embed embeds chunks longer than 512 tokens correctly; until a rebuild, those chunks keep their earlier, less accurate vectors, and every other chunk's vector is unchanged. Switching the embedding model, or stopping the gateway, while the local embedder is busy now stops it promptly, leaving the unfinished documents to index later instead of recording them as failed.
- c6b1e93: On macOS the gateway service now runs as a standard service instead of a background job, which macOS gives the lowest CPU priority and throttled disk access. Requests from the apps, the portal, search and agents are answered in milliseconds rather than seconds. The collector stays a background job, so its syncing still gives way to the programs you are using. `omnesis update` rewrites the gateway's LaunchAgent and restarts it under the new setting.
- 39372bd: The portal's People → Rules page loads in a fraction of a second on a large store, and the gateway no longer freezes while it loads. Grouping the rules looked up each rule's merged identity by walking every email, phone or name the store knows; each lookup now goes straight to its entry, names through a new index built once on the first start after the update, and the page is read on a background reader. It lists exactly the same identities and rules as before.
- cfea74c: The iOS and Android apps reconnect to the gateway as soon as the network returns or you come back to the app, instead of waiting out a retry delay of up to 37 seconds. While reconnecting, Settings says the phone is offline or that it is retrying, and keeps the underlying error visible; it no longer reads as a failed connection or suggests pairing again because the internet dropped. Rejected credentials and certificates that fail verification are reported separately, and TLS verification and the pairing are unchanged.
- 07336ab: Notion databases with a text property named like a date property's derived column ("Date Start" beside "Date") sync again instead of failing on a duplicate `date_start` column; databases without a collision keep their column names. A nested block Notion will not read renders without its children instead of stopping the sync, and a page deleted between search and fetch is skipped for the run. The gateway now refuses an analytics schema that declares a column twice, and a collector discards a stored page the gateway refuses as invalid while its cursor is uncommitted, so such a page no longer keeps a source failing forever.
- 80a9054: When a source update refuses because `npm` does not run, the message now ends with the directory of the Node running the update and the `PATH` that was searched, so a fleet update's result on the gateway says where to put `npm` on the other machine.
- 1bb7021: Asking the assistant about someone whose name also matches your own no longer leaves the conversation waiting for half a minute or more before it answers. To count a person's emails, chats and meetings, the people lookup read every one of their documents in full, which for your own record is most of the store. It now reads each document's type from a small index, so the same counts take well under a second. The gateway builds the index once when it first starts after the update, which adds about a minute to that start on a large store.
- ada9855: An experimental Plaud source, offered with `OMNESIS_EXPERIMENTAL=1`, indexes the recordings of Plaud voice recorders as conversations: it signs in with the code Plaud emails, transcribes each recording with the assigned transcriber (or uses Plaud's transcript when none is available or the recording is too large), and adds Plaud's summary.
- 7fb96ee: Opening the Privacy page in the portal or the mobile apps no longer freezes the gateway for up to a second or more once agents have asked many questions. Each page of exchanges read the full agent transcript of every exchange on it, often megabytes each, though only a failed exchange whose own record names no cause is presented from it; it now reads a transcript only for those exchanges, and builds each page on a background reader instead of the thread every request waits on. The pages show exactly what they showed before.
- ec867f8: A public address saved in `gateway.publicBaseUrl`, from the portal's Remote access setup or with `omnesis config set`, takes effect at once: MCP sign-in, agent discovery, phone pairing and source sign-in callbacks use it without a gateway restart, and so do the extra addresses in `gateway.mcpResourceUrls`. When `OMNESIS_PUBLIC_BASE_URL` sets the address, the portal shows it and says it can't be changed there.
- 5681aaf: When the agent cites a row from your structured data (a run, a transaction, a health sample), the gateway no longer freezes for seconds on a large corpus. Finding the document the row belongs to read an index entry for every document in the store, on the thread every request waits on; it now looks the document up by its id within the source directly. Following a record's connections uses the same lookup. Citations are unchanged.
- aeff6f1: Building the Docker images from source no longer runs out of memory while compiling: the image build compiles one project per compiler process, as a source install on a smaller machine already did, so its peak is the largest project's rather than the whole build's. A source install or update whose build heap is set below 6 GB by hand, through `NODE_OPTIONS`, now also builds one project at a time, even on a machine with plenty of memory.
- 2cc5568: A proxy on the gateway's own machine, such as Tailscale Funnel, Caddy or nginx, no longer needs `OMNESIS_TRUST_PROXY=true` or a restart: the gateway believes the client address such a proxy reports, so its rate limits apply to each Internet client. Publishing the gateway through Tailscale Funnel from Settings no longer asks for the setting first. `OMNESIS_TRUST_PROXY` is now needed only for a proxy on another machine.
- 32a06d3: A search no longer holds up the rest of the gateway while it reads its results' links. The links and file type of each result are now read on a read worker, and only for the results the search returns, instead of on the gateway's main thread for its whole candidate pool. On a busy store that read could freeze every other request for a second or more.
- aea5fbc: A gateway stopped while a search was still running no longer aborts with `terminate called after throwing an instance of 'Napi::Error'`. Shutdown now waits for the running search to finish instead of stopping its thread mid-call, drops the searches queued behind it, and finishes the rest of its cleanup meanwhile.
- 8758cc4: The list of sources you can add, in the portal, the mobile apps and `omnesis sources add`, no longer takes up to three seconds to open when a collector is busy syncing. The gateway asked every connected collector for its sources on each request and waited for the slowest; it now asks each collector once when it connects, and answers from what it reported. The list is unchanged: a collector that is updated and reconnects shows its new sources at once, and one that goes offline or is revoked is no longer offered.
- 41a38ed: Google Calendar keys its events by account as well as id, so a second linked Google account that sees the same calendar no longer fails every sync; the table is rebuilt with the wider key the first time the source registers, and DuckDB moves to 1.5.6, which checkpoints that key without crashing. Gmail paces itself against the per-user quota it shares with other clients and backs off on rate limits. Google Drive recovers a page token it refuses, the address scan runs in linear time, and `maxAge` takes `unlimited`. A GitHub snapshot walk stores what it has between repositories. An embedding chunk that overflows node-llama-cpp 3.21+'s usable context shrinks and retries instead of failing.
- bc4bed3: Source setup instructions render bold text and clickable links, with copy controls for exact URLs and longer values. The Web Pages setup opens the browser extension installation guide, and source-setting labels use sentence case with clearer help text. The source picker uses five columns at desktop widths and fewer on smaller screens. Discord, Telegram, Immich and Paperless-ngx are available without experimental mode.
- ca62e22: A query run with `omnesis sql`, or from the portal's SQL view, no longer freezes the gateway while it runs. The query ran on the thread every request, timer and task waits on, so a scan of a large store held up phones, collectors and the portal for seconds; it now runs on a background reader with a database connection of its own, and the gateway keeps answering in the meantime. Results, row limits and refusals are exactly what they were.
- faee3de: The startup page answers sooner on a gateway's first start after an update from source. Loading the gateway's code held every request for several seconds while its TypeScript was converted; that conversion now happens on a separate thread while the page answers.
- 85d3cec: Add manual background cleanup of Brain run logs, chat history and old backups from Settings → Storage, with persisted progress, cancellation and protection for active conversations and the newest backup.

  Expose storage measurements, limits, source trimming, rolling retention and history/backup cleanup through `omnesis storage`, including JSON output, job progress, waiting and cancellation of history cleanup. Job lookups read durable progress by ID without scanning recent job lists or the source inventory.

- 7ae3262: The installer now tries again when Tailscale or Let's Encrypt fails a certificate order with a server error or turns one order down, waiting 10 and then 30 seconds between tries. Before, one such failure left the install on the self-signed certificate until the installer was run again. A refusal that names a setting to fix, such as HTTPS certificates being off for the tailnet, is still reported at once.
- fe654f6: Settings → Connectivity can take a gateway that Tailscale on this computer publishes through Funnel off the Internet again: the "Also reachable from the Internet" box stays ticked while the gateway is public, and unticking it keeps the address on your Tailscale network only.
- 0a8f6e5: Settings → Connectivity, Tailscale on this computer: the list of ports other apps already use sits inside its box and reads in the same grey text as the explanation above it.
- 76517ad: `omnesis update` on a source install now refuses before it changes anything when `npm` does not run. Before, an update that a collector or gateway service ran with no `npm` on its `PATH` moved the checkout and failed at `npm ci`. The rollback then failed the same way, and the service did not start again until someone ran `omnesis update` by hand.
- 305567a: A gateway running from source could move a healthy vector index aside on every restart and rebuild it, because its validity check treated any failure to start the check as proof of a corrupt file, and each rebuild left another copy of the index on disk. The check now runs directly under Node instead of through `npx`, and only its explicit verdict or a native crash quarantines the file. At most one quarantined copy is kept and older ones are removed at boot, including on encrypted installs, whose cleanup previously missed them. The shutdown log no longer reports a persisted graph when none was held in memory, and index saves now survive a power loss.
- c240946: The installer and `omnesis update` now say so when ffmpeg's download fails. npm leaves that optional package out without an error, and voice notes then could not be transcribed, failing only later as "will be retried". The warning explains what is affected and how to fetch it. Published Docker images now fail their build instead of shipping without ffmpeg.
- 77106b9: The gateway's writer holds the database for shorter stretches on a large install. The knowledge cascade, the near-duplicate apply, the people backfill and the collapsed merge-candidate sweep stop after a short time slice and resume, and the sweep finds its candidates on a read worker. The WAL is checkpointed between writes once 2,000 frames wait, rewound once it passes 64 MiB and cut back to that size, so it no longer grows without bound while readers run back to back; `GET /admin/scheduler-metrics` reports the checkpoints as `walCheckpoints`. Long reads that pinned the WAL (source statistics, the near-duplicate DF table, document id lists) now read in chunks. The indexer resumes an interrupted scan after a restart, paces its catch-up to the backlog, and no longer counts documents older than a source's cutoff as missing. Keyset cursors are row values, so their next-page queries stay index seeks. A new, off-by-default task refreshes SQLite planner statistics one index at a time; turn it on with `gateway.backfill.plannerStatistics.interval`.
- Updated dependencies [8ce8f47]
- Updated dependencies [884a6de]
- Updated dependencies [583aa23]
- Updated dependencies [eb3b159]
- Updated dependencies [0ef2668]
- Updated dependencies [324ad9a]
- Updated dependencies [ece9a88]
- Updated dependencies [03f1165]
- Updated dependencies [ed09a89]
- Updated dependencies [85d3cec]
- Updated dependencies [a46abbd]
- Updated dependencies [338deb4]
  - @omnesis/gateway@0.8.0
  - @omnesis/source-sdk@0.8.0
  - @omnesis/agent-integration@0.8.0
  - @omnesis/cli-shared@0.8.0
  - @omnesis/cloud-relay@0.8.0
  - @omnesis/collector@0.8.0
  - @omnesis/config@0.8.0
  - @omnesis/core@0.8.0
  - @omnesis/eval@0.8.0
  - @omnesis/gateway-client@0.8.0
  - @omnesis/types@0.8.0

## 0.7.8

### Patch Changes

- 6469b9b: A collector registering itself with the gateway now tries again when the request is lost in transit or the gateway answers that it is not ready yet (502, 503 or 504), for about two minutes. A busy gateway can drop that first request even after it answers its health check. The collector used to exit on it, and in a combined Docker install that stopped the whole container, gateway included, until Docker restarted it.
- 0be13af: With the experimental Brain on (`OMNESIS_EXPERIMENTAL=1`), starting an organization cohort no longer holds the gateway's writes for seconds on a large corpus. The check that a cohort's sources have no other maintenance in progress walked every maintenance record the Brain had ever made, inside the write that collector syncs, sign-ins and browser captures queue behind; it now looks up each of the cohort's few sources directly, and admission confirms only the retry it selected instead of reviewing every released one.
- 6977f12: `omnesis sources sync --wait` no longer times out on a sync that finished before it looked. A small sync can complete between two of its once-a-second checks, and a source that was already syncing (`Sync skipped; … was already syncing`) can finish before the first one. Either way the wait never saw the source syncing, ignored the finished run, waited out its whole timeout and failed. It now also accepts a run the gateway records as finished, or failed, after the command was given.
- 0d1b78a: The gateway no longer pauses for a second or more while it starts on a large Brain transcript archive. The startup check for transcript saves and deletions a crash interrupted now reads only those entries instead of every transcript in the archive's index.
- Updated dependencies [6469b9b]
  - @omnesis/collector@0.7.8
  - @omnesis/agent-integration@0.7.8
  - @omnesis/cli-shared@0.7.8
  - @omnesis/config@0.7.8
  - @omnesis/core@0.7.8
  - @omnesis/eval@0.7.8
  - @omnesis/gateway@0.7.8
  - @omnesis/gateway-client@0.7.8
  - @omnesis/source-sdk@0.7.8
  - @omnesis/types@0.7.8

## 0.7.7

### Patch Changes

- 55df1c9: Agent searches no longer pause the gateway. The graph evidence an agent search gathers for its hits — copies, conversations and link trails — is now read on the gateway's read workers, so on a large corpus other requests, phones and collectors keep being served while it runs, and several agent searches run at once instead of one after another. Saving and pruning Brain run transcripts also no longer reopens their index for every file, which made each save and each retention pass hold the gateway for a moment.
- 55df1c9: On a machine with less than 14 GB of usable memory, `npm run build` (run by the installer and by `omnesis update` for a source install) builds one TypeScript project at a time. The build peaks at about 2 GB instead of 3.5 GB and produces the same output, but takes about twice as long. A machine with more memory, a 16 GB one included, builds everything in one process, as before.
- 1587ab5: Fixes from the 0.7.6 Docker test:

  - `omnesis doctor` on a fresh Tailscale install no longer fails its permission check. The installer and the daily renewal job now leave the Tailscale or mkcert certificate and its `tls/` directory owner-only, as the gateway's own renewals do. The Docker launcher now writes the host records it leaves for the doctor (`host-network`, `host-disk-encryption`) owner-only too. Before, each command rewrote them world-readable, so even `omnesis doctor --fix-permissions` could not keep the check passing.
  - `omnesis backup list` lists your backups. Before, it ignored the word and started a full backup. Any other word after `omnesis backup` is now refused instead of ignored.
  - When the gateway stops before it ever answers, the installer now says so. Before, it reported that the gateway did not answer `/health` within the wait, as if it had timed out.
  - On Linux, a Docker install now writes its compose file and install record owner-only whatever the account's umask, so the doctor's permission check passes on Ubuntu too. A re-run tightens files an older install left group-writable.
  - A second Docker install on the same Docker daemon, such as one run with `sudo` beside an existing install, is now refused before it writes anything, with the command that frees the name. Before, it took over the first install's containers, stopping that install and failing midway with an unrelated keyring error.
  - `omnesis backup list` shows the time each backup started, not only the date.

- 55df1c9: Each of the gateway's worker threads starts with less loaded. The date recognizer, the language detector, the phone-number metadata, the HTML converter, the mDNS browser and the Anthropic SDK now load the first time a thread uses them, not with every worker. On an empty install an io worker holds about 120 MB instead of 220 MB and a cpu worker about 60 MB instead of 165 MB. A gateway on a 7 GB machine starts with about 600 MB less resident.
- Updated dependencies [55df1c9]
  - @omnesis/core@0.7.7
  - @omnesis/gateway@0.7.7
  - @omnesis/agent-integration@0.7.7
  - @omnesis/cli-shared@0.7.7
  - @omnesis/collector@0.7.7
  - @omnesis/config@0.7.7
  - @omnesis/eval@0.7.7
  - @omnesis/gateway-client@0.7.7
  - @omnesis/source-sdk@0.7.7
  - @omnesis/types@0.7.7

## 0.7.6

### Patch Changes

- e0f83b3: Docker installs read more cleanly and report the host correctly.

  - `omnesis update` reports its pre-update backup as one line, even when it runs without a terminal. Before, a run without a terminal printed the backup's JSON report in the middle of the update.
  - Re-running the installer removes an old updater image that the last update kept because it was still running.
  - `omnesis doctor` on a Docker install reports the disk encryption of the host, not of the container's mount. It no longer warns that there are no service units, since Docker runs the containers.
  - When `keyring migrate` finds every secret file already encrypted, it now prints one line instead of a table of zeros.

- The gateway now sizes its io, search and cpu worker pools to its memory budget: `gateway.memoryLimitMb`, else a container's memory limit, else the machine's memory. So a gateway with less than 16 GB, including a Docker gateway capped below 16 GB on a bigger host, starts fewer workers and stays responsive. An empty gateway used to reach about 3.5 GiB, and on a small machine without swap it could stall for seconds at a time and take minutes to answer. With a 7 GB budget the pools now start 2, 1 and 1 workers instead of 6, 3 and 2. Budgets of 16 GB or more keep the previous sizes, and an explicit `gateway.ioConcurrency`, `gateway.searchWorker.concurrency` or `gateway.cpuConcurrency` still wins.
- 0dc576f: A fleet update of an OpenClaw machine now ends with OpenClaw running the new plugin. Before, OpenClaw's attempt to load the new plugin while it ran could time out waiting for the old plugin to stop, leave OpenClaw unable to serve, and leave the device without an update result until OpenClaw was restarted by hand. `omnesis connect openclaw --refresh` also no longer reports a failed refresh when OpenClaw saved the plugin but could not load it while running; it says the restart loads it.
- Updated dependencies [e0f83b3]
- Updated dependencies
- Updated dependencies [0dc576f]
  - @omnesis/core@0.7.6
  - @omnesis/gateway@0.7.6
  - @omnesis/config@0.7.6
  - @omnesis/agent-integration@0.7.6
  - @omnesis/cli-shared@0.7.6
  - @omnesis/collector@0.7.6
  - @omnesis/eval@0.7.6
  - @omnesis/gateway-client@0.7.6
  - @omnesis/source-sdk@0.7.6
  - @omnesis/types@0.7.6

## 0.7.5

### Patch Changes

- 51939cc: `omnesis update` on a machine without a gateway, such as a collector-only host, no longer warns about the gateway's schema migrations: those migrations run only on the gateway's host. A source install's update keeps npm's audit, funding and deprecation notices out of its output; npm's errors still print.
- 82ac724: Re-running `install.sh --docker --collector` on a machine whose collector is paired already now keeps that device and needs no new pairing code. It used to demand a code every time (and refuse without a terminal), and redeeming it paired the machine again as a new device, leaving the old one and its sources behind. A `--code` given anyway, or another `--gateway-url`, still pairs again.
- 1f38dc4: On a Docker host that only collects, `omnesis update` now records the update as finished once the collector restarts on the new image. Before, every later `omnesis update` warned that the previous update did not finish and pulled and recreated the collector again.
- 82ac724: On Docker, `omnesis folders share` and `unshare` now return only once the container they recreate is back: running, and healthy for the gateway of a `--combined` install. A command run straight after a share on a combined install used to find no gateway answering ("Cannot reach gateway").
- f88e9e6: Docker installs under colima, OrbStack or Rancher Desktop on a Mac can update. The update container mounted the Mac-side path of the Docker socket, which only Docker Desktop's VM can bind-mount, so `omnesis update` stopped with "error while creating mount source path … operation not supported"; it now mounts the VM's own socket. Re-run the installer once on such an install to rewrite its compose file. The gateway's online backup, which every update takes first, also copies its directories entry by entry: colima's file share refused the bulk copy with "Permission denied".
- eca8488: A gateway in Docker's default bridge network no longer offers phones addresses they can never reach. `omnesis devices pair --kind ios|android` and the portal's pairing screen used to list the container's own bridge address and the `omnesis.local` name the gateway announces inside Docker as addresses the phone "can use"; they are now listed as not offered, with the reason. Instead the `omnesis` command on the host records the host's LAN and Tailscale addresses, its `.local` name when the host answers mDNS (macOS, or Linux with avahi), and the port Docker publishes, every time it runs, and the gateway offers those, so a new address from the router is picked up by the next command. The portal's address list for connecting an agent uses the same host addresses. Native installs and Docker's host networking are unchanged.
- 97f6fde: `install.sh --docker` now checks that Docker's storage has room for the images (about 4 GB) before it writes anything, and a pull that still runs out of disk says so at once instead of retrying and telling you to check the network. `OMNESIS_DOCKER_PULL_DISK_GB` changes the requirement; 0 skips the check.
- 82ac724: Re-running `install.sh --docker` onto another release (the upgrade path for releases older than `omnesis update`) now removes the previous release's images of that install once the new gateway serves, as `omnesis update` does. They used to stay on the machine, a gigabyte or more each, until `omnesis uninstall`.
- 82ac724: `install.sh --docker` run by an account outside the `docker` group now says the daemon's socket refused it and how to join the group, instead of telling you to start a Docker daemon that is already running.
- a31ae32: A first `install.sh --docker` that stops before its containers start — the images will not pull, or the collector's pairing code is refused — now removes the compose file, install marker and `omnesis` command it wrote. They used to stay, so the host looked like it had a Docker install (and a later native install was refused) although nothing ran. An existing install is never undone.
- 82ac724: `omnesis uninstall` of a Docker install now leaves nothing behind in two more cases. Re-running it after an uninstall that stopped part way still removes the job that renews the Tailscale certificate. And the uninstall that runs without the launcher (`npx omnesis uninstall`) now removes every older release's images and that renewal job too, as the launcher's does.
- bd8e4df: `install.sh --docker` now checks, before writing anything, that it can write the config directory and `~/.local/bin`. An account whose home it cannot write, or a config directory an earlier `sudo` run left to root, gets a message naming the directory and the `chown` that fixes it, instead of a bare `mkdir: Permission denied` partway through.
- 82ac724: An installer re-run over an existing install keeps the embedding model it already downloaded: it no longer asks again on a terminal, or reports "Model download failed" for a model it already has. And a Docker re-run after one that stopped part way now also removes the release images the containers were still running.
- 513e85b: `omnesis restore --force` no longer deletes what the machine owns. It used to replace the whole config directory, so restoring a backup from `omnesis backup --list` deleted every other backup, the downloaded models, exports and logs, and, on a Docker install, the Compose file and install marker. A restore now replaces only what a backup holds (the databases, config material, tokens, TLS certificates and the recovery envelope), removes items of that kind the backup does not hold, such as an index it was taken without, and keeps everything else, including this machine's image tag and keyring settings in `.env`. A failed restore still leaves the directory as it was.

  On a Docker install, `omnesis restore` now works from the host: it stops the containers, restores in a one-off container of the gateway's image, starts them again and waits for the gateway to report healthy. At a terminal it asks before replacing a corpus; without one it needs `--force`. A backup copied in from another machine restores with `--code`. `omnesis service start|stop|restart|status|logs` runs its `docker compose` equivalent there instead of failing with a stack trace, and inside a container both commands name the host command to run.

- 303e1c6: `omnesis secure` on an install that is already encrypted but has no recovery code yet, such as a Docker install armed with a passphrase file you supplied, now only writes the recovery escrow and prints the code: it no longer takes a pre-migration backup (or restarts the services) for a step that changes no data.
- 6d3e79d: `omnesis sources add` now exits nonzero when it refuses: a path the collector cannot read (including a host folder a Docker collector has not been given, where it names `omnesis folders share`), a declined credential step, no account to add, or a gateway that rejects the add. It used to print the error and exit 0, so a script or an agent took the source as added.
- 8962092: `omnesis sources add` works without a terminal, for scripts and AI agents. Give a source's settings with `--set key=value` (repeatable) or `--config <json | @file | ->`, and choose among the accounts a collector finds with `--account`; `omnesis sources describe [type]` lists the source types you can add and the keys each one takes. What is given is checked against the source's declared settings before anything is added. Without a terminal nothing is prompted: an answer the command line does not give fails with the flag that supplies it, and so does a sign-in step that needs a typed answer. A sign-in that ends without an account now exits nonzero too. An add aimed at a collector that is restarting, for example after `omnesis folders share`, waits for it to reconnect.
- 822724c: Voice notes and audio files the gateway cannot decode no longer raise "Transcriber: repeated model failures" in Settings → Models. Only failures of the transcriber itself count toward that warning.
- 1df552e: The installer run without a terminal (by a script, or by an AI agent on your behalf) takes the answer Enter would give wherever a question has one: the default embedding model, and under `--docker` encryption at rest with a generated passphrase file. It prints each default with the flag that changes it, and prints the recovery code as words rather than JSON. Its output is plain text when it is not a terminal, and `omnesis model install` draws its progress bar only on a terminal. A Docker CLI found off PATH no longer comes with advice to open a new terminal first: the `omnesis` command finds it there.
- bb18640: A voice note whose audio cannot be decoded is no longer sent to the transcriber on every sync. Its placeholder reads "audio could not be decoded", it is counted apart from the notes waiting for a transcriber, and resyncing the source tries it again. Transcriber outages and other transient failures are still retried as before.
- 7392e86: Updates run without a backup by default. Pass `--backup` to request a pre-update backup; `--no-backup` remains accepted as a compatibility no-op. This applies to package, source, Docker and hardened gateway updates. Update output and documentation no longer recommend taking a backup.
- 7187572: Cancelling a WhatsApp backup import no longer kills its worker thread in the middle of reading the backup's SQLite database, which could crash the whole collector process. The worker now stops between batches, with the database closed.
- @omnesis/agent-integration@0.7.5
  - @omnesis/cli-shared@0.7.5
  - @omnesis/collector@0.7.5
  - @omnesis/config@0.7.5
  - @omnesis/core@0.7.5
  - @omnesis/eval@0.7.5
  - @omnesis/gateway@0.7.5
  - @omnesis/gateway-client@0.7.5
  - @omnesis/source-sdk@0.7.5
  - @omnesis/types@0.7.5

## 0.7.4

### Patch Changes

- a9b453b: Clearer `omnesis update` output, and Docker updates that clean up after themselves. When the update takes its own backup, the plan says so and names the backups folder. The install step now says what it did ("Pulled the 0.7.4 images", "Installed", "Built"), and "Updated to" appears once, as the last line, after the gateway serves the new release and everything else has restarted; with restarts left to you, the last line says what is installed and that the steps above finish the update. A Docker update pulls its images quietly, with Docker's own errors still shown when a pull fails, and pulls the updater image with the others. Once the gateway answers on the new release and the collector has restarted onto it, it removes the previous release's images of that install, about a gigabyte each, and never any other image; an image a container still uses is removed by the next update, and an image it cannot remove is a warning that names the command, never a failed update. The pre-update backup now says why it leaves out the search index: the gateway rebuilds it from the documents. In `omnesis sources add`, the account picker selects with the same keys as the source picker and shows the same hint. `omnesis devices list` sizes its columns to their contents, so a long name or hostname no longer pushes the rest of its row out of line. A CLI token that has never reported its version, such as the one the installer creates, no longer counts as an "unknown" device in `omnesis status` and `omnesis doctor`, and its STATE shows "—". A gateway with experimental mode off no longer lists the experimental Brain's wiki (`brain-knowledge`) or open-loop sources in `omnesis status`.
- 2fcd02b: The Docker installer now explains once that a container has no OS keyring, in the encryption question itself, where it used to print the same point on the line just above. `omnesis search` reports "1 result", not "1 results".
- 9894351: The installer passes `pair --name` only to a CLI that accepts it. The installer at omnesis.dev is always the newest, while the collector it installs is the newest release, so a collector install could fail at pairing with "Unknown option: --name".
- e9e5782: Docker installs and the native collector beside them behave the way they say they will.

  - The `omnesis` command a Docker install writes finds Docker where Docker Desktop, OrbStack and Colima put it, so it works over a non-login `ssh` session, from cron and from launchd, and Docker Desktop's "What's next" advertisement no longer follows a failed command.
  - Adding a folder source for a folder the collector's container cannot see shows only the explanation and the offer to share it.
  - A native collector beside a Docker install names its own command (`omnesis-collector`) in every hint about itself, including the Full Disk Access steps, and `omnesis-collector status` talks to the gateway the collector is paired with instead of asking to trust `localhost`.
  - Collectors pair under the name the installer prints: `<host>-collector`, where `<host>` is the machine's short name without a Mac's `.local`, and `<host>-mac-collector` for the native collector beside a Docker install on a Mac, so the two collectors on one machine have distinct names. Collectors paired before keep their names, and `omnesis pair` takes `--name`.
  - A fresh install no longer asks to restart a collector it has not started yet, and arming the keyring with nothing to migrate prints one line instead of a table of zeros.
  - `omnesis-collector uninstall` names its real device, offers to revoke it on this machine's Docker gateway, and with `--purge` also removes its keys from the OS keyring. `omnesis uninstall` on a Docker install removes the images of earlier releases too.
  - `install.sh --docker --build` tags the images with the checkout's version (`<version>-local`) rather than the registry's newest release, so a later `omnesis update` moves the install onto the published images.

- 5545f87: `omnesis secure` on an install that is already encrypted no longer takes a backup or restarts anything, and reports an already-encrypted set of secret files as nothing to do. The backup's file list lines up its sizes past long names. A native collector beside a Docker gateway sends `omnesis-collector status` and the other gateway commands to `omnesis`, the gateway's own command on that machine. The installer waits long enough for a collector's first start, keeps npm's audit and funding notices out of a source install, reports each launcher it writes once, and `omnesis-collector uninstall --purge` also deletes that collector's service logs.
- 9185355: Add unified voice entry from the iPhone Control and Action button shortcut, the native Apple Watch control for Control Center, Smart Stack and the Ultra Action button on watchOS 26 or later (with a shortcut fallback), and Android's Quick Settings tile and launcher shortcut. External phone capture starts listening immediately and uses the shared decision model to choose a chat question or a note. Without an active decision model, it offers explicit Ask and Tell buttons. Existing in-app Ask and Tell flows retain their behavior.
- b070407: Use the Apple Watch decision-gate setting and capture endpoints for phone controls and shortcuts, including gateways that predate phone-specific capture APIs. Close the iPhone side menu when voice capture is invoked again while its dictation view is already open.
- @omnesis/agent-integration@0.7.4
  - @omnesis/cli-shared@0.7.4
  - @omnesis/collector@0.7.4
  - @omnesis/config@0.7.4
  - @omnesis/core@0.7.4
  - @omnesis/eval@0.7.4
  - @omnesis/gateway@0.7.4
  - @omnesis/gateway-client@0.7.4
  - @omnesis/source-sdk@0.7.4
  - @omnesis/types@0.7.4

## 0.7.3

### Patch Changes

- 74bb5b1: Docker installs on a Mac (Docker Desktop, or another daemon that runs in a VM) can update again. The update container joined the group the Docker socket has on the host, but inside a container the socket belongs to another group (root's, in the VM), so `omnesis update` stopped at `docker compose pull` with "permission denied" on the Docker socket, and its rollback failed the same way.

  **If you installed with `--docker` on a Mac with 0.7.1 or 0.7.2, re-run the installer once**, with the options you installed with — for a default install:

  ```sh
  curl -fsSL https://omnesis.dev/install.sh | sh -s -- --docker
  ```

  It keeps your data, keyring and pairing, asks a container which group the socket has, and moves you to the newest release. `omnesis update` works from then on. Docker Engine installs on Linux are not affected.

  - The installer now asks the updater image which group the socket has inside a container, and the update checks that its container can reach the daemon before it changes anything. If it cannot, it says nothing was changed and which release the install still runs, and corrects the updater's group in the Compose file (run `omnesis update` again) or prints the installer line to run.
  - When a failed pull also fails on the way back, the update now says nothing was changed, instead of "may be built inconsistently".
  - Docker installs pull their images quietly, with one line per image, instead of hundreds of layer-progress lines.
  - On a terminal, the Docker installer's keyring steps print what the native installer prints instead of raw JSON, and the recovery code is shown once, prominently, on the terminal only — never in a log the run's output is captured into. Compose's "Container … Created" lines no longer surround `omnesis` commands that run in a one-shot container.
  - The recovery code's note on the passphrase backend says it recovers your data if the passphrase file is lost.
  - The Docker install's closing tip about multicast and `--docker-network host` is shown on Linux only.
  - The installer no longer adds a PATH line to a shell profile that already puts `~/.local/bin` on PATH, and `omnesis uninstall` on a Docker host says when it keeps the installer's PATH line because other programs share the directory.
  - A source install reports the Node it found once.

- 7456a50: A native collector now installs cleanly on the same machine as a Docker install. Running the `--collector` line a Docker install prints, on that machine, puts the collector beside it with its own command (`omnesis-collector`), config directory (`~/.config/omnesis-collector`), checkout, service and device token, instead of replacing the Docker install's `omnesis` command and sharing its directory and token. When the Docker gateway is on the same machine, the collector dials it at `localhost` and, on a terminal, mints its own pairing code with it. `omnesis-collector uninstall` and the Docker install's `omnesis uninstall` each remove only their own install, and a Docker install is refused while a native install it would take over is still registered.

  A Docker install's collector can now read folders on the host. `~` and relative paths in `omnesis sources add` mean the machine you type on, not the container; a folder the collector's container cannot see is offered for sharing on a terminal, mounted read-only at the same path, and the add continues. `omnesis folders`, `omnesis folders share <path>` and `omnesis folders unshare <path>` manage the shares, which re-runs and updates keep. A path the container cannot see now says so and names the command that shares it.

  The download progress line of `omnesis model install` no longer leaves stray characters behind when it gets shorter.

- c22cc11: Experimental Immich source, offered when the gateway and collector run with `OMNESIS_EXPERIMENTAL=1`. Connect one Immich user's library (Immich 3.0 or later) with that user's API key and the address you open Immich at; a key that belongs to an administrator or holds every permission is accepted with a warning. Each photo and video becomes a searchable document with when and where it was taken, the people Immich recognised and you named, its albums, description and camera, and a link back to the asset; the images themselves are never copied. Only the user's own photos are indexed; photos partners share stay with the partner's own source. A photo moved to the trash leaves the index on the next sync, and one deleted for good leaves after daily full reads confirm it is gone.
- 331cb1d: Encrypted analytics storage now works without network access. It needs DuckDB's `httpfs` extension, which the gateway used to download from DuckDB's repository the first time each analytics database was opened — so an offline gateway, one whose outbound traffic is blocked, or a container with no network could not create or encrypt its analytics store. Omnesis now ships the exact signed build pinned for its DuckDB version: the Docker images carry it, and source and package installs fetch it once while installing and check it against a pinned checksum. The gateway loads that copy, with DuckDB's signature check still on. If the shipped copy is missing, the gateway falls back to downloading the extension as before, logs that it did, and its error names the missing copy and how to restore it.
- @omnesis/agent-integration@0.7.3
  - @omnesis/cli-shared@0.7.3
  - @omnesis/collector@0.7.3
  - @omnesis/config@0.7.3
  - @omnesis/core@0.7.3
  - @omnesis/eval@0.7.3
  - @omnesis/gateway@0.7.3
  - @omnesis/gateway-client@0.7.3
  - @omnesis/source-sdk@0.7.3
  - @omnesis/types@0.7.3

## 0.7.2

### Patch Changes

- 9036d80: Pairing the browser extension now warns when it cannot work. A gateway serving a self-signed, expired or not-yet-valid certificate is one the Chrome extension can never reach, because it cannot click through a certificate warning; `omnesis devices pair --kind browser`, `omnesis devices repair` for a browser and the portal's pairing dialog now say so beside the code, with the fix (re-run the installer with Tailscale up, or `omnesis tls provision` on a native install) and a link to the setup guide. A mkcert certificate, or one you supplied, gets a softer note. The code is still issued. `omnesis devices pair` gains `--json`, whose record carries `browserCertificate.status` for scripts.
- 40b1c03: Settings → Devices now offers a grid of device icons when pairing a new device. Select a tile to choose the device type, with Apple, Android, and Chrome logos for their respective apps and extension.
- 4998f44: Docker installs are encrypted at rest by default, and `omnesis secure` now works on them.

  - **The installer's keyring question under `--docker` defaults to encryption.** Pressing Enter generates an owner-only passphrase file (`~/.config/omnesis/keyring.pass`) that the containers read at start; `1` still installs without encryption. The "stop so you can unlock a keyring first" answer is gone under Docker, since no keyring on the host can reach a container. A re-run reuses the passphrase file the install already records instead of asking again.
  - **`omnesis secure` on a Docker host just works.** Typed on the machine that runs the containers, it uses the passphrase backend, generates and records the passphrase file when none is configured, then runs the usual safe order — backup, root key, recovery code printed once, secret files, store keys. The `omnesis` command on the host then restarts the gateway and collector containers, which a container cannot do to itself, and verifies that the databases came back encrypted. A collector-only host restarts its collector container.
  - **`omnesis secure` recognises a running gateway on a self-signed certificate**, such as a Docker gateway's default. It used to take such a gateway for stopped and then refuse the offline snapshot because the gateway held its directory; it now backs up through it, and waits for a gateway that is still starting.
  - **A gateway whose home directory it cannot write no longer fails to encrypt an existing analytics store.** Copying a plaintext analytics store into an encrypted one loaded DuckDB's encryption extension from `~/.duckdb`, which a container running as the host's account (and a service unit with a read-only home) cannot create, so the gateway exited on every start after `omnesis secure`. The copy now uses the store's own extension directory, as opening the store already did.
  - **`omnesis secure --verify`** checks, without changing anything, that encryption at rest is in effect.
  - **`omnesis update` refreshes the host's `omnesis` command** to the new release's once the containers run it, so an existing Docker install picks up the new `secure` behaviour by updating.
  - **The combined container's collector carries the host's name** (`<host>-collector`, with the host as its hostname) instead of `gateway`. An existing install keeps its device; a collector re-registering after a revoke comes back under the name it last paired as, so no second device row appears.
  - **The credentials wizard says where a credential goes and whether it is encrypted.** Under Docker it prints the absolute path and says the file is on this machine; it also says when the file will not be encrypted at rest and that `omnesis secure` fixes that.

- fc639ac: A Docker install, or `omnesis update` on one, no longer fails when a single registry connection is refused partway through pulling the images. `install.sh --docker` tries the pull up to three times, pausing longer each time and keeping the layers already downloaded. `omnesis update` pulls once more before rolling back. A refusal on credentials or a missing tag still stops at once, and the final message points at the network instead of the tag, which the installer has already checked. `install.sh --docker` also finds Docker Desktop's or OrbStack's `docker` when the terminal it runs in was opened before the install and so does not have it on PATH yet. It uses that `docker` for the install and says to open a new terminal, instead of reporting Docker as not installed.
- c6c6662: The installer now sets up a trusted HTTPS certificate through Tailscale in every
  install, Docker included. When Tailscale is running on the machine, it asks
  "Tailscale detected — set up a trusted HTTPS certificate for <name>? [Y/n]"
  (Yes by default; unattended runs go ahead unless `--no-tls` is passed). It says
  plainly when the tailnet has HTTPS certificates switched off. Under `--docker`
  the certificate is issued on the host, the machine running Docker, including
  with the Tailscale app on a Mac. The containers serve it, and a host job (a
  launchd agent on macOS, a systemd timer on Linux) renews it daily.
  `omnesis uninstall` removes that job. Browsers and the Chrome extension can then
  connect to a Docker gateway without certificate errors.

  A gateway left on its self-signed certificate now ends the install with a
  prominent warning that browsers and the Chrome extension cannot connect, and
  names the one command that fixes it. The browser-extension steps no longer read
  as if they would work. On a terminal, the portal address in the closing summary
  carries a one-time login code that signs you in once, within 10 minutes. The
  Docker summary now says that `omnesis` commands run in your terminal as usual.

- e0fef6e: Experimental Paperless-ngx source, offered when the gateway and collector run with `OMNESIS_EXPERIMENTAL=1`. Adding it asks for the address of a self-hosted Paperless-ngx instance (2.16 or later) and an API token from My Profile; the token's user decides what is indexed, and Omnesis only reads.

  Each archived document becomes a searchable document with the OCR text Paperless-ngx already extracted, its notes, correspondent, document type, tags and custom fields, linking back to the document in the Paperless-ngx web UI. Two SQL tables come with it: `paperless_documents`, one row per document dated by the document's own date, and `paperless_custom_field_values`, whose typed columns let monetary amounts be summed and due dates compared.

  Syncs fetch only what changed. A rename of a tag, correspondent, document type or custom field re-reads every document once, since Paperless-ngx does not mark the documents changed, and a daily listing of every document id is how deletions are noticed.

- d5697e3: `omnesis sources sync --wait` no longer gives up with "Cannot reach gateway" when one status check fails to connect, which a gateway busy indexing the very sync being waited on can cause. It checks again, and reports the gateway as unreachable only after five checks in a row fail to connect. Any other error still ends the wait at once.
- 096f3ea: Experimental Telegram source, offered when the gateway and collector run with `OMNESIS_EXPERIMENTAL=1`. Connect a Telegram account with your own API app from my.telegram.org, a QR code scanned from Telegram, and the two-step password when the account has one (used once, never stored); the connection survives a collector restart and changes to the source's settings, a session ended from another Telegram device puts the source in needs-auth, and removing the source ends its Telegram session. Private chats, Saved Messages, groups, supergroups and archived chats are archived as one searchable conversation per chat per day; broadcast channels stay out unless you switch them on, and chats you list under Excluded chats are skipped. The whole history is read in the background at a measured pace, through a Telegram data export when Telegram grants one; edits and deletions are followed, messages missed while the collector was offline are recovered, forum messages carry their topic, and self-destructing and view-once messages are never kept. Voice notes are transcribed into the day's conversation, photos and documents become searchable attachments under your attachment settings, and other audio, video and stickers stay placeholders. The local archive and connection cache are encrypted with the collector's new `telegram-store` key.
- 7b90616: Use one Omnesis Apple Watch complication to record audio and send it as Ask or Tell. With a decision model enabled, Send chooses the route automatically; the setting can be disabled to keep explicit Ask/Tell buttons. Gateway transcription applies to both routes, with strictly on-device iPhone transcription and vocabulary hints when gateway transcription is disabled.

  Recordings are buffered durably across Watch and phone delivery. Questions display their answer on the Watch, with opt-in playback and audio-only follow-ups in the same conversation. A confirmed displayed answer suppresses the fallback notification. Notes confirm immediately and return to the watch face once their transfer is safe. Cancel from the complication also returns to the face. The existing Ask complication updates in place; the separate Tell complication is removed. Siri actions remain separate.

- @omnesis/agent-integration@0.7.2
  - @omnesis/cli-shared@0.7.2
  - @omnesis/collector@0.7.2
  - @omnesis/config@0.7.2
  - @omnesis/core@0.7.2
  - @omnesis/eval@0.7.2
  - @omnesis/gateway@0.7.2
  - @omnesis/gateway-client@0.7.2
  - @omnesis/source-sdk@0.7.2
  - @omnesis/types@0.7.2

## 0.7.1

### Patch Changes

- 5f69055: The browser extension's version on the gateway now follows an update. `omnesis devices list`, the portal's Devices page and `omnesis doctor` used to keep showing the version a browser was paired with, so an extension Chrome had updated, or an unpacked build reloaded, read as behind until it was paired again. The extension now reports its version with its page uploads and its periodic check, and the gateway records it when it changes, within about fifteen minutes and without a re-pair. An older extension keeps working and keeps its paired version.
- de385ba: New Discord source, behind the experimental gate. Discord hands message history to bots only — an ordinary account may not be automated and no OAuth2 scope reads messages — so you create an application, enable its Message Content intent, and paste the bot token. Omnesis then builds the invite link itself, asking for View Channels and Read Message History and nothing else, and shows it until the bot is in a server. The token is the credential and the bot's user id the account.

  Each channel's day becomes one conversation document, threads and forum posts included, with every poster in the people graph. A sync re-reads each channel's last indexed day and compares it by content, so an edit or a deletion there lands; older days stay as they were, because Discord's API offers no way to learn what was deleted short of re-reading everything ever sent.

  A bot whose Message Content intent is off is not refused by Discord — it is served blanked message bodies — so a cycle that sees a long run of messages with no content, no attachment and no embed stops and names the intent instead of indexing nothing.

- fd2c652: The gateway, collector, CLI and their workers no longer trust root certificates that Mozilla has removed but Node.js still bundles, starting with the emSign roots NSS 3.131.1 dropped. The npm runs and Node.js header downloads started by the installer, the `omnesis` launcher, `omnesis update`, the hardened gateway's release build and the Codex runtime install do not trust them either, and an OpenClaw connection that verifies the gateway by name leaves them out.
- 61230be: A machine that runs only a collector in Docker gets next steps that work there: its closing banner sends you to the gateway host or the portal to add sources, and the command for a Mac collector names the gateway it is paired with rather than this machine. `omnesis status` and the other admin commands on such a machine say to run them on the gateway host, instead of asking you to start a gateway or printing a stack trace. Its collector container now takes this machine's name, so its device keeps a readable name, and `omnesis uninstall` there reminds you to remove the device on the gateway host, as a native collector's uninstall does. A combined container no longer prints tini's "not running as PID 1" warning.
- 61230be: `install.sh --docker` asks which embedding model to install on a host with no Node of its own, reading the model list with the Node in the image it pulled, instead of installing the default without asking. Without a terminal, it checks for `--embedder` (or `--no-model`), `--keyring-passphrase-file` (or `--no-keyring`) and, for a collector, `--code` before it pulls anything, and names every missing flag in one message. It refuses a Docker Compose older than v2.24.0, and generating a keyring passphrase no longer prints `tr: write error: Broken pipe`.
- d64e605: A gateway installed with `install.sh --docker` on the default bridge network no longer recommends its container's own address for pairing a phone. `omnesis devices pair --kind ios|android` and the portal now offer the host's addresses and name that the installer wrote into the gateway's certificate first, as long as the certificate still covers them; the container's address and `omnesis.local`, which phones cannot reach through the bridge, are listed last.
- 61230be: `omnesis update --edge` on a Docker install is refused before anything changes, instead of failing at the pull with `manifest unknown` and rolling back: no image follows the main branch. Pin a release with `--target-version`, or an exact commit's published `sha-*` images as the updating guide describes. On a machine that runs only a collector in Docker, `omnesis update` recognises that the collector already runs the newest release instead of planning to reinstall it.
- @omnesis/agent-integration@0.7.1
  - @omnesis/cli-shared@0.7.1
  - @omnesis/collector@0.7.1
  - @omnesis/config@0.7.1
  - @omnesis/core@0.7.1
  - @omnesis/eval@0.7.1
  - @omnesis/gateway@0.7.1
  - @omnesis/gateway-client@0.7.1
  - @omnesis/source-sdk@0.7.1
  - @omnesis/types@0.7.1

## 0.7.0

### Minor Changes

- f8d9a52: Experimental Brain: `brain.excludedSources` lists sources the Brain never reads, each a source type (`codex`) or an exact source id. Background runs do not admit, search, fetch, query or cite an excluded source's documents, and the list applies without a restart. Knowledge already derived from those sources is kept. The interactive agent is not affected.
- 5c4156a: Find browser-openable Omnesis search results from the Chrome extension, with matching snippets, favicons, and actions to switch to an open tab or open the source link. Find searches with its own read-only credential, which the gateway issues to the paired extension automatically. The configured decision model can choose a read-only agent search for queries that need evidence, connections or calculations; the extension streams its text and tool activity alongside structured results.

  Chrome page notes and Find are experimental: both controls and gateway endpoints require `OMNESIS_EXPERIMENTAL=1`, including previously issued browser credentials. Automatic capture and portal/mobile notes remain available by default.

- 1fc358d: Capture a note about the current page from the Chrome extension using Tell Omnesis in the popup, the page or selection context menu, or Alt+Shift+N (Control+Command+T on a Mac). The side panel keeps the page and optional quotation with the draft, and unsent notes retry after an outage. Notes use their own create-only credential, which the gateway issues to the paired extension automatically; page capture keeps working with existing permissions. Page notes are experimental and need a gateway started with `OMNESIS_EXPERIMENTAL=1`; gateways without the notes capability hide the feature, and existing extensions continue to capture pages.
- f8d9a52: Phones and the OpenClaw and Hermes integrations that pinned the gateway's certificate follow its renewal instead of losing the connection, when they reach the gateway by a DNS name and the new certificate is publicly trusted (Tailscale or a public authority). A client that will still lose its connection at the next renewal — an integration from an earlier release, or one that reaches the gateway by IP address — is named beforehand, with the date and the remedy, on its portal device card, in `omnesis devices list` and in `omnesis doctor` (`fleet.tls-pin-renewal`); on a Tailscale certificate the card offers to update it. A client a renewal has already stranded is reported as `fleet.tls-pin-repair`, and `omnesis tls status` prints the next renewal.
- 103fbfd: Run the built-in agent on a Claude subscription through Claude Code. The new `claude-code/<model>` backend uses the operator's own installed and signed-in `claude` CLI (Claude Code 2.1.259 or later) on the gateway host; Omnesis never signs in to Claude or reads its credentials, and API-key variables are never passed to the CLI. It serves the same roles as Codex, among them the agent, background agent, privacy reviewer and image OCR, but not embeddings or transcription; a CLI older than the minimum is reported as needing `claude update`. Each turn is an isolated `claude -p` process in an empty Omnesis-owned directory with every built-in Claude Code tool removed; Omnesis loads none of the operator's settings files, so no settings-enabled plugins, hooks or MCP servers, switches off Claude Code's built-in plugins, and fails the turn if Claude Code offers any tool outside Omnesis or loads skills, sub-agents, slash commands or outside plugins, or runs a hook, a background task or a tool Omnesis did not call. It refuses to start Claude Code where the host's managed policy settings make it run commands of its own. Manage it with `omnesis claude-code status|refresh|setup-agent` or under Settings → Models → Backends, and `omnesis doctor` reports `models.claude-code`. An interactive gateway install with `claude` on the PATH and no agent model offers to set it up with Haiku.
- f8d9a52: Docker installs run published release images. `install.sh --docker` pulls `ghcr.io/omnesis-dev/omnesis-gateway` and `omnesis-collector` for the version it installs, `--combined` runs both daemons in one `omnesis-combined` container, `--gateway-only` runs a gateway for collectors on other machines, and `--docker-network host|bridge` chooses the network; host networking on Linux lets the apps find the gateway over Bonjour. The images are built for amd64 and arm64 and run as an unprivileged user. `omnesis update` on a Docker install moves every image to the same release through the `omnesis-updater` image. The repository ships the Compose files, and the install guide covers persistent storage, keeping the unlock material apart from the data, your own certificates, OAuth callbacks, Tailscale on the host, collectors on other machines and Unraid.
- f8d9a52: The transcriber role can run on any OpenAI-compatible `/v1/audio/transcriptions` server, such as whisper.cpp's `whisper-server` built for CUDA or Vulkan, vLLM or speaches, so a Linux host with a GPU transcribes in seconds what took minutes on the CPU. Assign it with `omnesis model assign transcriber <backend>/<model>`. The backend stays on the gateway's machine unless remote inference is allowed, and personal vocabulary hints are sent only to a backend on the same machine. A transcription that takes longer than five minutes is no longer abandoned and retried, and a recording whose caller has gone is no longer transcribed.
- f8d9a52: Experimental Brain: the Briefs feed is replaced by one morning brief. Brain runs note what you may want to hear about, each morning one run rechecks those notes and writes what still holds into a pinned Morning brief conversation, and nothing is sent when there is nothing to say; replies in that conversation act on the latest brief's items. Brain suggestions appear in Tasks as Suggested until you accept them, and the Brain only proposes changes to tasks you own. It learns what you care about from what you accept, ignore, create or undo in Tasks and from the thumbs on each brief item, and weighs the past reactions most like each new item when it decides what to suggest or mention; `brain.interest.enabled` switches that off. The brief push notification and the `brief-judge` model role are removed.
- f8d9a52: The note agent acts on the Tell Omnesis notes you capture from the portal, the apps or the CLI whenever a `background-agent` model is assigned: one bounded turn per note adds, completes, moves or strikes the tasks it mentions, remembers facts you state about yourself or people you know, answers a question it asks, and leaves a receipt with Undo. A voice note waits for its transcript first. Notes from external agents are saved and searchable but never acted on. `agent.noteAgent: false` (Settings → Models → Background agent → Act on Tell Omnesis notes) switches it off without unassigning the model; notes captured while it is off are never acted on later.
- 8bdaed6: Add `omnesis uninstall`, which removes Omnesis from the machine it runs on: everything it finds, or the components named — `gateway` (the user service, a hardened gateway through `sudo`, or a whole Docker install), `collector`, `openclaw`, `hermes`, `claude-code`, `codex` and `cli` (the installer's checkout, the global package, the launcher, the lock helper and the installer's PATH line). Data stays unless `--purge`, which also deletes the config directory, the service logs, the `dev.omnesis` keyring entries and a hardened gateway's state and passphrase, and is refused while anything that uses the data would stay. `--dry-run` shows the plan, `--yes` skips the confirmation, `--json` reports each step. Harness and client configs lose only their Omnesis entries; a checkout with local changes, a checkout or launcher the installer did not make and a PATH line other programs need are kept and reported. Every step is idempotent and a failed one never stops the rest, so running the command again finishes the job. On a Docker host the launcher performs the uninstall on the host, and `omnesis-gateway-admin uninstall` gains `--purge` and now also clears its build cache.
- f8d9a52: Experimental: the Omnesis Demo iOS app can hold a realtime voice conversation with the Omnesis agent (the Omnesis app does not include it), using the same prompt, tools, permissions and conversation as text. It needs `OMNESIS_EXPERIMENTAL=1`, remote inference allowed, and an OpenAI backend explicitly assigned to the new Speech to speech role with `gpt-live-1`. Audio goes from the phone to OpenAI and is not stored by Omnesis; the transcript, tool activity and citations stay in the conversation.
- f8d9a52: Add Regolo AI as an OpenAI-compatible provider preset (`https://api.regolo.ai`) for the agent and embedder roles, with its Models.dev metadata, logo and model controls.
- f8d9a52: Chat about a task: a task's actions offer Chat about this in the portal and in the iOS and Android long-press menu. It opens a conversation that starts from the task's card, and every turn gives the agent the task as it stands then — its notes, history and linked documents. It needs an agent model assigned.
- f8d9a52: Tasks: a list of what you mean to do, kept like a bullet journal, in the portal (`/portal/tasks`) and the iOS and Android apps, on every gateway with or without a model. Each task has a planned day, month or someday apart from any real deadline, and the Today, Month, Future, Anytime, Waiting and Done views show where it stands. Complete, move, strike or edit a task, see its history with where each change was made, and undo the latest change from its receipt. The agent gets task tools in every conversation, so a task can also change from a chat or a Tell Omnesis note.
- f8d9a52: Search reads the time a query names ("last week", "invoice from March", "Q3 2025", "15 juin") and adds a third ranking lane for the documents written in that window or about a day in it, such as calendar events, bookings and dates mentioned in text, beside keyword and semantic ranking. The time phrase is read from the asker's current time and time zone, which the portal, the CLI and the agents send. `search.temporal.enabled` (default `true`) and `search.temporal.weight` (default 1) tune it.

### Patch Changes

- 5edde4f: Background agent work now waits out problems you fix on the gateway host instead of giving it up: a signed-out, missing or outdated Claude Code, a model the backend does not offer, invalid reasoning controls, or a model server whose context length cut the prompt short. The experimental Brain pauses with the reason shown until you fix it, then carries on with nothing lost. An answer an OpenAI-compatible server stops early, for example on a content filter or an aborted generation, now fails the turn instead of being kept as complete, and Claude Code reports a too-long prompt and a reached output limit the same way the other backends do.
- ea89ee2: Keyword search ranks before reading rows and, once the gateway has built an in-memory copy of the full-text index, ranks in milliseconds. Searches that took seconds for queries with common words now answer in tens of milliseconds, with the same results. The in-memory index uses memory in proportion to the corpus and is rebuilt in the background as it changes; set `search.bm25.memoryIndex` to `false` to rank from disk only. Type-ahead suggestions complete a half-typed last word correctly, and the browser extension's omnibox shows six suggestions.
- 0eac42e: Long recordings now finish on a slow transcriber: each part of a recording (ten minutes, or a minute for an audio language model) gets its own deadline, so a long recording is no longer cut off after 30 minutes in all and retried on every sync, while a server that stops answering is still given up within one part's time. A recording may take up to six hours. A slow vocabulary lookup no longer holds up voice notes and dictation; after three seconds the recording is transcribed without hints.
- affd350: Experimental Brain: a background run can no longer add a page claim that cites a source excluded from the Brain, or change an existing claim that cites one, even when the page already cites that document, so the claim verifier never reads it. A knowledge-maintenance run that ends without settling on every one of its attempts, for example because the gateway is killed each time, no longer holds its pages out of maintenance for good: an hour after its last attempt it is marked failed and its work is retried.
- ebcc6f2: Experimental Brain: saving a page no longer sends a claim that cites a source excluded from the Brain to the claim verifier, so the verifier never reads that source's documents. Such a claim keeps its verification while it still holds and otherwise stays unverified. The morning brief no longer checks an item that cites an excluded source, and page reviews and loop changes no longer show the reviewing model its documents.
- 5434fb8: Transcription vocabulary leaves out structured metadata and quoted or code blocks, keeps full names intact, adds fewer hints that differ only in capitalization, and packs complete phrases without repeating their parts.
- 456c80a: An `omnesis` CLI older than its gateway no longer crashes when the gateway reports a value the CLI does not know yet. `omnesis model list` and `model status` show a model assigned through a newer kind of backend by its name, and `omnesis tls status`, `omnesis doctor`, `omnesis watches list` and `omnesis push status` likewise show a newer certificate source, renewal mode, delivery kind or phone state as the gateway reported it.
- 6a851e9: Add contextual vocabulary hints, learned in bounded background batches from indexed documents, for the gateway's transcriber (local Whisper, or an HTTP transcription server on the same machine) and supported on-device iOS and Android transcription. Mobile apps refresh a bounded dictionary in the background and read it from memory without delaying recording. Vocabulary is on by default; turn it off with `inference.transcriptionVocabulary.enabled: false`.
- 55064b0: Add clarification choices, queued follow-ups, interrupt-and-send corrections, saved drafts, and edit-and-resend to conversations in the portal, iOS, and Android. Accepted follow-ups and unanswered questions persist with the gateway conversation; drafts stay on the device. Queued follow-ups accumulate into one message; Send now interrupts the current turn and delivers that message. Message context menus offer Copy, and user messages offer Edit and resend. Edits append a new prompt and preserve the original exchange. New mobile apps retain ordinary chat with older gateways, and older apps can answer clarification questions in text.
- a8cc1dc: Provider logos that Models.dev serves as editor exports now display in the portal and apps. The gateway strips Inkscape metadata (comments, editor namespaces, `<metadata>` blocks) and rewrites plain paint styles such as `style="fill:#303030"` into attributes before its strict SVG check, instead of refusing the logo; everything else the check refuses, it still refuses. Regolo AI is the first affected provider.
- a2142d0: Going Back to the Chrome extension's Find page, or reloading it, shows that search's results again instead of re-running the search. The browser keeps the current search and the five before it.
- 10d36b2: The gateway keeps within a memory budget instead of being killed when memory runs out. The budget is `gateway.memoryLimitMb` (or `OMNESIS_MEMORY_LIMIT_MB`) when set, otherwise the container's memory limit, otherwise the host's memory; the analytics engine's default memory ceiling now follows it. The semantic search index stays in memory only while it fits: otherwise search answers from keywords alone, and `omnesis status`, `omnesis doctor` and the gateway log say semantic search is degraded and why. The index is saved as it is built and as it changes, on encrypted installs too, so a gateway that is stopped or killed continues from its last save on the next start instead of building the index again.
- 02be313: A source whose icon host is slow or unreachable no longer holds up each sync page. The gateway fetches a source's icon and its family's icon at the same time, once when they share an address, and remembers a failed fetch for five minutes instead of waiting for it again on every page. Each page used to wait up to 30 seconds while the host was down.
- f8d9a52: iMessage audio messages that Messages stores with no MIME type are recognised as audio, so they are transcribed and shown in the day chat instead of being listed as excluded attachments.
- 8c0982c: Deleting a document, or excluding a domain in the browser extension and removing its captured pages, no longer fails now and then with an internal server error while the gateway is indexing new documents. The deletion now waits for the indexer's write to finish. Indexing no longer fails on a document when a deletion lands at the same moment.
- A message submitted again after its answer was already saved is answered at once instead of waiting until another message in the same conversation finishes, and stopping a voice call's queued request while another message is being answered ends that request at once instead of leaving it without a reply.
- 6a851e9: Documents written while the indexer is working through the corpus are no longer left out of search.
- 719e3da: Show a sent message the instant it is sent in the portal, iOS, and Android. A message that starts a turn appears in the transcript before the gateway confirms it, and a follow-up sent while a turn is running appears on the queue card without first disappearing. The gateway's user-message event names the submissions it accepted, so the early bubble is renamed rather than repeated, and a refused send withdraws it so the retry card stands alone.
- 115c44b: Settings survive a rollback or a move to an older release. An older gateway drops the settings it does not know from `omnesis.json` when it next changes the configuration, so upgrading again used to bring them back at their defaults — the note agent switched back on, Brain source exclusions and the transcription vocabulary opt-out gone. The update now saves the configuration as `omnesis.json.newer-settings` before handing it to an older release, and the next release that knows those settings restores the ones missing when its gateway starts, keeping any change made on the older release.
- fa37c8f: Index documents for keyword search when no embedding model is installed or assigned. Enabling an embedding model backfills vectors, including after text changes or deletions while semantic search was disabled, without dropping keyword results.

  Search results name the embedding model in use correctly after a model is enabled, replaced, or disabled without restarting the gateway.

- f8d9a52: Mixed versions with 0.6.0: a 0.7.0 gateway keeps serving 0.6.0 iOS and Android apps, the 0.6.0 Chrome extension, 0.6.0 OpenClaw and Hermes plugins and MCP clients, and 0.7.0 clients keep working against a 0.6.0 gateway, without the features new in 0.7.0. A 0.6.0 app shows the new agent tools as generic tool cards. A 0.6.0 plugin trusts the gateway's exact certificate, so it must be reconnected with `omnesis connect <harness> --refresh` after the gateway renews it; the portal and `omnesis doctor` name it before the renewal. A 0.6.0 configuration still boots: a `brain.workerConcurrency` above 32 runs as 32, and an HTTP backend named `claude-code` keeps serving its assignments.
- 77e1fdd: A Tell Omnesis note captured while the note agent is switched off is never acted on, even when the agent is switched back on within seconds or while it is still reading an earlier note.
- f8d9a52: An Obsidian vault with a symlink to another note, or two notes sharing a frontmatter `id`, syncs again. Each note keeps an identity of its own, a file symlink is skipped and its target is read once under its real path, and a note whose identity changes removes its old document.
- f8d9a52: `inference.ocr.requestTimeoutSeconds` now bounds an image's OCR on the gateway as well as on the collector, with one default of 120 seconds. At the deadline, or when the collector gives up, the gateway stops the backend's work instead of letting it run on and slow the next images.
- ed28de0: Two fixes for the built-in agent on an OpenAI-compatible server such as Ollama. Streamed tool calls that share a stream index are now told apart by id, so a server that streams every call of a response at index 0 no longer has its parallel calls merged into one call with concatenated arguments and the rest dropped. A server that trims a request longer than its context window instead of refusing it, which Ollama does by default, now fails the turn with `prompt_truncated` and a message naming the reported and expected prompt sizes and the remedy, instead of returning an answer the model produced without its instructions and tools.
- f8d9a52: The Chrome extension's `om` address-bar keyword no longer drops what you type when the gateway does not offer Find: pressing Enter sends the text to Chrome's default search engine, as the address bar says beforehand. A query typed while Find was offered is never sent to the web. The extension asks for Chrome's `search` permission for this, which shows no install-time warning.
- 6d8df8d: `omnesis sources reindex-missing` run while the indexer is still starting, or restarting after an embedding model change, now says to try again in a moment instead of failing with an internal server error. When the indexer failed to start or is switched off, it names the reason.
- e263306: Updates on a machine with less than about 5 GB of memory now stop the gateway as well as the collector while the build runs, so the build is no longer killed beside a serving gateway and rolled back; the gateway is down until it restarts on the new release. Docker image builds give the TypeScript compile a 3 GB heap instead of Node's default, which a small builder ran out of. `install.sh --docker --build` checks that Docker's storage has about 25 GB free before building, and says so instead of failing with a containerd export error.
- d7d62db: A queued message whose answer is stopped, interrupted, or cut short by Send now on a later message no longer shows "This message could not finish" with a Retry button. It is already in the conversation, so retrying would have sent it twice. A message that genuinely fails still offers Retry.
- 7d6c2e4: Experimental task suggestions can be accepted with a note, accepted for a chosen day, month or someday, marked already done, or ignored. A note written while accepting is saved as a Tell Omnesis note about that task and applied to it by the note agent. Ignoring a suggestion only takes it out of Tasks: Omnesis keeps tracking the loop behind it and does not suggest it again. On iOS and Android a suggestion looks like any task, with the actions behind a long press, and the banner announcing suggestions sits at the top of Tasks.
- e8b05ac: Check a transcriber backend before assigning it. The gateway asks an HTTP backend to transcribe one second of audio when the transcriber role is assigned to it, and refuses the assignment with the backend's answer when it cannot (a chat-only server with no `/v1/audio/transcriptions` endpoint, a model the server does not have). The Models page says what a transcriber needs, marks a model the backend has refused, and the role reads "configured, but unavailable" with the reason instead of a green check for a backend that will not transcribe. The HTTP transcriber also reads Qwen3-ASR's `language …<asr_text>` prefix as the detected language, so Ollama and llama-server serving that model return clean text.
- d617606: Transcribe through a speech model served only through a chat API. When a backend has no `/v1/audio/transcriptions` endpoint, the transcriber check sends the audio as a chat completion with an `input_audio` part, and a backend that transcribes it is used that way, a minute of audio per request (Qwen3-ASR behind Ollama or llama-server, an audio language model on vLLM, OpenAI's audio chat models). A backend's `transcription` setting pins the protocol and the chunk length; a model answering in Qwen3-ASR's format gets one-minute chunks on the transcription API too. Each request's deadline now allows for a slow audio model on a CPU, and the OpenAI, Groq and Mistral presets, with the Voxtral, Scribe, Parakeet and Canary families, count as transcribers.
- fa7801e: Type-ahead suggestions now complete a last word that starts like a search operator, so typing "or", "and", "not" or "near" suggests "order", "android", "notes" or "nearby". Keyword search right after new documents are indexed also drops the same common words whether it ranks from the in-memory index or from disk.
- f8d9a52: WhatsApp and iMessage day chats show each untranscribed voice note's state — awaiting transcription, no transcriber available, no speech detected, audio unavailable, or audio not downloaded on this device — instead of a bare placeholder. The Sources page, the apps, `omnesis sources` and `omnesis members` show how many notes are waiting, and `omnesis doctor` warns when no transcriber is assigned. iMessage retries a voice note after a transcriber outage as WhatsApp does.
- f8d9a52: WhatsApp works through a backlog of voice notes and attachments page after page, newest days first, instead of clearing about one item a minute after an outage; new messages still come first.
- @omnesis/agent-integration@0.7.0
  - @omnesis/cli-shared@0.7.0
  - @omnesis/collector@0.7.0
  - @omnesis/config@0.7.0
  - @omnesis/core@0.7.0
  - @omnesis/eval@0.7.0
  - @omnesis/gateway@0.7.0
  - @omnesis/gateway-client@0.7.0
  - @omnesis/source-sdk@0.7.0
  - @omnesis/types@0.7.0

## 0.6.0

### Minor Changes

- 3e94207: The gateway reads the dates written in every document's text on every install, without experimental mode or the Brain, and the agents' time queries and **Debug → Calendar** include them. An all-numeric English date such as "10/07/2026" reads month-first when the gateway's time zone is in the United States, a US territory or the Philippines, and day-first everywhere else, including Canada, Latin America and UTC. A gateway whose time zone is UTC, as a container often is, therefore reads US-style dates day-first: set `enrichment.dates.numericDateOrder` to `month-first` or `day-first` to choose explicitly.
- 2f2680e: Tell Omnesis voice notes can be transcribed by the gateway's transcriber. While a transcriber is assigned and the new `inference.dictation.transcribeOnGateway` setting is on (the default; Settings → Models → Transcriber, or Settings → Voice in the apps), the iOS and Android apps record Tell Omnesis — including Apple Watch notes — as a voice note: the note is saved at once and the gateway replaces its text with its own transcript when ready. Watch notes wait on the watch until the iPhone receives them, and the watch returns to its face after sending. Omnesis Demo gains its own Apple Watch app.
- 4b975f5: Gmail reads mail more faithfully. A message is dated by its `Date` header rather than by when Gmail received it, so mail imported from another account sits in the year it was sent. Bodies are decoded in the charset they declare, a "view in browser" or abridged plain-text part gives way to the HTML that carries the message, the date line no longer renders as a heading, Bcc recipients on sent mail join the people graph, automated senders no longer create people, and signature logos are no longer indexed as attachments. A first sync keeps listing the mailbox until Gmail has no more pages, so the oldest mail is no longer left unread, and a message deleted between being listed and being fetched is treated as deleted rather than as an expired history. The changes apply to mail synced after the update; mail already indexed keeps its current form until the source is resynced.

  Shared attachment extraction improves for every source: legacy PowerPoint files are read from their text records instead of their raw bytes, binary noise from old Office files is no longer indexed as text, text attachments honour their declared charset, image file names in URLs are no longer taken for email addresses, and one slow OCR request no longer pauses OCR for every image after it. `inference.ocr.requestTimeoutSeconds` sets how long a collector waits for one image's OCR.

- 52f8455: New Maildir source. It indexes email that a mail tool keeps on the collector's machine as a Maildir — mbsync, offlineimap or getmail, for example — without Omnesis connecting to the mail server itself, which makes it the way in for accounts whose provider allows only approved mail apps. A message stored in several folders, as Gmail's labels are, is one document tagged with every folder. Folder changes, stars and replies update it without re-reading its attachments, and deleting its last copy removes it. Drafts, spam and trash are skipped. Thunderbird accounts kept in its file-per-message (maildir) store are read too.
- ba922cd: Plaid and Local Files are no longer experimental. Every collector now offers them in **+ Add source** without `OMNESIS_EXPERIMENTAL=1`, and a collector that already hosts one keeps syncing it with the flag off.

### Patch Changes

- 4e47b47: When an agent signs in again and you choose a connection for it to replace, each connection now reads "Access level: …" instead of "Uses …". The line names the access level the connection uses, which can be shared by several connections and is often named after the agent it was first made for, so "Uses OpenClaw" under a Hermes connection read as if Hermes were OpenClaw.
- 19e245b: Update brace-expansion within its existing major versions to fix denial of service vulnerabilities in brace parsing and expansion.
- d25b1d5: On macOS, a collector that dies without a clean exit now always comes back — whether it crashed, was killed by its event-loop watchdog, or was killed outright, for example by the system when memory runs out. launchd can hold back the respawn a LaunchAgent's `KeepAlive` asks for — it records the restart and waits for something to demand the job — which left the collector down until it was started by hand. Each collector now starts a small guard process beside it that, once the collector's process has ended, waits out the LaunchAgent's throttle interval and asks launchd to start the job again unless it is already running, ended with a clean exit (such as a collector parked for re-pairing), or was stopped with `omnesis service stop`. Linux is unaffected: systemd restarts a failed collector unit on its own.
- 0aab430: The portal, iOS and Android chat show copy buttons beside inline code values and multiline code blocks in completed assistant answers. The agent formats addresses, phone numbers, identifiers and requested drafts with standard Markdown so older clients can still display them. Copying puts just the value on the clipboard, without its label or Markdown delimiters.
- e3fecd3: The Docker images now ship their dependencies with the repository's patches applied, as source installs always have. Without them, a WhatsApp source running in the collector container let libsignal print whole Signal session records — ratchet private keys and root keys included — to the container's log each time a session was opened, closed or pruned; the images also lacked the Baileys pairing-platform fix and the better-sqlite3-multiple-ciphers type export. The image build now fails when a patch no longer applies, and the runtime smoke checks each patched file in every shipped image.
- 3e94207: If you ran a WhatsApp source in the collector container from an earlier Docker image, that container's logs may contain Signal session records, which include session keys. After updating, rotate or delete the old collector container logs, for example by recreating the container, and remove any copies a log driver or log collector has shipped elsewhere. Source installs are not affected.
- be832f0: A long-running gateway no longer starts refusing every sync page from a source that declares URL patterns, Strava among them, with "must be a supported safe regular expression" until it is restarted. The gateway checks those patterns with a WebAssembly build of RE2 whose memory is fixed at 16 MiB, and every check left a little of it behind until none was left; the dependency is now patched to free it.
- 12f10e4: Gmail: a message whose text is split across several parts, or whose large body Gmail returns by attachment id, is read in full instead of from its first part. A small inline image is kept when its text adds a phone number, an email address or several words the message does not already carry.
- 272d590: Hermes: a scheduled job or other tool call no longer fails with "Omnesis corpus authorization needs repair" when the Hermes gateway renewed the Omnesis credential while the tool still held the previous access token. The adapter now renews from the gateway when the token it picked up from disk has already expired.
- 3e94207: An OpenClaw or Hermes integration no longer has to be approved again because one token refresh was slow. When the gateway took longer to answer a refresh than the integration waited, it still rotated the refresh token, and the integration was left holding a spent one; `omnesis connect --refresh` then fell back to a new approval. A token refresh now waits up to 55 seconds for the gateway, long enough for the write stall a gateway shows right after a restart, and repeats once a refresh whose answer never arrived — a timeout, a dropped connection or a server error. The gateway answers that repeat with the tokens it already issued for two minutes after rotating them. Concurrent refreshes from the same integration wait correspondingly longer for each other.
- e83263d: Maildir: a message whose Date header lies before 1980 or more than a day in the future is dated by its mail server's Received stamp instead.
- 8ef86a6: Show readable document connections and matching-text copies in iOS and Android search results. Mobile clients request optional graph context only from gateways that advertise support, while older clients and gateways retain ordinary search behavior.
- 3cf5ddb: `omnesis connect openclaw` works with OpenClaw 2026.9.6 again. That release reports a missing legacy `omnesis-bridge` plugin in new words, which connect took for a real failure and stopped. When OpenClaw instead finds an `omnesis-bridge` copy it did not install and refuses to remove it, connect now says how to find and delete that copy before running it again.
- b1f897c: OpenClaw: when the gateway refuses an expired Omnesis access token, the plugin renews it with its refresh token again, including when the gateway's authorization server is on another address than its MCP endpoint. Previously that renewal was refused locally and every expiry fell back to re-issuing the credential with the device's management token.
- 2a0bf0f: When a Strava account runs into the rate limit Strava counts against the API application, the other Strava accounts a collector connects through that application now also show as rate limited, not only the one that hit it. A rate limit counted against one account no longer shows another provider's sources as rate limited because they are signed in with the same account name, such as a mailbox and a note-taking app on one email address. This changes only which sources show as rate limited.
- 19e245b: Add graph-aware agent search with bounded document trails, grouped matching extracted text and readable context. Search v2 is enabled by default; set `search.v2.enabled` to `false` to restore legacy behavior. Inspect copy locations, source links and breadcrumbs with `omnesis search --agent-context` or the portal search page. Ordinary search response fields and mobile interfaces retain their existing behavior.
- 2a0bf0f: Two Strava accounts synced into one gateway no longer stop each other. When it chose which activities to enrich, each account's source also read the other account's, fetched them with its own token and wrote them back as the other athlete's, which the gateway refuses; the refused write was retried on every sync, so the source stopped listing new activities, and what it had stored of the other account's activity could stop that account's source too. Each source now reads only its own athlete's activities. Strava sources already stopped this way start again once every Strava source on the gateway is resynced, from the Sources page or all at once with `omnesis sources resync strava-activities`.
- 2a0bf0f: The Strava source keeps each activity's splits, best efforts, laps, segment efforts and zones. Every page that fetched them deleted them again as it wrote them, so those tables stayed empty. Activities enriched before the update stay without them until the source is resynced, from the Sources page or with `omnesis sources resync strava-activities`. A resync fetches every activity again within Strava's daily read limit, four or five reads per activity, so for a large account it takes days.
- 2a0bf0f: The Strava source's count in the portal and in `omnesis status` is its number of activities. It used to add up every Strava table — kudos, gear, splits and the rest — and so showed more activities than the account has.
- 2a0bf0f: Strava activity documents keep every part of an activity as its details, comments and kudos are fetched. Fetching comments and kudos used to write the document again without the description, calories, device, perceived exertion, top results and photo caption, and fetching details again wrote it without the comments and kudos, so after a first sync every document had lost its description; the caption is kept in a new `photo_caption` column of `strava_activities`. Fetching an activity's details no longer sends it back for the comments, zones and streams already fetched for it. Documents name the gear an activity used, not its gear id, without waiting for the weekly athlete refresh, and an activity edited on Strava keeps its gear when it is written again. A pace whose seconds round up to a minute reads `6:00 /km`, not `5:60 /km`, and an activity's start time reads the same however its document was last written. Documents already stored change when their activity is next written: after an edit or new kudos or comments on Strava, or after a resync from the Sources page or with `omnesis sources resync strava-activities`.
- 2a0bf0f: The Strava source picks up activities and edits it used to miss. An activity uploaded with a start time more than a month back — history imported from another service, or a watch synced after weeks offline — is added by the daily check of the whole activity list, which used to read it and write nothing; an edit to an activity older than a month arrives the same way. A crop, a corrected distance or elevation, or a changed duration or start of a manual activity counts as an edit, so the activity's details, splits, comments, kudos and streams are fetched again. When kudos or comments arrive, the activity's comments and kudos are fetched again and its counts follow Strava's; after the update this happens once for each activity whose counts changed since it was first listed. The daily check and the six-hourly check of the last month's activities keep running while the source works through a backlog of activity details instead of waiting for it to finish, and they stop short of the rate limit as the backlog does, leaving the listing of new activities reads of its own. A Strava account that had no activities when it was connected lists every activity added later, not only the newest hundred. A bike or pair of shoes deleted on Strava now leaves the `strava_gear` table at the next weekly athlete refresh.
- 2a0bf0f: The Strava source copes with Strava deactivating the install's API app. Strava deactivates a Standard Tier API app whose owner, the Strava account that registered it, has no active subscription, and then refuses every request made through it. The source used to read a refusal of an activity's zones or streams as that activity refused and mark it done, so a deactivated app could empty those backlogs with nothing fetched, and reactivating the app brought none of it back; the activity listing and the fetches of details and comments failed with an error that did not say why. A deactivated app now stops the source with the steps to fix it: subscribe on the owner's account, then reactivate the app on Strava's API settings page. Nothing is written while the app is deactivated, and once it is reactivated the source carries on where it stopped. The athletes connected through the app need no subscription. Activities already marked done this way are fetched again after a resync, from the Sources page or with `omnesis sources resync strava-activities`.

  For an athlete without a Strava subscription, the source no longer asks Strava for each activity's heart-rate and power zones, which Strava refuses one read at a time; it asks once the athlete's profile shows a subscription. A profile that reports no subscription only in its older `premium` field counts as one without. An activity's zones that Strava serves without the time spent in each zone, or without saying whether they are heart-rate or power, no longer stop the source from fetching zones; what can be stored is stored and the activity is marked done. The setup wizard and the Strava entry of the sources documentation say that the app's owner needs a subscription, and that a new app connects one athlete and can be raised to ten.

- 2a0bf0f: Strava's open-ended top heart-rate or power zone is stored with no upper bound (`max_value` null) instead of `-1`, which read as a bound below every other zone's, so a query such as `max_value < 150` counted the top zone among the lowest. The descriptions of the cadence, workout type and zone points columns now say what Strava reports in them. The athlete's zones change at the next weekly athlete refresh; an activity's zones already stored change after a resync, from the Sources page or with `omnesis sources resync strava-activities`.
- 2a0bf0f: The Strava source keeps listing new activities while it works through a backlog of activity details, comments, zones and streams. A batch the rate limit could not cover used to hold back the whole source, and new activities waited with it; working through the backlog now stops at 80% of Strava's limits, which leaves the listing reads of its own. When Strava itself refuses a request as over its limit, the source now reads which window is spent from the read limit as well, the one a new Strava app reaches first, and waits until that window resets: until midnight UTC once the day is spent, rather than trying again every quarter hour, or every hour once the overall day was spent.

  An athlete with more gear than one 15-minute window of reads can fetch no longer stops the source: the athlete refresh waited for a window that could cover all of its gear at once, which never came, and new activities waited behind it. It now fetches what each window allows and carries on in the windows after. A newly added Strava source syncs every 30 minutes rather than every 5. A Strava source added earlier keeps the interval it has; `omnesis config set /sources/strava-activities/syncInterval 30m` gives it the new one.

- be832f0: The Strava source no longer spins when it runs out of API budget. It used to ask for the same empty page dozens of times a second, each one a round trip to the gateway, and because it never let go of usage counted in a window that had already reset, the loop did not end when the window did. It now shows as rate-limited and waits until Strava's 15-minute or daily window resets.
- 2a0bf0f: Connecting Strava asks for Strava's permission to read activities as well as the one for private activities, so an athlete who unticks private activities on Strava's authorization screen still has a source that syncs their other activities, and one who unticks every activity box is asked to connect again instead of seeing an unexplained error on every sync. While a grant leaves private activities out, those already synced are removed; connecting again with the box ticked brings them back at the next daily check of the activity list. The sign-in now says what each unticked box leaves out, also when it goes through the gateway's public address, and the setup wizard asks for that address's host name as the callback domain.
- 2a0bf0f: One activity Strava keeps failing to serve no longer stops the Strava source. Such an activity used to end every sync on it: the activities behind it were never enriched and new activities stopped being listed until a resync, which met the same activity again. The source now asks for that activity again after half a day, and after its third failure, a day after the first, carries on without that part of it; when Strava itself is down, a sync still stops with the error as before. A batch of long activities' streams larger than the gateway accepts in one request was also sent again on every sync and stopped the source the same way; the source now sends streams in batches the gateway accepts, and stores none for an activity whose streams alone are too large. An activity whose details, comments or kudos Strava refuses is passed over rather than stopping the sync.
- e86284b: An update no longer leaves an OpenClaw or Hermes integration without corpus access, and an approval you give is no longer lost. `omnesis update` and fleet updates refresh the plugin with `connect --refresh --no-interactive`: a working sign-in is left to the plugin, a missing one is re-issued with the agent device's own credentials, and when nothing approved is left the refresh stops and names `omnesis connect <harness> --refresh` instead of opening approval requests nobody waits on. A refresh run without a terminal behaves the same way. An interactive refresh asks for a new approval only after those headless steps fail, keeps a single request open per integration across runs, waits for that request's whole lifetime through a stalled gateway, and the next refresh collects an approval given after the command stopped, within the request's ten-minute lifetime. The gateway ends an agent's older open request when the same agent opens a new one, so the phone never offers an approval the agent cannot receive. A refresh never erases the stored tokens before it has replacements, and both plugins re-issue a token set that a stopped refresh left missing, instead of refusing the credential file.
- 27f40cf: Date extraction waits for a voice note's gateway transcript — up to `enrichment.dates.pendingContentWaitMs` (1 hour) — so the dates a Tell Omnesis voice note mentions are read from the gateway's words rather than the phone's interim transcript.
- 9c6e93d: Gateway dictation for Tell Omnesis is on by default whenever a transcriber model is assigned, without experimental mode; set `inference.dictation.transcribeOnGateway` to false to keep the phone's transcript only. The Brain waits for a voice note's gateway transcript — or for the gateway to give up on it — before reading the note, up to `brain.pendingContentBarrier` (1 hour), so it reads each note once, in the gateway's words. Apple Watch notes dictated as text are kept on the watch until the iPhone confirms it has them, like recorded voice notes. The portal's Tell Omnesis page marks a voice note still being transcribed, and no longer shows the gateway's transcript as an edit.
  - @omnesis/agent-integration@0.6.0
  - @omnesis/cli-shared@0.6.0
  - @omnesis/collector@0.6.0
  - @omnesis/config@0.6.0
  - @omnesis/core@0.6.0
  - @omnesis/eval@0.6.0
  - @omnesis/gateway@0.6.0
  - @omnesis/gateway-client@0.6.0
  - @omnesis/source-sdk@0.6.0
  - @omnesis/types@0.6.0

## 0.5.14

### Patch Changes

- e8c77e2: The Android app now cancels a session's launch reads when the session ends. After re-pairing or unpairing, a read still in flight no longer reaches the old gateway or refills the source list the app had just cleared.
- 344aaef: ChatGPT can connect to a gateway again. It identifies itself with a client metadata document that authenticates by a signed key (`private_key_jwt`) rather than as a public client, and the gateway refused every such client with "Client metadata could not be verified." The gateway now accepts these clients: it fetches the key set their metadata document names, verifies each signed client assertion at the token and revocation endpoints (signature, issuer, audience, expiry and single use, and the signing algorithm when the document names one), and advertises `private_key_jwt` in its authorization-server metadata. A metadata document that also lists grant types this gateway does not offer is no longer refused; those grants are ignored, and the document must still offer the authorization code flow. When a client's metadata cannot be verified, the gateway log now says why.
- 677df17: Keep `omnesis` commands working on the gateway's own machine while Tailscale is down. Once the gateway serves a Tailscale certificate, the address recorded for other machines is its tailnet name, and the CLI and collector beside the gateway kept dialling that name, which stops resolving when Tailscale is disconnected — so every command failed with "Cannot reach gateway" although the gateway was running. They now reach the gateway over loopback by that same name, still verifying its certificate against the name it was issued for.
- 72139b9: Offer Claude Code and Codex the one-time certificate trust step instead of blocking them. On a gateway serving a mkcert certificate, the portal's Connect an agent dialog now shows both agents a copyable `export NODE_EXTRA_CA_CERTS=…` (Claude Code) or `export SSL_CERT_FILE=…` (Codex) line naming the mkcert root that issued the certificate, before their usual commands. On the gateway's own self-signed certificate, Codex gets the same step with the gateway's certificate file, and Claude Code stays blocked with a notice that it cannot trust a self-signed certificate and how to give the gateway one it can. The access overview reports the kind of certificate the gateway serves and that trust file. The installer, the install prompt and the install docs now warn when a gateway ends up without a Tailscale certificate, naming the agents that cannot connect and the fix.
- d65c96a: The portal's Connect an agent dialog shows a grid of general agents, each with its own icon: Claude Code, Codex, ChatGPT, the Claude apps, Antigravity, OpenClaw and Hermes. Choosing one shows only that agent's setup, with the gateway's address filled in and a link to its section of the docs. Agents that connect from the Internet are marked with a warning on a private address, which they cannot reach, and the dialog then offers no command for them, only how to publish the gateway. OpenClaw and Hermes show the one-line installer and the `omnesis connect` command with a pairing code minted in place and, where the address presents the gateway's own certificate, its fingerprint. The Codex card and docs say that Codex 0.147 or later is needed to complete the sign-in. Claude Code offers the plugin first, as the recommended path, then the server alone. Claude Code and Codex say how to finish the sign-in on a machine without a browser, and the docs gain a section on it. Antigravity CLI replaces Gemini CLI, which no longer serves personal Google accounts. ChatGPT connects only on port 443, so its card warns when the address uses another port, and its note links OpenAI's developer mode guide. The step for the sign-in code says it applies only when the sign-in page shows one, and the page no longer repeats Connect an agent in its header while its empty state offers it. The access overview (`GET /admin/access`) now lists every MCP resource the gateway accepts, whether a client there meets the gateway's own certificate, and the certificate's fingerprint. The editor entries and the editor setup skill are gone; any other OAuth-capable MCP client still connects with the MCP URL.
- c3ad46e: The Connect an agent dialog no longer shows Claude Code or Codex setup commands that cannot work on a gateway serving its self-signed certificate. Both agents accept only a publicly issued certificate, so their cards now say so and link to setting up a Tailscale certificate or a domain. The access overview reports whether each MCP address serves a publicly trusted certificate.
- 1b13352: Development dependencies are updated for published security advisories: the build tooling's TOML parser, and the OpenClaw release the OpenClaw integration is checked against, now 2026.7.35, which carries patched URI, IP-address and HTTP-client libraries. The gateway, collector, CLI and apps ship no changed runtime dependency, and the OpenClaw integration still supports OpenClaw 2026.7.1 and later.
- 459b053: Direct MCP connections gain a read-only `list_tables` tool that returns, page by page, the analytics tables and columns the connection may query with `run_sql`. Clients that keep only the start of a server's instructions no longer lose the table list: the instructions now open with the privacy warning, untrusted-data handling and the discovery step, and a refused query points at `list_tables`.
- 5491347: An agent connection can no longer be approved with Answer or Direct allowed but no source readable, which left the agent answering every question with "I can't see that". The gateway refuses such a rule for approvals, access levels and grant edits, and the portal's source step says so. The Sources page gains a card, shown while no agent is connected, that suggests connecting Claude, ChatGPT, Codex, Antigravity, OpenClaw or Hermes and opens the Connect an agent dialog.
- 031f7e3: `omnesis connect openclaw|hermes` now loads the plugin it installed. It restarts the harness (`openclaw gateway restart` or `hermes gateway restart`), asking first on a terminal because a restart interrupts a running agent. `--yes` restarts without asking, and `--no-restart` prints the command instead. It then asks the harness whether the Omnesis skill is ready and reports the answer, with the command to run when the skill is not ready. `--refresh` restarts the harness the same way. `--skill-only` changes no plugin, so it restarts nothing.

  The installer's `--openclaw` and `--hermes` roles no longer reinstall Omnesis over a machine that already runs it. On a host with a recorded checkout or a registered gateway or collector service, the role connects with the `omnesis` command already there and leaves the checkout, launcher, services and config as they are. When that command is too old for this connect, the role offers the machine's own `omnesis update` first, or stops and names it when there is no terminal. The harness roles no longer initialize or migrate the keyring, so they no longer seal an existing collector's credentials as a side effect.

  In the portal's Connect an agent dialog, an address counts as direct to the gateway only when it presents the gateway's certificate on the port the gateway listens on. A Tailscale Funnel address that serves the same certificate is now labelled as a proxy, and its command still pins the fingerprint.

- 7004b29: OpenClaw and Hermes can use Direct and Notes when their connection's access level grants them. Each plugin lists the connection's tools on `/mcp` and offers the Direct and Notes ones as native tools named `omnesis_` followed by the gateway's tool name — `omnesis_list_tables`, `omnesis_run_sql`, `omnesis_add_note` and the rest — with the gateway's own descriptions and input schemas, forwarding each call to the same gateway tool. A connection without Direct or Notes is offered none of them. OpenClaw re-reads the connection's tools every five minutes and whenever the gateway refuses a call; Hermes reads them when it loads the plugin, so it picks up a newly granted tool on its next restart. Both keep the last listing so a restart with the gateway down keeps the tools they had. The installed skill describes the new tools, and `/mcp` responses of up to 4 MiB are accepted so the largest Direct results reach the agent.
- a3501ba: Re-running the Connect an agent command for OpenClaw or Hermes on a machine that is already connected now reconnects it instead of failing with a device conflict. The machine proves it is the same installation with the credentials it already holds, so the agent device keeps its id, watches, and history, and its old credentials stop working. When the harness is already connected, the portal card asks whether the code reconnects that device or connects another machine, and a machine that lost its saved credentials is told which card choice to use.
- dbc1e6f: `omnesis update` now refreshes the OpenClaw and Hermes plugins when `omnesis` is not on the PATH the update runs with — as it is not for an installer-managed install updated over SSH, from a background service, or by the portal's fleet update. The refresh runs the CLI the update just installed by its path, so the harness restart that follows it is no longer skipped.
- d371e9c: `omnesis connect hermes` accepts Hermes's default background process notification mode, `concise`, which Hermes's installer writes since v0.21. It reports every finished background process, so a completed approval still wakes the agent; only `error` and `off` are still refused.
- 7c25a59: Re-running the installer on a machine whose last update was interrupted now reads the installed version from the build the update returns to even when `--source-dir` names the checkout through a symlink, as a macOS temporary directory under `/var` is. The installer handed the updater the path as typed, which did not match the physical path in the update record, so it judged the version by the half-applied checkout and could leave out the `--force` an updater older than 0.5.6 needs.
- 0bcf505: The iOS app now accepts a pairing payload typed into the Paste JSON sheet with the keyboard's curly quotes. The sheet also stops autocorrecting and capitalising what you type.
- 75c4f2b: A join whose first connection times out (a firewall that drops rather than refuses, such as a cloud security group or a DROP-target zone) now says it cannot reach the gateway at the address it dialled, and the installer says the pairing code was not used. It used to print a stack trace and tell the operator to mint a fresh code.
- 01f9a6b: The `add_note` MCP tool now requires a UUID `id` for each capture and echoes it in the receipt as `captureId`, beside the saved note's own `id`. A retry with the same capture ID saves one note even after the connection is signed in again, and captures from separate connections stay independent. Notes saved before this change keep their IDs when retried. The tool is now marked idempotent.
- 32cee6b: On a Mac with Homebrew's mkcert, the gateway can renew its mkcert certificate: it now looks for `mkcert` in Homebrew's bin directories when its service PATH does not include them, as on Apple Silicon, where renewal failed with "`mkcert` is not installed or not on the gateway's PATH". `omnesis tls provision` and the installer look there too.
- 1a15e62: Installing or updating from source no longer fails twice, and on every re-run, because of a broken node-gyp header cache. node-gyp keeps the Node headers that native modules compile against in a per-version cache outside the checkout and trusts it from then on; a header download killed part-way, or several native modules fetching the headers at once into an empty cache, could leave `common.gypi` empty or missing there, and every later `npm ci` failed on it ("common.gypi not found", or a `SyntaxError` in it) — retrying from an empty `node_modules` did not help. Before each `npm ci`, the installer, the source launcher's dependency recovery and `omnesis update` now discard the running Node's header directory unless it is complete and fetch the headers once, before npm builds anything; nothing else in the cache is touched. The Docker image build compiles against the image's own Node headers instead.
- 536162a: Keep headless OAuth recovery working for OpenClaw and Hermes for the whole life of an approved connection. When a harness could no longer refresh its Omnesis ticket, the gateway re-keyed the approved credential by reading the audience and scope from the original authorization request — a row the access cleanup deletes minutes after approval. From then on recovery answered as if the grant had been revoked, and the harness told the operator to run `omnesis connect <harness> --refresh` although its grant, device and credential were all valid. The approved audience and scope now live on the credential itself, and existing credentials are filled from their surviving authorization requests or tokens on upgrade. The OpenClaw plugin now logs why a refresh failed when it falls back to recovery, and names that reason in the error if recovery fails too.
- 89df595: `omnesis connect openclaw` works again on OpenClaw 2026.8.1 and later, which refuse to install a plugin that declares capabilities until the installer accepts them. Connecting OpenClaw is the request to install the Omnesis plugin, so `connect` now accepts that plugin's declared capabilities and prints a line saying so; `connect --refresh`, `omnesis update` and a fleet update of the agent machine do the same. OpenClaw releases before 2026.8.1 are detected and installed as before. The OpenClaw release the integration is checked against is now 2026.9.2, which also drops the outdated HTTP-server libraries the previous one carried.
- ea7b5b4: On macOS, restarting the gateway service now reaches a gateway that an earlier run of the service left behind. When such a gateway kept running, launchd's own gateway waited on its configuration directory, gave up and was restarted, over and over, while `omnesis service restart` and the restart in `omnesis update` reached only launchd's copy: the update waited ten minutes for a version that could not start and rolled back. Starting, restarting, reloading, stopping or reinstalling the gateway service now first stops a gateway that holds the service's configuration directory and was started by that service but is no longer its process. A gateway you run by hand is left alone.
- 03ab8f0: Re-running the installer with `--port` on an installed gateway now names every device paired from another machine before it moves the port, since each one still dials the old port, and the closing banner prints what points each at the new one: for a collector, a repair code and the installer line that registers its service on the new address. `omnesis devices list --json` prints the device list for scripts, and `omnesis devices repair` on a collector says how to redeem the code when the gateway has moved.
- c633aaf: The portal's bundled browser libraries are refreshed to their current patch releases: DOMPurify 3.4.16, marked 18.0.14, sql-formatter 15.9.0 and the CodeMirror editor packages. The gateway's MCP server and the OpenClaw integration's MCP client move to MCP SDK 2.1.0.
- 64a3d63: Search under load no longer answers from a stale index. When more searches arrive than the search workers admit, the overflow runs on the gateway's main thread, which read a snapshot refreshed only every ten minutes, so documents indexed since the last refresh were missing from those answers and the same query could return different results depending on load. The main thread now reads the current index whenever search workers are on; `search.snapshot` applies only when they are disabled.
- e99fe75: The list of sources you can add opens quickly again on slower machines: the gateway draws each source's SVG icon once and reuses it, where it used to redraw every icon on every request, which took tens of seconds on a small machine.
- 13734fa: Source installs on 0.5.13 can update again. Their update installed the next release's dependencies over the existing `node_modules`, and npm crashed on that install and rolled the update back every time. The next release's dependency tree installs cleanly over 0.5.13's, and an update, a rollback and the source launcher's recovery now retry a failed dependency install once from an empty `node_modules`. The build tooling's YAML parser is also updated to a release with a prototype-pollution fix.
- 9118b6c: A Tailscale CLI that hangs no longer stalls Omnesis: the installer, `omnesis tls provision` and the gateway's certificate renewal give each `tailscale status` 10 seconds before moving on to the next place Tailscale may be, and bound `tailscale cert` at five minutes. Before, a hung CLI held the installer for as long as it hung, once per check.
- 02848be: On a Mac with Homebrew's Tailscale, the gateway can renew its Tailscale certificate and find the tailnet for pairing addresses: it now looks for `tailscale` in Homebrew's bin directories when its service PATH does not include them, as on Apple Silicon. The installer looks there too when it is run from a shell whose PATH lacks them.
- 6629d9d: When the gateway cannot renew a Tailscale certificate, its error now names the real reason: a Tailscale CLI that answered but is not connected (for example logged out) is reported with its state, and when no CLI could be run at all, every place the gateway looked is listed along with its PATH. Before, it named only the last place it looked, which on a Mac was usually a Tailscale app that was never installed.
- 26e0537: `omnesis tls provision` on a machine whose gateway still serves its self-signed certificate now activates the new certificate in the running gateway, as it already did elsewhere. It used to say "Not activated yet (fetch failed)" and ask for `omnesis service restart`, because it reached the gateway without trusting the certificate saved for it; it also skipped the warning about paired phones for the same reason.
- 369f328: `omnesis tls provision` now exits non-zero when it provisions nothing: when no trusted-certificate path is available, when `tailscale cert` or mkcert fails, and when a certificate is already wired and `--force` was not given. It printed the right guidance before but always exited 0, so scripts could not tell.
- d6c7768: After `omnesis tls provision` replaces a self-signed certificate with a Tailscale one, the collector on the gateway's own machine reconnects. Its service still dialled `https://localhost`, which the new certificate does not cover, so it waited forever on "its certificate changed … and is not trusted here". Provision now regenerates that collector's service definition by the rule `omnesis service install` and `omnesis update` use, so it dials the name the certificate covers, and restarts it.
- 06515e9: On Linux, `omnesis tls provision` now takes the Tailscale operator permission for your account when tailscaled refuses it a certificate ("Access denied: cert access denied"), as the installer already did, and mints the certificate. It asks through sudo or doas only where a password prompt can be answered, or where none is needed; otherwise it names the command to run, as before. It also records the MagicDNS address as one phones verify through their own system trust (`OMNESIS_PAIRING_SYSTEM_TRUST_ORIGIN`), as the installer does.
- da8a18c: Pinning a gateway's certificate with `--trust-fingerprint` works behind Tailscale serve or Funnel. The certificate probe now names the host it dials, as every TLS client does; a front that serves several names refused the nameless handshake with "tlsv1 alert internal error", so `omnesis connect openclaw|hermes` and pairing failed there.
- 38afcae: A source update on a Linux machine short of memory no longer rolls back because the gateway was killed while it built. The gateway, refused a start by the source launcher until the build is in place, is restarted by systemd every two seconds, and those starts spent the unit's start limit, so systemd could refuse the update's own restart and the update undid a build that had succeeded. `omnesis update`, `omnesis service start` and `omnesis service restart` now clear a unit's recorded failures before starting it.
- 85bce6b: An update whose new gateway exits on boot rolls back within seconds instead of waiting out the whole ten-minute health wait. Between health probes the update now asks systemd or launchd whether the gateway is still running, and rolls back once the service manager has relaunched it twice or has held no gateway process for 15 seconds. A gateway that is still running keeps the whole wait, so a long migration is never cut short.
  - @omnesis/agent-integration@0.5.14
  - @omnesis/cli-shared@0.5.14
  - @omnesis/collector@0.5.14
  - @omnesis/config@0.5.14
  - @omnesis/core@0.5.14
  - @omnesis/eval@0.5.14
  - @omnesis/gateway@0.5.14
  - @omnesis/gateway-client@0.5.14
  - @omnesis/source-sdk@0.5.14
  - @omnesis/types@0.5.14

## 0.5.13

### Patch Changes

- 7a4a80c: Agent plugins install cleanly across clients. Codex signs in with its default client registration: the gateway accepts the port a native client's loopback redirect is assigned at sign-in for clients identified by a metadata document too, as RFC 9700 allows, so `codex mcp add` alone connects and no `--oauth-client-registration dcr` or separate `codex mcp login` step is needed. The guidance plugin in `plugins/omnesis` uses the portable agent-plugins.org 1.0 format and is listed for Codex, GitHub Copilot CLI and VS Code, which no longer pick up the Claude plugin whose URL only Claude Code can fill in. Its Codex marketplace is now named `omnesis`: remove an existing `omnesis-openai` marketplace with `codex plugin marketplace remove omnesis-openai`, then add the repository again and install `omnesis@omnesis`. The Claude Code plugin gains a setup skill and a README, and takes its URL with `--config` when installed from a terminal. The portal's Connect an agent dialog lists the command or install link for Claude Code, Codex, Gemini CLI, GitHub Copilot CLI, VS Code and Cursor with the gateway's address filled in. Plugins no longer ship their test files.
- 89724c2: `omnesis update` now restarts OpenClaw and Hermes when their command is installed outside the PATH the update runs with — as it is for a fleet update started from a background service or an update run over SSH. It looks for the harness where its installer puts it (npm's global prefix, `~/.local/bin`, Homebrew, `/usr/local`) the same way the harness plugin's own self-update does.
- 6c788ca: Running the install command again on a machine it already set up updates that install: the installer uses the checkout the earlier install recorded, lets it fetch from its origin again, and runs the machine's own `omnesis update`, which backs up, rebuilds, refreshes service definitions, restarts and rolls back as usual. Certificate, keyring, embedding model and pairing are left alone, so a collector no longer asks for a new pairing code. `--reconfigure`, `--collector` or `--client-only` on a machine with another role, or a first install that never registered its services, runs the full install, which now restarts the services the machine already had so a rewritten service definition takes effect.
  - @omnesis/agent-integration@0.5.13
  - @omnesis/cli-shared@0.5.13
  - @omnesis/collector@0.5.13
  - @omnesis/config@0.5.13
  - @omnesis/core@0.5.13
  - @omnesis/eval@0.5.13
  - @omnesis/gateway@0.5.13
  - @omnesis/gateway-client@0.5.13
  - @omnesis/source-sdk@0.5.13
  - @omnesis/types@0.5.13

## 0.5.12

### Patch Changes

- Updates the `hono` web framework to 4.13.8.
  - @omnesis/agent-integration@0.5.12
  - @omnesis/cli-shared@0.5.12
  - @omnesis/collector@0.5.12
  - @omnesis/config@0.5.12
  - @omnesis/core@0.5.12
  - @omnesis/eval@0.5.12
  - @omnesis/gateway@0.5.12
  - @omnesis/gateway-client@0.5.12
  - @omnesis/source-sdk@0.5.12
  - @omnesis/types@0.5.12

## 0.5.11

### Patch Changes

- 2bcb587: Phone pairing offers only addresses the phone can use. The portal's pairing dialog and `omnesis devices pair`/`repair` open on the best address for the iPhone or Android phone being paired and say where it works. They list the other usable addresses and name the refused ones with the reason. An iPhone is no longer given the gateway's Tailscale IP, which iOS refuses with the gateway's own certificate. The local name offered is the one the gateway announces with the machine's LAN addresses (`omnesis.local`), not the machine's own `.local` name. A gateway given a Tailscale certificate by `omnesis tls provision` treats its Tailscale name as trusted, so phones pair there with system trust that survives renewals. `omnesis tls provision` names the phones that must pair again when the certificate changes.
- 91a0e60: A source install follows a repository whose history was replaced by a new root. `omnesis update` and a re-run of the installer fetch only the release tag they chose, so a checkout cloned from an older tag no longer fails its fetch once that tag is gone, and an edge install's `origin/main` follows `main` to the new root. A newer version that shares no history with the installed build is a forward update that says the history was replaced. Re-running the installer now also treats a newer release that does not contain the installed build as forward, as `omnesis update` already did.
  - @omnesis/agent-integration@0.5.11
  - @omnesis/cli-shared@0.5.11
  - @omnesis/collector@0.5.11
  - @omnesis/config@0.5.11
  - @omnesis/core@0.5.11
  - @omnesis/eval@0.5.11
  - @omnesis/gateway@0.5.11
  - @omnesis/gateway-client@0.5.11
  - @omnesis/source-sdk@0.5.11
  - @omnesis/types@0.5.11

## 0.5.10

### Patch Changes

- b0d7997: The Hermes integration accepts the operator's rewind permission on a fleet update command and passes it on as `--allow-rewind`, instead of rejecting the command.
  - @omnesis/agent-integration@0.5.10
  - @omnesis/cli-shared@0.5.10
  - @omnesis/collector@0.5.10
  - @omnesis/config@0.5.10
  - @omnesis/core@0.5.10
  - @omnesis/eval@0.5.10
  - @omnesis/gateway@0.5.10
  - @omnesis/gateway-client@0.5.10
  - @omnesis/source-sdk@0.5.10
  - @omnesis/types@0.5.10

## 0.5.9

### Patch Changes

- d118d2b: `omnesis update --fleet` gives a machine that reports a restart pending five minutes to come back on the new release before reporting the restart as owed, so an agent harness that restarts after draining its work is reported as updated.
  - @omnesis/agent-integration@0.5.9
  - @omnesis/cli-shared@0.5.9
  - @omnesis/collector@0.5.9
  - @omnesis/config@0.5.9
  - @omnesis/core@0.5.9
  - @omnesis/eval@0.5.9
  - @omnesis/gateway@0.5.9
  - @omnesis/gateway-client@0.5.9
  - @omnesis/source-sdk@0.5.9
  - @omnesis/types@0.5.9

## 0.5.8

### Patch Changes

- fe02e67: `omnesis update --fleet --commit` reads which machines were connected from the release plan before the host update, so it waits for them to reconnect instead of finding them offline and parking their updates.
  - @omnesis/agent-integration@0.5.8
  - @omnesis/cli-shared@0.5.8
  - @omnesis/collector@0.5.8
  - @omnesis/config@0.5.8
  - @omnesis/core@0.5.8
  - @omnesis/eval@0.5.8
  - @omnesis/gateway@0.5.8
  - @omnesis/gateway-client@0.5.8
  - @omnesis/source-sdk@0.5.8
  - @omnesis/types@0.5.8

## 0.5.7

### Patch Changes

- 3de1482: `omnesis update --fleet --commit` waits for the machines to reconnect after the gateway restarts, instead of finding them offline and leaving their updates parked until they next connect.
  - @omnesis/agent-integration@0.5.7
  - @omnesis/cli-shared@0.5.7
  - @omnesis/collector@0.5.7
  - @omnesis/config@0.5.7
  - @omnesis/core@0.5.7
  - @omnesis/eval@0.5.7
  - @omnesis/gateway@0.5.7
  - @omnesis/gateway-client@0.5.7
  - @omnesis/source-sdk@0.5.7
  - @omnesis/types@0.5.7

## 0.5.6

### Patch Changes

- f614dcf: `omnesis update` treats a newer release as a forward update even when the source install was moved to an exact commit that release does not contain, and lists the commits it leaves behind. A same-or-older target that does not contain the installed build needs the new `--allow-rewind` flag (implied by `--force`), which `--fleet` passes to each machine it commands. `omnesis update --fleet` now waits for every commanded machine to report, prints each result, and exits with an error when any machine failed or never answered.
  - @omnesis/agent-integration@0.5.6
  - @omnesis/cli-shared@0.5.6
  - @omnesis/collector@0.5.6
  - @omnesis/config@0.5.6
  - @omnesis/core@0.5.6
  - @omnesis/eval@0.5.6
  - @omnesis/gateway@0.5.6
  - @omnesis/gateway-client@0.5.6
  - @omnesis/source-sdk@0.5.6
  - @omnesis/types@0.5.6

## 0.5.5

### Patch Changes

- 989f81f: Treat the OpenClaw and Hermes integrations as generally available: their transcript sources are no longer marked experimental, and the iOS and Android pair forms offer the agent-integration kind without experimental mode.
- e613750: Open in source lands on the item more often. Apple Reminders links open the reminder itself, and iMessage links open the existing conversation (including groups and business senders) instead of starting a new message; run `omnesis sources resync` on those sources to refresh links on documents already indexed. Search results, references, graph views, near-duplicates, attachments and exports now carry each document's published link rather than the gateway's internal matching form. On Android, a link no installed app opens falls back to the web link, and the action is hidden when nothing on the phone can open the document; on iOS, an app link for an app the phone lacks falls back to the web link. The Android and iOS apps no longer show the gateway push-setup warning in the app-wide banner, where it covered other controls; it appears in Settings → Notifications only.
  - @omnesis/agent-integration@0.5.5
  - @omnesis/cli-shared@0.5.5
  - @omnesis/collector@0.5.5
  - @omnesis/config@0.5.5
  - @omnesis/core@0.5.5
  - @omnesis/eval@0.5.5
  - @omnesis/gateway@0.5.5
  - @omnesis/gateway-client@0.5.5
  - @omnesis/source-sdk@0.5.5
  - @omnesis/types@0.5.5

## 0.5.4

### Patch Changes

- Add the integration device kind for third-party code that asks Omnesis questions on your behalf, such as a voice-assistant handler. An integration's tokens carry only the answer scope, and the access level chosen for it on the portal's Devices page decides which sources its answers may use and whether a privacy policy reviews them; until one is chosen its questions are refused. Pair one from the portal's Devices page or with `omnesis devices pair --kind integration --name <name>`; `omnesis access levels` lists which integration uses which level.
  - @omnesis/agent-integration@0.5.4
  - @omnesis/cli-shared@0.5.4
  - @omnesis/collector@0.5.4
  - @omnesis/config@0.5.4
  - @omnesis/core@0.5.4
  - @omnesis/eval@0.5.4
  - @omnesis/gateway@0.5.4
  - @omnesis/gateway-client@0.5.4
  - @omnesis/source-sdk@0.5.4
  - @omnesis/types@0.5.4

## 0.5.3

### Patch Changes

- 49df595: Keep fleet-update notices compact, move the full report into a modal, and dismiss successful updates automatically.
- 86eb268: Hide the portal fleet-update action when a passphrase-backed keyring has no non-secret credential locator that the detached updater can inherit.
  - @omnesis/agent-integration@0.5.3
  - @omnesis/cli-shared@0.5.3
  - @omnesis/collector@0.5.3
  - @omnesis/config@0.5.3
  - @omnesis/core@0.5.3
  - @omnesis/eval@0.5.3
  - @omnesis/gateway@0.5.3
  - @omnesis/gateway-client@0.5.3
  - @omnesis/source-sdk@0.5.3
  - @omnesis/types@0.5.3

## 0.5.2

### Patch Changes

- bf9e2a4: Let the portal-owned updater inherit non-secret keyring locators so it can decrypt the local admin token and take its mandatory pre-update backup.
  - @omnesis/agent-integration@0.5.2
  - @omnesis/cli-shared@0.5.2
  - @omnesis/collector@0.5.2
  - @omnesis/config@0.5.2
  - @omnesis/core@0.5.2
  - @omnesis/eval@0.5.2
  - @omnesis/gateway@0.5.2
  - @omnesis/gateway-client@0.5.2
  - @omnesis/source-sdk@0.5.2
  - @omnesis/types@0.5.2

## 0.5.1

### Patch Changes

- cfd2d2f: Plaid: a stored sync cursor is checked against one definition of its shape, so a corrupt field is recovered from the same way wherever it is noticed.
  - @omnesis/agent-integration@0.5.1
  - @omnesis/cli-shared@0.5.1
  - @omnesis/collector@0.5.1
  - @omnesis/config@0.5.1
  - @omnesis/core@0.5.1
  - @omnesis/eval@0.5.1
  - @omnesis/gateway@0.5.1
  - @omnesis/gateway-client@0.5.1
  - @omnesis/source-sdk@0.5.1
  - @omnesis/types@0.5.1

## 0.5.0

### Minor Changes

- 5407bc7: During ordinary interactive native gateway installs that register services, offer isolated ChatGPT Codex login and exact `gpt-5.6-luna` Agent assignment when a Codex command is present, the live account catalog exposes that model, and Agent is unassigned. Acceptance explicitly enables remote inference.

### Patch Changes

- Complete portal-driven fleet updates with durable operation tracking, bounded diagnostics, safe host restarts, and post-update device verification.
  - @omnesis/agent-integration@0.5.0
  - @omnesis/cli-shared@0.5.0
  - @omnesis/collector@0.5.0
  - @omnesis/config@0.5.0
  - @omnesis/core@0.5.0
  - @omnesis/eval@0.5.0
  - @omnesis/gateway@0.5.0
  - @omnesis/gateway-client@0.5.0
  - @omnesis/source-sdk@0.5.0
  - @omnesis/types@0.5.0

## 0.4.23

### Patch Changes

- d20fec3: Add an Update fleet action to the portal that durably updates a supported gateway host to the reviewed release, waits for the exact version to become healthy, and then updates collectors and managed agent integrations.
  - @omnesis/agent-integration@0.4.23
  - @omnesis/cli-shared@0.4.23
  - @omnesis/collector@0.4.23
  - @omnesis/config@0.4.23
  - @omnesis/core@0.4.23
  - @omnesis/eval@0.4.23
  - @omnesis/gateway@0.4.23
  - @omnesis/gateway-client@0.4.23
  - @omnesis/source-sdk@0.4.23
  - @omnesis/types@0.4.23

## 0.4.22

### Patch Changes

- Add model-specific reasoning controls backed by the Models.dev catalog across the portal, iOS, and Android. Omnesis now exposes only the controls declared for the selected provider and model, autosaves behavior changes, preserves model defaults for older clients, and sends each provider the reasoning request shape it expects. The mobile model pickers also show the assigned model consistently and keep recently used models available.
  - @omnesis/agent-integration@0.4.22
  - @omnesis/cli-shared@0.4.22
  - @omnesis/collector@0.4.22
  - @omnesis/config@0.4.22
  - @omnesis/core@0.4.22
  - @omnesis/eval@0.4.22
  - @omnesis/gateway@0.4.22
  - @omnesis/gateway-client@0.4.22
  - @omnesis/source-sdk@0.4.22
  - @omnesis/types@0.4.22

## 0.4.21

### Patch Changes

- b9b6b00: Write the service units, `.env` and the keyring passphrase durably, so a power cut right after an install cannot leave them empty. The unit and plist writers used a plain `writeFileSync`, and the installer wrote `.env` and `keyring.pass` without syncing: a crash seconds later left all three zero-length on ext4, systemd reported the units masked, nothing started at boot, and an empty passphrase file leaves the encrypted index openable only with the recovery code. The units and plists now go through the same atomic, fsync-backed write the rest of the CLI already uses, and the installer syncs each file it writes and its directory.
- 69ba074: Stop failing an install over a gateway that is merely slow to start. The installer waited a fixed 60 seconds for the gateway's first `/health`, then reported it as not running and exited — but a first boot applies every database migration, which on a small or busy machine takes longer than that. When the wait passes and the supervisor reports the gateway running, the installer now says it is still starting and keeps waiting (up to `OMNESIS_GATEWAY_STARTUP_MAX_SECONDS`, 10 minutes by default; 0 turns the extra wait off), and the message it prints when it does give up names the whole time it waited. A gateway that is not running still fails the install immediately, with its last log lines, exactly as before.
- 5ab0194: Stop an update from carrying forward a collector's `https://localhost` gateway URL on a host whose certificate does not cover localhost. 0.4.18 wrote that URL into every collector unit regardless of the certificate served, so a host with an operator or tailnet certificate has a collector that can never complete a handshake — and updating it kept the URL as "the operator's", leaving the host broken for good. An inherited loopback URL the served certificate cannot satisfy is now dropped when the unit is regenerated, so the address recorded in the config `.env` applies again. An address that is not loopback is still the operator's and is left exactly as it is.
  - @omnesis/agent-integration@0.4.21
  - @omnesis/cli-shared@0.4.21
  - @omnesis/collector@0.4.21
  - @omnesis/config@0.4.21
  - @omnesis/core@0.4.21
  - @omnesis/eval@0.4.21
  - @omnesis/gateway@0.4.21
  - @omnesis/gateway-client@0.4.21
  - @omnesis/source-sdk@0.4.21
  - @omnesis/types@0.4.21

## 0.4.20

### Patch Changes

- 7ac4c3c: Keep source updates from running out of memory on small machines. On a machine with less than about 5 GB, `omnesis update` now stops this account's collector while the build runs and starts it again afterwards, and stops the collector and gateway before a rollback rebuilds after a killed build. A build or dependency install killed by the system is now reported as most likely out of memory, with what to do: stop the collector and gateway, add swap or free memory, then run `omnesis update`. The installer and the unfinished-update notice say the same.
  - @omnesis/agent-integration@0.4.20
  - @omnesis/cli-shared@0.4.20
  - @omnesis/collector@0.4.20
  - @omnesis/config@0.4.20
  - @omnesis/core@0.4.20
  - @omnesis/eval@0.4.20
  - @omnesis/gateway@0.4.20
  - @omnesis/gateway-client@0.4.20
  - @omnesis/source-sdk@0.4.20
  - @omnesis/types@0.4.20

## 0.4.19

### Patch Changes

- 1e0a5ed: Reconnect a collector to the gateway on its own machine after an update and a restart. A collector whose service was installed before the loopback address was recorded for it still dialed `https://omnesis.local:7600`; on macOS Homebrew's `node` cannot resolve `.local` names, so after `omnesis update` and a reboot it waited for the gateway forever. The collector now reaches a gateway that holds its config directory on this machine over `https://localhost:<port>`, checking again on every attempt so a gateway that starts after the collector is still found, and reports the address it switched to.
- c0a2d14: Let another machine join a Docker gateway by the line its install prints. The gateway container's self-signed certificate covered only names inside the container, yet the banner told a collector elsewhere to dial the host's own hostname, so pairing failed the certificate's name check. The installer now hands the gateway the host's names (its hostname, `<hostname>.local` and its LAN addresses) for the certificate it mints, and the banner joins by one of them with `--trust-fingerprint`. A certificate minted earlier is kept, since paired phones and collectors pin it; the banner says when it does not cover the printed name and that `omnesis tls renew --force` mints one that does.
- 6b754ab: Restart the gateway and collector when re-running the installer moves an existing source install to a new release. The installer checked out and built the new release, but on Linux registering the services left the running gateway and collector on the old build, and its health check accepted the old gateway because it only asked whether one answered. A re-run that moves the checkout now restarts both services onto the new build and waits for the gateway to report the new version.
- d70fdac: Keep `omnesis` commands and a collector on the gateway's own machine working when the gateway serves a certificate that does not name `localhost`. Requests from the gateway's machine went over `https://localhost:<port>` whenever a gateway there held the config directory, and a collector installed alongside it was given that address, but a tailnet certificate from `omnesis tls provision`, or an operator's own certificate, names only its host, so every command failed its certificate check and the collector waited for the gateway forever. Loopback is now used only when the certificate the gateway serves names `localhost`, and only for an address with an explicit port and no path, so a URL that points at a reverse proxy in front of the gateway is also left as recorded.
- 70a0118: Say what is wrong when a machine pairs with a gateway by an address its certificate does not name. Pairing reported every certificate failure as "not trusted on this machine … pass --trust-fingerprint", including a certificate that is trusted but does not cover the address used (a LAN IP missing from it), where passing the fingerprint changes nothing. It now names the uncovered host and points at an address the certificate covers, which `omnesis tls status` lists on the gateway's machine. The installer's address menu also stops suggesting direct IPs when the gateway's certificate covers none.
- db3fc59: Apply each release's service definitions when `omnesis update` restarts the gateway and collector. The update restarted them under the launchd plist or systemd unit written when they were installed, so a change a release made to those definitions never reached an existing machine: a Linux gateway kept a unit that stopped it listing network interfaces, which turned LAN discovery off and made `omnesis doctor` warn about service hardening, and a collector installed beside its gateway kept the address other machines use instead of the loopback address a fresh install gives it. The update now rewrites a daemon's definition before restarting it, keeping its executable, configuration directory, keyring wiring and environment, and a rollback puts the previous one back. With `--no-restart`, systemd reads the new unit for the daemon's next restart and launchd loads the new plist at the next login. A definition the update cannot rewrite without losing something, such as a unit with a systemd drop-in, is left as it is, and the update names `omnesis service install` instead.
  - @omnesis/agent-integration@0.4.19
  - @omnesis/cli-shared@0.4.19
  - @omnesis/collector@0.4.19
  - @omnesis/config@0.4.19
  - @omnesis/core@0.4.19
  - @omnesis/eval@0.4.19
  - @omnesis/gateway@0.4.19
  - @omnesis/gateway-client@0.4.19
  - @omnesis/source-sdk@0.4.19
  - @omnesis/types@0.4.19

## 0.4.18

### Patch Changes

- f55427d: Let a Linux gateway answer mDNS queries. Its responder bound its socket to the LAN address, and a Linux socket bound that way never receives queries sent to the mDNS group, so the gateway announced itself once at start and then answered nobody: a collector or browser looking for `_omnesis._tcp` later, or for `omnesis.local`, found nothing. The responder now listens on every address while still sending on the LAN interface.
- d7cff59: Keep `omnesis` commands working on a Linux gateway host that cannot resolve `.local` names. The address the installer records for other machines is also the one the CLI on the gateway's own machine uses, and it defaulted to `https://omnesis.local:7600` even where that name does not resolve — a stock Ubuntu server — so every command there failed with "Cannot reach gateway". The default is now an address the machine resolves (a direct IP when `.local` names do not), and choosing a name it cannot resolve prints a warning.
- 879dc83: Retry a source install's dependency step once when it fails on its own, and say what to do when it fails again. npm's downloads and install scripts occasionally fail for reasons unrelated to Omnesis — a dropped connection, or an install-script binary still open for writing (`ETXTBSY`) — and the installer used to stop right there with npm's raw output and no explanation. It now tries `npm ci` a second time; if that fails too, it says the dependency install failed twice, names the usual causes, and that re-running the installer continues from the checkout it already made. A failed build gets its own message as well.
- 6d09036: Keep the collector and `omnesis` commands on the gateway's own machine connected after a restart. The address an install records for other machines (`OMNESIS_GATEWAY_URL`, by default `https://omnesis.local:7600`) was also where the collector and the CLI on the gateway host sent their requests, and that name may not resolve there: a Linux server has no `.local` resolution, and on macOS the system denies Homebrew's `node` local network access. After a reboot the collector waited for the gateway forever and `omnesis doctor` reported it unreachable. A collector installed alongside its gateway now dials `https://localhost:<port>`, and CLI requests go over loopback whenever a gateway on this machine holds the config directory; printed join commands still carry the recorded address. Existing installs pick up the collector change when `omnesis service install` (or the installer) runs again.
- 0418c69: Let the gateway advertise itself on the local network when it runs as a systemd service on Linux. The service units restricted network access so tightly that the gateway could not list its own network interfaces, so it quietly turned LAN discovery off on every systemd install. `omnesis doctor` flags units written before this fix; reinstall them with `omnesis service install`.
  - @omnesis/agent-integration@0.4.18
  - @omnesis/cli-shared@0.4.18
  - @omnesis/collector@0.4.18
  - @omnesis/config@0.4.18
  - @omnesis/core@0.4.18
  - @omnesis/eval@0.4.18
  - @omnesis/gateway@0.4.18
  - @omnesis/gateway-client@0.4.18
  - @omnesis/source-sdk@0.4.18
  - @omnesis/types@0.4.18

## 0.4.17

### Patch Changes

- No functional changes since 0.4.16. This release exercises the fleet update path end to end on machines that all run 0.4.16, including the Hermes plugin restarting through its planned SIGUSR1 restart after an update.
  - @omnesis/agent-integration@0.4.17
  - @omnesis/cli-shared@0.4.17
  - @omnesis/collector@0.4.17
  - @omnesis/config@0.4.17
  - @omnesis/core@0.4.17
  - @omnesis/eval@0.4.17
  - @omnesis/gateway@0.4.17
  - @omnesis/gateway-client@0.4.17
  - @omnesis/source-sdk@0.4.17
  - @omnesis/types@0.4.17

## 0.4.16

### Patch Changes

- 1a603ac: Restart Hermes after a fleet update installs a new Omnesis plugin through Hermes's own planned restart. Hermes refuses `hermes gateway restart` from inside its gateway, where the plugin runs, so the plugin now sends its gateway process SIGUSR1: Hermes lets agent runs in progress finish, exits, and its service manager starts it again. When the signal cannot be sent, the process has no restart handler, or Hermes is still running four minutes later, the device row records the restart still owed with the command to run. The plugin no longer writes `logs/omnesis-restart.log` under the Hermes home.
  - @omnesis/agent-integration@0.4.16
  - @omnesis/cli-shared@0.4.16
  - @omnesis/collector@0.4.16
  - @omnesis/config@0.4.16
  - @omnesis/core@0.4.16
  - @omnesis/eval@0.4.16
  - @omnesis/gateway@0.4.16
  - @omnesis/gateway-client@0.4.16
  - @omnesis/source-sdk@0.4.16
  - @omnesis/types@0.4.16

## 0.4.15

### Patch Changes

- No functional changes since 0.4.14. This release exercises the fleet update path end to end on machines that all run 0.4.14, including the Hermes plugin restarting itself from outside the gateway it restarts and a host update no longer leaving a stale "restart owed" on a plugin that already restarted.
  - @omnesis/agent-integration@0.4.15
  - @omnesis/cli-shared@0.4.15
  - @omnesis/collector@0.4.15
  - @omnesis/config@0.4.15
  - @omnesis/core@0.4.15
  - @omnesis/eval@0.4.15
  - @omnesis/gateway@0.4.15
  - @omnesis/gateway-client@0.4.15
  - @omnesis/source-sdk@0.4.15
  - @omnesis/types@0.4.15

## 0.4.14

### Patch Changes

- 4f0c0f4: Restart Hermes reliably after a fleet update installs a new Omnesis plugin: the restart now runs outside the Hermes gateway's process tree, so Hermes restarts through its service manager the same way it does from a shell. The restart's output and exit code are appended to `logs/omnesis-restart.log` under the Hermes home, and a restart that exits with an error is reported as still owed, with its output and the command to run.
- 05a6b97: A harness plugin that already runs the version an `omnesis update` on its host just refreshed no longer gets a stale "restart owed" on its device row. On a host where several updates run one after another, a later run no longer marks a plugin that has already restarted onto the new version as owing a restart.
- ac3da58: `omnesis model install` now names the real `omnesis model assign` command with the model's role and assignment value, and says when the installed model is already assigned instead of asking you to activate it.
- b99da6e: Keep the gateway and collector services, and the `omnesis` command, working when Homebrew's Node is upgraded or is not on PATH: service units now point at Homebrew's version-independent Node link, and the source launcher finds the keg-only `node@24` on its own, so the installer no longer asks you to add Node to your PATH.
  - @omnesis/agent-integration@0.4.14
  - @omnesis/cli-shared@0.4.14
  - @omnesis/collector@0.4.14
  - @omnesis/config@0.4.14
  - @omnesis/core@0.4.14
  - @omnesis/eval@0.4.14
  - @omnesis/gateway@0.4.14
  - @omnesis/gateway-client@0.4.14
  - @omnesis/source-sdk@0.4.14
  - @omnesis/types@0.4.14

## 0.4.13

### Patch Changes

- No functional changes since 0.4.12. This release exercises the fleet update path end to end on machines that already run 0.4.12: the target build's updater finishing the update, collectors restarting through their own service unit, and OpenClaw and Hermes restarting right after their plugin is installed.
  - @omnesis/agent-integration@0.4.13
  - @omnesis/cli-shared@0.4.13
  - @omnesis/collector@0.4.13
  - @omnesis/config@0.4.13
  - @omnesis/core@0.4.13
  - @omnesis/eval@0.4.13
  - @omnesis/gateway@0.4.13
  - @omnesis/gateway-client@0.4.13
  - @omnesis/source-sdk@0.4.13
  - @omnesis/types@0.4.13

## 0.4.12

### Patch Changes

- d9772c2: A collector that installs a fleet update now asks its service manager to restart it on the new build — `launchctl kickstart -k` for its LaunchAgent, a queued `systemctl --user restart` for its systemd unit — instead of exiting and relying on a respawn launchd did not always perform. A collector not running as its own Omnesis service unit still exits for its supervisor to bring it back.
- bfdc44f: A fleet update now restarts OpenClaw or Hermes as soon as the Omnesis plugin is installed, so the new plugin loads without a manual step. The restart interrupts any agent run in progress. When the harness cannot be restarted from the plugin, the device row still reports the restart as owed and names the command.
- 07dc1fc: The WhatsApp source no longer writes Signal-protocol session state to the collector's service log. The bundled `libsignal` printed whole session records, including private and root keys, whenever a session was opened, closed or pruned; those console diagnostics are now removed.
  - @omnesis/agent-integration@0.4.12
  - @omnesis/cli-shared@0.4.12
  - @omnesis/collector@0.4.12
  - @omnesis/config@0.4.12
  - @omnesis/core@0.4.12
  - @omnesis/eval@0.4.12
  - @omnesis/gateway@0.4.12
  - @omnesis/gateway-client@0.4.12
  - @omnesis/source-sdk@0.4.12
  - @omnesis/types@0.4.12

## 0.4.11

### Patch Changes

- `omnesis update --fleet` waits up to 90 seconds for the collectors and agent plugins that were connected before the gateway restarted to reconnect before it plans the fan-out, so a fleet that is online is no longer reported offline, and it names any device that did not come back.
- b8e6ed0: `omnesis update` hands everything after the apply — a backup that can wait for it, the restarts, the health wait, the harness refresh, the completion record and any rollback — to the build it just installed, passing the host update lock directly, so a fix to those steps applies to the update that delivers it.
  - @omnesis/agent-integration@0.4.11
  - @omnesis/cli-shared@0.4.11
  - @omnesis/collector@0.4.11
  - @omnesis/config@0.4.11
  - @omnesis/core@0.4.11
  - @omnesis/eval@0.4.11
  - @omnesis/gateway@0.4.11
  - @omnesis/gateway-client@0.4.11
  - @omnesis/source-sdk@0.4.11
  - @omnesis/types@0.4.11

## 0.4.10

### Patch Changes

- Fleet updates finish on every machine without manual steps:
  - **Stopped gateway:** an update on a host whose gateway is not running copies its closed stores as the pre-update backup instead of failing, no longer prints a restart hint for a gateway that does not run, and restarts the collector normally.
  - **Busy host:** `omnesis update --wait-for-lock=<minutes>` waits for another update on the same host to finish. Collector, OpenClaw and Hermes self-updates use it, so a collector and a harness plugin on one machine no longer fail each other.
  - **Hermes:** the Hermes plugin accepts update commands, so `omnesis update --fleet` updates it like OpenClaw.
  - **Builds that cannot take the command:** a device whose build does not accept update commands is recorded as unsupported rather than failed, is not offered again until it reports another version, and `omnesis devices list`, the portal and `omnesis doctor` name the commands to run on that machine.
  - **Failure details:** a failed self-update reports the lines that name the cause, capped so the gateway always records the result.
  - **Restart hints:** an update that installs nothing only says a daemon still runs the previous build when it started before the installation changed.
  - **Backup progress:** `omnesis backup` and the pre-update backup show the bytes written for the file in progress, and label the size figure as an upper bound.
  - @omnesis/agent-integration@0.4.10
  - @omnesis/cli-shared@0.4.10
  - @omnesis/collector@0.4.10
  - @omnesis/config@0.4.10
  - @omnesis/core@0.4.10
  - @omnesis/eval@0.4.10
  - @omnesis/gateway@0.4.10
  - @omnesis/gateway-client@0.4.10
  - @omnesis/source-sdk@0.4.10
  - @omnesis/types@0.4.10

## 0.4.9

### Patch Changes

- The dedicated-account gateway runs from a release that root fetches, builds and owns, not from files a login account can change. `omnesis service install gateway --hardened` and the installer print one root command. `omnesis-gateway-admin` installs, updates with a backup and an automatic switch back, rolls back, uninstalls and administers the gateway. The dedicated account is offered on hosts whose home directories are closed to other accounts. The gateway's passphrase lives in `/etc/omnesis-gateway`, readable by root alone, and a dedicated gateway no longer exits on first start because it had no home directory for DuckDB's encryption extension.
- Deployment and security improvements across install, update, TLS and devices:
  - **Publishing:** a multi-package publish that stops partway resumes safely. Versions already published byte for byte count as done.
  - **Collector storage keys:** a collector creates its own storage keys at install and at every start, and refuses to start when encryption is armed without its key.
  - **Security checks from the terminal:**
    - security verification covers collectors, and each remedy names the host to run it on
    - `omnesis doctor --device` and `--fleet` work from the terminal
    - the doctor lists revoked devices that still host sources
  - **Certificate lifecycle:** expiry diagnostics, in-process renewal and activation, and `omnesis tls status`, `renew`, `reload` and `trust`.
  - **Docker certificates:** Docker installs serve a certificate issued on the host (`--tls-cert`, `--tls-key` and `--tls-ca`). The collector container verifies the name it dials.
  - **Container updates:** a container update records completion, and an interrupted update rolls back.
  - **Source update build:** the managed source update sizes its build heap from the memory the machine can use.
  - **Reverse proxy:** behind a trusted proxy (`OMNESIS_TRUST_PROXY`), rate limits read the proxy's last forwarded address. Remote clients no longer share the loopback exemption.
  - **Harness plugin updates:** an OpenClaw or Hermes plugin's update outcome stays on its device row, shown by `omnesis devices list` and three doctor checks.
  - **Phone notifications:** `omnesis push status` and the doctor separate the four reasons a phone gets no notifications.
  - **Chrome extension:** gateway installs offer it from the Chrome Web Store, with wording that matches the certificate served.
  - **Cross-checks:** the entry package name is checked against the installer, updater and manifest. Device revocation is enforced through one shared check.
  - @omnesis/agent-integration@0.4.9
  - @omnesis/cli-shared@0.4.9
  - @omnesis/collector@0.4.9
  - @omnesis/config@0.4.9
  - @omnesis/core@0.4.9
  - @omnesis/eval@0.4.9
  - @omnesis/gateway@0.4.9
  - @omnesis/gateway-client@0.4.9
  - @omnesis/source-sdk@0.4.9
  - @omnesis/types@0.4.9

## 0.4.8

### Patch Changes

- Portal Settings > Config: a keystroke typed right after a field reappears under a filter change is kept instead of being overwritten, and Discard clears a rejected save's error banner.
- `omnesis update adopt-source` and `omnesis update migrate-to-package` no longer also start the host update once the subcommand finishes.
  - @omnesis/agent-integration@0.4.8
  - @omnesis/cli-shared@0.4.8
  - @omnesis/collector@0.4.8
  - @omnesis/config@0.4.8
  - @omnesis/core@0.4.8
  - @omnesis/eval@0.4.8
  - @omnesis/gateway@0.4.8
  - @omnesis/gateway-client@0.4.8
  - @omnesis/source-sdk@0.4.8
  - @omnesis/types@0.4.8

## 0.4.7

### Patch Changes

- 4ac2b7b: Add an OpenRouter backend preset: one API key routes agent roles to any OpenRouter model, with the OpenRouter mark in the portal, iOS, and CLI pickers.
  - @omnesis/agent-integration@0.4.7
  - @omnesis/cli-shared@0.4.7
  - @omnesis/collector@0.4.7
  - @omnesis/config@0.4.7
  - @omnesis/core@0.4.7
  - @omnesis/eval@0.4.7
  - @omnesis/gateway@0.4.7
  - @omnesis/gateway-client@0.4.7
  - @omnesis/source-sdk@0.4.7
  - @omnesis/types@0.4.7

## 0.4.6

### Patch Changes

- Check local source read access freshly inside the collector during fleet health checks, separately from cached sync status; report missing inputs, incomplete scans, and timeouts as unverified.
- Allow OpenClaw connection setup to finish when Node prints its color-environment warning alongside the exact missing legacy-plugin diagnostic; genuine retirement errors still stop setup.
- Strengthen source-restricted access, pending-approval review, and principal attribution across the portal and mobile clients.
- Show fleet health-check progress above collapsed device cards, and clear failed-update notices after a reconnect confirms recovery without retrying the failed command.
- Support standing operator instructions in OMNESIS.md.
- Plaid: sign in through a Plaid-hosted page, so banks that authenticate on their own website connect; choose which countries' banks are offered; keep fetching a new bank's history until Plaid finishes assembling it; and refuse a bank that is already connected.
- e88fc54: Add a verified adoption path for hand-made source installations and keep ownership markers repository-local.
- 4088a69: Resolve unpinned Docker installs from stable tags in the configured container registry.
- 85d0942: Report newer releases passively from one gateway-owned, install-aware check without downloading or installing them.
- 9cf4e0b: Plaid: revoke the item at Plaid when its source is removed, request 730 days of history, keep deposit-only institutions in the picker, and complete the add as soon as one bank is linked.
- d8b5440: Describe every corpus credential revoked with an agent device while keeping live-access warnings precise.
- e416084: Explain how to authenticate Docker installs when their container registry denies access.
- 6b404b2: Ask for content-blind relay notification consent on each phone and let operators review or withdraw it from the portal.
- 89b10d1: Refuse Docker edge installs because published installer images correspond to releases.
- 95fc4dd: Retain a bounded number of automatic pre-update backups while preserving operator-created backups.
- c6f2217: Refuse concurrent updates on one host and recover locks left by interrupted processes.
- 104c350: Verify managed OpenClaw and Hermes plugins nightly against deliberately pinned real harness loaders.
- 30feaa9: Recover interrupted source updates from the last build known to have completed.
- 2207a03: Add a verified migration from an installer-managed source checkout to the package delivery method.
  - @omnesis/agent-integration@0.4.6
  - @omnesis/cli-shared@0.4.6
  - @omnesis/collector@0.4.6
  - @omnesis/config@0.4.6
  - @omnesis/core@0.4.6
  - @omnesis/eval@0.4.6
  - @omnesis/gateway@0.4.6
  - @omnesis/gateway-client@0.4.6
  - @omnesis/source-sdk@0.4.6
  - @omnesis/types@0.4.6

## 0.4.5

### Patch Changes

- 3bb4747: Let release operators select a package registry independently from publication arming, support staging Changesets prereleases for beta rehearsals, and document the existing per-command registry routing for package installation and updates.
  - @omnesis/agent-integration@0.4.5
  - @omnesis/cli-shared@0.4.5
  - @omnesis/collector@0.4.5
  - @omnesis/config@0.4.5
  - @omnesis/core@0.4.5
  - @omnesis/eval@0.4.5
  - @omnesis/gateway@0.4.5
  - @omnesis/gateway-client@0.4.5
  - @omnesis/source-sdk@0.4.5
  - @omnesis/types@0.4.5

## 0.4.4

### Patch Changes

- afc8d53: Publish the product entry point as `omnesis` and keep synthetic providers out of the release graph.
  - @omnesis/agent-integration@0.4.4
  - @omnesis/cli-shared@0.4.4
  - @omnesis/collector@0.4.4
  - @omnesis/config@0.4.4
  - @omnesis/core@0.4.4
  - @omnesis/eval@0.4.4
  - @omnesis/gateway@0.4.4
  - @omnesis/gateway-client@0.4.4
  - @omnesis/source-sdk@0.4.4
  - @omnesis/types@0.4.4

## 0.4.3

### Patch Changes

- Harden MCP OAuth discovery, redirect validation, refresh rotation, audience aliases, and Answer ownership; preserve managed agent integrations while moving corpus access to OAuth grants; and improve authorization review and recovery across the portal and mobile apps.
- Updated dependencies
- Updated dependencies
  - @omnesis/collector@0.4.3
  - @omnesis/agent-integration@0.4.3
  - @omnesis/gateway@0.4.3
  - @omnesis/cli-shared@0.4.3
  - @omnesis/config@0.4.3
  - @omnesis/core@0.4.3
  - @omnesis/eval@0.4.3
  - @omnesis/gateway-client@0.4.3
  - @omnesis/source-sdk@0.4.3
  - @omnesis/types@0.4.3

## 0.4.2

### Patch Changes

- Make external-agent connections generally available while keeping Watch management capability-gated, renew expiring integration credentials automatically, expose reauthorization status and recovery instructions, refresh TLS trust during reconnects, and consolidate the Hermes adapter into the shared integration package.
  - @omnesis/agent-integration@0.4.2
  - @omnesis/cli-shared@0.4.2
  - @omnesis/collector@0.4.2
  - @omnesis/config@0.4.2
  - @omnesis/core@0.4.2
  - @omnesis/eval@0.4.2
  - @omnesis/gateway@0.4.2
  - @omnesis/gateway-client@0.4.2
  - @omnesis/source-sdk@0.4.2
  - @omnesis/types@0.4.2

## 0.4.1

### Patch Changes

- Updated dependencies
  - @omnesis/core@0.4.1
  - @omnesis/agent-integration@0.4.1
  - @omnesis/cli-shared@0.4.1
  - @omnesis/collector@0.4.1
  - @omnesis/config@0.4.1
  - @omnesis/eval@0.4.1
  - @omnesis/gateway@0.4.1
  - @omnesis/gateway-client@0.4.1
  - @omnesis/source-sdk@0.4.1
  - @omnesis/types@0.4.1

## 0.4.0

### Minor Changes

- 56a13a5: Replace legacy external-agent MCP access with one OAuth-protected HTTP resource backed by principals, revisioned grants, independently revocable credentials, Portal approval, and managed OpenClaw and Hermes enrollment. Grants can independently authorize Direct and Answer over all sources, an explicit source-instance allowlist, or a denylist whose future-source behavior is shown before approval. Answer grants select a reusable named privacy-policy family with immutable edit, fork, template, and restore history, or explicitly opt into unreviewed release. Existing grants remain editable without reauthorizing the client, and code-gated authorization requests can be reviewed from a paired iPhone after a private notification.

### Patch Changes

- Updated dependencies [56a13a5]
  - @omnesis/gateway@0.4.0
  - @omnesis/collector@0.4.0
  - @omnesis/agent-integration@0.4.0
  - @omnesis/config@0.4.0
  - @omnesis/core@0.4.0
  - @omnesis/types@0.4.0
  - @omnesis/cli-shared@0.4.0
  - @omnesis/eval@0.4.0
  - @omnesis/gateway-client@0.4.0
  - @omnesis/source-sdk@0.4.0

## 0.3.0

### Minor Changes

- b7a34a6: Add generally available gateway-hosted MCP 2026-07-28 Streamable HTTP endpoints for the privacy-reviewed Answer boundary and optional direct read access, including read-only loop retrieval; make the Privacy control surface and privacy-reviewer model assignment available for interactive Answer approvals; make the 2025-11-25/2026-07-28 stdio command a compatibility bridge over those endpoints; layer ordinary OpenClaw and Hermes answers, trusted native approval routing, and task-scoped completion retrieval exclusively over the Answer MCP endpoint, with integration delivery protocol v3 enforcing the MCP-only contract; add a client-only installer mode, separate native Claude and OpenAI plugins for Answer and Direct profiles, and a canonical retrieval playbook shared by the built-in agent, Direct MCP runtime, and generated Direct skills.

### Patch Changes

- Updated dependencies [b7a34a6]
- Updated dependencies [0399f47]
  - @omnesis/gateway@0.3.0
  - @omnesis/gateway-client@0.3.0
  - @omnesis/collector@0.3.0
  - @omnesis/core@0.3.0
  - @omnesis/source-sdk@0.3.0
  - @omnesis/agent-integration@0.3.0
  - @omnesis/cli-shared@0.3.0
  - @omnesis/config@0.3.0
  - @omnesis/eval@0.3.0
  - @omnesis/types@0.3.0
