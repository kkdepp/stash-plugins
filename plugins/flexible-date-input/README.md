# Flexible Date Input

Stash's date boxes only accept `YYYY-MM-DD` (or `YYYY`, `YYYY-MM`). With this plugin you can type or paste a
date with any separator, and it is turned into Stash's format right away:

| You type or paste | The box shows |
|---|---|
| `2021.03.05`, `2021/03/05`, `2021_03_05`, `2021 03 05`, `2021\03\05` | `2021-03-05` |
| `2021 - 03 - 05` | `2021-03-05` |
| `20210305` | `2021-03-05` |
| `2021.3.5` | `2021-03-5`, then `2021-03-05` when you leave the box |

It works in every date box built on Stash's own date field: scene, gallery, performer and group edit pages,
bulk edit dialogs and filters. Date-and-time boxes are not changed. The year must come first: `05.03.2021`
is left as typed (day/month order is ambiguous), and Stash then shows its usual "invalid date" message.

## Install

Copy this folder to Stash's `plugins/` directory, then **Settings → Plugins → Reload plugins**.
No settings, no dependencies. Requires Stash 0.32 (it patches the `DateInput` component).
