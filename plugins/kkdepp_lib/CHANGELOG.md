# Changelog — kkdepp_lib

All notable changes to this plugin. Versions follow SemVer and match the `version` field of `kkdepp_lib.yml`
and the git tag `kkdepp_lib-vX.Y.Z`.

## 1.5.0 — 2027-01-01

### Added
- `media-player.js`: zoom in images with the mouse wheel or two fingers, and drag to move around. Every plugin that uses
  the preview player gets it, without any change.

## 1.4.0 — 2026-12-31

### Added
- `media-player.js`: an optional line of details under the file (codec, dimensions...), filled in by the plugin that
  opens the player. First used by File Browser. Other plugins work unchanged.

## 1.3.0 — 2026-12-31

### Added
- `py/file_listing.py`: lists folders and measures their size, limited to the library paths. First used by File Browser.
- `py/media_links.py`: can also link zip / cbz archives, only for a plugin that asks for it.
- `media-player.js`: tells the plugin when a file is left before it was ready, so that its download can stop.

Plugins using version 1.2.0 work unchanged.

## 1.2.0 — 2026-12-30

### Added
- `quality-score.js`: the video quality score (bitrate, codec, resolution) used to compare duplicates, shared so that
  every plugin gives the same result. First used by Filtered Duplicate Checker.

## 1.1.0 — 2026-10-27

### Added
- `py/stash_client.py`: a small Stash GraphQL client and logger using only Python's standard library, so the
  plugins using this library no longer need the `stashapp-tools` package.

### Changed
- README: new **Limitations** section (preview links need symbolic links; no locking on Windows).

## 1.0.1 — 2026-10-27

### Changed
- Settings > Plugins links to the plugin's page (README and changelog).
- For plugin authors: the documented way to load the Python modules is now by file path (as Task Scheduler
  1.9.0 does), not through `sys.path`.

## 1.0.0 — 2026-10-27

### Added
- First release: shared code for the kkdepp plugins, so that a fix reaches every plugin using it with one update.
  - Preview player for videos and images (from Task Scheduler 1.8.1).
  - Temporary file links for that player (from Task Scheduler 1.8.1), API version 1.
