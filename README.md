# Mudae Ranker

The ultimate preference-based Mudae collection ranking and management application.

**🌐 Play Live: [muda-rank.ttlabs.org](https://muda-rank.ttlabs.org)**

Intended for use with the [Mudae bot for Discord](https://top.gg/bot/432610292342587392), this application allows you to manage, sort, and rank your character collection through a series of "X vs Y" preference questions. Once you are done sorting, it automatically generates the exact commands you need to copy-paste into Discord to update your collection's sort order and notes.

## 🌟 Key Features

* **OpenSkill Ranking Engine:** Choose between **Pre-Rank (Finite)** Swiss-style tournament brackets, **Endless Rank (∞)** continuous matchmaking, or targeted **Placement Matches** for new claims.
* **Multi-Profile Workspaces:** Keep separate rosters for different servers, harems, or lists—each with its own ratings, notes, and tier configuration—and move or copy characters between them.
* **Smart Importing & Merge Detection:** Retain your existing Discord sort order while attaching high-resolution images, with guided prompts to resolve renamed characters or bracket changes.
* **GitHub Cloud Sync:** Connect your GitHub account to sync all of your profiles across desktop and mobile devices via a secret multi-file Gist.
* **Mass Actions & Auto-Stratification:** Batch insert new claims, toggle manual/auto ranking, chain follow-me groups, edit notes, and auto-stratify your roster into custom tiers in one click.
* **Automatic Local Persistence:** Changes save automatically to your browser's IndexedDB storage so your progress stays intact between sessions.

---

## 📥 Getting Started (The Perfect Import)

To bring your collection into the app without losing your current custom sort order, follow these steps:

1. Run **`$mmi-s`** in your Discord server.
2. Copy the entire output from your Discord DMs (excluding the collection title), open **📥 Import ▾ → 📋 Paste Text / JSON**, and paste it in. This imports your characters in your exact current layout (without series names or images).
3. Run **`$mmai-s`** in your Discord server. (Mudae outputs this command alphabetically, along with series headers and image URLs.)
4. Copy the `$mmai-s` output and paste it into **📥 Import ▾ → 📋 Paste Text / JSON** again.
5. Mudae Ranker automatically merges the two lists—preserving your custom sort order while attaching every character's series and image URL!

You can also import previously exported `.json` or `.txt` files directly via **📥 Import ▾ → 📂 Upload JSON / TXT File**.

## ⚔️ How to Rank Your Characters

Mudae Ranker is powered by the **OpenSkill** Bayesian rating system and supports three complementary ranking workflows:

1. **Pre-Rank (Finite):** Best for sorting a fresh or heavily updated roster. Pick an intensity (**Quick**, **Balanced**, or **Thorough**) to run a bounded Swiss-style bracket. You can pause at any time and pick back up via **Resume Ranking**.
2. **Endless Rank (∞):** Ideal once your collection is roughly ordered. Continuously pairs informative matchups—prioritizing characters with fewer matches or higher rating uncertainty—to fine-tune your hierarchy over time.
3. **Mass Insert (Placement Matches):** Flag newly claimed or re-ranked characters and run them through a 5-match Bayesian bisection queue to slot them accurately into your existing list.

## 🗂️ Profiles & ☁️ Cloud Synchronization

Use the **Profile Switcher** in the top-right toolbar to create, switch, rename, duplicate, or delete isolated profiles—or click **⚙️ Manage Profiles...** to view them all at once.

To sync your workspace across devices, click **⚪ Local Save** in the toolbar to authorize with GitHub. Mudae Ranker creates a secret multi-file Gist on your GitHub account (`mudae_ranker_manifest.json` plus one file per profile) and pushes updates automatically in the background. When you open the app on another device, it checks for cloud updates and prompts you to resolve any cross-device conflicts.

## 📦 Managing Your Collection

Drag and drop cards directly in the grid to fine-tune positions manually, or click any character thumbnail to open their expanded card (with arrow-key navigation) to edit their display name, Mudae note, image URL, or **Manual Rank** status.

Toggle **🚩 Flagging Mode** to select multiple characters, then open **📦 Mass Actions ▾**:

* **Mass Insert (Placement Matches):** Send flagged characters into a placement matchmaking queue.
* **Edit Local Notes:** Apply or clear a `$note` across flagged characters (or the entire roster if none are flagged).
* **Auto-Stratify Notes:** Automatically label your sorted roster into custom tier sizes (e.g., Top 15 `❤️`, Next 30 `⭐`, Next 50 `🔼`).
* **Set to Manual / Auto-Rank:** Mark trade-fodder or locked characters to be skipped during automated ranking, or thaw them back into rotation.
* **Mass Follow-Me:** Chain flagged characters directly behind a chosen leader so they always sort consecutively.
* **Transfer to Profile...:** Move or copy flagged characters into another existing or newly created profile.

## 📤 Exporting Back to Discord & Backups

Open **📤 Exports ▾** to generate Discord commands or download local backups:

* **Export Sort ($smp):** Generates paginated `$fm` / `$smp` commands (respecting Discord's 2,000-character limit) for your full roster or selected characters.
* **Export Notes ($note):** Generates grouped, paginated `$note` commands for all targeted characters with notes.
* **Characters JSON (Roster Only):** Downloads a clean array of characters from the active profile.
* **Full Profile JSON (+ Tiers & State):** Downloads the active profile's characters, tier configuration, and ranking state.
* **Full Workspace Backup (All Profiles):** Downloads a single master backup containing every profile and save in your local workspace.

## 🛠️ Local Development

Requires **Node.js** (`^22.18.0` or `>=24.12.0`) or **Bun**.

```bash
# Install dependencies (bun, npm, or pnpm)
bun install

# Start the development server
bun run dev

# Type-check and build for production
bun run build

# Lint and format
bun run lint
bun run format
```
*Note: Local builds run fully offline with IndexedDB storage. GitHub OAuth Cloud Sync expects a backend token-exchange endpoint, though we do not require or recommend using one for local testing.*

## 📜 Credits, History & Notes

Project icon created by and used with permission from [@cybernoguchi](https://x.com/cybernoguchi).

This project has evolved across multiple iterations:

* **Original Concept:** [jonmervine / DarkMage530](https://github.com/jonmervine/mudae-ranker) & [LieutenantCrunch](https://github.com/LieutenantCrunch/mudae-ranker)
* **Current Version:** [Tech-TTGames](https://github.com/Tech-TTGames/mudae-ranker)

*Note: Code files are covered by the MIT terms in [LICENSE](./LICENSE). The project's branding and graphical design assets are located in the `./public` directory and are governed by [./public/LICENSE](./public/LICENSE).*
