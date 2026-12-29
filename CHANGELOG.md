# Changelog

## 1.0.3 - 2026-12-28

### Added

- **Export PDF** at the top of Preview, and an **Export chart as PDF or print** command. They export the chart as shown, with its chord shapes (#8). On a computer the print window opens, and a message says where to find Save as PDF. Phones and tablets have no print window, so there the button makes a one-song print note, such as `Amazing Grace - Print.md`, and opens it with the next step on top: open that note's menu and choose Export to PDF.
- **Preview chart for PDF export** in the menu of an open song. Obsidian's own Export to PDF, in the same menu, is unchanged: on a song file it exports the plain ChordPro text.
- Power chord diagrams (`D5`, `E5`, and every other root) in charts, hover, the toolbox, and the chord dock (#6).

### Changed

- Print notes start every song after the first on a new page, and lines and section labels no longer split from their chords or lyrics at a page end (#8).
- Print notes show the artist, key, capo, tempo, and time under each title, and chord shapes when **Chord diagrams** is set to Top of the chart (the default) or Inline in notes (#8). Create existing print notes again to get this. Other notes with `chordpro` blocks are unchanged.
- The how-to line at the top of a print note stays on screen and no longer prints (#8).
- Print notes use less empty space on paper, so a short song with its chord shapes fits one Letter page. The text keeps its size. A setlist's name prints as a small line above the first song.

### Fixed

- **Setlist: create print note** no longer replaces a note with your own text in it. It refreshes only a print note it made from the same setlist that nobody has edited. Anything else at that name is kept, and the new print note gets the next free name, such as `Sunday - Print 2.md`. Print notes from 1.0.2 and earlier count as anything else, so the first run after updating makes a new one; delete the old one when you no longer need it.

- Printing a print note opens it, ready to export, instead of making a print note of the print note. If you have such a note (`- Print - Print`) from a 1.0.3 preview, printing it opens or makes a clean one and leaves the old one as it is. **Setlist: create print note** on a setlist's print note works from the setlist again.
- Songs kept in a `chordpro` block inside a Markdown note no longer show the text and fences around the block in Preview, Performance, print notes, and share folders.

## 1.0.2 - 2026-08-03

### Changed

- Refreshed public installation and latest-release documentation.
- Replaced deprecated slider tooltip calls while preserving inline values.
- Reworked chord-hover and print CSS to avoid `:has()` and `!important` without changing behavior.
- Added release attestations for `main.js` and `styles.css`.
- Added version consistency checks and regression coverage for Community-review findings.

### Documentation

- Documented the intentional multicolumn layout and deferred the Obsidian 1.13 declarative-settings migration to a focused follow-up.

## 1.0.1 - 2026-07-31

### Added

- Open standalone PDF and image files directly in Performance mode.

## 1.0.0 - 2026-07-25

Initial public release of Stage Binder.

### Added

- ChordPro and Markdown song authoring with chord helpers and guitar diagrams.
- Form-based song arrangements, transposition, Nashville numbers, lyrics-only display, columns, and text sizing.
- Setlist and run-sheet views with songs, prose, PDFs, images, timing, and performance keys.
- Fullscreen performance mode with touch, keyboard, pedal, MIDI, autoscroll, and theme controls.
- Print-note, ChordPro, share-folder, and CCLI report exports.
- A minimal public-domain example set for safe evaluation.

### Privacy

- No telemetry, analytics, accounts, advertising, automatic network requests, or bundled song library.
