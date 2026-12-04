Only the archive manifest (file names and byte sizes) came through for `src.zip`, not the contents of the `.ts` and `.vue` files, so I cannot inspect the application source code yet.

Before you upload the source files, here is what stands out from `package.json`, `README.md`, and the project structure:

**`package.json`**

* **Hardcoded `bun` in scripts vs. Node engine:** `build` and `lint` invoke `bun run ...`, while `engines` only specifies Node (`^22.18.0 || >=24.12.0`). Anyone running `npm run build` or `pnpm build` without Bun installed will hit a failure; switching those to a package-manager-agnostic call or documenting Bun as a requirement avoids that friction.
* **No test suite:** There is no test runner or `test` script configured, which is a risk for stateful logic like OpenSkill ranking, merge resolution, IndexedDB migrations, and GitHub Gist cloud sync.
* **Experimental Prettier flag:** `format` uses `--experimental-cli`, which is fine with `prettier` pinned to `3.9.5`, though worth keeping an eye on if Prettier is upgraded later.
* **Missing `license` field:** Adding `"license": "MIT"` (or an appropriate SPDX identifier) aligns `package.json` with your README's licensing note.



**`README.md`**

* **Dangling license reference:** The final paragraph states *"Code files are covered by the MIT terms above,"* but there is no License section anywhere above it.
* **Windows path separator:** `.\public` should be `./public` or `public/` for cross-platform Markdown consistency.
* **No local development instructions:** There is no setup section explaining how to install dependencies (e.g., Bun vs. Node), configure GitHub OAuth environment variables for cloud sync, or run `dev`/`build`/`lint`.



**Architecture Flags to Inspect Once Code Is Shared**

* **Potential bloat in stores and modals:** Six files account for over half the codebase—`stores/character.ts` (27.2 KB), `components/AppControls.vue` (25.2 KB), `stores/profile.ts` (24.3 KB), `stores/sync.ts` (23.3 KB), `components/FixMergeModal.vue` (17.8 KB), and `stores/rank.ts` (17.2 KB)—which will be the main areas to review for separation of concerns, reactivity pitfalls, and race conditions.
* **Router footprint:** `vue-router` is installed alongside a 310-byte `router/index.ts` and a single 349-byte `views/MainView.vue`, so it is worth checking whether routing is still needed (e.g., for OAuth callback handling) or is unused boilerplate.



To run the full code review, please upload the unpacked files directly (or paste/attach a combined text export of `src/`, such as via `repomix` or a plain concatenation—starting with `stores/`, `utils/`, and `composables/`, followed by `components/` if you prefer to split it across messages).

Here is the review for Batch 1 (components + composables). I will fold these into a final summary once Batch 2 (`stores/`, `utils/`, `types/`, entry files) arrives.

### Bugs & Edge Cases

* **`RosterGrid.vue` — Adjacent drag-and-drop swap misidentifies which card was moved:** In `handleEnd`, when two adjacent cards swap positions (`firstDiff` and `lastDiff` are 1 apart), both `previousIds[firstDiff] === newIds[lastDiff]` and `previousIds[firstDiff + 1] === newIds[firstDiff]` are true regardless of whether index `i` was dragged forward or `i + 1` was dragged backward. The first branch always wins, reporting `oldIndex = firstDiff, newIndex = lastDiff` even when the user dragged the second card backward—which will pass the wrong moved item to `applyDragAndDropSort` (to verify impact in `stores/character.ts`). Also prefer comparing arrays directly rather than `.join(',')`/`.split(',')`.


* **`CharacterCard.vue` — `touch-action: none` blocks mobile scrolling:** `.character-card-thumb` sets `touch-action: none` on every card in the roster. On touch devices, touching anywhere on a card prevents vertical page scrolling; consider `touch-action: pan-y` or applying it only to a drag handle / during active drag.


* **`CharacterCard.vue` + `RosterGrid.vue` — Pressing `Escape` drops uncommitted edits:** The expanded card inputs use `@change` (fires on blur), while `RosterGrid.vue` handles `Escape` globally and immediately unmounts the `<Teleport>` before blur commits. Typing a note or URL and hitting `Escape` silently discards the change.


