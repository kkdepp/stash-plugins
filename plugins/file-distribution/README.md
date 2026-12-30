# File Distribution Chart

Shows where the files of the current Scenes or Galleries list live on disk, as an interactive horizontal bar
chart: one bar per library folder, then per sub-folder as you drill down.

## Use

A **Files** button is added to the toolbar of the Scenes and Galleries pages (also on the Scenes and
Galleries tabs of a performer, studio or tag, and the Scenes tab of a group). It opens the chart for the list as currently filtered.

- **Click a bar** to drill down into that folder; the breadcrumb goes back up.
- **Click a label** to open the list filtered to that path (current filters kept).
- **Sort** by the metric or by path with the column headers; pick the metric in the header menu.
- Opening the page with `#file-distribution` in the URL opens the chart directly.

## Scenes

Every file of every scene is counted (a scene with two files counts twice). Metrics: **File Count**,
**Total Size**.

## Galleries

Each gallery counts once. Metrics: **Galleries**, **Images**, **Total Size**.

- A **zip gallery** is its zip file: it is the last level of the chart, never opened. Its size is the zip size,
  which equals the size of its images when they are stored without compression.
- A **folder gallery** is its folder, sized by the sum of the images stored directly in it. When that folder
  also contains other galleries, its own images show as an `(images of this gallery)` entry inside it.
- Galleries without a file or folder (created by hand) are not charted; the summary line counts them.

Scenes, galleries and folder-gallery images are fetched in batches of 1000, with a progress counter, so that large
libraries do not load Stash's memory at once. The chart always covers the whole filtered list, not just the page on
screen. Sizing many folder galleries can take some seconds.

## Install

Copy the `file-distribution` folder to Stash's `plugins/` directory, then **Settings → Plugins → Reload plugins**.
No settings.
