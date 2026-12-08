# GalleryToSceneFinder

Finds the scene a gallery belongs to, from the gallery's **title** or its **zip / folder name**, then links the
scene to the gallery and fills the gallery's **title**, **studio**, **date** and **performers**.

Titles such as these are understood (studio, date, performers and scene title in any order):

```
[Example.com] Performer A & Performer B - Scene Title (31-05-2018).zip
[Example] 2025-08-21 Performer A - Scene Title.zip
Performer A - Scene TitleJune 16, 2023 l ZIP size; 114 MB l Picture resolution; 3000px l Number of photos in this set; 96 Cover.zip
Example.18.05.31.Performer.A.zip
[Example] YY MM DD 123456 Performer A, Performer B (Scene Title) Total images; 92 Size; 115 MB.zip
Example Re; Performer A - Scene Title 05⁄31⁄18 ¦ 3000 px ¦ 90 pics ¦ 115 MB.zip
```

## Requirements
- Stash 0.31.x.
- The `kkdepp_lib` plugin, installed next to this one (a plugin source installs it automatically).

## Usage
- **One gallery**: open it, go to the **Edit** tab, click **Find scene**.
- **Several galleries**: select them in the Galleries list, open the list's **⋯** menu, choose **Find scenes…**.

A review dialog lists each gallery with what was read from its name, its current values, and up to 5 candidate
scenes with a score (0–100). For each gallery choose:
- a **scene**: it is linked to the gallery, the gallery takes its title (in both modes, see the settings), and
  its studio, date and performers are copied;
- **No scene: fill from the title** (shown when it would change something): only studios and performers that
  already exist in Stash with exactly that name or alias are used, never created; a date that can be read two ways
  (`05-06-2018`) is not used;
- **Skip**.

Each gallery shows a small card (top right) with its cover: move the mouse across it to preview its images.
The chosen scene's cover is shown next to its changes.

A scene is pre-selected only when its score reaches the minimum score and is at least 10 points ahead of the next
one. The changes of the chosen option are shown before anything is written: nothing changes until **Apply**.
After applying, close the dialog to reload the page (unsaved edits in the Edit tab would be lost).

## Settings (Settings > Plugins > GalleryToSceneFinder)

| Setting | Default | Effect |
|---|---|---|
| Include organized galleries | Off | Off: organized galleries are shown but never changed |
| Minimum score for a pre-selected match | 70 | Score a scene needs to be pre-selected (1–100) |
| Replace existing values | Off | Off: studio and date only set when empty, performers added. On: they become the scene's (or the title's) |

Scenes already linked to a gallery are always kept; the chosen scene is added. The gallery title always becomes
the chosen scene's title, whatever *Replace existing values* says (a scene without a title leaves it unchanged);
**No scene: fill from the title** never changes the title.

## How matching works
- The name is cleaned (extension, file details such as size, resolution or photo count), then the date
  (`2025-08-21`, `31-05-2018`, `June 16, 2023`, `16 June 2023`, `20180531`, `18.05.31`, `YY MM DD` with spaces), a bracketed
  studio (`[Example.com]` → Example), a scene code (a number of 5 to 8 digits) and the `Performers - Title` parts
  are read. A second bracketed group (`(Scene Title)`) is the title when the rest is a list of performers.
- Look-alike characters used in file names (`⁄` for `/`, `¦` for `|`) are read as the character they stand for.
- Candidates: scenes whose title contains the parsed title as a phrase, scenes dated within a day, scenes with
  the same performers (and studio), the studio's scenes within a week, and scenes with the same code. When none of them scores well, scenes
  whose file path holds the first words of the name are searched too (slower).
- Studios are found by name or alias, whatever their spaces ("ExampleStudio" finds "Example Studio").
- Dates with a two-digit year, or in a hyphenated name, can be read several ways: all readings are tried.
- A one-word name with no date ("name.zip") is never pre-selected.
- Score: title similarity 40 %, date 25 % (one day off still counts), performers 20 % (names and aliases; male
  performers missing from the name do not lower it), studio 15 %.

## Note
If the **Sync Scene Gallery** plugin is installed, linking a scene also triggers it: it may copy the scene's
studio, date and performers by its own settings.
