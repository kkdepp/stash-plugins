# File Browser

Browse the folders of your Stash library, open zip and cbz archives like folders, and preview videos and images.
Read-only: the plugin never changes, moves or deletes a file of the library.

## Use

Click **Files** in Stash's main menu, after Scenes, Images, Groups...

- **Folders and archives** open with a click, in a new tab with a middle click. The address of the page holds the open
  folder, so refresh, Back and bookmarks work.
- **Videos and images** open in a preview player. Previous / Next (arrow keys) follow the order and the filters of the list.
  Below it: codec, dimensions and, for a video, frames per second.
- **Archives** show their images as thumbnails, or as a list (the choice is remembered in this browser).
- **Display size** (slider): size of the thumbnails, or of the list. Each is remembered in this browser.
- Only the listing scrolls: the path and the filters stay on screen.
- **Sort**: click a column title. The last sort is remembered in this browser, and also orders the thumbnails.
- **Filters**: name, date, size (in MB) and **In Stash**. A folder whose size or status is not known yet stays visible.
- **In Stash**: for a file, a scene, an image or a gallery uses it; for a folder, at least one file below it is used.
- **Measure** computes the size of a folder. It stops after 30 seconds and then shows a partial total (≥).

## How archives are read

The browser reads the archive's table of contents, then only the bytes of the files you look at. Nothing is extracted on
the server. This suits archives made without compression (level 0, "store") best; files compressed with the usual
"deflate" method are decompressed by the browser.

## Limitations

- The preview plays what the browser can decode, without conversion: mp4, m4v, webm, mov, jpg, png, gif, webp, avif.
- A file inside an archive is downloaded whole before it is shown. Limits: 128 MB for an image, 1 GB for a video, 256 MB
  for a compressed video.
- Thumbnails are made from the original images, as you scroll: slower with large images or slow storage. No thumbnail
  above 64 MB, nor for videos.
- The codec and the frame rate are not shown for a compressed video inside an archive, nor the frame rate of an animated image.
- Not supported: encrypted archives, archives in several parts, archives inside archives, rar and 7z.
- Only the folders declared as library paths in Stash can be browsed.

## How files reach the browser

For each file or archive opened, a temporary link to that one file is created in the plugin's own `media/` folder, under
a random name, and served behind Stash's login. It is removed when you leave; a link left by a closed tab is removed the
next time the page is used, after 10 minutes. Only the link is removed, never the file.

## Requirements

Stash 0.32.x, and the `kkdepp_lib` plugin 1.4.0 or later, installed next to this one. Python 3 (standard library only).

## Install

Install from the plugin source (Stash installs `kkdepp_lib` with it), or copy this folder and `kkdepp_lib` into Stash's
plugins directory, then Settings > Plugins > **Reload plugins** and refresh the page.

## License

GNU General Public License v3.0 or later: see the repository's [LICENSE](../../LICENSE).
