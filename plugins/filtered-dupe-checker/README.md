# Filtered Duplicate Checker

Stash's Duplicate Checker looks at the whole library. This plugin looks for duplicates only among the scenes of the
list you are viewing, with adjustable thresholds and a quality score.

## Use

Filter a Scenes list as usual (also on the Scenes tab of a performer, studio, tag or group), then click **Dupes** in its
toolbar. The results open in a new tab.

- **Only the filtered scenes are compared with each other** by default. A duplicate that the filter excludes is not
  shown. All pages of the list are included, not just the one on screen.
- **Search the whole library** (off by default): shows the groups where **at least one** scene is in the filter. The
  others can be anywhere in the library; those that the filter excludes are marked **Not in the filter**.
- **Phash distance** (slider, 0 to 15): 0 finds identical phashes; higher values also find less similar scenes.
  Stash's own checker stops at 10: above that, expect groups of unrelated scenes.
- **Max duration difference** in seconds, or **Any**. Default: 1 second.
- **Hide re-releases** (off by default, remembered in this browser): hides the groups whose scenes are different
  releases of the same content. A group is hidden when every pair of its scenes has different stash IDs on a same
  endpoint (StashDB, ThePornDB...) and the same stash ID on none; a scene without stash ID keeps its group visible.
  Same rule as `sceneDuplicateTweak`, but applied to all pages of results.
- The results update when a threshold changes. Thresholds and the library option are kept in the tab's address, so a refresh or a
  bookmark finds them again.

Links are transitive, as in Stash: if A matches B and B matches C, the three are in one group. With a high distance,
check that all scenes of a group really are the same. Two scenes that are both outside the filter are never linked. A scene with several files matches through any of them; the
table shows its first file, as Stash does.

Scenes without a phash cannot be compared; the page counts them.

## Columns

Those of Stash's checker (selection, sprite, title and path, tags / performers / groups / markers / galleries / files,
duration, size, resolution, bitrate, codec, actions), plus **Quality score**: **Best**, **~Equal** or **Lower**
in the group, from bitrate, codec and resolution. Hover a badge for the computation. Each group lists its best scene
first. The score uses the settings of the `sceneDuplicateTweak` plugin when they are saved, else the same defaults.

## Settings

| Setting | Default | Meaning |
|---------|---------|---------|
| Allow Delete and Merge | off | Off: read-only results. On: **Delete** and **Merge** open Stash's own dialogs, which ask for confirmation. Refresh the results tab after changing it. |

**Merge** keeps the scene of the clicked row and merges the checked scenes of its group into it, or all the others when
none is checked.

## Limitations

- Large lists are read in pages of 1000 scenes. **Any** duration compares every pair, which can take a while on a
  list of 100,000 scenes; a duration limit is much faster.
- **Search the whole library** reads the phashes of all scenes when it is turned on, when the tab is refreshed and on
  **Reload**.
- The list is read when the tab opens. After a delete or a merge, only the groups concerned are compared again. Click
  **Reload** after changing scenes elsewhere, or to apply the filter again to merged scenes.

## Requirements

Stash 0.32.x, and the `kkdepp_lib` plugin (version with `quality-score.js`). No backend, no external service.

## Install

Copy this folder and `kkdepp_lib` to Stash's `plugins/` directory, then **Settings > Plugins > Reload plugins**.
