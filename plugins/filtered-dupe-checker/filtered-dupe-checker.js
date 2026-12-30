/**
 * Filtered Duplicate Checker — Stash plugin
 *
 * A "Dupes" button on every Scenes list opens a new tab (route /filtered-dupes) listing the duplicate
 * groups found among the scenes of that list only or, with "Search the whole library", the groups that contain at
 * least one of them.
 *
 * - The filter is the one Stash itself applied (ListFilterModel given to the patchable SceneList component),
 *   not a reading of the page URL: every criterion is kept, including the implicit performer / studio / tag /
 *   group of a sub-page.
 * - The comparison runs in the browser on the phashes and durations of the scenes, so the thresholds apply at
 *   once, and the search text (which findDuplicateScenes cannot filter on) is honoured.
 */
(function () {
  'use strict';

  const PLUGIN_ID = 'filtered-dupe-checker';
  // Neither the route nor the window title may contain "duplicate": sceneDuplicateTweak and videoQualityScorer
  // recognise Stash's own Duplicate Checker that way and would add a second score column to this table.
  const ROUTE = '/filtered-dupes';
  const WINDOW_TITLE = 'Filtered dupes';
  const BUTTON_ID = 'fdupe-open-button';
  const RERELEASES_KEY = `${PLUGIN_ID}.hideRereleases`;   // localStorage: the switch is remembered
  const SCORE_SETTINGS_FROM = 'sceneDuplicateTweak';

  const FETCH_PAGE = 1000;       // scenes per request while reading ids and phashes
  const FETCH_PARALLEL = 3;      // requests at the same time while doing so
  const DETAILS_PAGE = 200;      // scenes per request while reading the displayed rows
  const MAX_DISTANCE = 15;       // Stash's own checker stops at 10 ("Low" accuracy)
  const DEFAULT_DURATION = 1;    // seconds, as in Stash's own checker
  const PAGE_SIZES = [20, 50, 100];
  const SLICE_MS = 40;           // longest uninterrupted run of the comparison

  const TEXT = {
    button: 'Dupes',
    buttonTitle: 'Find duplicates among the scenes of this list (new tab)',
    buttonWait: 'The list is still loading',
    heading: 'Duplicates in the filtered scenes',
    headingWide: 'Duplicates of the filtered scenes in the whole library',
    noFilter: 'No list was given. Open this page with the Dupes button of a Scenes list.',
    allScenes: 'No filter: all scenes',
    search: 'Search',
    distance: 'Phash distance',
    exact: 'exact match',
    atMost: (n) => `≤ ${n}`,
    distanceHelp: 'Differing bits allowed between two phashes. 0 = identical, 4 = high accuracy, 8 = medium, 10 = low. Above 10, expect false matches.',
    duration: 'Max duration difference',
    seconds: 's',
    any: 'Any',
    wide: 'Search the whole library',
    wideHelp: 'Off: all the scenes of a group are in the filter. On: at least one is, the others can be anywhere in the library.',
    hideRereleases: 'Hide re-releases',
    hideRereleasesHelp: 'Hide the groups whose scenes all have different stash IDs (StashDB...) on a same endpoint: different releases, not duplicates.',
    hidden: (n) => ` (${n} re-release group${n === 1 ? '' : 's'} hidden)`,
    onlyRereleases: 'All the groups found with these thresholds are re-releases, and hidden.',
    reload: 'Reload',
    readingList: (n, total) => `Reading the filtered scenes: ${n} / ${total}`,
    readingLibrary: (n, total) => `Reading the library: ${n} / ${total}`,
    comparing: (pct) => `Comparing: ${pct}%`,
    summary: (groups, scenes, total) => `${groups} group${groups === 1 ? '' : 's'} (${scenes} scenes), ${total} filtered scene${total === 1 ? '' : 's'}`,
    noPhash: (n) => `${n} filtered scene${n === 1 ? ' has' : 's have'} no phash and cannot be compared. Run the phash generation task.`,
    none: 'No duplicates found with these thresholds.',
    readOnly: 'Read-only: turn on "Allow Delete and Merge" in Settings > Plugins to use this.',
    readOnlyNotice: 'Read-only: Delete and Merge are off. To use them, turn on "Allow Delete and Merge" for this plugin in ',
    readOnlyLink: 'Settings > Plugins',
    readOnlyAfter: ', then refresh this page.',
    remove: 'Delete',
    merge: 'Merge',
    deleteSelected: (n) => `Delete selected (${n})`,
    prev: 'Previous',
    next: 'Next',
    pageOf: (page, pages) => `Page ${page} / ${pages}`,
    perPage: (n) => `${n} groups per page`,
    noLib: 'Quality score unavailable: install or update the kkdepp_lib plugin (quality-score.js), then reload the plugins.',
    failed: 'Error: ',
    mergedMissing: 'The merged scene was not found. Click Reload.',
    columns: ['', '', 'Details', '', 'Duration', 'File size', 'Resolution', 'Bitrate', 'Video codec', 'Quality score', 'Actions'],
    ratings: { best: '✅ Best', equal: '⚠️ ~Equal', lower: '❌ Lower' },
    select: 'Select scene',
    outside: 'Not in the filter',
    outsideHelp: 'This scene is not in the filtered list. It is shown because it matches a scene that is.',
  };

  const api = window.PluginApi;
  if (!api?.React || !api.register?.route || !api.patch?.before) {
    console.warn(`[${PLUGIN_ID}] This version of Stash has no PluginApi.register.route: plugin not started.`);
    return;
  }
  const { React } = api;
  const h = React.createElement;
  const { Bootstrap, Intl, Apollo, ReactRouterDOM, FontAwesomeSolid: Icons, ReactFontAwesome } = api.libraries;

  // ── Comparison ─────────────────────────────────────────────────────────────

  function popcount(v) {
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }

  /** Stash gives a phash as hexadecimal without leading zeros. Returns [high, low] 32-bit halves, or null. */
  function parsePhash(text) {
    if (!/^[0-9a-f]{1,16}$/i.test(text || '')) return null;
    const hex = text.padStart(16, '0');
    return [parseInt(hex.slice(0, 8), 16) | 0, parseInt(hex.slice(8), 16) | 0];
  }

  /**
   * Group scenes the way Stash does: two scenes are linked when one file of each is within both thresholds
   * (an unknown duration never excludes a pair), and links are transitive. Two scenes that are both outside the
   * filtered list are never linked, so every group has a filtered scene, and every other scene matches one.
   *
   * scenes: [{ id, outside, files: [{ phash: [high, low], duration }] }]; outside: true when not in the filtered
   * list; maxDuration: seconds, or null for any.
   * control: { cancelled(), progress(percent) }. Resolves to [[id, ...], ...], or null when cancelled.
   */
  async function findGroups(scenes, distance, maxDuration, control = {}) {
    const files = [];
    scenes.forEach((scene, index) => scene.files.forEach((f) => files.push({ index, phash: f.phash, duration: f.duration || 0 })));
    // By duration, so that the inner loop stops at the first file too long. Unknown durations (0) come first.
    files.sort((a, b) => a.duration - b.duration);
    const n = files.length;
    const high = Int32Array.from(files, (f) => f.phash[0]);
    const low = Int32Array.from(files, (f) => f.phash[1]);
    const duration = Float64Array.from(files, (f) => f.duration);
    const owner = Int32Array.from(files, (f) => f.index);
    const outside = Uint8Array.from(files, (f) => (scenes[f.index].outside ? 1 : 0));
    const inside = Int32Array.from(files.keys()).filter((i) => !outside[i]);

    const parent = Int32Array.from(scenes, (_, i) => i);
    const root = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };

    const compare = (i, j) => {
      const d = popcount(high[i] ^ high[j]);
      if (d <= distance && d + popcount(low[i] ^ low[j]) <= distance) {
        const a = root(owner[i]);
        const b = root(owner[j]);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    };

    let sliceStart = performance.now();
    let budget = 0;
    let nextInside = 0;   // position in inside of the first filtered file after i
    for (let i = 0; i < n; i++) {
      const limit = maxDuration === null || duration[i] <= 0 ? Infinity : duration[i] + maxDuration + 1e-9;
      if (outside[i]) {
        let k = nextInside;
        for (; k < inside.length && duration[inside[k]] <= limit; k++) compare(i, inside[k]);
        budget += k - nextInside + 1;
      } else {
        nextInside++;
        let j = i + 1;
        for (; j < n && duration[j] <= limit; j++) compare(i, j);
        budget += j - i;
      }
      if (budget > 200000) {
        budget = 0;
        if (performance.now() - sliceStart > SLICE_MS) {
          // Share of the pairs already seen when durations do not cut the inner loop short
          control.progress?.(Math.floor((1 - ((n - i) / n) ** 2) * 100));
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (control.cancelled?.()) return null;
          sliceStart = performance.now();
        }
      }
    }

    const groups = new Map();
    scenes.forEach((scene, i) => {
      const r = root(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(scene.id);
    });
    return control.cancelled?.() ? null : [...groups.values()].filter((g) => g.length > 1);
  }

  /**
   * Bring results up to date after a delete or a merge, without comparing everything again: only the groups that
   * hold a removed or changed scene are compared again, the others keep their place.
   *
   * gone: Set of removed scene ids; changed: new data of the scene kept by a merge, or null.
   * Resolves to { scenes, groups }.
   */
  async function updateResults(scenes, groups, { gone, changed }, distance, maxDuration) {
    const left = scenes.filter((s) => !gone.has(s.id)).map((s) => (s.id === changed?.id ? changed : s));
    const touched = (group) => group.some((id) => gone.has(id) || id === changed?.id);
    const ids = new Set(groups.filter(touched).flat());
    if (changed) ids.add(changed.id);
    const again = await findGroups(left.filter((s) => ids.has(s.id) && s.files.length), distance, maxDuration);
    const at = groups.findIndex(touched);
    const before = at < 0 ? groups : groups.slice(0, at);
    const after = at < 0 ? [] : groups.slice(at).filter((g) => !touched(g));
    return { scenes: left, groups: [...before, ...again, ...after] };
  }

  /** True when two scenes have different stash IDs on a same endpoint, and the same one on none. */
  function differentReleases(a, b) {
    let differs = false;
    for (const x of a) {
      for (const y of b) {
        if (x.endpoint !== y.endpoint) continue;
        if (x.stash_id === y.stash_id) return false;
        differs = true;
      }
    }
    return differs;
  }

  /**
   * True when every pair of scenes of a group is a pair of different releases (same rule as sceneDuplicateTweak).
   * stashIds: one list of { endpoint, stash_id } per scene. A scene without stash ID proves nothing.
   */
  function isRerelease(stashIds) {
    return stashIds.length > 1
      && stashIds.every((a, i) => a.length > 0 && stashIds.slice(i + 1).every((b) => differentReleases(a, b)));
  }

  // Exposed for the unit tests
  window.filteredDupeChecker = { findGroups, updateResults, isRerelease, parsePhash };

  // ── GraphQL ────────────────────────────────────────────────────────────────

  const Q_SETTINGS = Apollo.gql`query FilteredDupesSettings { configuration { plugins } }`;

  const Q_IDS = Apollo.gql`
    query FilteredDupesIds($filter: FindFilterType, $scene_filter: SceneFilterType) {
      findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id } }
    }`;

  const Q_HASHES = Apollo.gql`
    query FilteredDupesHashes($filter: FindFilterType, $scene_filter: SceneFilterType) {
      findScenes(filter: $filter, scene_filter: $scene_filter) {
        count
        scenes { id files { id size duration fingerprint(type: "phash") } stash_ids { endpoint stash_id } }
      }
    }`;

  const Q_ONE_HASH = Apollo.gql`
    query FilteredDupesOneHash($id: ID!) {
      findScene(id: $id) { id files { id size duration fingerprint(type: "phash") } stash_ids { endpoint stash_id } }
    }`;

  // files.path, interactive and title are also what Stash's Delete and Merge dialogs read
  const Q_DETAILS = Apollo.gql`
    query FilteredDupesDetails($ids: [ID!]) {
      findScenes(ids: $ids) {
        scenes {
          id title organized o_counter interactive
          files { id path size duration video_codec width height bit_rate }
          paths { sprite screenshot }
          tags { id name }
          performers { id name }
          groups { group { id name } }
          galleries { id title files { path } folder { path } }
          scene_markers { id title seconds primary_tag { id name } }
        }
      }
    }`;

  async function runQuery(query, variables) {
    const client = api.utils.StashService.getClient();
    const { data } = await client.query({ query, variables, fetchPolicy: 'no-cache' });
    return data;
  }

  /** Every scene of a findScenes query, read in pages. Returns null when cancelled. */
  async function readScenes(query, { q, scene_filter }, cancelled, progress) {
    const readPage = async (page) => {
      const filter = { q: q || undefined, page, per_page: FETCH_PAGE, sort: 'id', direction: 'ASC' };
      return (await runQuery(query, { filter, scene_filter })).findScenes;
    };
    const first = await readPage(1);
    const pages = [first.scenes];
    const last = Math.ceil(first.count / FETCH_PAGE);
    let read = first.scenes.length;
    let next = 2;
    let failed = false;
    if (!cancelled()) progress(read, first.count);
    const worker = async () => {
      while (next <= last && !failed && !cancelled()) {
        const page = next++;
        try {
          const { scenes } = await readPage(page);
          pages[page - 1] = scenes;
          read += scenes.length;
        } catch (e) {
          failed = true;
          throw e;
        }
        if (!cancelled()) progress(read, first.count);
      }
    };
    await Promise.all(Array.from({ length: FETCH_PARALLEL }, worker));
    return cancelled() ? null : pages.flat();
  }

  /** What the comparison needs of a scene. */
  function toCompared(scene, outside) {
    const files = [];
    let size = 0;
    for (const f of scene.files) {
      size += Number(f.size) || 0;
      const phash = parsePhash(f.fingerprint);
      if (phash) files.push({ phash, duration: f.duration });
    }
    return { id: scene.id, size, files, fileIds: scene.files.map((f) => f.id), stashIds: scene.stash_ids, outside };
  }

  /**
   * What a merge changed, read from the scene it kept. That scene now has the files of the scenes merged into it,
   * which tells which ones are gone even when the sources were changed in Stash's dialog.
   */
  async function readMerge(id, scenes) {
    const { findScene } = await runQuery(Q_ONE_HASH, { id });
    if (!findScene) throw new Error(TEXT.mergedMissing);
    const owned = new Set(findScene.files.map((f) => f.id));
    const gone = new Set(scenes.filter((s) => s.id !== id && s.fileIds.some((f) => owned.has(f))).map((s) => s.id));
    const known = scenes.find((s) => s.id === id);
    return { gone, changed: known ? toCompared(findScene, known.outside) : null };
  }

  /**
   * Phash, duration and size of the filtered scenes or, when wide, of the whole library with the scenes that are
   * not in the filtered list marked as outside. Empty when the list is; null when cancelled.
   */
  async function loadScenes(spec, wide, { cancelled, status }) {
    let listed = null;   // ids of the filtered scenes, null when no scene can be outside
    if (wide && (spec.q || Object.keys(spec.scene_filter).length)) {
      const list = await readScenes(Q_IDS, spec, cancelled, (n, total) => status(TEXT.readingList(n, total)));
      if (!list) return null;
      if (!list.length) return [];
      listed = new Set(list.map((s) => s.id));
    }
    const reading = listed ? TEXT.readingLibrary : TEXT.readingList;
    const found = await readScenes(Q_HASHES, listed ? {} : spec, cancelled, (n, total) => status(reading(n, total)));
    if (!found) return null;
    const byId = new Map();   // a scene can come twice when others are deleted or added meanwhile
    for (const scene of found) byId.set(scene.id, toCompared(scene, !!listed && !listed.has(scene.id)));
    return [...byId.values()];
  }

  async function loadDetails(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += DETAILS_PAGE) {
      const data = await runQuery(Q_DETAILS, { ids: ids.slice(i, i + DETAILS_PAGE) });
      data.findScenes.scenes.forEach((s) => out.set(s.id, s));
    }
    return out;
  }

  // ── Current list and its button ────────────────────────────────────────────

  let currentList = null;   // { filter, intl } of the Scenes list on screen, null while there is none

  // Runs inside SceneList's render, so hooks are allowed. The list is only mounted once its results are
  // loaded: the effect's cleanup makes sure a click never uses the filter of a previous list.
  api.patch.before('SceneList', function (props, ...rest) {
    const intl = Intl.useIntl();
    React.useEffect(() => {
      const mine = { filter: props.filter, intl };
      currentList = mine;
      updateButton();
      return () => {
        if (currentList === mine) currentList = null;
        updateButton();
      };
    }, [props.filter, intl]);
    return [props, ...rest];
  });

  function describe(criterion, intl) {
    try {
      return criterion.getLabel(intl);
    } catch {
      return criterion.criterionOption?.type || '?';
    }
  }

  /** Address of the results page for the list on screen, or null when there is none. */
  function resultsUrl() {
    if (!currentList?.filter) return null;
    const { filter, intl } = currentList;
    const spec = {
      q: filter.makeFindFilter().q || '',
      scene_filter: filter.makeFilter(),
      labels: filter.criteria.map((c) => describe(c, intl)),
    };
    const url = new URL(ROUTE.slice(1), document.baseURI);
    url.searchParams.set('list', JSON.stringify(spec));
    return url.toString();
  }

  function updateButton() {
    const button = document.getElementById(BUTTON_ID);
    if (!button) return;
    const url = resultsUrl();
    if (url) button.href = url;
    else button.removeAttribute('href');
    button.classList.toggle('disabled', !url);
    button.title = url ? TEXT.buttonTitle : TEXT.buttonWait;
  }

  /** Two overlapping sheets, from the Font Awesome set shipped with Stash. Empty if the icon is missing. */
  function cloneIcon() {
    const icon = Icons.faClone?.icon;
    if (!icon) return [];
    const [width, height, , , path] = icon;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('aria-hidden', 'true');
    for (const d of [path].flat()) {
      const shape = document.createElementNS(ns, 'path');
      shape.setAttribute('d', d);
      svg.appendChild(shape);
    }
    return [svg];
  }

  function injectButton() {
    const toolbar = document.querySelector('.scene-list .filtered-list-toolbar');
    const existing = document.getElementById(BUTTON_ID);
    if (!toolbar || (existing && toolbar.contains(existing))) return;
    existing?.remove();
    const button = document.createElement('a');
    button.id = BUTTON_ID;
    button.className = 'btn btn-info';   // same look as the Files button of file-distribution
    const label = document.createElement('span');
    label.textContent = TEXT.button;
    button.append(...cloneIcon(), label);
    button.target = '_blank';
    button.rel = 'noopener';
    toolbar.appendChild(button);
    updateButton();
  }

  function watchToolbar() {
    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        injectButton();
      });
    }).observe(document.body, { childList: true, subtree: true });
    injectButton();
  }

  // ── Results page ───────────────────────────────────────────────────────────

  function readUrl() {
    const params = new URLSearchParams(window.location.search);
    let spec = null;
    try {
      const parsed = JSON.parse(params.get('list'));
      if (parsed && typeof parsed === 'object' && parsed.scene_filter && typeof parsed.scene_filter === 'object') {
        spec = {
          q: String(parsed.q || ''),
          scene_filter: parsed.scene_filter,
          labels: Array.isArray(parsed.labels) ? parsed.labels.map(String) : [],
        };
      }
    } catch {
      // not a list written by the button: the page says so
    }
    const distance = parseInt(params.get('distance') ?? '0', 10);
    const rawDuration = params.get('duration');
    const duration = rawDuration === null ? DEFAULT_DURATION : parseFloat(rawDuration);
    return {
      spec,
      distance: Math.min(MAX_DISTANCE, Math.max(0, distance || 0)),
      any: rawDuration === 'any',
      wide: params.get('scope') === 'library',
      duration: duration >= 0 ? duration : DEFAULT_DURATION,
    };
  }

  function readHideRereleases() {
    try {
      return window.localStorage.getItem(RERELEASES_KEY) === '1';
    } catch {
      return false;
    }
  }

  function storeHideRereleases(on) {
    try {
      window.localStorage.setItem(RERELEASES_KEY, on ? '1' : '0');
    } catch {
      // storage unavailable (blocked site data): not remembered
    }
  }

  function writeUrl(distance, maxDuration, wide) {
    const url = new URL(window.location.href);
    url.searchParams.set('distance', String(distance));
    url.searchParams.set('duration', maxDuration === null ? 'any' : String(maxDuration));
    if (wide) url.searchParams.set('scope', 'library');
    else url.searchParams.delete('scope');
    window.history.replaceState(window.history.state, '', url);
  }

  function formatDuration(seconds) {
    if (!seconds) return '';
    const total = Math.trunc(seconds);
    const mmss = [Math.floor(total / 60) % 60, total % 60].map((v) => String(v).padStart(2, '0'));
    const hours = Math.floor(total / 3600);
    return hours ? `${hours}:${mmss.join(':')}` : `${Number(mmss[0])}:${mmss[1]}`;
  }

  function formatSize(bytes) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = Number(bytes) || 0;
    let unit = 0;
    for (; value >= 1024 && unit < units.length - 1; unit++) value /= 1024;
    return `${value.toFixed(unit >= 3 ? 2 : 0)} ${units[unit]}`;
  }

  const baseName = (path) => String(path || '').split(/[\\/]/).pop();
  const sceneTitle = (scene) => scene.title || baseName(scene.files[0]?.path) || `Scene ${scene.id}`;

  /** Links Links leave the results tab alone: they open in a new tab. */
  function NewTabLink({ to, children }) {
    return h(ReactRouterDOM.Link, { to, target: '_blank', rel: 'noopener' }, children);
  }

  function CountIcon({ icon, items, count }) {
    const body = h(Bootstrap.Button, { className: 'minimal' },
      h(ReactFontAwesome.FontAwesomeIcon, { icon }), count === undefined ? null : h('span', { className: 'ml-1' }, count));
    const { HoverPopover } = api.components;
    if (!items || !HoverPopover) return body;
    const content = h('div', { className: 'fdupe-popover' }, items.map((item) =>
      h('div', { key: item.key }, item.to ? h(NewTabLink, { to: item.to }, item.label) : item.label)));
    return h(HoverPopover, { placement: 'bottom', content }, body);
  }

  function DetailIcons({ scene }) {
    const link = (path, entity) => ({ key: entity.id, to: `/${path}/${entity.id}`, label: entity.name });
    const lists = [
      [Icons.faTag, scene.tags.map((t) => link('tags', t))],
      [Icons.faUser, scene.performers.map((p) => link('performers', p))],
      [Icons.faFilm, scene.groups.map((g) => link('groups', g.group))],
      [Icons.faMapMarkerAlt, scene.scene_markers.map((m) => ({
        key: m.id,
        to: `/scenes/${scene.id}?t=${m.seconds}`,
        label: `${m.title || m.primary_tag.name} - ${formatDuration(m.seconds) || '0:00'}`,
      }))],
      [Icons.faImages, scene.galleries.map((g) => ({
        key: g.id,
        to: `/galleries/${g.id}`,
        label: g.title || baseName(g.files[0]?.path || g.folder?.path) || `Gallery ${g.id}`,
      }))],
      [Icons.faFileAlt, scene.files.length > 1 ? scene.files.map((f) => ({ key: f.id, label: f.path })) : []],
    ];
    return h(Bootstrap.ButtonGroup, { className: 'flex-wrap' },
      lists.map(([icon, items], i) => items.length > 0 && h(CountIcon, { key: i, icon, items, count: items.length })),
      scene.o_counter > 0 && h(CountIcon, { icon: Icons.faTint, count: scene.o_counter }),
      scene.organized && h(CountIcon, { icon: Icons.faBox }));
  }

  function Sprite({ scene }) {
    // Scenes without a generated sprite show their cover instead
    const [failed, setFailed] = React.useState(false);
    const src = (failed ? scene.paths.screenshot : scene.paths.sprite || scene.paths.screenshot) || '';
    const image = h('img', { src, alt: '', width: 100, loading: 'lazy', onError: () => setFailed(true) });
    const { HoverPopover } = api.components;
    return HoverPopover
      ? h(HoverPopover, { placement: 'right', content: h('img', { src, alt: '', width: 600 }) }, image)
      : image;
  }

  function SceneRow({ scene, outside, rating, first, checked, onCheck, allowed, onDelete, onMerge }) {
    const file = scene.files[0];
    const action = { size: 'sm', disabled: !allowed, title: allowed ? undefined : TEXT.readOnly };
    return h('tr', { className: `${first ? 'fdupe-first' : ''} ${checked ? 'fdupe-checked' : ''}` },
      h('td', null, h('input', {
        type: 'checkbox', checked, 'aria-label': TEXT.select, onChange: (e) => onCheck(scene.id, e.target.checked),
      })),
      h('td', null, h(Sprite, { scene })),
      h('td', { className: 'text-left' },
        h('p', { className: 'fdupe-title' }, h(NewTabLink, { to: `/scenes/${scene.id}` }, sceneTitle(scene)),
          outside && h(Bootstrap.Badge, { variant: 'secondary', className: 'fdupe-outside', title: TEXT.outsideHelp }, TEXT.outside)),
        h('p', { className: 'fdupe-path' }, file?.path || '')),
      h('td', null, h(DetailIcons, { scene })),
      h('td', null, formatDuration(file?.duration)),
      h('td', null, formatSize(file?.size)),
      h('td', null, `${file?.width ?? 0}x${file?.height ?? 0}`),
      h('td', null, `${((file?.bit_rate ?? 0) / 1e6).toFixed(2)} mbps`),
      h('td', null, file?.video_codec || ''),
      h('td', null, rating && h('span', { className: `fdupe-badge fdupe-${rating.rating}`, title: rating.detail },
        `${TEXT.ratings[rating.rating]} ${rating.ratio.toFixed(0)}%`)),
      h('td', { className: 'fdupe-actions' },
        h(Bootstrap.Button, { ...action, variant: 'danger', onClick: () => onDelete([scene]) }, TEXT.remove),
        h(Bootstrap.Button, { ...action, onClick: () => onMerge(scene) }, TEXT.merge)));
  }

  function Thresholds({ distance, setDistance, duration, setDuration, any, setAny, wide, setWide, hideRereleases, setHideRereleases }) {
    return h('div', { className: 'fdupe-thresholds' },
      h('label', { title: TEXT.distanceHelp },
        h('span', null, TEXT.distance),
        h('input', {
          type: 'range', min: 0, max: MAX_DISTANCE, step: 1, value: distance, className: 'fdupe-slider',
          'aria-label': TEXT.distance, onChange: (e) => setDistance(Number(e.target.value)),
        }),
        h('output', null, distance === 0 ? TEXT.exact : TEXT.atMost(distance))),
      h('label', null,
        h('span', null, TEXT.duration),
        h('input', {
          type: 'number', min: 0, step: 0.5, value: duration, disabled: any,
          className: 'form-control form-control-sm fdupe-seconds', 'aria-label': TEXT.duration,
          onChange: (e) => setDuration(e.target.value),
        }),
        h('span', null, TEXT.seconds)),
      h('label', null,
        h('input', { type: 'checkbox', checked: any, onChange: (e) => setAny(e.target.checked) }),
        h('span', null, TEXT.any)),
      h('label', { title: TEXT.wideHelp },
        h('input', { type: 'checkbox', className: 'fdupe-wide', checked: wide, onChange: (e) => setWide(e.target.checked) }),
        h('span', null, TEXT.wide)),
      h('label', { title: TEXT.hideRereleasesHelp },
        h('input', {
          type: 'checkbox', className: 'fdupe-rereleases', checked: hideRereleases,
          onChange: (e) => setHideRereleases(e.target.checked),
        }),
        h('span', null, TEXT.hideRereleases)));
  }

  function Pager({ page, pages, setPage, pageSize, setPageSize }) {
    return h('div', { className: 'fdupe-pager' },
      h(Bootstrap.Button, { size: 'sm', variant: 'secondary', disabled: page <= 1, onClick: () => setPage(page - 1) }, TEXT.prev),
      h('span', null, TEXT.pageOf(page, pages)),
      h(Bootstrap.Button, { size: 'sm', variant: 'secondary', disabled: page >= pages, onClick: () => setPage(page + 1) }, TEXT.next),
      h('select', {
        className: 'btn-secondary form-control form-control-sm', value: pageSize,
        onChange: (e) => setPageSize(Number(e.target.value)),
      }, PAGE_SIZES.map((n) => h('option', { key: n, value: n }, TEXT.perPage(n)))));
  }

  function ResultsPage() {
    const { useState, useEffect, useMemo } = React;
    const [initial] = useState(readUrl);
    const { spec } = initial;
    const [distance, setDistance] = useState(initial.distance);
    const [duration, setDuration] = useState(String(initial.duration));
    const [any, setAny] = useState(initial.any);
    const [wide, setWide] = useState(initial.wide);   // look for matches outside the filtered list too
    const [hideRereleases, setHideRereleases] = useState(readHideRereleases);
    const [reloads, setReloads] = useState(0);
    const [settings, setSettings] = useState({ loaded: false, allowed: false, score: null });
    // Phash data of the compared scenes. A new "reading" starts a full comparison; a delete or a merge only
    // replaces "scenes".
    const [{ reading, scenes }, setData] = useState({ reading: null, scenes: null });
    const [groups, setGroups] = useState(null);       // [[scene id, ...], ...], largest total size first
    const [details, setDetails] = useState(new Map());
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
    const [checked, setChecked] = useState(new Set());
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const [dialogs, setDialogs] = useState(null);     // Stash's own dialog components
    const [deleting, setDeleting] = useState(null);
    const [merging, setMerging] = useState(null);

    // An empty or invalid number keeps the strictest reading (same duration) instead of matching everything
    const maxDuration = any ? null : Math.max(0, parseFloat(duration) || 0);
    const fail = (e) => {
      setStatus('');
      setError(TEXT.failed + (e?.message || e));
    };

    useEffect(() => {
      const previous = document.title;
      document.title = WINDOW_TITLE;
      return () => { document.title = previous; };
    }, []);

    useEffect(() => {
      const load = api.loadableComponents;
      Promise.all([load.DeleteScenesDialog(), load.SceneMergeDialog(), load.TagLink()])
        .then(([del, merge]) => setDialogs({ Delete: del.DeleteScenesDialog, Merge: merge.SceneMergeModal }))
        .catch(fail);
      runQuery(Q_SETTINGS).then(({ configuration: { plugins } }) => {
        const quality = window.stashPluginsShared?.qualityScore;
        setSettings({
          loaded: true,
          allowed: plugins[PLUGIN_ID]?.allow_changes === true,
          score: quality ? quality.parseSettings(plugins[SCORE_SETTINGS_FROM]) : null,
        });
      }).catch(fail);
    }, []);

    // Read the scenes to compare
    useEffect(() => {
      if (!spec) return undefined;
      let cancelled = false;
      setError('');
      setData({ reading: null, scenes: null });
      setGroups(null);
      setStatus(TEXT.readingList(0, '…'));
      loadScenes(spec, wide, { cancelled: () => cancelled, status: setStatus }).then((result) => {
        if (cancelled || !result) return;
        setStatus('');
        setData({ reading: {}, scenes: result });
      }).catch((e) => { if (!cancelled) fail(e); });
      return () => { cancelled = true; };
    }, [spec, wide, reloads]);

    // Compare them, again at each threshold change
    useEffect(() => {
      if (!scenes) return undefined;
      let cancelled = false;
      setStatus(TEXT.comparing(0));   // also keeps Delete and Merge off until the results are the new ones
      const timer = setTimeout(async () => {
        writeUrl(distance, maxDuration, wide);
        try {
          const found = await findGroups(scenes.filter((s) => s.files.length), distance, maxDuration, {
            cancelled: () => cancelled,
            progress: (pct) => setStatus(TEXT.comparing(pct)),
          });
          if (!found) return;
          const size = new Map(scenes.map((s) => [s.id, s.size]));
          const total = new Map(found.map((g) => [g, g.reduce((sum, id) => sum + size.get(id), 0)]));
          found.sort((a, b) => total.get(b) - total.get(a));
          setStatus('');
          setChecked(new Set());
          setGroups(found);
        } catch (e) {
          if (!cancelled) fail(e);
        }
      }, 150);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [reading, distance, maxDuration, wide]);

    // The groups to show: all, or without the re-releases
    const visible = useMemo(() => {
      if (!groups || !scenes || !hideRereleases) return groups;
      const stashIds = new Map(scenes.map((s) => [s.id, s.stashIds]));
      return groups.filter((g) => !isRerelease(g.map((id) => stashIds.get(id) || [])));
    }, [groups, scenes, hideRereleases]);
    const pages = Math.max(1, Math.ceil((visible?.length || 0) / pageSize));
    const current = Math.min(page, pages);
    const shown = useMemo(
      () => (visible || []).slice((current - 1) * pageSize, current * pageSize),
      [visible, current, pageSize]
    );

    // Read the rows of the displayed page
    useEffect(() => {
      if (!shown.length) return undefined;
      let cancelled = false;
      loadDetails(shown.flat())
        .then((result) => { if (!cancelled) setDetails(result); })
        .catch((e) => { if (!cancelled) fail(e); });
      return () => { cancelled = true; };
    }, [shown]);

    const { listed, missing, outside } = useMemo(() => {
      const list = (scenes || []).filter((s) => !s.outside);
      return {
        listed: list.length,
        missing: list.filter((s) => !s.files.length).length,
        outside: new Set((scenes || []).filter((s) => s.outside).map((s) => s.id)),
      };
    }, [scenes]);

    if (!spec) return h('div', { className: 'fdupe-page' }, h('p', { className: 'lead' }, TEXT.noFilter));

    const changePage = (n) => {
      setChecked(new Set());
      setPage(n);
    };
    const changeRereleases = (on) => {
      storeHideRereleases(on);
      changePage(1);   // also unchecks everything: a hidden scene must not stay selected
      setHideRereleases(on);
    };
    const changePageSize = (n) => {
      changePage(1);
      setPageSize(n);
    };
    const check = (id, on) => setChecked((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

    const applyChange = async (change) => {
      const next = await updateResults(scenes, groups, change, distance, maxDuration);
      setData({ reading, scenes: next.scenes });
      setChecked((old) => new Set([...old].filter((id) => !change.gone.has(id))));
      setGroups(next.groups);
    };
    const onDeleted = (done) => {
      setDeleting(null);
      if (done) applyChange({ gone: new Set(deleting.map((s) => s.id)), changed: null }).catch(fail);
    };
    // As in Stash's checker: the clicked scene is kept, merged from the checked scenes of its group, or from
    // all the others when none is checked
    const startMerge = (group, scene) => {
      const others = group.filter((s) => s !== scene);
      const picked = others.filter((s) => checked.has(s.id));
      setMerging([scene, ...(picked.length ? picked : others)].map((s) => ({ id: s.id, title: sceneTitle(s) })));
    };
    const onMerged = (id) => {
      setMerging(null);
      if (id) readMerge(id, scenes).then(applyChange).catch(fail);
    };

    const allowed = settings.allowed && !!dialogs?.Delete && !!dialogs?.Merge && !status;
    const selected = [...checked].map((id) => details.get(id)).filter(Boolean);
    const labels = [...(spec.q ? [`${TEXT.search}: ${spec.q}`] : []), ...spec.labels];
    const hidden = groups && visible ? groups.length - visible.length : 0;
    const pager = visible?.length > 0 && h(Pager, { page: current, pages, setPage: changePage, pageSize, setPageSize: changePageSize });

    const rows = shown.flatMap((ids) => {
      const group = ids.map((id) => details.get(id)).filter(Boolean);
      const ratings = settings.score ? window.stashPluginsShared.qualityScore.rate(group.map((s) => ({
        width: s.files[0]?.width || 0,
        height: s.files[0]?.height || 0,
        bitRate: s.files[0]?.bit_rate || 0,
        codec: s.files[0]?.video_codec,
      })), settings.score) : [];
      return group
        .map((scene, i) => ({ scene, rating: ratings[i] }))
        .sort((a, b) => (b.rating?.score || 0) - (a.rating?.score || 0))
        .map(({ scene, rating }, i) => h(SceneRow, {
          key: scene.id, scene, outside: outside.has(scene.id), rating, first: i === 0, checked: checked.has(scene.id), onCheck: check,
          allowed, onDelete: setDeleting, onMerge: (s) => startMerge(group, s),
        }));
    });

    return h('div', { className: 'fdupe-page' },
      deleting && h(dialogs.Delete, { selected: deleting, onClose: onDeleted }),
      merging && h(dialogs.Merge, { show: true, scenes: merging, onClose: onMerged }),
      h('h4', null, wide ? TEXT.headingWide : TEXT.heading),
      h('div', { className: 'fdupe-labels' }, (labels.length ? labels : [TEXT.allScenes]).map((label, i) =>
        h(Bootstrap.Badge, { key: i, variant: 'secondary' }, label))),
      h(Thresholds, { distance, setDistance, duration, setDuration, any, setAny, wide, setWide, hideRereleases, setHideRereleases: changeRereleases }),
      h('div', { className: 'fdupe-bar' },
        h('strong', { role: 'status' }, status || (visible && TEXT.summary(visible.length, visible.flat().length, listed) + (hidden ? TEXT.hidden(hidden) : ''))),
        h(Bootstrap.Button, { size: 'sm', variant: 'secondary', onClick: () => setReloads((n) => n + 1) }, TEXT.reload),
        checked.size > 0 && h(Bootstrap.Button, {
          size: 'sm', variant: 'danger', disabled: !allowed, title: allowed ? undefined : TEXT.readOnly,
          onClick: () => setDeleting(selected),
        }, TEXT.deleteSelected(checked.size)),
        pager),
      settings.loaded && !settings.allowed && h('p', { className: 'text-info fdupe-readonly' },
        TEXT.readOnlyNotice, h(NewTabLink, { to: '/settings?tab=plugins' }, TEXT.readOnlyLink), TEXT.readOnlyAfter),
      error && h('p', { className: 'text-danger' }, error),
      missing > 0 && h('p', { className: 'text-warning' }, TEXT.noPhash(missing)),
      !window.stashPluginsShared?.qualityScore && h('p', { className: 'text-warning' }, TEXT.noLib),
      visible?.length === 0 && !status && h('h5', { className: 'text-center mt-4' }, hidden ? TEXT.onlyRereleases : TEXT.none),
      rows.length > 0 && h('div', { className: 'table-responsive' },
        h('table', { className: 'table fdupe-table' },
          h('thead', null, h('tr', null, TEXT.columns.map((name, i) => h('th', { key: i }, name)))),
          h('tbody', null, rows))),
      rows.length > 0 && h('div', { className: 'fdupe-bar' }, pager));
  }

  api.register.route(ROUTE, ResultsPage);
  if (document.body) watchToolbar();
  else document.addEventListener('DOMContentLoaded', watchToolbar);
})();
