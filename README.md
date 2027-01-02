# kkdepp Stash plugins

Plugins for [Stash](https://github.com/stashapp/stash), tested on **Stash v0.31.x**.

| Plugin | What it does |
|--------|--------------|
| [Task Scheduler](plugins/task_scheduler/) | Scheduled library scans with pre / post scripts, an optional Identify step, run history and an instant file preview. |
| [GalleryToSceneFinder](plugins/gallery-to-scene-finder/) | Finds the scene a gallery belongs to from its title or zip name, then links it and fills the gallery's studio, date and performers after a review. |
| [videoQualityScorer](plugins/videoQualityScorer/) | Quality score badges and a file path filter in the Duplicate Checker. |
| [sceneDuplicateTweak](plugins/sceneDuplicateTweak/) | Quality score badges, a file path filter and a "Hide re-releases" switch in the Duplicate Checker (replaces videoQualityScorer). |
| [Preview Loop](plugins/preview-loop/) | Loops a scene's generated preview on the scene page, in the scraper dialog and in the merge dialog (side by side, with Play both). |
| [File Distribution Chart](plugins/file-distribution/) | A bar chart of where the files of the current Scenes or Galleries list live on disk, with drill-down by folder, sort by count or size, and a click to filter the list to a path. |
| [Filtered Duplicate Checker](plugins/filtered-dupe-checker/) | Duplicate checker limited to the scenes of the current list: phash distance slider, maximum duration difference and quality score, in a new tab. |
| [File Browser](plugins/file-browser/) | Browse the folders of the library and open zip / cbz archives like folders, without extracting them: thumbnails, image and video preview, filters. Read-only. |
| [Flexible Date Input](plugins/flexible-date-input/) | Date boxes accept any separator (2021.03.05, 2021/03/05, 2021 03 05, 20210305) and turn it into Stash's YYYY-MM-DD as you type or paste. |
| [Scraping Tweak](plugins/scrapingTweak/) | Scraper search of a scene without a title: starts with a clean file name, without its extension and special characters (option). |
| [kkdepp_lib](plugins/kkdepp_lib/) | Shared code used by the plugins above. Installed automatically with them. |

## Install from Stash (recommended)

1. In Stash: **Settings > Plugins > Available Plugins > Add Source**.
2. Fill in:
   - **Name:** `kkdepp`
   - **Source URL:** `https://kkdepp.github.io/stash-plugins/main/index.yml`
   - **Local Path:** `kkdepp`
3. Pick the plugins to install from the new source. Required plugins (such as `kkdepp_lib`) are installed with them.

Updates then show up under **Installed Plugins** (Check for updates).

## Manual installation

Copy a plugin folder from `plugins/` into Stash's plugins directory, together with the plugins it requires (the
`# requires:` line of its manifest), side by side in the same parent folder. Then **Settings > Plugins > Reload
plugins**.

Each plugin's README lists its requirements and settings, and its `CHANGELOG.md` what changed in each version.

## Versions

Each plugin is versioned on its own (SemVer), with a git tag `<plugin-id>-vX.Y.Z` per release. The version shown
in Stash ends with the commit it was built from (for example `1.9.1-0f043ca`).

## License

GNU General Public License v3.0 or later: see [LICENSE](LICENSE). `build_site.sh` comes from Stash's
[plugins repository template](https://github.com/stashapp/plugins-repo-template) (AGPL-3.0).
