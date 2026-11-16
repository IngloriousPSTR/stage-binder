# One plugin repo: unify report

Date: 2026-11-16. Branch: `agent/unify-chordpro-studio` (10 commits on top of release 1.0.2, plus this correction). Nothing is pushed, released, or deployed.

This repository (`stage-binder`) is now the single source for the plugin, the stage build, and the stage website. The old `chordpro-studio` repository was only read, never changed.

## What moved

1. **Build.** One codebase, two builds. `npm run build` makes the community plugin (the default, and what a release ships). `npm run build:stage` makes Chris's build with the web-stage features.
2. **Plugin features from chordpro-studio.** Publish set to web, Publish upcoming sets, Unpublish set from web, staff uploads filing, New service from template, the weekly service settings, and the "pending chord chart uploads show as real charts" fix (old commit ba48418).
3. **The stage website.** The Cloudflare Worker and its tests are in `web/`. It is the same code as chordpro-studio main, except one line of text (see "Names" below).
4. **The private converter.** The command "Convert Ultimate Guitar text to ChordPro" exists only in the stage build, and only when the two private files are on disk. The files themselves are not in git.
5. **Tests and scripts.** Every test from chordpro-studio came across (same counts, file by file), plus new ones for the community build and the migration.

Added in this run (after the first five commits):

1. CI and release workflows now install the `web/` packages. Without this, `npm test` failed in a fresh checkout.
2. `scripts/migrate-plugin-id.mjs` and its tests (the M6 migration, below).
3. `npm run install:stage` (stage build, then install into the dev vault).
4. The last visible "ChordPro Studio" on the stage website now says "Stage Binder".
5. Changelog and contributor notes.

## Test and build results

All run on this Mac, Node 22.

| Check | Result |
| --- | --- |
| Core tests | 96 of 96 pass |
| Plugin UI tests | 71 of 71 pass |
| Web markdown, Worker, service worker tests | 4, 28, 6 pass |
| Service builder tests | 10 of 10 pass |
| Community build tests | 7 of 7 pass |
| Migration tests | 6 of 6 pass |
| Community build (`npm run build`) | OK, 721 KB |
| Stage build (`npm run build:stage`) | OK, 757 KB |
| Web build (`npm run build` in `web/`) | OK |
| Lint | 0 errors, 39 warnings (release 1.0.2 had 28) |
| Fresh clone, like CI: install, version check, build, lint, test | OK |
| Worker run locally (port 8791, local data only) | Home page and service worker load |

### Proof that the community build is clean

1. The community `main.js` contains none of these: publish commands, "Publish to web", the token name, `secretStorage`, the site address, any `/api/` path, the filing switch, any network call, the converter command, or the old name `chordpro-studio`. The stage build contains them.
2. The community `main.js` is byte for byte the same when built in a fresh clone with no private files and when built here with the private files on disk.
3. `test/community-build.test.mjs` checks this on every test run, and checks that the release and CI workflows only make the community build.
4. The two private filenames are in `.gitignore` (`src/core/ug2chordpro.ts`, `src/ui/ug-convert-modal.ts`), git does not track them, and they appear in no commit. A test checks all three.

## Names: what changed and what was kept on purpose

Changed to Stage Binder names: the plugin id, class names (`sb-`), view names, the publish token name, the per-device filing switch name, the local builder config file (`.stage-binder-service.local.json`).

Kept on purpose, because the live site depends on them:

1. The Worker name `stage-sets`, its storage binding, and the address `set.example.org` in `web/wrangler.jsonc`. Renaming the Worker would create a second Worker instead of updating the live one.
2. All API paths and stored data names. A set published by the old plugin and one published by the new plugin are the same.
3. Inside the website only: the file `chordpro-core.js` and three internal event names that start with `cps-`. They never leave the page. Keeping them means `web/` matches what is tested today.
4. The plugin still reads the old token name `chordpro-studio-publish-token` once, to copy the token across.

## Differences that remain

1. **Default template note.** The default "Standard order note" is now the neutral "Standard Order of Service". Chris's vault has its own value saved, so nothing changes for him. The migration script also guards this.
2. **Lint warnings.** 11 new warnings, all about capital letters in button and setting text that came from chordpro-studio. No errors. Not changed, because it would alter visible wording.
3. **Converter style.** `styles.css` has one small rule (`.sb-ug-preview`) for the converter preview. It is only a box style, but it ships in the community plugin's stylesheet. See question 2.
4. **The web build needs Chris's machine.** `web/` checks its colors and copies brand images from `~/Projects/st-web`. Anyone else cloning the public repo can run the tests but not the full web build.
5. **Old branches.** Four July branches in chordpro-studio were never merged (`agent/paper-layout-phase-1`, `agent/paper-reading-phase-3-hardening`, `agent/plugin-toolbox-ux`, `agent/pr4-pr5-integration`). They were not ported. They stay in the old repo.

## M6 migration plan: from id chordpro-studio to stage-binder

The plugin is installed in the ExecutiveFunction vault, which iCloud shares between M6 and the MacBook Air. So the migration runs once, on M6, and the Air receives it through iCloud.

### Settings (data.json)

Every setting keeps its name. There is no key mapping to do: all 52 saved settings are copied as they are. Two defaults differ between the plugins (`serviceTemplateNote` and `publishHost`), so if either were missing from the saved file the script would write the old default in. In Chris's vault both are already saved. The staff uploads log (`staff-uploads-log.jsonl`) is copied too, so nothing already filed is filed again.