* **`TierConfigModal.vue` — Unvalidated live mutation of `tierConfig`:** `v-model.number="tier.size"` mutates `characterStore.tierConfig` live with no validation or Cancel path. Clearing the number field sets `tier.size` to an empty string `""` in Vue, and negative values below `-1` or `0` are accepted and immediately queued for autosave.


* **`FixMergeModal.vue` — Blank modal state on stale queue IDs, unhandled clipboard errors, and `null` URL hint:**
* If `isQueueMode` is true (`pendingMerges.length > 0`) but `queueExisting` or `queueIncoming` resolves to `null` (e.g., one character was deleted), neither template branch renders, leaving an empty dark overlay.
* `copyMmip` calls `navigator.clipboard.writeText` without `try/catch` and creates an uncleared `setTimeout`.
* When `targetMudaeId` is `null`, the error hint renders `[https://mudae.net/character/](https://mudae.net/character/)` (or `null`) as the expected prefix.




* **`RankingModal.vue` — Progress counter edge cases:** In `rankProgressText`, `currentMatchesPlayed + 1` can exceed `totalMatchesNeeded` on odd rosters or after skips, and `currentRound` only inspects `leftChar.swissMatches` (which can differ from `rightChar` or exceed `maxRounds`). Also, `handleKeyDown` stays active while `isRankingInProgress` is true even if a SweetAlert dialog opens on top.


* **`ProfileManagerModal.vue` — `autofocus` unreliable on dynamic `v-if`:** The inline rename `<input>` relies on the HTML `autofocus` attribute, which browsers often ignore on dynamically mounted elements; focus it explicitly via a template ref inside `nextTick`. Async actions (`handleCreate`, `handleDuplicate`, `handleDelete`, `handleSwitch`) also lack an in-flight guard against double-clicks.



### Performance & Reliability

* **`setup.ts` + `autosave.ts` — Duplicate deep watching & full-roster cloning on every reactive tick:** `useAutoSave` attaches **two** separate `{ deep: true }` `watchDebounced` watchers to `watchableState`, which runs `characters.map(c => pickKeys(...))` across the entire roster twice on every change. On large collections (500–2,000+ characters), this adds avoidable GC and CPU overhead; consider a single lightweight revision/dirty counter bumped by store mutations (or one shared watcher that triggers both timers).


* **`autosave.ts` — No `visibilitychange` / `pagehide` flush:** Pending debounced writes (250ms local, 10s cloud) are silently lost if the user closes or refreshes the tab immediately after an edit or completed rank session.


* **`setup.ts` — Silent boot sync failure:** In Case B (regular bootup), a failed `pullWorkspaceFromGist()` (e.g., expired/revoked token or offline) only logs to `console.error`, leaving the UI showing `🟢 Cloud Connected` with no indication that cloud sync failed.



### UX, Accessibility & Maintainability

* **`AppControls.vue` — Hover-only dropdown menus:** `.dropdown:hover .dropdown-content` locks out keyboard users and is unreliable on mobile/touch devices. Click-toggled dropdowns with click-outside and `Escape` dismissal will fix both.


* **`AppControls.vue` — Direct store mutation & duplicated math:**
* `handleStartPreRank` duplicates the Swiss round/match formula from `stores/rank.ts`, risking drift.
* `handleResetMatchCounts` sets `rankStore.undoStack = []` directly and `handleReset` sets `characterStore.characters = []` directly instead of calling encapsulated store actions.
* The Cloud Sync button is not `:disabled="syncStore.isSyncing"`.
* `handleMassEditNotes` doesn't indicate in the prompt whether it will overwrite only flagged characters or the entire visible/full roster when `flaggedCount === 0`.




* **`CharacterCard.vue` — Keyboard accessibility & direct mutations:** `.custom-checkbox { display: none; }` removes the checkbox from keyboard tab order (use a visually-hidden utility style instead), and `updateStringField` / `toggleFlag` mutate store items directly via `.find()` rather than store actions.


* **`alerts.ts` — Danger-red confirm button on non-destructive dialogs:** `confirmAction` hardcodes `confirmButtonColor: '#da373c'`, making routine confirmations like loading a newer cloud sync appear destructive.


