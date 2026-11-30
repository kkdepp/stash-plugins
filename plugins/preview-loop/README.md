# Preview Loop

UI plugin that plays a scene's generated preview (the short looping video made by Stash's *Generate* task) where
Stash only shows a still image.

- **Scene page:** a button in the top-left corner of the video player loops the preview over the player.
- **Scraper dialog:** a button on the current scene's thumbnail, to compare it with the scraped result.
- **Merge dialog:** a button on each scene's cover (destination on the left, source on the right) and a
  **Play both** button to play both previews side by side. When both covers are identical, Stash hides the cover
  row; the plugin then adds a **Previews** row at the top of the dialog with both scenes' screenshots and buttons.

Click a playing preview, or its button again, to stop it. Previews are muted.

## Requirements

- Stash 0.31.x.
- Scene previews generated (Settings > Tasks > Generate > Previews). A scene without a preview gets no button.

No settings, no backend, no external service.
