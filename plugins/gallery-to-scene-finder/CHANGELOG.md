# Changelog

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
