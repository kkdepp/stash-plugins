# Changelog — Preview Loop

## 1.0.3 — 2026-11-30

### Added
- README with usage, and a link from the plugin list to the plugin's page in the public repository.

## 1.0.2 — 2026-11-27

### Fixed
- Merge dialog: the "Previews" row for scenes with identical covers now appears as soon as the dialog opens,
  instead of after a delay of a few seconds.

## 1.0.1 — 2026-11-27

### Fixed
- Merge dialog: when both scenes have the same cover, Stash hides the cover row, so there was nowhere to show the
  preview buttons. A "Previews" row with both scenes' screenshots, their preview buttons and "Play both" is now
  added at the top of the dialog in that case.

## 1.0.0 — 2026-11-26

First release under the repository's versioning convention (previously 0.3.0).

### Fixed
- Merge dialog: the preview buttons now appear for every pair of scenes. The scenes were identified from their
  title or date, which Stash only shows in the dialog when they differ, so scenes with the same (or no) title
  and date got no preview. They are now taken directly from the merge dialog itself: destination on the left
  cover, source on the right.