* **`TierConfigModal.vue` — Minor consistency:** Uses untyped `defineEmits(['close'])` unlike the other modals' typed `defineEmits<{ (e: 'close'): void }>()`.



### Items Queued to Verify in Batch 2

* Whether `applyDragAndDropSort(oldIndex, newIndex)` breaks on the adjacent-swap bug above.
* Whether `persistActiveProfile()` called inside the 10s cloud debounce watcher bumps `updatedAt` unnecessarily.
* How `applyTierStratification()` handles invalid/empty `tier.size` values.
* How `switchProfile()` interacts with in-flight autosave timers.

Ready whenever you want to send Batch 2.

With the stores, utilities, and types in hand, this covers the full codebase (aside from the tiny `App.vue`, `main.ts`, and `MainView.vue` entry files). The core architecture is solid—OAuth CSRF state validation, serialized refresh-token rotation, staged IndexedDB restore transactions, and the `mudae.ts` helpers are well executed—but there are **five critical bugs** that should be fixed before release, along with several sync, parser, and UX issues.

## Critical Bugs (Fix Before Release)

* **`RankingModal` cannot close on pause, `Esc`, or Swiss completion:** `RankingModal.vue` mounts on `v-if="rankStore.isRankingInProgress"`, and `rank.ts` defines `isRankingInProgress` as `(mode !== AppMode.Edit || lastRankMode !== null) && validChars`. Because `pauseRankMode()` sets `lastRankMode = mode` before setting `mode = AppMode.Edit`, `isRankingInProgress` stays `true`—trapping the modal open when the user hits Pause/`Esc` or when a Swiss bracket finishes (`nextRankMatch()` calls `pauseRankMode()`). Worse, once `mode` is `Edit`, clicking a card still calls `resolveMatch()` and mutates ratings indefinitely on the same matchup.
* **Fix:** Separate "modal is active" (`isActivelyRanking = mode !== AppMode.Edit`) from "resumable session exists" (`canResumeRanking = mode === AppMode.Edit && lastRankMode !== null`). Clear `lastRankMode = null` when a Swiss bracket naturally completes instead of calling `pauseRankMode()`.




* **Auto-save hydration race silently overwrites newer cloud saves on boot & profile switch:** `applyPayloadToStores()` toggles `isHydrating.value = true` and resets it to `false` synchronously, whereas `useAutoSave` runs `watchDebounced` asynchronously (250ms / 10s later) when `isHydrating` is already `false`.
* On boot, `initializeProfiles()` triggers the 250ms debounce; while `pullWorkspaceFromGist()` is still waiting on the network, the local autosave fires, calls `persistActiveProfile()`, and stamps `updatedAt = Date.now()` on the untouched local profile. When `reconcileCloudWorkspace()` runs milliseconds later, local appears newer than remote and **clobbers newer cloud changes from another device**.
* In `switchProfile()`, `activeProfileId.value = targetId` also happens *before* `await getProfileSave(targetId)` and before `isHydrating = true`, creating a window where an in-flight autosave can overwrite the target profile with the outgoing profile's characters—and even in the normal path, switching profiles without editing bumps `updatedAt` and pushes to Gist 10s later.
* In `setup.ts`, the 10s cloud debounce calls `persistActiveProfile()` a second time, unconditionally advancing `updatedAt` again.
* **Fix:** Pause/cancel pending `useAutoSave` timers during `bootApplication()` and `switchProfile()` (only enabling autosave after boot reconciliation completes), wrap the entire `switchProfile()` body in `isHydrating = true` through `await nextTick()`, and remove the redundant `persistActiveProfile()` call from the 10s cloud callback.




* **`conditionallyReplaneRoster()` destroys valid OpenSkill ratings after transfers or deletions:** Triggered inside `updateAll()` on every boot and profile switch, it treats `Math.abs(globalMu - 25.0) > 2.0` as "legacy rating economy corruption" and overwrites every character's `mu` with a linear `10..40` ramp while adding `+0.5` to `sigma`. Moving your top 30 characters into a new profile via `transferFlaggedCharacters()`, deleting low-ranked fodder, or playing asymmetric matches legitimately shifts mean `mu` away from `25.0`, causing silent rating loss on the next reload or switch.
* **Fix:** Gate replaning strictly on explicit legacy indicators (e.g., `hasLegacyScore`, `elo`, missing schema version, or `NaN`/extreme outliers like `maxMu > 80`), not normal mean drift.




