# Changelog — filtered-dupe-checker

## 1.2.0 — 2026-12-30

### Added
- **Hide re-releases** option on the results page, off by default and remembered in the browser: hides the groups whose
  scenes all have different stash IDs (StashDB...), on all pages of results. Same rule as `sceneDuplicateTweak`.

## 1.1.1 — 2026-12-30

### Changed
- After a delete or a merge, only the groups concerned are compared again, instead of the whole list: the results are
  up to date at once, and the other groups and checked scenes stay as they are. Click **Reload** to apply the filter
  again to merged scenes.

## 1.1.0 — 2026-12-30

### Added
- **Search the whole library** option on the results page, off by default: shows the groups where at least one scene is
  in the filter, wherever the others are. Those that the filter excludes are marked **Not in the filter**.

### Changed
- Large lists are read faster: three pages of scenes at a time.

## 1.0.3 — 2026-12-30

### Changed
- The Dupes button opens the results in a new tab instead of a separate window.

## 1.0.2 — 2026-12-30

### Changed
- The Dupes button stands out more: same colour and font as the Files button of File Distribution Chart, with an icon.

## 1.0.1 — 2026-12-30

### Added
- A message at the top of the results says when Delete and Merge are off, with a link to the setting.

### Changed
- The phash distance slider goes up to 15 (was 10). Above 10, expect more false matches.

## 1.0.0 — 2026-12-30

### Added
- First release. A **Dupes** button on Scenes lists opens a new window with the duplicates found among the filtered
  scenes: phash distance slider, maximum duration difference, the columns of Stash's Duplicate Checker and a
  quality score.
- Delete and Merge use Stash's own dialogs and are off until allowed in the plugin's settings.