### What the script does

`scripts/migrate-plugin-id.mjs` is a dry run unless `--apply` is given. With `--apply` it:

1. Backs up the old plugin folder and the config files it touches to `~/stage-binder-migration-backups/`.
2. Creates `.obsidian/plugins/stage-binder` with the stage build, the old settings, and the uploads log.
3. Switches the enabled plugin from `chordpro-studio` to `stage-binder`.
4. Renames any hotkeys or pinned commands to the new id (Chris has none today).
5. Leaves the old `chordpro-studio` folder in place, switched off. Nothing is deleted.

It refuses to run if Obsidian is open on that computer, if the build is the community build, or if stage-binder settings already exist. It was tested against a temporary copy of the real plugin folder: settings identical after the move, old folder untouched, real vault untouched.

### Steps on M6

1. Quit Obsidian on M6, and close it on the MacBook Air and iPad.
2. In Terminal: `cd ~/Projects/stage-binder && npm run build:stage`
3. Dry run, and read the plan: `node scripts/migrate-plugin-id.mjs --vault "$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/ExecutiveFunction"`
4. If the plan looks right, run the same command with `--apply` on the end.
5. Open Obsidian on M6 and do the three checks below.

Checks on M6 after opening Obsidian:

1. Settings > Stage Binder opens and your folders and sizes are as before.
2. Settings > Stage Binder > Web publishing > Publish token. If the button says "Replace token", the token came across and there is nothing to enter. If it says "Set token", paste the publish token again.
3. In the same section, turn on "File staff uploads on this device". It starts off under the new id on every device, and M6 is the one computer that should file.

### Steps on the MacBook Air

1. Wait for iCloud to finish syncing, then open Obsidian. Stage Binder should be on and ChordPro Studio off.
2. Publish token: same check as on M6. The token is stored per device, so if the Air shows "Set token", paste it there too. If the Air never published, skip this.
3. Leave "File staff uploads on this device" off.

### What must be re-entered, exactly

- **Publish token:** expected to be nothing. The token is kept per device by Obsidian under the old name `chordpro-studio-publish-token`; the new plugin copies it to `stage-binder-publish-token` the first time it is needed. This is tested with a stand-in for Obsidian, not yet in the real app, so have the token at hand on both computers in case the button says "Set token".
- **File staff uploads on this device:** must be turned on again on M6. It is deliberately not carried over: if both the old and the new plugin were ever on at once with filing on, each would file the same upload.
- **Small things that reset per device:** the PDF page layout choice in Performance, and an open Toolbox panel may show blank once (close it and reopen from the ribbon).

### To undo

Quit Obsidian, copy `community-plugins.json` from the backup folder back into the vault's `.obsidian` folder, and open Obsidian. The old plugin and its settings are exactly as they were.

## The private converter files

- They are already in `~/Projects/stage-binder` (copied by the first run, with the new names inside), ignored by git. The originals are still in `~/Projects/chordpro-studio`.
- The stage build picks them up automatically. No flag, no setting.
- To use them on another computer, copy the two files by hand (AirDrop or a private folder) into the same two paths. Never through git.
- They exist only as loose files on disk, in no repository. Keep a private backup of both.

Other local-only files that stay behind in the old folder, to copy by hand if wanted: `BRIEF.md`, `CLAUDE.md`, `reference/`, `design/`, `docs/BRIEF-sets-and-uploads.md`, `docs/REPORT-sets-and-uploads.md`, `.cps-service.local.json` (rename to `.stage-binder-service.local.json`), and `web/.dev.vars` if there is one.

## Archiving chordpro-studio afterwards

Do this only after the migration has run for a week or two without trouble.

1. Decide what to do with the unpushed work there: commit ba48418 is local only (its content is already in this repo), and three files have uncommitted edits (also already here). Pushing ba48418 first makes the archive complete.
2. On GitHub: the repository's Settings > Archive this repository. It becomes read only. Nothing is deleted.
3. Add a line to its README before archiving: "Moved to github.com/IngloriousPSTR/stage-binder".
4. On this Mac, leave `~/Projects/chordpro-studio` and `~/Projects/chordpro-studio-stage` where they are, or move both into an archive folder together. Do not delete them: the private files and local notes live there.
5. From then on, deploy the website only from `~/Projects/stage-binder/web`.

## Pending approvals

1. Push the branch `agent/unify-chordpro-studio` and open a pull request (answer question 1 first).
2. Merge it, then cut a community release (needs a version number and a final changelog).
3. Run the M6 migration (the steps above).
4. Redeploy the Worker from `~/Projects/stage-binder/web`.
5. Archive the chordpro-studio repository.

## Questions for Chris

1. `web/` makes the church's site setup public: the address `set.example.org`, the Worker name, and the storage id in `web/wrangler.jsonc`. None of these is a password. But the chordpro-studio GitHub repo is private and stage-binder is public, so pushing this branch would publish them for the first time. OK to publish, or should `web/` live in a private repo instead? Answer this before approving the push.
2. The public repo names the converter command ("Convert Ultimate Guitar text to ChordPro") and has its small preview style, though never the converter itself. OK, or should the name and style move into the private files?
3. What version should the next community release be? It adds New service from template, so 1.1.0 seems right.
4. Should the "File staff uploads on this device" switch stay manual after the move (the safe choice made here), or carry over automatically?
5. Are the four unmerged July branches in chordpro-studio safe to leave behind in the archive?