* **Adjacent upward drag-and-drop corrupts the wrong character's rating:** In `RosterGrid.vue`, when index `i` and `i + 1` swap, the first branch (`previousIds[firstDiff] === newIds[lastDiff] && previousIds[firstDiff + 1] === newIds[firstDiff]`) is always true regardless of drag direction, so dragging card `i + 1` up to `i` reports `oldIndex = i, newIndex = i + 1`. `applyDragAndDropSort(oldIndex, newIndex)` then treats `characters[newIndex]` (the displaced upper card) as the moved card and collapses its `mu` down between its new neighbors instead of raising the dragged card.
* **Fix:** Read the dragged element's index/ID directly from FormKit's drag event (`data`) instead of reverse-engineering it from an array diff (and compare arrays directly instead of `.join(',')`/`.split(',')`).




* **`massLinkAfter()` corrupts ratings and reports success when the target isn't found:** If `leader` is not found in `characters`, `massLinkAfter()` still sets `skip = true` and `linkedTo = target` on every flagged character, calls `reapplyLinks()`—which immediately treats them as orphans, unskips them, and thaws their `sigma` via `applyUnskipMath()`—and returns `updatedCount > 0`. As a result, `AppControls.vue` shows a success toast and `"Target character not found"` is unreachable. It also allows a flagged leader to link to itself.
* **Fix:** Return `0` immediately if `!leader`, and exclude `leader.id` from the follower loop.





---

## High-Impact Logic & Data-Integrity Issues

* **Mudae text parser (`utils/io.ts`) fails on `$`, `10:xx` timestamps, and notes with ratios:**
* Replacing series headers with `$$$1` and running `.split('$')` breaks any series title, character name, or note containing a literal `$` (splitting the entry into bogus series). Parse line-by-line or use a non-printable sentinel like `\x00`.
* The Discord timestamp regexes use `([1-9]|1[12])`, which misses `10:00`–`10:59` (`(1[0-2]|[1-9])`).
* `/(.*) (- | +)\d+\/\d+/` lacks an end-of-line anchor and exclusion for `|` / ` - https:`, so a note like `Character | 9/10 - https://...` is misparsed as a series header.
* `generateExportNotesCommand()` emits an empty `$note $$note` line if a single character+note exceeds 2,000 chars (`if (currentNames.length > 0 && ...)`).
* `generateExportSortCommand()` omits the `originalName.localeCompare` tie-breaker used in `sortArray()`, allowing exported `$smp` order to diverge from the grid on tied `mu` values.




* **Cloud reconciliation UX & edge cases (`stores/profile.ts`):**
* Because `reconcileCloudWorkspace()` flags a conflict whenever `cMeta.updatedAt > lMeta.updatedAt && cloud.manifest.deviceId !== syncStore.deviceId && lMeta.characterCount > 0`, every normal device switch (PC → phone with no local edits) triggers a conflict modal. Storing a `lastSyncedAt` per profile allows clean fast-forward pulls without prompting unless both sides changed since the last sync.
* `GistManifest` only tracks a single top-level `deviceId` instead of checking per-profile `AppSavePayload.metadata.deviceId`, which can bypass conflict checks when two devices touch different profiles.
* Returning early when `missingCloudProfiles.length > 0` skips pushing `dirtyLocalToPush` / `deletedLocalToPush`.
* `transferFlaggedCharacters()` does not guard against `targetProfileId === activeProfileId.value` and copies `linkedTo` strings into the target profile where the leader may not exist.




