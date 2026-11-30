/**
 * Preview Loop – Stash plugin
 * Compatible with Stash 0.31.1
 *
 * 1. Scene page    : toggle button on the Video.js player (top-left corner).
 * 2. Scraper modal : toggle button on the current-scene thumbnail.
 * 3. Merge modal   : toggle buttons on each scene cover +
 *                    a "play both" button above the two covers.
 */

(function () {
  "use strict";

  const PLUGIN_ID = "preview-loop";

  const BTN_ID   = `${PLUGIN_ID}-btn`;
  const VIDEO_ID = `${PLUGIN_ID}-video`;

  const MODAL_BTN_ID   = `${PLUGIN_ID}-modal-btn`;
  const MODAL_VIDEO_ID = `${PLUGIN_ID}-modal-video`;

  const MERGE_BTN_ID   = (i) => `${PLUGIN_ID}-merge-btn-${i}`;
  const MERGE_VIDEO_ID = (i) => `${PLUGIN_ID}-merge-video-${i}`;
  const PLAY_BOTH_ID   = `${PLUGIN_ID}-play-both`;
  const MERGE_FALLBACK_ID = `${PLUGIN_ID}-merge-fallback`;

  /* Merge dialog: how long to wait for Stash's cover row before adding ours */
  const MERGE_COVER_WAIT_MS = 2500;

  const STRINGS = {
    fallbackTitle: "Previews",
    fallbackHint: "Both covers are identical, so Stash does not show the cover row.",
    destination: "Destination",
    source: "Source",
  };

  const SCENE_PATTERN = /^\/scenes\/(\d+)/;

  const PLAYER_SELECTORS = [
    ".VideoPlayer", ".video-player", ".scene-player",
    '[class*="VideoPlayer"]', '[class*="scene-player"]', '[class*="video-player"]',
  ].join(", ");

  const MODAL_SELECTORS = [
    ".modal.show", ".modal.fade.show", '[role="dialog"]',
  ].join(", ");

  const LOCAL_IMG_PATTERNS = [
    /\/scene\//, /\/screenshot/, /\/image\//, /\/thumb/, /^blob:/,
  ];

  let currentPath = "";
  let isPlaying = false;

  const previewUrlCache = new Map();

  /* ───────────────────────────────────────────────────────────
   *  Utilities
   * ─────────────────────────────────────────────────────────── */

  function waitForElement(selector, timeout = 5000) {
    const el = document.querySelector(selector);
    if (el) return Promise.resolve(el);
    return new Promise((resolve) => {
      const t = setTimeout(() => { mo.disconnect(); resolve(null); }, timeout);
      const mo = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) { clearTimeout(t); mo.disconnect(); resolve(found); }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    });
  }

  function waitForElementIn(root, selector, timeout = 5000) {
    const el = root.querySelector(selector);
    if (el) return Promise.resolve(el);
    return new Promise((resolve) => {
      const t = setTimeout(() => { mo.disconnect(); resolve(null); }, timeout);
      const mo = new MutationObserver(() => {
        const found = root.querySelector(selector);
        if (found) { clearTimeout(t); mo.disconnect(); resolve(found); }
      });
      mo.observe(root, { childList: true, subtree: true });
    });
  }

  async function gql(query, variables = {}) {
    const res = await fetch("/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (json.errors) throw new Error(json.errors[0].message);
    return json.data;
  }

  async function fetchPreviewUrl(sceneId) {
    if (previewUrlCache.has(sceneId)) return previewUrlCache.get(sceneId);
    const data = await gql(
      `query FindScene($id: ID!) { findScene(id: $id) { paths { preview } } }`,
      { id: sceneId }
    );
    const url = data?.findScene?.paths?.preview ?? null;
    previewUrlCache.set(sceneId, url);
    return url;
  }

  async function findSceneIdByTitle(title) {
    if (!title) return null;
    try {
      const data = await gql(
        `query FindByTitle($t: String!) {
          findScenes(scene_filter:{title:{value:$t,modifier:EQUALS}},filter:{per_page:1})
          { scenes { id } }
        }`,
        { t: title.trim() }
      );
      return data?.findScenes?.scenes?.[0]?.id ?? null;
    } catch { return null; }
  }

  async function findSceneIdByDate(date) {
    if (!date) return null;
    try {
      const data = await gql(
        `query FindByDate($d: String!) {
          findScenes(scene_filter:{date:{value:$d,modifier:EQUALS}},filter:{per_page:1})
          { scenes { id } }
        }`,
        { d: date.trim() }
      );
      return data?.findScenes?.scenes?.[0]?.id ?? null;
    } catch { return null; }
  }

  function getSceneIdFromUrl() {
    const m = window.location.pathname.match(SCENE_PATTERN);
    return m ? m[1] : null;
  }

  /* ───────────────────────────────────────────────────────────
   *  React Fiber scene ID extractor
   *
   *  Walks up the fiber tree from a DOM element looking for a
   *  prop that looks like a Stash scene object (has id + paths).
   *  Used as last resort when DOM-based strategies fail.
   * ─────────────────────────────────────────────────────────── */

  function getSceneIdFromFiber(element) {
    const fiberKey = Object.keys(element).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
    );
    if (!fiberKey) return null;

    let fiber = element[fiberKey];
    for (let depth = 0; fiber && depth < 200; depth++, fiber = fiber.return) {
      for (const pk of ["memoizedProps", "pendingProps"]) {
        const props = fiber[pk];
        if (!props || typeof props !== "object") continue;

        /* Check every top-level prop value that looks like a scene object */
        for (const val of Object.values(props)) {
          if (!val || typeof val !== "object" || Array.isArray(val)) continue;
          if (val.id != null && val.paths != null) {
            return String(val.id);
          }
          /* Also handle props.scene.* */
          if (val.id != null && (val.title != null || val.date != null)) {
            return String(val.id);
          }
        }
      }
    }
    return null;
  }

  /*
   * Merge dialog: Stash's SceneMergeDetails receives { dest, sources }
   * (full scene objects). The cover row shows dest's screenshot in the
   * first column and, in the second, the screenshot of the first source
   * that has one (SceneMergeDetails.loadImages, Stash 0.31.1). Walking up
   * the fiber tree from a cover <img> to those props gives both scene IDs
   * exactly, whatever the visible fields contain.
   * Any DOM node of the dialog works as a starting point (fibers cross the
   * modal portal), so this also works when Stash hides the cover row.
   * Returns { destId, sourceId, destScreenshot, sourceScreenshot } or null.
   */
  function getMergeSceneIdsFromFiber(element) {
    const fiberKey = Object.keys(element).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
    );
    if (!fiberKey) return null;

    let fiber = element[fiberKey];
    for (let depth = 0; fiber && depth < 200; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== "object") continue;
      const { dest, sources } = props;
      if (!dest || typeof dest !== "object" || dest.id == null) continue;
      if (!Array.isArray(sources) || sources.length === 0) continue;
      const source = sources.find((s) => s?.paths?.screenshot) || sources[0];
      if (!source || source.id == null) continue;
      return {
        destId: String(dest.id),
        sourceId: String(source.id),
        destScreenshot: dest.paths?.screenshot || "",
        sourceScreenshot: source.paths?.screenshot || "",
      };
    }
    return null;
  }

  /* ───────────────────────────────────────────────────────────
   *  Icons
   * ─────────────────────────────────────────────────────────── */

  function iconPlay(size = 16) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
      fill="currentColor" width="${size}" height="${size}"><path d="M8 5v14l11-7z"/></svg>`;
  }

  function iconStop(size = 16) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
      fill="currentColor" width="${size}" height="${size}">
      <rect x="6" y="6" width="12" height="12"/></svg>`;
  }

  function iconPlayBoth(size = 14) {
    /* Two overlapping play triangles */
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 16"
      fill="currentColor" width="${size * 1.75}" height="${size}">
      <path d="M0 0v16l10-8z"/><path d="M10 0v16l10-8z"/></svg>`;
  }

  /* ───────────────────────────────────────────────────────────
   *  Generic preview engine
   * ─────────────────────────────────────────────────────────── */

  function makePreviewController({ btnId, videoId, iconSize = 16, onStateChange }) {
    let playing = false;
    let _container = null;
    let _previewUrl = null;

    function start(container, previewUrl, btn) {
      document.getElementById(videoId)?.remove();
      const video = document.createElement("video");
      video.id = videoId;
      video.className = `${PLUGIN_ID}-video`;
      video.src = previewUrl;
      video.loop = video.autoplay = video.muted = video.playsInline = true;
      container.insertBefore(video, btn);
      video.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); stop(btn); });
      playing = true;
      btn.classList.add(`${PLUGIN_ID}-btn--active`);
      btn.title = "Stop preview";
      btn.setAttribute("aria-label", "Stop preview");
      btn.innerHTML = iconStop(iconSize);
      onStateChange?.(true);
    }

    function stop(btn) {
      const video = document.getElementById(videoId);
      if (video) { video.pause(); video.remove(); }
      playing = false;
      btn.classList.remove(`${PLUGIN_ID}-btn--active`);
      btn.title = "Loop preview";
      btn.setAttribute("aria-label", "Loop preview");
      btn.innerHTML = iconPlay(iconSize);
      onStateChange?.(false);
    }

    function inject(container, previewUrl, extraClasses = "") {
      if (document.getElementById(btnId)) return;
      _container = container;
      _previewUrl = previewUrl;

      const pos = getComputedStyle(container).position;
      if (pos === "static") container.style.position = "relative";
      container.style.isolation = "isolate";

      const btn = document.createElement("button");
      btn.id = btnId;
      btn.className = `${PLUGIN_ID}-btn ${extraClasses}`.trim();
      btn.title = "Loop preview";
      btn.setAttribute("aria-label", "Loop preview");
      btn.innerHTML = iconPlay(iconSize);
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        playing ? stop(btn) : start(container, previewUrl, btn);
      });
      container.appendChild(btn);
      return btn;
    }

    /* Public play/stop for "play both" coordination */
    function play() {
      if (!_container || !_previewUrl || playing) return;
      const btn = document.getElementById(btnId);
      if (btn) start(_container, _previewUrl, btn);
    }

    function stopPlayback() {
      if (!playing) return;
      const btn = document.getElementById(btnId);
      if (btn) stop(btn);
    }

    function cleanupAll() {
      const video = document.getElementById(videoId);
      if (video) { video.pause(); video.remove(); }
      document.getElementById(btnId)?.remove();
      playing = false;
    }

    function isActive() { return playing; }

    return { inject, play, stopPlayback, cleanupAll, isActive };
  }

  /* ── Scene-page controller ── */
  const pageCtrl = makePreviewController({
    btnId: BTN_ID, videoId: VIDEO_ID, iconSize: 16,
    onStateChange: (active) => { isPlaying = active; },
  });

  /* ── Scraper-modal controller ── */
  const modalCtrl = makePreviewController({
    btnId: MODAL_BTN_ID, videoId: MODAL_VIDEO_ID, iconSize: 12,
  });

  /* ───────────────────────────────────────────────────────────
   *  Scene-page cleanup
   * ─────────────────────────────────────────────────────────── */

  function cleanup() {
    isPlaying = false;
    pageCtrl.cleanupAll();
  }

  /* ───────────────────────────────────────────────────────────
   *  Scene page initialisation
   * ─────────────────────────────────────────────────────────── */

  async function onScenePage(sceneId) {
    const container = await waitForElement(PLAYER_SELECTORS, 6000);
    if (!container) { console.warn(`[${PLUGIN_ID}] Player not found`); return; }

    let previewUrl;
    try { previewUrl = await fetchPreviewUrl(sceneId); }
    catch (err) { console.error(`[${PLUGIN_ID}] GQL error:`, err); return; }
    if (!previewUrl) return;

    const btn = pageCtrl.inject(container, previewUrl);
    if (!btn) return;

    function getNativeVideo() { return container.querySelector(`video:not(#${VIDEO_ID})`); }
    function onPlay()  { if (pageCtrl.isActive()) pageCtrl.stopPlayback(); btn.classList.add(`${PLUGIN_ID}-btn--hidden`); }
    function onPause() { btn.classList.remove(`${PLUGIN_ID}-btn--hidden`); }
    function attachListeners() {
      const v = getNativeVideo();
      if (!v) return false;
      v.addEventListener("play", onPlay);
      v.addEventListener("pause", onPause);
      v.addEventListener("ended", onPause);
      return true;
    }
    if (!attachListeners()) {
      const wait = new MutationObserver(() => { if (attachListeners()) wait.disconnect(); });
      wait.observe(container, { childList: true, subtree: true });
    }
  }

  /* ───────────────────────────────────────────────────────────
   *  Modal type detection
   * ─────────────────────────────────────────────────────────── */

  function isMergeModal(modal) {
    const header = modal.querySelector(".modal-header");
    if (!header) return false;
    return Array.from(header.querySelectorAll("span"))
      .some((s) => s.textContent.trim() === "Merge");
  }

  /* ───────────────────────────────────────────────────────────
   *  Scraper modal
   * ─────────────────────────────────────────────────────────── */

  function isLocalStashImage(img) {
    return LOCAL_IMG_PATTERNS.some((re) => re.test(img.src || ""));
  }

  function findCurrentThumbnail(modal) {
    const imgs = Array.from(modal.querySelectorAll("img"));
    return imgs.find(isLocalStashImage)
      || imgs.find((img) => !img.classList.contains("scene-cover"))
      || imgs[0]
      || null;
  }

  function getOrWrapContainer(img) {
    const parent = img.parentElement;
    if (!parent) return null;
    if (getComputedStyle(parent).position !== "static") return parent;
    const grand = parent.parentElement;
    if (grand && getComputedStyle(grand).position !== "static") return grand;
    const wrapper = document.createElement("div");
    wrapper.className = `${PLUGIN_ID}-img-wrapper`;
    parent.insertBefore(wrapper, img);
    wrapper.appendChild(img);
    return wrapper;
  }

  async function onScraperModalOpen(modal) {
    const sceneId = getSceneIdFromUrl();
    if (!sceneId) return;
    await new Promise((r) => setTimeout(r, 150));
    if (!document.contains(modal)) return;
    const img = findCurrentThumbnail(modal);
    if (!img) return;
    const container = getOrWrapContainer(img);
    if (!container) return;
    let previewUrl;
    try { previewUrl = await fetchPreviewUrl(sceneId); } catch { return; }
    if (!previewUrl) return;
    modalCtrl.inject(container, previewUrl, `${PLUGIN_ID}-btn--modal`);
    const sentinel = new MutationObserver(() => {
      if (!document.contains(modal)) { modalCtrl.cleanupAll(); sentinel.disconnect(); }
    });
    sentinel.observe(document.body, { childList: true, subtree: true });
  }

  /* ───────────────────────────────────────────────────────────
   *  Merge modal – scene ID resolution
   *
   *  Strategy (tried in order until an ID is found):
   *
   *  1. DOM: extract per-column text inputs from every visible
   *     data-field row in the merge form. Stash only renders a
   *     field when the two values differ, so any visible field
   *     gives us text unique to one scene.
   *     • title   → findSceneByTitle
   *     • date    → findSceneByDate
   *
   *  2. React Fiber: walk the fiber tree from the cover <img>
   *     looking for a prop value with { id, paths }.
   *
   *  3. URL fallback (Destination / cover[0] only): only valid
   *     when the merge is opened from a scene detail page.
   *
   * ─────────────────────────────────────────────────────────── */

  /*
   * For each data-field row, collect the text values per column.
   * Returns [ [{field, value}, ...], [{field, value}, ...] ]
   *                 column 0               column 1
   */
  function extractColumnTexts(modal) {
    const cols = [[], []];
    const rows = modal.querySelectorAll("[data-field]");
    for (const row of rows) {
      const field = row.getAttribute("data-field");
      if (field === "cover_image") continue; // base64, useless
      // Structure: [label.col-lg-3] + [.col-lg-9 > .row > .col-lg-6 × 2]
      const innerRow = row.querySelector(".col-lg-9 > .row");
      if (!innerRow) continue;
      const colDivs = innerRow.querySelectorAll(":scope > .col-lg-6");
      colDivs.forEach((colDiv, i) => {
        if (i > 1) return;
        const inputs = colDiv.querySelectorAll(
          "input:not([type=checkbox]):not([type=radio]), textarea"
        );
        for (const inp of inputs) {
          const v = inp.value?.trim();
          if (v) { cols[i].push({ field, value: v }); break; }
        }
      });
    }
    console.debug(`[${PLUGIN_ID}] merge modal columns:`,
      cols.map((c) => c.map((e) => `${e.field}="${e.value}"`).join(", ") || "(empty)"));
    return cols;
  }

  async function resolveByColumnText(entries) {
    for (const { field, value } of entries) {
      let id = null;
      if (field === "title")  id = await findSceneIdByTitle(value);
      if (field === "date")   id = await findSceneIdByDate(value);
      /* Add more fields here as needed (url, details, etc.) */
      if (id) {
        console.debug(`[${PLUGIN_ID}] merge: resolved via ${field}="${value}" → id=${id}`);
        return id;
      }
    }
    return null;
  }

  async function resolveSceneId(colEntries, coverImg, isDestination) {
    /* 1. DOM text fields */
    const fromDom = await resolveByColumnText(colEntries);
    if (fromDom) return fromDom;

    /* 2. React Fiber */
    const fromFiber = getSceneIdFromFiber(coverImg);
    if (fromFiber) {
      console.debug(`[${PLUGIN_ID}] merge: resolved via fiber → id=${fromFiber}`);
      return fromFiber;
    }

    /* 3. URL (only for cover[0] = Destination) */
    if (isDestination) {
      const fromUrl = getSceneIdFromUrl();
      if (fromUrl) {
        console.debug(`[${PLUGIN_ID}] merge: resolved via URL → id=${fromUrl}`);
        return fromUrl;
      }
    }

    console.warn(`[${PLUGIN_ID}] merge cover[${isDestination ? 0 : 1}]: could not determine scene ID`);
    return null;
  }

  /* ───────────────────────────────────────────────────────────
   *  Merge modal – image wrapper
   * ─────────────────────────────────────────────────────────── */

  function wrapImage(img) {
    if (img.parentElement?.classList.contains(`${PLUGIN_ID}-img-wrapper`)) {
      return img.parentElement;
    }
    const wrapper = document.createElement("div");
    wrapper.className = `${PLUGIN_ID}-img-wrapper`;
    img.parentElement.insertBefore(wrapper, img);
    wrapper.appendChild(img);
    return wrapper;
  }

  /* ───────────────────────────────────────────────────────────
   *  Merge modal – "Play both" button
   *
   *  Injected inside the .col-lg-9 of data-field="cover_image",
   *  before the inner .row that holds the two covers.
   *  Clicking it starts both cover previews simultaneously;
   *  clicking again stops both.
   * ─────────────────────────────────────────────────────────── */

  function injectPlayBothButton(modal, ctrls, host = null) {
    if (document.getElementById(PLAY_BOTH_ID)) return;

    const validCtrls = ctrls.filter(Boolean);
    if (validCtrls.length < 2) return; // need at least 2 to be useful

    let col9 = host;
    if (!col9) {
      const coverField = modal.querySelector('[data-field="cover_image"]');
      if (!coverField) return;
      col9 = coverField.querySelector(".col-lg-9");
    }
    if (!col9) return;

    const wrapper = document.createElement("div");
    wrapper.className = `${PLUGIN_ID}-play-both-wrapper`;

    const btn = document.createElement("button");
    btn.id        = PLAY_BOTH_ID;
    btn.className = `${PLUGIN_ID}-btn ${PLUGIN_ID}-btn--play-both`;
    btn.title     = "Play both previews simultaneously";
    btn.setAttribute("aria-label", "Play both");
    btn.innerHTML = iconPlayBoth(14) + `<span>Play both</span>`;

    let bothPlaying = false;

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!bothPlaying) {
        validCtrls.forEach((c) => c.play());
        bothPlaying = true;
        btn.innerHTML = iconStop(14) + `<span>Stop both</span>`;
        btn.classList.add(`${PLUGIN_ID}-btn--active`);
        btn.title = "Stop both previews";
      } else {
        validCtrls.forEach((c) => c.stopPlayback());
        bothPlaying = false;
        btn.innerHTML = iconPlayBoth(14) + `<span>Play both</span>`;
        btn.classList.remove(`${PLUGIN_ID}-btn--active`);
        btn.title = "Play both previews simultaneously";
      }
    });

    wrapper.appendChild(btn);
    col9.insertBefore(wrapper, col9.firstChild);
  }

  /* ───────────────────────────────────────────────────────────
   *  Merge modal – fallback preview row
   *
   *  Stash renders the cover row only when the two covers differ.
   *  When it is missing, add a row of our own at the top of the
   *  dialog body with both screenshots and their preview buttons.
   * ─────────────────────────────────────────────────────────── */

  /*
   * True when both screenshots exist and their bytes differ, which is when
   * Stash renders the cover row (it compares both images as data URLs).
   * The dialog has just loaded both images, so they come from the cache.
   * On a fetch error, returns true: the caller then waits for the row.
   */
  async function screenshotsDiffer(ids) {
    const a = ids.destScreenshot;
    const b = ids.sourceScreenshot;
    if (!a || !b) return false;
    try {
      const bufs = await Promise.all([a, b].map(async (url) => {
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      }));
      const [x, y] = bufs;
      if (x.length !== y.length) return true;
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return true;
      return false;
    } catch (err) {
      console.debug(`[${PLUGIN_ID}] merge: screenshot comparison failed (${err.message}), waiting for the cover row`);
      return true;
    }
  }

  async function injectMergeFallbackRow(modal, ids) {
    if (document.getElementById(MERGE_FALLBACK_ID)) return;
    const body = modal.querySelector(".modal-body");
    if (!body) return;

    const entries = [
      { id: ids.destId, screenshot: ids.destScreenshot, label: STRINGS.destination },
      { id: ids.sourceId, screenshot: ids.sourceScreenshot, label: STRINGS.source },
    ];

    const previews = await Promise.all(
      entries.map((e) => fetchPreviewUrl(e.id).catch(() => null))
    );
    if (!document.contains(modal) || document.getElementById(MERGE_FALLBACK_ID)) return;
    if (!previews.some(Boolean)) {
      console.info(`[${PLUGIN_ID}] merge: no preview for scenes ${ids.destId} / ${ids.sourceId}`);
      return;
    }

    const section = document.createElement("div");
    section.id = MERGE_FALLBACK_ID;
    section.className = `${PLUGIN_ID}-merge-fallback`;

    const title = document.createElement("div");
    title.className = `${PLUGIN_ID}-merge-fallback-title`;
    title.textContent = STRINGS.fallbackTitle;
    const hint = document.createElement("div");
    hint.className = `${PLUGIN_ID}-merge-fallback-hint text-muted`;
    hint.textContent = STRINGS.fallbackHint;

    const row = document.createElement("div");
    row.className = `${PLUGIN_ID}-merge-fallback-row`;

    const ctrls = [];
    entries.forEach((e, i) => {
      const col = document.createElement("div");
      col.className = `${PLUGIN_ID}-merge-fallback-col`;
      const label = document.createElement("div");
      label.className = `${PLUGIN_ID}-merge-fallback-label`;
      label.textContent = `${e.label} (#${e.id})`;
      col.appendChild(label);

      const img = document.createElement("img");
      img.className = `${PLUGIN_ID}-merge-fallback-img`;
      img.alt = e.label;
      if (e.screenshot) img.src = e.screenshot;
      const container = document.createElement("div");
      container.className = `${PLUGIN_ID}-img-wrapper`;
      container.appendChild(img);
      col.appendChild(container);
      row.appendChild(col);

      if (!previews[i]) { ctrls.push(null); return; }
      const ctrl = makePreviewController({
        btnId: MERGE_BTN_ID(i), videoId: MERGE_VIDEO_ID(i), iconSize: 12,
      });
      ctrls.push({ ctrl, container, url: previews[i] });
    });

    section.append(title, hint, row);
    body.insertBefore(section, body.firstChild);

    /* Buttons go in once the container is in the document (inject reads its style) */
    const live = ctrls.map((c) => {
      if (!c) return null;
      c.ctrl.inject(c.container, c.url, `${PLUGIN_ID}-btn--merge`);
      return c.ctrl;
    });
    injectPlayBothButton(modal, live, section);

    const sentinel = new MutationObserver(() => {
      if (!document.contains(modal)) {
        live.forEach((c) => c?.cleanupAll());
        document.getElementById(PLAY_BOTH_ID)?.remove();
        sentinel.disconnect();
      }
    });
    sentinel.observe(document.body, { childList: true, subtree: true });
  }

  /* ───────────────────────────────────────────────────────────
   *  Merge modal – main handler
   * ─────────────────────────────────────────────────────────── */

  async function onMergeModalOpen(modal) {
    console.debug(`[${PLUGIN_ID}] merge modal: opening`);

    /* null on the scene selection step: its props hold no dest/sources */
    const dialogIds = getMergeSceneIdsFromFiber(modal.querySelector(".modal-body") || modal);

    /* Stash shows the cover row only when both screenshots exist and differ:
       when they don't, add our row at once instead of waiting for it */
    if (dialogIds && !(await screenshotsDiffer(dialogIds))) {
      if (!document.contains(modal)) return;
      if (!modal.querySelector("img.scene-cover")) {
        console.debug(`[${PLUGIN_ID}] merge modal: identical or missing covers, adding a preview row`);
        await injectMergeFallbackRow(modal, dialogIds);
        return;
      }
    }

    const firstCover = await waitForElementIn(modal, "img.scene-cover",
      dialogIds ? MERGE_COVER_WAIT_MS : 4000);
    if (!document.contains(modal)) return;
    if (!firstCover) {
      if (dialogIds) {
        /* Stash hides the cover row when both covers are identical */
        console.debug(`[${PLUGIN_ID}] merge modal: no cover row (identical covers), adding a preview row`);
        await injectMergeFallbackRow(modal, dialogIds);
      } else {
        console.warn(`[${PLUGIN_ID}] merge modal: no img.scene-cover found`);
      }
      return;
    }

    const covers = Array.from(modal.querySelectorAll("img.scene-cover"));
    console.debug(`[${PLUGIN_ID}] merge modal: ${covers.length} cover(s)`);

    const [col0Texts, col1Texts] = extractColumnTexts(modal);
    const mergeIds = getMergeSceneIdsFromFiber(firstCover) || dialogIds;
    if (mergeIds) {
      console.debug(`[${PLUGIN_ID}] merge: resolved via merge dialog props → dest=${mergeIds.destId}, source=${mergeIds.sourceId}`);
    }
    const ctrls = [];

    for (let i = 0; i < covers.length; i++) {
      const img = covers[i];
      const isDestination = i === 0;
      const colTexts = isDestination ? col0Texts : col1Texts;

      const sceneId = mergeIds
        ? (isDestination ? mergeIds.destId : mergeIds.sourceId)
        : await resolveSceneId(colTexts, img, isDestination);
      if (!sceneId) { ctrls.push(null); continue; }

      let previewUrl;
      try { previewUrl = await fetchPreviewUrl(sceneId); }
      catch { ctrls.push(null); continue; }

      if (!previewUrl) {
        console.info(`[${PLUGIN_ID}] merge cover[${i}]: no preview for scene ${sceneId}`);
        ctrls.push(null);
        continue;
      }

      const container = wrapImage(img);
      const ctrl = makePreviewController({
        btnId: MERGE_BTN_ID(i), videoId: MERGE_VIDEO_ID(i), iconSize: 12,
      });
      ctrl.inject(container, previewUrl, `${PLUGIN_ID}-btn--merge`);
      ctrls.push(ctrl);
    }

    /* Inject "play both" button once both covers are handled */
    injectPlayBothButton(modal, ctrls);

    const sentinel = new MutationObserver(() => {
      if (!document.contains(modal)) {
        ctrls.forEach((c) => c?.cleanupAll());
        document.getElementById(PLAY_BOTH_ID)?.remove();
        sentinel.disconnect();
      }
    });
    sentinel.observe(document.body, { childList: true, subtree: true });
  }

  /* ───────────────────────────────────────────────────────────
   *  Modal watcher (addedNodes + class-toggle)
   * ─────────────────────────────────────────────────────────── */

  function watchForModals() {
    const active = new WeakSet();

    function handleModalNode(modal) {
      if (!modal.classList.contains("show")) return;
      if (active.has(modal)) return;
      active.add(modal);

      console.debug(`[${PLUGIN_ID}] modal detected:`, modal.className);

      const cleanup = () => active.delete(modal);
      const sentinel = new MutationObserver(() => {
        if (!document.contains(modal) || !modal.classList.contains("show")) {
          cleanup();
          sentinel.disconnect();
        }
      });
      sentinel.observe(document.body, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ["class"],
      });

      if (isMergeModal(modal)) {
        console.debug(`[${PLUGIN_ID}] → merge modal`);
        onMergeModalOpen(modal);
      } else if (getSceneIdFromUrl()) {
        console.debug(`[${PLUGIN_ID}] → scraper modal`);
        onScraperModalOpen(modal);
      }
    }

    const observer = new MutationObserver((mutations) => {
      for (const mut of mutations) {
        if (mut.type === "childList") {
          for (const node of mut.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches?.(MODAL_SELECTORS)) handleModalNode(node);
            node.querySelectorAll?.(MODAL_SELECTORS).forEach(handleModalNode);
          }
        }
        if (mut.type === "attributes" && mut.attributeName === "class") {
          const el = mut.target;
          if (el.matches?.(MODAL_SELECTORS)) handleModalNode(el);
        }
      }
    });

    observer.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ["class"],
    });
  }

  /* ───────────────────────────────────────────────────────────
   *  SPA router
   * ─────────────────────────────────────────────────────────── */

  function handleRouteChange() {
    const path = window.location.pathname;
    if (path === currentPath) return;
    currentPath = path;
    cleanup();
    const m = path.match(SCENE_PATTERN);
    if (m) onScenePage(m[1]);
  }

  const _origPush = history.pushState.bind(history);
  history.pushState = function (...a) { _origPush(...a); handleRouteChange(); };
  const _origReplace = history.replaceState.bind(history);
  history.replaceState = function (...a) { _origReplace(...a); handleRouteChange(); };
  window.addEventListener("popstate", handleRouteChange);

  /* ── Bootstrap ── */
  watchForModals();
  currentPath = window.location.pathname;
  const m0 = currentPath.match(SCENE_PATTERN);
  if (m0) onScenePage(m0[1]);

})();
