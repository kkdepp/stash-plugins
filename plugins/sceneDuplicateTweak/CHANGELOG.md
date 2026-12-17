# Changelog — sceneDuplicateTweak

## 1.0.1 — 2026-12-16

### Fixed
- **Hide re-releases** stopped working ("Could not load the stash IDs") as soon as a scene still listed on the
  page had been deleted or merged. Such scenes are now skipped and the other groups are checked as usual.

## 1.0.0 — 2026-12-07

First release. Replaces `videoQualityScorer` (1.0.3), with the same quality score badges, path filter and
settings.

### Added
- Duplicate Checker: a **Hide re-releases** switch next to the path filter. It hides the duplicate groups whose
  scenes are all linked to different scenes of a same stash-box (StashDB...), i.e. different releases kept as
  separate scenes. Groups with a shared stash ID or a scene without stash ID stay visible.
- The rows of hidden re-release groups are kept unchecked, so the Select menu cannot include them in a Delete or
  Merge. The switch is remembered in the browser.
