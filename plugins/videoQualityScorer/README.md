# videoQualityScorer

UI plugin for Stash's **Duplicate Checker** (Scenes → Duplicate Checker). It adds:

- a **Quality Score** column: each scene of a duplicate group is scored from its resolution, bitrate and codec
  (bitrate normalised by codec efficiency, compared with streaming bitrate targets for its resolution, plus a
  resolution bonus). Badges: **Best**, **~Equal** (within the grey zone threshold of the best) and **Lower**.
  Hover a badge for the details of the computation.
- a **path filter** above the table: type part of a file path to show only the groups in which at least one
  scene path contains it (case-insensitive). It applies to the groups displayed on the current page only;
  raise the page size to filter more groups at once. Esc clears it.

Hidden groups can still be selected: Stash's *Select* menu and already checked rows include them. Check the
selection before using Delete or Merge.

Only the path of each scene's first file is shown by Stash in this table, so only that path is matched.

## Settings

| Setting | Default | Meaning |
|---------|---------|---------|
| Grey zone threshold (%) | 85 | Scores within this percentage of the best are rated ~Equal, below are Lower |
| Resolution exponent | 0.4 | Weight of the resolution bonus (0 = ignore resolution, 1 = linear) |
| Codec efficiency — HEVC/H.265, VC-1/WMV3, MPEG-4, VP8, MPEG-2 | 0.5, 1.5, 1.4, 1.15, 1.8 | Bitrate efficiency relative to H.264 (lower = more efficient) |

## Requirements

Stash 0.31.x. No backend, no external service.
