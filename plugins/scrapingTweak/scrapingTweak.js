/**
 * Scraping Tweak — Stash plugin
 *
 * Clean filename in search: the search dialog of a scene's Edit tab starts with the title or, without one, with the
 * name of the file. In that second case its extension is removed and its special characters become spaces.
 *
 * The dialog (SceneQueryModal) cannot be patched through PluginApi. Its text field is read by Stash only when the
 * search starts, so changing the value as soon as the dialog opens is enough.
 */
(function () {
  'use strict';

  const PLUGIN_ID = 'scrapingTweak';
  const QUERY_INPUT = '.scrape-query-dialog .SceneScrapeModal input.text-input';
  const TITLE_INPUT = '#scene-edit-details [data-field="title"] input';

  if (window[PLUGIN_ID]) return;            // loaded twice

  /** "Some.Scene_[1080p].mp4" -> "Some Scene 1080p". Letters of any alphabet and digits are kept. */
  function cleanFilename(name) {
    const clean = name
      .replace(/\.[a-z0-9]{1,5}$/i, '')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim();
    return clean || name;
  }

  /** Read each time, so that a change of the setting applies at once. */
  async function isEnabled() {
    const response = await fetch('/graphql', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'query ScrapingTweakSettings($ids: [ID!]) { configuration { plugins(include: $ids) } }',
        variables: { ids: [PLUGIN_ID] },
      }),
    });
    const result = await response.json();
    return result?.data?.configuration?.plugins?.[PLUGIN_ID]?.cleanFilename === true;
  }

  async function onDialog(input) {
    const title = document.querySelector(TITLE_INPUT);
    const name = input.value;
    if (!title || title.value || !name) return;            // a title is searched as it is
    try {
      if (!(await isEnabled())) return;
    } catch {
      return;                                              // Stash's own text stays
    }
    if (input.value !== name) return;                      // already edited by the user
    input.value = cleanFilename(name);
  }

  // Stash adds its dialogs directly under <body>
  new MutationObserver((changes) => {
    for (const { addedNodes } of changes) {
      for (const node of addedNodes) {
        const input = node instanceof Element && node.querySelector(QUERY_INPUT);
        if (input) onDialog(input);
      }
    }
  }).observe(document.body, { childList: true });

  window[PLUGIN_ID] = { cleanFilename };
})();