* **Ranking engine edge cases (`stores/rank.ts`):**
* `getMatchupSignature()` and `placementState.history` key on `originalName` rather than `id`, causing collisions if two characters share a name.
* `undoStack` is never cleared when switching between ranking modes (`startRankMode`, `startEndlessRank`, `startPlacementMatches`), allowing cross-mode undo to decrement the wrong match counters and display a match from the prior mode. `undoRank()` also doesn't remove the opponent from `placementState.history`.
* `skipParticipant()` is not recorded on `undoStack`, so pressing `Ctrl+Z` after an accidental skip reverts the previous match while leaving the character skipped.
* `startPlacementMatches()` mutates the passed array reference via `.shift()` and (when invoked from `CharacterCard.vue`'s `⚡ Insert` button) neither unskips a skipped character nor preserves unrelated flags when placement ends (`nextPlacementTarget` wipes all flags).
* `nextEndlessMatch()` sorts `characterStore.unskippedCharacters` in place, mutating a Pinia computed array; clone with `[...validChars]` first.




* **Silent sync errors & Gist pagination (`stores/sync.ts`, `composables/setup.ts`):**
* `syncStore.syncError` is written on pull/push failures but never read anywhere in the UI; `pullWorkspaceFromGist()` catches 401/404/429 errors and returns `null`, so `setup.ts` never notifies the user when their token is revoked or rate-limited.
* `findOrCreateSyncGist()` only fetches `per_page=100` (page 1); users with >100 Gists will silently get duplicate sync Gists created instead of finding their existing one.
* `lastSyncedHashes` is a reactive `ref` storing full raw JSON strings rather than hashes, holding duplicate megabytes of reactive proxy data in memory; use a non-reactive `Map` of lightweight hashes (or raw strings outside reactivity).




* **IndexedDB failsafe & error caching (`utils/db.ts`):**
* `getDB()` caches `dbPromise` permanently even if `openDB()` rejects; clear `dbPromise = null` on failure so retries can succeed.
* In `ensureInitialDatabase()`, if all existing records are tombstones, the failsafe returns `{ profiles: [meta], ... }` instead of `[...existingProfiles, meta]`, dropping the tombstones so deleted cloud profiles can resurrect on next sync.




* **Tier stratification validation (`TierConfigModal.vue`, `stores/character.ts`):**
* `v-model.number="tier.size"` mutates `tierConfig` live with no validation; an empty input (`""`), `0`, or `-2` still assigns that tier's note to 1 character, and `NaN` makes the tier infinite. Sanitize sizes (`size === -1` for infinite, `size <= 0 || !Number.isFinite(size)` skipped) and consider editing a local draft until "Apply" is clicked.




* **Minor data-handling bugs:**
* `parseInputField()` returns silently when `charsToImport.length === 0`, after which `AppControls.vue` still shows a success toast; and pasting arbitrary non-Mudae text creates bogus character entries under `Unknown Series`.


* `reapplyLinks()` concatenates `linkMap[target1]` and `linkMap[target2]` even when `target1 === target2` (all single-word alphanumeric names), and fixed `-0.0001` steps can push followers below the next independent character in tightly packed rosters.


* `downloadJsonFile()` revokes the object URL synchronously right after `a.click()`, which can cancel downloads in Safari/Firefox; defer `URL.revokeObjectURL(url)` with a short `setTimeout`.





---

## Performance, UX & Accessibility

* **Double deep-watching on every keystroke/mutation (`setup.ts`, `autosave.ts`):** `useAutoSave` attaches two separate `{ deep: true }` `watchDebounced` watchers to `watchableState`, cloning the entire roster via `characters.map(c => pickKeys(...))` twice per change. Use a single watcher (or a dirty/revision counter) to drive both timers, and add a `visibilitychange`/`pagehide` flush so edits aren't lost on immediate tab close.


* **Sort-comparator work in matchmaking (`stores/rank.ts`):** `nextPlacementMatch()` and `nextEndlessMatch()` recompute OpenSkill `predictWin`/`predictDraw` and scan `recentMatchups.lastIndexOf()` inside `.sort()` ($O(N \log N)$ calls). Precomputing candidate scores once ($O(N)$) and indexing `recentMatchups` in a `Map` eliminates the overhead on large rosters.


* **Mobile & keyboard blockers:**
* `.dropdown:hover .dropdown-content` in `AppControls.vue` is inaccessible via keyboard and unreliable on touch screens—switch to click-toggled dropdowns with click-outside / `Escape` dismissal.


* `touch-action: none` on `.character-card-thumb` in `CharacterCard.vue` blocks vertical touch scrolling over the grid; use `touch-action: pan-y` or restrict it to an active drag.


* `.custom-checkbox { display: none; }` in `CharacterCard.vue` removes the checkbox from tab navigation (use visually-hidden CSS instead).


* Pressing `Escape` while typing in an expanded card unmounts `<Teleport>` before `@change` fires, silently dropping edits.




* **Modal & control polish:**
* `FixMergeModal.vue` renders a blank dark overlay if `pendingMerges` has stale IDs, lacks `try/catch` and timeout cleanup in `copyMmip`, and renders an incomplete URL hint when `targetMudaeId` is `null`.


* `ProfileManagerModal.vue` uses HTML `autofocus` on a `v-if` input (focus via a template ref in `nextTick` instead) and lacks an in-flight lock against double-clicking async profile actions.


* `RankingModal.vue` progress math (`currentMatchesPlayed + 1`) can exceed `totalMatchesNeeded` on odd rosters/skips, and its global `keydown` handler stays active even if a SweetAlert dialog opens on top.


* `AppControls.vue` duplicates Swiss match-count math from `rank.ts`, doesn't disable the Cloud Sync button while `syncStore.isSyncing`, and directly mutates `rankStore.undoStack` and `characterStore.characters` instead of calling store actions.


* `alerts.ts` uses danger-red (`#da373c`) on `confirmAction` for non-destructive confirmations like loading a cloud sync.





---

## Maintainability & Project Config

* **Duplicated defaults & dead boilerplate:** `DEFAULT_TIER_CONFIG` is defined in `types/app.ts` but duplicated inline in `stores/character.ts` and twice in `utils/db.ts`. `router/index.ts` only registers `/` for `MainView`, so `vue-router` can be dropped unless multi-page routes are planned (or add a catch-all redirect to `/` for static hosting).


* **Environment & security hygiene:** Move `APP_CLIENT_ID` in `sync.ts` to an env var (`import.meta.env.VITE_GITHUB_CLIENT_ID`) for easier staging/forking; if you want stronger XSS defense later, your `/a/token` worker can keep the refresh token in an `HttpOnly; Secure; SameSite=Lax` cookie rather than `localStorage`.


* **Packaging & docs (from initial pass):** Align `package.json` `bun run` scripts with `engines.node`, add `"license": "MIT"`, fix the dangling MIT reference and `.\public` path in `README.md`, and add unit tests around `io.ts`, `character.ts` links/merges, `rank.ts` state transitions, and `profile.ts` cloud reconciliation—those four modules carry almost all of the app's subtle state.



If you'd like me to inspect `App.vue`, `main.ts`, and `MainView.vue` or draft concrete patches for any of the five critical fixes above, just say the word.

Seeing `App.vue`, `MainView.vue`, and `main.ts` completes the full codebase review—and also clears up one critical finding from Batch 2.

### Correction to Prior Finding (`RankingModal` Close Behavior)

Because `App.vue` mounts `<RankingModal v-if="isRankingActive"/>` using `rankStore.mode !== AppMode.Edit`, pausing or pressing `Esc` **does** unmount and close the modal—so it is not trapped open. That split still leaves two smaller defects:

* **Broken fade transition:** Unmounting `<RankingModal>` from `App.vue` tears it down immediately, so the internal `<Transition name="modal-fade">` inside `RankingModal.vue` never runs on leave (and has no `appear` prop on enter). Moving `mode !== AppMode.Edit` into `RankingModal.vue` lets the transition actually work.


* **Ghost "Resume Ranking" button after Swiss finishes:** When a finite bracket completes, `nextRankMatch()` calls `pauseRankMode()`, which sets `lastRankMode = AppMode.RankFinite` and keeps `isRankingInProgress` `true`. In `AppControls.vue`, **Resume Ranking** stays enabled and clicking it silently no-ops; clearing `lastRankMode = null` on natural completion fixes it.



---

### Findings in `App.vue`, `MainView.vue`, and `main.ts`

* **`App.vue` + `main.ts` — Shipped font is never applied:** `main.ts` imports `@fontsource-variable/exo-2`, which registers the CSS font family `'Exo 2 Variable'`, whereas `App.vue` specifies `font-family: 'Exo 2', system-ui, ...`. Unless a user has Exo 2 installed locally, the app bundles the font files and silently falls back to `system-ui`. Change `'Exo 2'` to `'Exo 2 Variable'`.


* **`App.vue` — Duplicate universal CSS reset:** `* { box-sizing: border-box; margin: 0; padding: 0; }` is declared twice in a row. Keep one copy—and consider scoping `margin: 0; padding: 0` off `*` (e.g., to `html, body, h1-h6, p`) so it doesn't interfere with SweetAlert2's internal spacing.


* **`MainView.vue` / `main.ts`:** Clean and minimal. The only minor cleanup is the `CharacterRoster` vs. `RosterGrid.vue` naming mismatch and deciding whether `vue-router` is still worth keeping for a single route.



---

### Final Prioritized Action List

**Must Fix (Data Integrity & Broken Behavior)**

1. **Fix auto-save hydration & boot/switch race (`setup.ts`, `autosave.ts`, `profile.ts`):** Keep autosave paused until `bootApplication()` finishes cloud reconciliation, hold `isHydrating = true` across the full `switchProfile()` await + `nextTick()`, and remove the redundant `persistActiveProfile()` from the 10s cloud callback.


2. **Tighten `conditionallyReplaneRoster()` trigger (`stores/character.ts`):** Stop treating `Math.abs(globalMu - 25.0) > 2.0` as corruption so profile transfers and deletions don't wipe real OpenSkill ratings on reload.


3. **Fix adjacent upward drag-and-drop (`RosterGrid.vue`):** Read the moved item directly from FormKit's drag event instead of an ambiguous array diff so dragging card `i + 1` above `i` updates the dragged card's `mu`, not the displaced card's.


4. **Fix `massLinkAfter()` missing-target path (`stores/character.ts`):** Return `0` immediately when `leader` is not found and exclude `leader.id` from followers.


5. **Harden Mudae text parser & exports (`utils/io.ts`):** Replace `$` splitting with a line-based parser (or `\x00` sentinel), fix the `10:xx` timestamp regex, anchor series-header detection, guard empty `$note` chunks, and match `sortArray()`'s tie-breaker in `$smp` exports.



**Should Fix (Reliability & UX)**

* **Ranking state hygiene (`stores/rank.ts`, `RankingModal.vue`, `App.vue`):** Key histories on `id` instead of `originalName`, clear `undoStack` on mode switches, clone `unskippedCharacters` before sorting in `nextEndlessMatch()`, clear `lastRankMode` when Swiss completes, and align modal visibility with `mode !== AppMode.Edit`.


* **Cloud sync edge cases (`stores/sync.ts`, `stores/profile.ts`, `utils/db.ts`, `composables/setup.ts`):** Surface `syncError` to the user on boot/push failure, paginate Gist lookup beyond 100 items, track per-profile `lastSyncedAt` to avoid false conflict prompts on clean device switches, clear `dbPromise` on IndexedDB open failure, and preserve tombstones in `ensureInitialDatabase()`'s all-tombstone fallback.


* **Form/modal edge cases:** Validate `tier.size` in `TierConfigModal.vue`/`applyTierStratification()`, handle stale `pendingMerges` IDs and clipboard errors in `FixMergeModal.vue`, commit card edits before `Escape` closes the expanded card, and fix the `'Exo 2 Variable'` font-family name in `App.vue`.



**Polish & Maintenance**

* Switch `AppControls.vue` hover dropdowns to click-toggled menus, change `touch-action: none` on `.character-card-thumb` so mobile users can scroll, and keep the custom checkbox keyboard-focusable.


* Deduplicate the two deep autosave watchers, add a `visibilitychange`/`pagehide` flush, and precompute matchmaking scores outside `.sort()`.


* Clean up duplicate `DEFAULT_TIER_CONFIG` literals, duplicate `*` reset in `App.vue`, `bun` vs. Node alignment in `package.json`, and the `README.md` license/path nits; add unit tests for `io.ts`, `character.ts`, `rank.ts`, and `profile.ts`.



If you'd like concrete code patches for any of the items on the Must Fix list, let me know which ones to tackle first.