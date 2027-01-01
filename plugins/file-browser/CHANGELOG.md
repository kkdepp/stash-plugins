# Changelog — File Browser

All notable changes to this plugin. Versions follow SemVer and match the `version` field of `file-browser.yml`
and the git tag `file-browser-vX.Y.Z`.

## 1.2.2 — 2027-01-01

### Fixed
- In a wide window, the date, the size and In Stash were at the far right of the list, away from the names. They now come
  right after the names, and a very long name takes several lines.

## 1.2.1 — 2027-01-01

### Changed
- Thumbnails can be made half as small as before. The smallest ones show no name: point at one to see it.

## 1.2.0 — 2027-01-01

### Added
- List or Thumbnails in every folder, no longer only in archives. Folders and archives each remember their own choice.
  Videos, images and archives show the cover or thumbnail Stash already has; no video is read to make one.
- Zoom in the images of the preview with the mouse wheel or two fingers (needs `kkdepp_lib` 1.5.0).

### Changed
- The name filter of a folder comes back only when you return to it, with Back or the path at the top. Opened from the
  list or the menu, a folder starts without a name filter.

## 1.1.4 — 2027-01-01

### Fixed
- Going back to a folder cleared its name filter. Each folder now keeps its own until the tab is closed, also after a
  refresh or a visit to another page of Stash.

## 1.1.3 — 2026-12-31

### Fixed
- The date was missing on phones and in narrow windows. Each row now takes two lines there: the name, then the date,
  the size and In Stash.

## 1.1.2 — 2026-12-31

### Changed
- The last sort (column and direction) is remembered in the browser, so it stays after a refresh.

## 1.1.1 — 2026-12-31

### Changed
- The page now opens from a **Files** entry in the main menu, next to Scenes, Images, Groups..., instead of an icon at
  the right of the bar.

## 1.1.0 — 2026-12-31

Needs `kkdepp_lib` 1.4.0 or later.

### Added
- **Display size** slider for the thumbnails and for the list, remembered in the browser.
- The preview shows the codec, the dimensions and, for videos, the frames per second.

### Changed
- Only the listing scrolls: the path, the filters and the column titles stay on screen.
- Sharper thumbnails.

## 1.0.0 — 2026-12-31

### Added
- A page to browse the folders of the Stash library, opened with the folder button of the navigation bar.
- Zip and cbz archives open like folders, as a list or as thumbnails, without being extracted on the server.
- Preview of videos and images, in folders and in archives.
- Sort, and filters by name, date, size and presence in Stash. Folder sizes on demand.
