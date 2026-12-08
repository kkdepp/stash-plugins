# Changelog

## 1.3.1 — 2026-12-08

### Fixed
- More name formats are read: dates written `YY MM DD` with spaces, a scene code (a number of 5 to 8 digits,
  also used to search scenes with the same code), a bracketed scene title after the studio
  (`[Studio] … Performers (Title)`), and file details glued to the end (`Total images; 92 Size; 115 MB`).

## 1.3.0 — 2026-12-08

### Added
- When a scene is chosen, the gallery takes the scene's title, whatever the "Replace existing values" setting
  (the gallery title is usually the raw zip or folder name). The change is shown in the review before applying.
  A scene without a title, or "No scene: fill from the title", leaves the gallery title unchanged.

### Fixed
- Names written with look-alike characters (`⁄` for `/`, `¦` for `|`, as some downloaders do) are now parsed:
  their dates are found and their file details are stripped, so their scene can be found.

## 1.2.1 — 2026-11-14

### Changed
- README, changelog and code comments use generic example names. No change in behaviour.

## 1.2.0 — 2026-11-13

### Added
- Scenes are also matched on their file names, and searched by file path when nothing else gives a good match.
- Studios are found whatever their spaces ("ExampleStudio" finds "Example Studio").

### Changed
- A gallery title contained in a longer scene title now scores well.
- A one-word name with no date is never pre-selected.

### Fixed
- Dates glued to capitals ("TitleABFebruary 3, 2020", "3000xNOV 3, 2020") were not read.
- Dates with a two-digit year ("31-07-11", "11-25-16", "title-09-04-20-…") were not read.
- Long release numbers no longer count as part numbers.

## 1.1.0 — 2026-11-13

### Added
- Review dialog: a gallery card (cover, image count) whose images can be previewed by moving the mouse across it.
- Review dialog: cover of the chosen scene next to its changes.

### Fixed
- Dates glued to a number ("Part 1September 3, 2020") were not read, and the title was then taken for performer names.
- A comma inside a scene title no longer makes it read as a list of performers.
- Series parts ("Part 1" / "Part 2") are told apart by their number.

## 1.0.0 — 2026-11-13

### Added
- Find the scene of a gallery from its title or zip / folder name: studio, date, performers and scene title are read
  from many naming layouts, and candidate scenes are scored.
- "Find scene" button on a gallery's Edit tab, and "Find scenes…" in the Galleries list menu for the selected
  galleries.
- Review dialog: candidates with scores and the exact changes, a pre-selected match only when it is clear, an
  option to fill the gallery from its title when no scene matches, nothing written before Apply.
- Settings: replace existing values (off: fill empty fields and add performers), include organized galleries,
  minimum score for a pre-selected match.
