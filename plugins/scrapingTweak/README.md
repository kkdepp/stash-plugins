# Scraping Tweak

Small improvements to scraping in Stash. Each one is an option, off by default.

## Clean filename in search

In the Edit tab of a scene, the search button next to **Scrape with...** opens a dialog that starts with the title of the
scene or, when it has none, with the name of its file. With this option, that file name is cleaned first:

- the extension is removed;
- special characters (dots, underscores, dashes, brackets, apostrophes...) become spaces. Letters, accents included, and
  digits are kept.

`Some.Scene_[1080p]-sample.mp4` becomes `Some Scene 1080p sample`.

A title is never changed, and nothing is saved: only the text of the search is. You can still edit it before searching.

## Use

Settings > Plugins > Scraping Tweak > turn on **Clean filename in search**. It applies to the next dialog, without a refresh.

## Requirements

Stash 0.32.x.

## Install

Install from the plugin source, or copy this folder into Stash's plugins directory, then Settings > Plugins >
**Reload plugins** and refresh the page.

## License

GNU General Public License v3.0 or later: see the repository's [LICENSE](../../LICENSE).
