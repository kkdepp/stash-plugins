# Changelog — videoQualityScorer

## 1.0.3 — 2026-11-30

### Fixed
- Duplicate Checker: the quality badges are no longer redrawn continuously (about every 400 ms) while the page is
  open. This removes the constant CPU use on large pages, the flickering tooltip and the lost text selection in
  the Quality Score column. Badges are now only updated when the table changes.

## 1.0.2 — 2026-11-30

### Fixed
- The plugin no longer writes default settings to Stash when a page loads. Stash replaces a plugin's whole
  settings on each save, so that write could erase settings you had already saved. Missing settings now simply
  use their defaults.

## 1.0.1 — 2026-11-26

### Changed
- Settings descriptions and the badge tooltip ("effective" bitrate) are now fully in English.
- The manifest links to the plugin's page in the public repository.

## 1.0.0 — 2026-11-26

First release under the repository's versioning convention (previously 0.4.0).

### Added
- Duplicate Checker: a text box above the table filters the displayed duplicate groups by file path
  (case-insensitive substring). Groups in which no scene path matches are hidden; a counter shows how many
  groups of the current page are shown. Esc clears the filter.
- A warning is shown while groups are hidden: hidden groups can still be selected (Select menu, checked rows),
  so check the selection before deleting or merging.

### Removed
- The unused Python backend (the plugin declared no task or hook, so it never did anything). Scoring has always
  run in the browser.
