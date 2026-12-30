# Changelog — file-distribution

## 1.4.0 — 2026-12-30

### Added
- The **Files** button also appears on the Scenes tab of a group.

### Changed
- Scenes are read in batches of 1000 with a progress counter, to spare Stash's memory on large libraries. The chart
  still covers every scene of the filtered list.
- The button sits in the list's toolbar again on Stash 0.32.

### Fixed
- The chart now always uses the exact filter of the list. Before, some criteria were ignored, so that the chart
  covered too many scenes: group, folder, orientation, duplicates, production date, stash ID count, custom fields,
  excluded tags or studios, the second date of a range, and the performer, studio or tag of a page when the list
  was also filtered on another one.
- Filtering by bitrate or scene code no longer gives an error.
- Clicking a path no longer loses a filter whose name contains "&".

## 1.3.1 — 2026-12-17

### Fixed
- The plugin's description was empty in the plugin source (Settings → Plugins → Available Plugins). It now
  says what the chart shows and how to use it.

## 1.3.0 — 2026-12-17

### Added
- The chart now works on the Galleries page (and the Galleries tab of performers, studios and tags), with the
  page's filters. Zip galleries count as one file each; folder galleries are sized by their images. Metrics:
  Galleries, Images, Total Size.

### Changed
- Debug messages are no longer written to the browser console.
