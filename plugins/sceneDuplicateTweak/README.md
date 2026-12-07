# sceneDuplicateTweak

UI plugin for Stash's **Duplicate Checker** (Scenes → Duplicate Checker). It adds:

- a **Quality Score** column: each scene of a duplicate group is scored from its resolution, bitrate and codec
  (bitrate normalised by codec efficiency, compared with streaming bitrate targets for its resolution, plus a
  resolution bonus). Badges: **Best**, **~Equal** (within the grey zone threshold of the best) and **Lower**.
  Hover a badge for the details of the computation.
- a **path filter** above the table: type part of a file path to show only the groups in which at least one
  scene path contains it (case-insensitive). Esc clears it.
- a **Hide re-releases** switch next to the path filter: hides the groups whose scenes are different releases of
  the same content (for example a scene re-released by another studio), kept as separate scenes in Stash.

Both filters apply to the groups displayed on the current page only; raise the page size to filter more groups at
once. A counter shows how many groups of the page are shown.

## Hide re-releases

A group is hidden when, for **every pair** of its scenes:

- both scenes have a stash ID on a same endpoint (StashDB, ThePornDB...) and these IDs differ, and
- they have the same stash ID on no endpoint.

So a group stays visible as soon as two of its scenes share a stash ID (a true duplicate) or one of its scenes
has no stash ID (nothing proves it is a separate release). The whole group is shown or hidden.

The rows of hidden re-release groups are **kept unchecked**: if Stash's *Select* menu checks them, the plugin
unchecks them right away, so Delete and Merge cannot include them. The switch is remembered in this browser.
Stash IDs are loaded when the switch is turned on and each time you open the page.

## Selection warning

Groups hidden by the **path filter** can still be selected: Stash's *Select* menu and already checked rows
include them. Check the selection before using Delete or Merge.

Only the path of each scene's first file is shown by Stash in this table, so only that path is matched.

## Settings

| Setting | Default | Meaning |
|---------|---------|---------|
| Grey zone threshold (%) | 85 | Scores within this percentage of the best are rated ~Equal, below are Lower |
| Resolution exponent | 0.4 | Weight of the resolution bonus (0 = ignore resolution, 1 = linear) |
| Codec efficiency — HEVC/H.265, VC-1/WMV3, MPEG-4, VP8, MPEG-2 | 0.5, 1.5, 1.4, 1.15, 1.8 | Bitrate efficiency relative to H.264 (lower = more efficient) |

## Replacing videoQualityScorer

This plugin includes every feature and setting of `videoQualityScorer`. Do not enable both: the Duplicate Checker
would get two score columns and two filter bars. Settings are not carried over: set them again in this plugin's
settings if you had changed them.

## Requirements

Stash 0.31.x. No backend, no external service.
