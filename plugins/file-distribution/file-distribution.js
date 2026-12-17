/**
 * File Distribution Chart — Stash Plugin
 * Version: 1.3.0
 *
 * Opens a modal from the Scenes or Galleries page toolbar displaying a
 * horizontal bar chart of file distribution across directories. Supports:
 *   - Sorting by file count or total size (dropdown)
 *   - Drill-down navigation into subdirectories (click a bar)
 *   - Breadcrumb navigation bar to go back up the tree
 *   - Full scene / gallery filter propagation from the current URL
 *   - Scenes with multiple files (all file paths are counted individually)
 *   - Galleries: a zip gallery is one file (its zip); a folder gallery is one
 *     item whose size is the sum of its images, fetched in pages
 *   - Uses the current browser session (credentials: 'include')
 */

(function () {
  'use strict';

  const PLUGIN_ID  = 'fileDistributionChart';
  const LOG        = '[FileDistribution]';
  const GQL_URL    = '/graphql';
  const DEBUG      = false;

  /** Debug logging, silent unless DEBUG is true. */
  function debug(...args) {
    if (DEBUG) console.log(LOG, ...args);
  }

  // ============================================================
  // UTILITIES
  // ============================================================

  /** Format a byte count as a human-readable string. */
  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const v = bytes / Math.pow(1024, i);
    return `${i === 0 ? v : v.toFixed(2)} ${units[i]}`;
  }

  /**
   * Normalise a file-system path:
   *   - convert backslashes to forward slashes (Windows compatibility)
   *   - strip trailing slash
   */
  function normalizePath(p) {
    if (!p) return '';
    return p.replace(/\\/g, '/').replace(/\/+$/, '');
  }

  /** Return the last component of a path (/a/b/c → c). */
  function lastComponent(p) {
    const parts = normalizePath(p).split('/').filter(Boolean);
    return parts[parts.length - 1] || p;
  }

  /** Truncate a string from the end, appending "…" if needed. */
  function truncateEnd(text, maxChars) {
    if (!text || text.length <= maxChars) return text || '';
    return text.slice(0, maxChars - 1) + '…';
  }

  /** Minimal HTML escaping for safe insertion via innerHTML. */
  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * Which list page are we on? 'scenes' | 'galleries' | null.
   * /scenes, /galleries, and the performer / studio / tag sub-pages
   * (/performers/<id>/scenes, /studios/<id>/galleries...).
   */
  function pageKind() {
    const p = window.location.pathname;
    const m = p.match(/^\/(scenes|galleries)$/)
      || p.match(/^\/(?:performers|studios|tags)\/[^/]+\/(scenes|galleries)$/);
    return m ? m[1] : null;
  }

  function isListPage() {
    return pageKind() !== null;
  }

  // ============================================================
  // GRAPHQL CLIENT
  // ============================================================

  async function gqlQuery(query, variables = {}) {
    const res = await fetch(GQL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(`GraphQL: ${json.errors[0].message}`);
    return json.data;
  }

  // ============================================================
  // GRAPHQL QUERIES
  // ============================================================

  // Stash v0.27+ uses general.stashes[].path
  const Q_CONFIG = `
    query FDC_Config {
      configuration {
        general { stashes { path } }
      }
    }
  `;

  const Q_SCENES = `
    query FDC_FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) {
      findScenes(filter: $filter, scene_filter: $scene_filter) {
        count
        scenes {
          id
          files { path size }
        }
      }
    }
  `;

  // Galleries and folder-gallery images are fetched in pages: asking Stash
  // for everything at once can exhaust its memory on large libraries.
  const PAGE_SIZE = 1000;

  const Q_GALLERIES = `
    query FDC_FindGalleries($filter: FindFilterType, $gallery_filter: GalleryFilterType) {
      findGalleries(filter: $filter, gallery_filter: $gallery_filter) {
        count
        galleries {
          id
          image_count
          files { path size }
          folder { path }
        }
      }
    }
  `;

  // Path and size only: the per-image galleries resolver is expensive.
  const Q_IMAGE_FILES = `
    query FDC_FindImageFiles($filter: FindFilterType, $image_filter: ImageFilterType) {
      findImages(filter: $filter, image_filter: $image_filter) {
        count
        images {
          visual_files {
            ... on ImageFile { path size }
            ... on VideoFile { path size }
          }
        }
      }
    }
  `;

  // Entity name lookups for performer/studio/tag implicit filters
  const Q_PERFORMER_NAME = `query FDC_Performer($id:ID!){ findPerformer(id:$id){ name } }`;
  const Q_STUDIO_NAME    = `query FDC_Studio($id:ID!){    findStudio(id:$id){    name } }`;
  const Q_TAG_NAME       = `query FDC_Tag($id:ID!){       findTag(id:$id){       name } }`;

  // ============================================================
  // URL FILTER PARSING
  //
  // Stash encodes scene filters in the URL as:
  //   ?q=<text>&c=[{type, value, modifier}, ...]&sortby=...
  //
  // We reconstruct the GraphQL variables from these parameters so
  // the chart always mirrors what is visible on the Scenes page.
  // ============================================================

  function buildIntInput(value, modifier) {
    // IS_NULL / NOT_NULL need no meaningful value
    if (modifier === 'IS_NULL' || modifier === 'NOT_NULL') {
      return { value: 0, modifier };
    }
    if (['BETWEEN', 'NOT_BETWEEN'].includes(modifier)) {
      return {
        value:  parseInt(String(value?.value  ?? value), 10),
        value2: parseInt(String(value?.value2 ?? 0),     10),
        modifier,
      };
    }
    return { value: parseInt(String(value?.value ?? value), 10), modifier };
  }

  function applyCriterion(type, value, modifier, sf, kind) {
    try {
      switch (type) {
        // ── String criteria ──────────────────────────────────
        case 'path': case 'title': case 'url': case 'details':
        case 'scene_code': case 'code':
        case 'video_codec': case 'audio_codec':
        case 'director': case 'oshash': case 'checksum': case 'phash':
        case 'performer_race': case 'captions': case 'photographer':
          // IS_NULL / NOT_NULL: send empty string (Stash ignores value then)
          // Scenes call the code field scene_code, galleries call it code.
          sf[type === 'code' && kind !== 'galleries' ? 'scene_code' : type] = {
            value:    (modifier === 'IS_NULL' || modifier === 'NOT_NULL')
                        ? ''
                        : (value?.value ?? value ?? ''),
            modifier,
          };
          break;

        // ── Bare string (no wrapper object) ──────────────────
        case 'has_markers': case 'is_missing': case 'has_chapters':
          sf[type] = String(value?.value ?? value ?? '');
          break;

        // ── Boolean criteria ─────────────────────────────────
        // In Stash v0.27+ the value is wrapped: { value: true }
        case 'organized': case 'interactive': case 'performer_favorite':
        case 'is_zip': {
          const bv = value?.value ?? value;
          sf[type] = bv === true || bv === 'true' || bv === 1;
          break;
        }

        // ── Integer criteria ─────────────────────────────────
        case 'rating100':   case 'o_counter':  case 'interactive_speed':
        case 'performer_count': case 'tag_count': case 'file_count':
        case 'play_count':  case 'marker_count': case 'framerate':
        case 'performer_age': case 'duration': case 'play_duration':
        case 'resume_time': case 'image_count':
          sf[type] = buildIntInput(value, modifier);
          break;
        case 'bitrate':
          sf.bit_rate = buildIntInput(value, modifier);
          break;

        // ── Date / timestamp criteria ────────────────────────
        case 'date': case 'created_at': case 'updated_at': case 'last_played_at':
          sf[type] = {
            value:    (modifier === 'IS_NULL' || modifier === 'NOT_NULL')
                        ? ''
                        : (value?.value ?? value ?? ''),
            modifier,
          };
          break;

        // ── Resolution ───────────────────────────────────────
        case 'resolution': case 'average_resolution':
          sf[type] = { value: value?.value ?? value, modifier };
          break;

        // ── PHash distance ───────────────────────────────────
        case 'phash_distance':
          sf.phash_distance = {
            value:    (modifier === 'IS_NULL' || modifier === 'NOT_NULL')
                        ? 0
                        : parseInt(String(value?.value ?? value ?? 0), 10),
            distance: parseInt(String(value?.distance ?? 0), 10),
            modifier,
          };
          break;

        // ── Hierarchy multi-criteria (studios, tags, performer_tags) ─
        case 'studios': case 'tags': case 'performer_tags':
          if (modifier === 'IS_NULL' || modifier === 'NOT_NULL') {
            sf[type] = { value: [], modifier, depth: 0 };
          } else if (value?.items?.length) {
            sf[type] = {
              value:    value.items.map(i => i.id),
              modifier: modifier || 'INCLUDES',
              depth:    value.depth ?? 0,
            };
          }
          break;

        // ── Multi-criteria (performers, movies, galleries) ───
        case 'performers': case 'movies': case 'galleries': case 'scenes':
          if (modifier === 'IS_NULL' || modifier === 'NOT_NULL') {
            sf[type] = { value: [], modifier };
          } else if (value?.items?.length || value?.excluded?.length) {
            const entry = {
              value:    (value.items || []).map(i => i.id),
              modifier: modifier || 'INCLUDES',
            };
            if (value.excluded?.length) {
              entry.excludes = value.excluded.map(i => i.id);
            }
            sf[type] = entry;
          }
          break;

        // ── Stash ID endpoint ────────────────────────────────
        case 'stash_id_endpoint':
          sf[type] = {
            endpoint: value?.endpoint || '',
            stash_id: value?.stash_id || '',
            modifier: modifier || 'IS_NULL',
          };
          break;

        default:
          console.warn(`${LOG} Ignoring unsupported criterion type: "${type}"`);
      }
    } catch (e) {
      console.warn(`${LOG} Could not apply criterion "${type}":`, e);
    }
  }

  // ============================================================
  // FILTER SUMMARY  (human-readable header badges)
  // ============================================================

  const CRITERION_LABELS = {
    performers: 'Performers', tags: 'Tags', studios: 'Studio',
    movies: 'Movies', galleries: 'Galleries',
    performer_tags: 'Performer tags',
    organized: 'Organized', interactive: 'Interactive',
    performer_favorite: 'Favorite performer',
    rating100: 'Rating', o_counter: 'O-Count',
    play_count: 'Play count', play_duration: 'Play duration',
    duration: 'Duration', file_count: 'File count',
    performer_count: 'Performer count', tag_count: 'Tag count',
    framerate: 'Framerate', bitrate: 'Bitrate',
    resolution: 'Resolution', path: 'Path', title: 'Title',
    url: 'URL', scene_code: 'Scene code', code: 'Scene code',
    details: 'Details', director: 'Director',
    date: 'Date', created_at: 'Created', updated_at: 'Updated',
    last_played_at: 'Last played', has_markers: 'Markers',
    is_missing: 'Missing', video_codec: 'Video codec',
    audio_codec: 'Audio codec', performer_age: 'Performer age',
    resume_time: 'Resume time', performer_race: 'Performer race',
    phash_distance: 'PHash distance',
    oshash: 'OSHash', checksum: 'Checksum', phash: 'PHash',
    captions: 'Captions', stash_id_endpoint: 'Stash ID',
    interactive_speed: 'Interactive speed',
    image_count: 'Image count', average_resolution: 'Resolution',
    has_chapters: 'Chapters', photographer: 'Photographer',
    scenes: 'Scenes', is_zip: 'Zip',
  };

  const MODIFIER_LABELS = {
    INCLUDES: '∋', INCLUDES_ALL: '∋ all', EXCLUDES: '∌',
    EQUALS: '=', NOT_EQUALS: '≠',
    GREATER_THAN: '>', LESS_THAN: '<',
    BETWEEN: '↔', NOT_BETWEEN: '↮',
    IS_NULL: 'missing', NOT_NULL: 'present',
    MATCHES_REGEX: '~', NOT_MATCHES_REGEX: '!~',
  };

  /** Build a short human-readable string for one criterion. */
  function describeCriterion(type, value, modifier) {
    const label = CRITERION_LABELS[type] || type;
    const mod   = MODIFIER_LABELS[modifier] || modifier || '';

    // Boolean
    if (typeof value === 'boolean' || value === 'true' || value === 'false') {
      return value === true || value === 'true' ? label : `Not ${label}`;
    }
    // Items list (performers, tags, studios…)
    const items = value?.items || value?.value;
    if (Array.isArray(items) && items.length) {
      const names = items.map(i => i.label || i.name || i.id).join(', ');
      return `${label} ${mod} ${names}`.trim();
    }
    // Scalar value
    const v = value?.value ?? value;
    if (v !== undefined && v !== null && v !== '') {
      const v2 = value?.value2;
      const valStr = v2 !== undefined ? `${v} – ${v2}` : String(v);
      return `${label} ${mod} ${valStr}`.trim();
    }
    return `${label} ${mod}`.trim();
  }

  /**
   * When the plugin is opened from a performer/studio/tag scene sub-page
   * (/performers/<id>/scenes, /studios/<id>/scenes, /tags/<id>/scenes),
   * return an implicit scene filter for that entity so the chart only
   * reflects scenes belonging to it — exactly like the page itself does.
   */
  function getImplicitFilter() {
    const m = window.location.pathname.match(
      /^\/(performers|studios|tags)\/([^/]+)\/(?:scenes|galleries)$/
    );
    if (!m) return null;

    const section = m[1];
    const id      = m[2];

    if (section === 'performers') {
      return {
        type:         'performers',
        filter:       { value: [id], modifier: 'INCLUDES' },
        // URL criterion value shape Stash expects for multi-criteria
        urlCriterion: { type: 'performers', modifier: 'INCLUDES',
                        value: { items: [{ id }], excluded: [] } },
        badge:        `Performer ID ${id}`,
      };
    }
    if (section === 'studios') {
      return {
        type:         'studios',
        filter:       { value: [id], modifier: 'INCLUDES', depth: 0 },
        urlCriterion: { type: 'studios', modifier: 'INCLUDES',
                        value: { items: [{ id }], excluded: [], depth: 0 } },
        badge:        `Studio ID ${id}`,
      };
    }
    if (section === 'tags') {
      return {
        type:         'tags',
        filter:       { value: [id], modifier: 'INCLUDES', depth: 0 },
        urlCriterion: { type: 'tags', modifier: 'INCLUDES',
                        value: { items: [{ id }], excluded: [], depth: 0 } },
        badge:        `Tag ID ${id}`,
      };
    }
    return null;
  }

  /**
   * Parse the current URL and return { filter, scene_filter } suitable
   * for the findScenes GraphQL query.
   * per_page: -1  →  Stash returns all results without pagination.
   *
   * Stash v0.31 encodes each criterion as a separate `c` URL parameter,
   * using ( ) instead of { } for JSON objects (but keeping [ ] for arrays).
   * Example: c=("type":"performers","modifier":"INCLUDES_ALL","value":(...))
   */
  function fixStashJson(s) {
    // Replace ( → { and ) → } only when outside a JSON string value.
    let out = '';
    let inString = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"' && s[i - 1] !== '\\') inString = !inString;
      if (!inString && ch === '(') out += '{';
      else if (!inString && ch === ')') out += '}';
      else out += ch;
    }
    return out;
  }

  function parseURLFilter(kind) {
    const params     = new URLSearchParams(window.location.search);
    const findFilter = { per_page: -1 };
    const q          = params.get('q');
    if (q) findFilter.q = q;

    const sceneFilter = {};
    // getAll handles multiple c= params (v0.31 style) AND the old single c= style
    const cParams = params.getAll('c');
    debug(`URL search:`, window.location.search);
    debug(`Raw c params (${cParams.length}):`, cParams);

    for (const raw of cParams) {
      try {
        const fixed  = fixStashJson(raw);
        const parsed = JSON.parse(fixed);
        debug(`Parsed criterion:`, parsed);

        if (Array.isArray(parsed)) {
          // Old format: c=[{type, value, modifier}, ...]
          parsed.forEach(({ type, value, modifier }) =>
            applyCriterion(type, value, modifier, sceneFilter, kind)
          );
        } else if (parsed && parsed.type) {
          // New format (v0.31): each c is a single {type, value, modifier}
          applyCriterion(parsed.type, parsed.value, parsed.modifier, sceneFilter, kind);
        }
      } catch (e) {
        console.warn(`${LOG} Could not parse criterion '${raw}':`, e);
      }
    }

    debug(`Filter built:`, JSON.stringify(sceneFilter));

    // ── Implicit filter from the URL path (/performers/<id>/scenes etc.) ──
    const implicit = getImplicitFilter();
    if (implicit) {
      // Only inject if the URL criteria didn't already set this type explicitly
      if (!sceneFilter[implicit.type]) {
        sceneFilter[implicit.type] = implicit.filter;
        debug(`Implicit filter applied:`, implicit.type, implicit.filter);
      }
    }

    const filterLabels = cParams.flatMap(raw => {
      try {
        const parsed = JSON.parse(fixStashJson(raw));
        if (Array.isArray(parsed)) {
          return parsed.map(c => describeCriterion(c.type, c.value, c.modifier));
        } else if (parsed?.type) {
          return [describeCriterion(parsed.type, parsed.value, parsed.modifier)];
        }
      } catch (_) {}
      return [];
    });
    // Add a badge for the implicit filter (shown even when no c= params)
    if (implicit) {
      filterLabels.unshift(implicit.badge);
    }

    return {
      filter:       findFilter,
      listFilter:   Object.keys(sceneFilter).length ? sceneFilter : undefined,
      filterLabels,
    };
  }

  // ============================================================
  // DIRECTORY GROUPING
  // ============================================================

  /**
   * Chart entries: [{path, size, count, images, linkPath?}].
   * count is the unit of the "count" metric (one file for scenes, one
   * gallery for galleries); linkPath, when set, is the path used for the
   * "filter to this path" link instead of path.
   */

  /** Flatten all files from a scenes array into entries. */
  function extractFiles(scenes) {
    const files = [];
    for (const scene of scenes) {
      for (const f of scene.files || []) {
        const path = normalizePath(f.path);
        if (path) files.push({ path, size: Number(f.size) || 0, count: 1, images: 0 });
      }
    }
    return files;
  }

  // Name of the leaf that holds a folder gallery's own images when that
  // folder also contains other galleries (so its sub-folders stay drillable).
  const OWN_IMAGES_NAME = '(images of this gallery)';

  /**
   * One entry per gallery. A zip gallery is its zip file (stored without
   * compression, so the zip size is the size of its images). A folder gallery
   * is its folder, sized by the sum of its images (folderSizes: path -> bytes).
   * Galleries with neither (created by hand, no file) are not charted.
   */
  function extractGalleries(galleries, folderSizes, libPaths) {
    const entries = [];
    for (const g of galleries) {
      const images = Number(g.image_count) || 0;
      const zips = (g.files || []).filter(f => normalizePath(f.path));
      if (zips.length) {
        zips.forEach((f, i) => entries.push({
          path: normalizePath(f.path), size: Number(f.size) || 0,
          count: i === 0 ? 1 : 0, images: i === 0 ? images : 0,
        }));
      } else if (g.folder?.path) {
        const path = normalizePath(g.folder.path);
        entries.push({ path, size: folderSizes.get(path) || 0, count: 1, images, isFolder: true });
      }
    }
    // A folder gallery whose folder also holds other entries, or is a library
    // root, is moved one level down so that the folder stays a folder.
    const parents = new Set(libPaths);
    for (const e of entries) {
      let p = e.path;
      for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/')) {
        p = p.slice(0, i);
        if (parents.has(p)) break;
        parents.add(p);
      }
    }
    for (const e of entries) {
      if (e.isFolder && parents.has(e.path)) {
        e.linkPath = e.path;
        e.path = `${e.path}/${OWN_IMAGES_NAME}`;
      }
      delete e.isFolder;
    }
    return entries;
  }

  /**
   * Group files by directory at the current navigation level.
   *
   * @param {Array}       files        – [{path, size}]
   * @param {string[]}    libPaths     – normalised library root paths
   * @param {string|null} currentPath  – current drill-down path (null = root)
   * @returns {Array} [{label, fullPath, count, size, isLeaf}]
   *
   * At root level (currentPath === null):
   *   One bar per library path; files not matching any path → "Other".
   *
   * At any drill-down level:
   *   One bar per immediate subdirectory of currentPath.
   *   Files that live directly in currentPath (no further sub-dir)
   *   are grouped as a single non-drillable "(files in this folder)" bar.
   */
  function groupFiles(files, libPaths, currentPath) {
    const LEAF_SYM  = Symbol('leaf');
    const OTHER_SYM = Symbol('other');

    // Sort library paths longest-first so the most specific one matches first.
    const sortedLibs = [...libPaths].sort((a, b) => b.length - a.length);

    const groups = new Map(); // key → {count, size, fullPath, isLeaf}

    const upsert = (key, fullPath, isLeaf, entry, labelPath) => {
      if (!groups.has(key)) {
        groups.set(key, { count: 0, size: 0, images: 0, fullPath, isLeaf, labelPath });
      }
      const g = groups.get(key);
      g.count  += entry.count;
      g.size   += entry.size;
      g.images += entry.images;
    };

    for (const entry of files) {
      const { path } = entry;
      if (currentPath === null) {
        // ── Root level: group by library path ────────────────
        let matched = null;
        for (const lp of sortedLibs) {
          if (path === lp || path.startsWith(lp + '/')) { matched = lp; break; }
        }
        if (matched) {
          upsert(matched, matched, false, entry);
        } else {
          upsert(OTHER_SYM, null, true, entry);
        }
      } else {
        // ── Drill-down level: files under currentPath ─────────
        const prefix = currentPath + '/';
        if (!path.startsWith(prefix)) continue; // not under current dir

        const rest       = path.slice(prefix.length);
        const slashIdx   = rest.indexOf('/');

        if (slashIdx === -1) {
          // File is directly in currentPath — show it as an individual leaf bar
          upsert(path, entry.linkPath || path, true, entry, path);
        } else {
          // File is in a subdirectory
          const nextDir  = rest.slice(0, slashIdx);
          const fullPath = currentPath + '/' + nextDir;
          upsert(nextDir, fullPath, false, entry);
        }
      }
    }

    // Build result array with human-friendly labels
    return Array.from(groups.entries()).map(([key, data]) => {
      let label;
      if      (key === OTHER_SYM) label = 'Other (unmatched paths)';
      else if (currentPath === null) {
        label = normalizePath(String(key));
      } else if (data.isLeaf) {
        // Individual file: show filename only
        label = lastComponent(data.labelPath || data.fullPath || String(key));
      } else {
        label = String(key);
      }
      return {
        label, fullPath: data.fullPath, count: data.count, size: data.size,
        images: data.images, isLeaf: data.isLeaf,
      };
    });
  }

  // ============================================================
  // STYLES  (injected once into <head>)
  // ============================================================

  function injectStyles() {
    const STYLE_ID = `${PLUGIN_ID}-styles`;
    if (document.getElementById(STYLE_ID)) return;

    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
/* ===== File Distribution Chart Plugin ===== */

#${PLUGIN_ID}-overlay {
  position: fixed; inset: 0;
  background: rgba(0,0,0,.78);
  z-index: 9990;
  display: flex; align-items: center; justify-content: center;
  padding: 12px;
}
#${PLUGIN_ID}-modal {
  background: var(--bs-gray-dark, #2e3338);
  color: var(--bs-light, #f0f0f0);
  border-radius: 10px;
  box-shadow: 0 16px 56px rgba(0,0,0,.75);
  width: min(94vw, 1440px);
  height: min(92vh, 960px);
  max-width: 98vw; max-height: 98vh;
  display: flex; flex-direction: column;
  overflow: hidden;
  resize: both;
}

/* ── Header ── */
#${PLUGIN_ID}-header {
  display: flex; align-items: center; gap: 10px;
  padding: 11px 16px;
  border-bottom: 1px solid rgba(255,255,255,.1);
  background: var(--bs-gray-900, #1c1f22);
  flex-shrink: 0; flex-wrap: wrap;
}
#${PLUGIN_ID}-title {
  font-size: .975rem; font-weight: 700;
  color: var(--bs-info, #0dcaf0);
  white-space: nowrap;
}
#${PLUGIN_ID}-criterion-select {
  background: var(--bs-gray-700, #495057);
  color: var(--bs-light, #f0f0f0);
  border: 1px solid rgba(255,255,255,.2);
  border-radius: 5px;
  padding: 3px 10px; font-size: .85rem; cursor: pointer;
}
#${PLUGIN_ID}-criterion-select:focus { outline: none; border-color: var(--bs-info,#0dcaf0); }
#${PLUGIN_ID}-hdr-meta {
  font-size: .85rem; color: #cdd; font-weight: 500; margin-left: 2px;
}
#${PLUGIN_ID}-close-btn {
  margin-left: auto;
  background: none; border: none;
  color: var(--bs-gray-400, #9ba3ab);
  font-size: 1.55rem; line-height: 1;
  cursor: pointer; padding: 0 4px;
  transition: color .15s; flex-shrink: 0;
}
#${PLUGIN_ID}-close-btn:hover { color: #fff; }

/* ── Breadcrumb ── */
#${PLUGIN_ID}-breadcrumb {
  display: flex; align-items: center; flex-wrap: wrap; gap: 1px;
  padding: 6px 16px;
  background: var(--bs-gray-800, #25292d);
  border-bottom: 1px solid rgba(255,255,255,.07);
  font-size: .95rem; min-height: 36px;
  flex-shrink: 0;
}
.${PLUGIN_ID}-crumb-btn {
  background: none; border: none;
  color: var(--bs-info, #0dcaf0);
  cursor: pointer; padding: 1px 5px; border-radius: 3px;
  font-size: .95rem; max-width: 280px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  transition: background .1s;
}
.${PLUGIN_ID}-crumb-btn:hover { background: rgba(13,202,240,.14); text-decoration: underline; }
.${PLUGIN_ID}-crumb-sep { color: #556; padding: 0 1px; user-select: none; }
.${PLUGIN_ID}-crumb-current {
  color: #dde; font-weight: 500;
  max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 1px 5px;
}

/* ── Summary bar ── */
#${PLUGIN_ID}-summary {
  padding: 5px 16px;
  font-size: .92rem; color: #cdd; font-weight: 500;
  border-bottom: 1px solid rgba(255,255,255,.05);
  flex-shrink: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ── Chart scroll area ── */
#${PLUGIN_ID}-chart-area {
  flex: 1; overflow-y: auto; overflow-x: hidden;
  padding: 8px 16px 16px;
}
#${PLUGIN_ID}-chart-area::-webkit-scrollbar { width: 5px; }
#${PLUGIN_ID}-chart-area::-webkit-scrollbar-thumb {
  background: rgba(255,255,255,.14); border-radius: 3px;
}

/* ── Chart states ── */
.${PLUGIN_ID}-status {
  display: flex; align-items: center; justify-content: center;
  height: 200px; font-size: .9rem;
  color: var(--bs-gray-400,#9ba3ab); gap: 8px;
}
.${PLUGIN_ID}-error {
  padding: 20px; color: var(--bs-danger,#dc3545); font-size: .875rem;
}

/* ── SVG chart elements ── */
.${PLUGIN_ID}-row-bg { fill: transparent; }
.${PLUGIN_ID}-row-group { cursor: pointer; }
.${PLUGIN_ID}-row-group.is-leaf { cursor: default; }
.${PLUGIN_ID}-row-group:not(.is-leaf):hover .${PLUGIN_ID}-row-bg {
  fill: rgba(255,255,255,.045);
}
.${PLUGIN_ID}-bar-rect {
  fill: var(--bs-info, #0dcaf0); opacity: .72;
  transition: opacity .12s;
}
.${PLUGIN_ID}-row-group:not(.is-leaf):hover .${PLUGIN_ID}-bar-rect { opacity: 1; }
.${PLUGIN_ID}-row-group.is-leaf .${PLUGIN_ID}-bar-rect { fill: #ffc107; opacity: .5; }
.${PLUGIN_ID}-label-text {
  fill: #fff;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
.${PLUGIN_ID}-label-link {
  fill: #fff !important;
  pointer-events: all;
  cursor: pointer;
  text-decoration: underline;
  text-decoration-color: rgba(255,255,255,.25);
  transition: fill .12s;
}
.${PLUGIN_ID}-label-link:hover {
  fill: var(--bs-info, #0dcaf0) !important;
  text-decoration-color: rgba(13,202,240,.8);
}
.${PLUGIN_ID}-value-text {
  fill: #ffffff;
  font-size: 13px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  font-weight: 700;
  pointer-events: none;
}
.${PLUGIN_ID}-sub-text {
  fill: #c8dae4;
  font-size: 11px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  pointer-events: none;
}
.${PLUGIN_ID}-grid-line { stroke: rgba(255,255,255,.055); stroke-width: 1; }

/* ── Tooltip ── */
#${PLUGIN_ID}-tooltip {
  position: fixed;
  background: rgba(14,17,21,.96);
  color: #e0e8ef;
  border: 1px solid rgba(255,255,255,.11);
  padding: 8px 12px; border-radius: 6px;
  font-size: .78rem; line-height: 1.7;
  pointer-events: none; z-index: 10000;
  max-width: 420px; word-break: break-all;
  box-shadow: 0 6px 20px rgba(0,0,0,.55);
  display: none;
}

/* ── Filter tags ── */
#${PLUGIN_ID}-filter-bar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 5px;
  padding: 0 4px;
}
.${PLUGIN_ID}-filter-tag {
  display: inline-flex; align-items: center; gap: 4px;
  background: rgba(13,202,240,.13);
  border: 1px solid rgba(13,202,240,.3);
  color: var(--bs-info, #0dcaf0);
  border-radius: 20px;
  padding: 2px 9px;
  font-size: .73rem; white-space: nowrap;
}
.${PLUGIN_ID}-filter-tag-icon { opacity: .7; font-style: normal; }

/* ── Trigger button ── */
#${PLUGIN_ID}-trigger-btn {
  display: inline-flex; align-items: center; gap: 5px;
}
    `;
    document.head.appendChild(s);
  }

  // ============================================================
  // PLUGIN STATE
  // ============================================================

  let st = null;

  // Metrics offered per page kind: value -> header label
  const METRICS = {
    scenes:    { count: 'File Count', size: 'Total Size' },
    galleries: { count: 'Galleries', images: 'Images', size: 'Total Size' },
  };

  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  /** "3 files" / "1 gallery": the unit of the count metric. */
  function countText(n) {
    return st.kind === 'galleries' ? plural(n, 'gallery', 'galleries') : plural(n, 'file', 'files');
  }

  function resetState() {
    st = {
      isOpen:             false,
      kind:               pageKind() || 'scenes', // 'scenes' | 'galleries'
      criterion:          'count',   // a key of METRICS[kind]
      sortBy:             'metric',  // 'metric' | 'path'
      sortDir:            'desc',    // 'asc' | 'desc'
      breadcrumb:         [{ label: 'Library', path: null }],
      allFiles:           [],
      libPaths:           [],
      totalItems:         0,
      unchartedGalleries: 0,
      implicitEntityName: null,
    };
  }

  // ============================================================
  // MODAL CONSTRUCTION
  // ============================================================

  function buildModal() {
    // Remove stale elements
    document.getElementById(`${PLUGIN_ID}-overlay`)?.remove();
    document.getElementById(`${PLUGIN_ID}-tooltip`)?.remove();

    /* ── Overlay ── */
    const overlay = document.createElement('div');
    overlay.id = `${PLUGIN_ID}-overlay`;
    overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });

    /* ── Modal box ── */
    const modal = document.createElement('div');
    modal.id = `${PLUGIN_ID}-modal`;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'File Distribution Chart');

    /* ── Header ── */
    const header = document.createElement('div');
    header.id = `${PLUGIN_ID}-header`;

    const title = document.createElement('span');
    title.id = `${PLUGIN_ID}-title`;
    title.textContent = '📊 File Distribution';

    const sel = document.createElement('select');
    sel.id = `${PLUGIN_ID}-criterion-select`;
    sel.title = 'Sort bars by…';
    for (const [value, label] of Object.entries(METRICS[st.kind])) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }
    sel.value = st.criterion;
    sel.addEventListener('change', e => {
      st.criterion = e.target.value;
      st.sortBy    = 'metric';
      st.sortDir   = 'desc';
      refreshChart();
    });

    const meta = document.createElement('span');
    meta.id = `${PLUGIN_ID}-hdr-meta`;
    meta.textContent = '— loading…';

    const filterBar = document.createElement('div');
    filterBar.id = `${PLUGIN_ID}-filter-bar`;

    const closeBtn = document.createElement('button');
    closeBtn.id = `${PLUGIN_ID}-close-btn`;
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = '&times;';
    closeBtn.addEventListener('click', closeModal);

    header.append(title, sel, meta, filterBar, closeBtn);

    /* ── Breadcrumb nav ── */
    const breadcrumb = document.createElement('nav');
    breadcrumb.id = `${PLUGIN_ID}-breadcrumb`;
    breadcrumb.setAttribute('aria-label', 'Directory navigation');

    /* ── Summary line ── */
    const summary = document.createElement('div');
    summary.id = `${PLUGIN_ID}-summary`;
    summary.textContent = '\u00A0';

    /* ── Chart scroll area ── */
    const chartArea = document.createElement('div');
    chartArea.id = `${PLUGIN_ID}-chart-area`;

    modal.append(header, breadcrumb, summary, chartArea);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    /* ── Tooltip ── */
    const tt = document.createElement('div');
    tt.id = `${PLUGIN_ID}-tooltip`;
    document.body.appendChild(tt);
  }

  // ============================================================
  // BREADCRUMB RENDERING
  // ============================================================

  function renderBreadcrumb() {
    const nav = document.getElementById(`${PLUGIN_ID}-breadcrumb`);
    if (!nav) return;
    nav.innerHTML = '';

    st.breadcrumb.forEach((item, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = `${PLUGIN_ID}-crumb-sep`;
        sep.textContent = ' › ';
        nav.appendChild(sep);
      }
      const isLast = idx === st.breadcrumb.length - 1;
      if (isLast) {
        const span = document.createElement('span');
        span.className = `${PLUGIN_ID}-crumb-current`;
        span.title = item.path || 'Library root';
        span.textContent = item.label;
        nav.appendChild(span);
      } else {
        const btn = document.createElement('button');
        btn.className = `${PLUGIN_ID}-crumb-btn`;
        btn.title = item.path || 'Library root';
        btn.textContent = item.label;
        btn.addEventListener('click', () => navigateTo(idx));
        nav.appendChild(btn);
      }
    });
  }

  function navigateTo(idx) {
    st.breadcrumb = st.breadcrumb.slice(0, idx + 1);
    renderBreadcrumb();
    refreshChart();
  }

  function drillInto(item) {
    if (item.isLeaf || !item.fullPath) return;
    // First drill (from Library root): show the full path so it's unambiguous.
    // Deeper levels: show just the folder name to keep the breadcrumb readable.
    const label = st.breadcrumb.length === 1
      ? item.fullPath
      : lastComponent(item.fullPath);
    st.breadcrumb.push({ label, path: item.fullPath });
    renderBreadcrumb();
    refreshChart();
  }

  /**
   * Close the modal and navigate to /scenes (or /galleries) with the current filters
   * PLUS a new path criterion (INCLUDES <fullPath>).
   * Encodes the criterion in Stash v0.31 format: ( ) instead of { }.
   */
  function navigateToPathFilter(fullPath) {
    /** Encode one plain JS object as a Stash v0.31 c= URL segment. */
    const encodeC = obj =>
      encodeURIComponent(
        JSON.stringify(obj).replace(/\{/g, '(').replace(/\}/g, ')')
      )
        .replace(/%28/g, '(').replace(/%29/g, ')')
        .replace(/%3A/g, ':').replace(/%2C/g, ',')
        .replace(/%2F/g, '/');

    // Collect existing c= values, dropping any previous path criterion
    const params   = new URLSearchParams(window.location.search);
    const keepC    = params.getAll('c').filter(raw => {
      try {
        const p = JSON.parse(fixStashJson(raw));
        return (Array.isArray(p) ? p : [p]).every(c => c?.type !== 'path');
      } catch { return true; }
    });

    // When coming from /performers|studios|tags/<id>/scenes, carry the
    // implicit entity filter as an explicit c= so it survives on /scenes.
    const implicit = getImplicitFilter();
    if (implicit) {
      const alreadyPresent = keepC.some(raw => {
        try { return JSON.parse(fixStashJson(raw))?.type === implicit.type; }
        catch { return false; }
      });
      if (!alreadyPresent) {
        // Clone urlCriterion and inject the resolved entity name as label
        const uc = JSON.parse(JSON.stringify(implicit.urlCriterion));
        if (st.implicitEntityName && uc.value?.items?.[0]) {
          uc.value.items[0].label = st.implicitEntityName;
        }
        keepC.push(encodeC(uc));
      }
    }

    // Append the new path criterion — value wrapped in quotes so Stash
    // treats it as a literal phrase (handles spaces and special characters)
    keepC.push(encodeC({ type: 'path', modifier: 'INCLUDES', value: `"${fullPath}"` }));

    // Re-assemble non-c params (sortby, sortdir, perPage, q…)
    params.delete('c');
    const base = params.toString(); // e.g. "sortby=created_at&sortdir=desc&perPage=25"

    const cPart  = keepC.map(v => `c=${v}`).join('&');
    const search = [base, cPart].filter(Boolean).join('&');

    closeModal();
    window.location.href = `/${st.kind}?${search}`;
  }

  // ============================================================
  // SUMMARY LINE
  // ============================================================

  function renderSummary() {
    const el = document.getElementById(`${PLUGIN_ID}-summary`);
    if (!el) return;
    const cp = st.breadcrumb[st.breadcrumb.length - 1].path;
    const inView = cp === null
      ? st.allFiles
      : st.allFiles.filter(f => f.path.startsWith(cp + '/'));
    const totalSz = inView.reduce((a, f) => a + f.size, 0);
    const parts = st.kind === 'galleries'
      ? [
          plural(inView.reduce((a, f) => a + f.count, 0), 'gallery', 'galleries'),
          plural(inView.reduce((a, f) => a + f.images, 0), 'image', 'images'),
        ]
      : [
          plural(st.totalItems, 'scene', 'scenes'),
          plural(inView.length, 'file', 'files'),
        ];
    if (st.kind === 'galleries' && cp === null && st.unchartedGalleries > 0) {
      parts.push(`${plural(st.unchartedGalleries, 'gallery', 'galleries')} without file or folder not shown`);
    }
    parts.splice(2, 0, `${formatSize(totalSz)} total`);
    el.textContent = parts.join('  ·  ');
  }

  // ============================================================
  // CHART RENDERING  (SVG, horizontal bars)
  // ============================================================

  const LAY = {
    padTop: 30, padBottom: 14, padLeft: 8, padRight: 10,
    labelW: 250, valueW: 126,
    barH: 28, rowH: 40,
  };

  function refreshChart() {
    const area = document.getElementById(`${PLUGIN_ID}-chart-area`);
    if (!area) return;

    const cp     = st.breadcrumb[st.breadcrumb.length - 1].path;
    const groups = groupFiles(st.allFiles, st.libPaths, cp);

    renderSummary();
    drawBarChart(area, groups, st.criterion);
  }

  function drawBarChart(container, data, criterion) {
    container.innerHTML = '';

    if (!data.length) {
      const msg = document.createElement('div');
      msg.className = `${PLUGIN_ID}-status`;
      msg.textContent = 'No files found at this level.';
      container.appendChild(msg);
      return;
    }

    /* Sort by sortBy + sortDir */
    const dir  = st.sortDir === 'desc' ? 1 : -1;
    const rows = [...data].sort((a, b) => {
      if (st.sortBy === 'path') {
        const pa = (a.fullPath || a.label || '').toLowerCase();
        const pb = (b.fullPath || b.label || '').toLowerCase();
        return dir * pa.localeCompare(pb);
      }
      return dir * (b[st.criterion] - a[st.criterion]);
    });
    const maxVal = Math.max(...rows.map(r => r[st.criterion]), 1);

    const { padTop, padBottom, padLeft, padRight, labelW, valueW, barH, rowH } = LAY;
    const totalW   = (container.clientWidth || 900) - 2;
    const barAreaW = Math.max(80, totalW - padLeft - padRight - labelW - valueW);
    const svgH     = padTop + rows.length * rowH + padBottom;
    const barOriX  = padLeft + labelW;
    const valX     = barOriX + barAreaW + 8;
    const hdrY     = padTop - 9;  // vertical position for column headers

    const NS  = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width',  totalW);
    svg.setAttribute('height', svgH);
    svg.setAttribute('role',   'img');
    svg.setAttribute('aria-label', 'File distribution horizontal bar chart');

    /* ── Column headers ───────────────────────────────────────── */
    const arrowPath = d => d === 'desc' ? ' ▼' : ' ▲'; // ▼ = biggest first, ▲ = smallest first

    const makeHeader = (text, x, anchor, activeSortBy, defaultDir) => {
      const isActive = st.sortBy === activeSortBy;
      const hdr = document.createElementNS(NS, 'text');
      hdr.setAttribute('x',           x);
      hdr.setAttribute('y',           hdrY);
      hdr.setAttribute('text-anchor', anchor);
      hdr.setAttribute('font-size',   '11');
      hdr.setAttribute('font-weight', '600');
      hdr.setAttribute('font-family', '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
      hdr.setAttribute('cursor',      'pointer');
      hdr.setAttribute('fill',        isActive ? '#fff' : 'rgba(255,255,255,.45)');
      hdr.style.userSelect = 'none';
      hdr.textContent = isActive ? text + arrowPath(st.sortDir) : text;
      hdr.addEventListener('click', () => {
        if (st.sortBy === activeSortBy) {
          st.sortDir = st.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          st.sortBy  = activeSortBy;
          st.sortDir = defaultDir;
        }
        refreshChart();
      });
      return hdr;
    };

    // "Path" — right-aligned, same anchor as path labels
    svg.appendChild(makeHeader('Path', padLeft + labelW - 8, 'end', 'path', 'asc'));

    // Metric header — left-aligned at the start of the bar area
    const metricLabel = METRICS[st.kind][st.criterion];
    svg.appendChild(makeHeader(metricLabel, barOriX + 4, 'start', 'metric', 'desc'));

    /* Separator line under headers */
    const sep = document.createElementNS(NS, 'line');
    sep.setAttribute('x1', padLeft); sep.setAttribute('x2', totalW - padRight);
    sep.setAttribute('y1', padTop - 3); sep.setAttribute('y2', padTop - 3);
    sep.setAttribute('stroke', 'rgba(255,255,255,.12)'); sep.setAttribute('stroke-width', '1');
    svg.appendChild(sep);

    /* Subtle grid lines at 25 / 50 / 75 / 100 % */
    [0.25, 0.5, 0.75, 1.0].forEach(p => {
      const x = Math.round(barOriX + barAreaW * p);
      const l = document.createElementNS(NS, 'line');
      l.setAttribute('class', `${PLUGIN_ID}-grid-line`);
      l.setAttribute('x1', x); l.setAttribute('y1', padTop);
      l.setAttribute('x2', x); l.setAttribute('y2', svgH - padBottom);
      svg.appendChild(l);
    });

    const tt = document.getElementById(`${PLUGIN_ID}-tooltip`);
    const maxLabelChars = Math.floor((labelW - 18) / 7.1);

    rows.forEach((item, idx) => {
      const rowY  = padTop + idx * rowH;
      const barY  = rowY + (rowH - barH) / 2;
      const metric = st.criterion;   // a key of METRICS[st.kind]
      const val    = item[metric];
      const barW  = Math.max(4, (val / maxVal) * barAreaW);
      const valX  = barOriX + barW + 8;

      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', `${PLUGIN_ID}-row-group${item.isLeaf ? ' is-leaf' : ''}`);
      // Drill-down on the entire row (label uses stopPropagation to navigate instead)
      if (!item.isLeaf) {
        g.setAttribute('tabindex', '0');
        g.setAttribute('role',     'button');
        g.setAttribute('aria-label', `${item.label} — click to drill down`);
        g.style.cursor = 'pointer';
        g.addEventListener('click', () => drillInto(item));
        g.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drillInto(item); }
        });
      }
      const bg = document.createElementNS(NS, 'rect');
      bg.setAttribute('class', `${PLUGIN_ID}-row-bg`);
      bg.setAttribute('x', 0);       bg.setAttribute('y', rowY);
      bg.setAttribute('width', totalW); bg.setAttribute('height', rowH);

      /* Label — clickable link to path filter when fullPath is available */
      const canNavigate = !!item.fullPath;
      const lbl = document.createElementNS(NS, 'text');
      lbl.setAttribute('class', canNavigate
        ? `${PLUGIN_ID}-label-text ${PLUGIN_ID}-label-link`
        : `${PLUGIN_ID}-label-text`);
      lbl.setAttribute('font-size',   '13');
      lbl.setAttribute('x',           padLeft + labelW - 8);
      lbl.setAttribute('y',           barY + barH / 2);
      lbl.setAttribute('dy',          '0.35em');
      lbl.setAttribute('text-anchor', 'end');
      lbl.textContent = truncateEnd(item.label, maxLabelChars);
      if (canNavigate) {
        lbl.setAttribute('role',       'link');
        lbl.setAttribute('tabindex',   '0');
        lbl.setAttribute('aria-label', `Filter ${st.kind} to path: ${item.fullPath}`);
        lbl.addEventListener('click', e => {
          e.stopPropagation();
          navigateToPathFilter(item.fullPath);
        });
        lbl.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); navigateToPathFilter(item.fullPath); }
        });
      }

      /* Bar — click drills down (only for non-leaf items) */
      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('class',  `${PLUGIN_ID}-bar-rect`);
      rect.setAttribute('x',      barOriX);
      rect.setAttribute('y',      barY);
      rect.setAttribute('width',  barW);
      rect.setAttribute('height', barH);
      rect.setAttribute('rx',     3);

      /* Primary value (count or size) */
      const primaryTxt = metric === 'size'
        ? formatSize(item.size)
        : item[metric].toLocaleString();
      const v1 = document.createElementNS(NS, 'text');
      v1.setAttribute('class',     `${PLUGIN_ID}-value-text`);
      v1.setAttribute('font-size', '12');
      v1.setAttribute('x',         valX);
      v1.setAttribute('y',         barY + barH / 2 - 8);
      v1.setAttribute('dy',        '0.35em');
      v1.textContent = primaryTxt;

      /* Secondary value (the other metric) */
      const secTxt = metric === 'size'
        ? countText(item.count)
        : formatSize(item.size);
      const v2 = document.createElementNS(NS, 'text');
      v2.setAttribute('class',     `${PLUGIN_ID}-sub-text`);
      v2.setAttribute('font-size', '10');
      v2.setAttribute('x',         valX);
      v2.setAttribute('y',         barY + barH / 2 + 9);
      v2.textContent = secTxt;

      g.append(bg, lbl, rect, v1, v2);

      /* Tooltip — desktop hover + mobile tap-away */
      g.addEventListener('mouseenter', e => {
        if (!tt) return;
        const actions = [];
        if (!item.isLeaf) actions.push('<em style="color:#0dcaf0;font-size:.73em">▶ Click bar → drill down</em>');
        if (item.fullPath) actions.push(`<em style="color:#f0ad4e;font-size:.73em">🔗 Click label → filter ${st.kind} to this path</em>`);
        const countLine = st.kind === 'galleries'
          ? `<span style="color:#6c8a9a">Galleries:</span> ${item.count.toLocaleString()}<br>
             <span style="color:#6c8a9a">Images:</span> ${item.images.toLocaleString()}<br>`
          : `<span style="color:#6c8a9a">Files:</span> ${item.count.toLocaleString()}<br>`;
        tt.innerHTML = `
          <strong>${escHtml(item.label)}</strong><br>
          <span style="color:#6c8a9a">Path:</span> ${escHtml(item.fullPath || '—')}<br>
          ${countLine}
          <span style="color:#6c8a9a">Size:</span>  ${formatSize(item.size)}
          ${actions.length ? '<br>' + actions.join('<br>') : ''}
        `;
        tt.style.display = 'block';
        posTooltip(e);
      });
      g.addEventListener('mousemove',  posTooltip);
      g.addEventListener('mouseleave', () => { if (tt) tt.style.display = 'none'; });
      // On touch devices, hide tooltip on any touch outside the row
      g.addEventListener('touchend', () => { setTimeout(() => { if (tt) tt.style.display = 'none'; }, 400); });

      svg.appendChild(g);
    });

    container.appendChild(svg);

    // Dismiss tooltip when touching outside any bar row (mobile UX)
    container.addEventListener('touchstart', () => {
      const tt2 = document.getElementById(`${PLUGIN_ID}-tooltip`);
      if (tt2) tt2.style.display = 'none';
    }, { passive: true });

    // Responsive: redraw SVG when container width changes
    if (!container._fdcResizeObserver) {
      let resizeDebounce = null;
      container._fdcResizeObserver = new ResizeObserver(() => {
        clearTimeout(resizeDebounce);
        resizeDebounce = setTimeout(() => { if (st.isOpen) refreshChart(); }, 120);
      });
      container._fdcResizeObserver.observe(container);
    }
  }

  function posTooltip(e) {
    const tt = document.getElementById(`${PLUGIN_ID}-tooltip`);
    if (!tt || tt.style.display === 'none') return;
    const m = 16;
    let x = e.clientX + m, y = e.clientY - m;
    const w = tt.offsetWidth, h = tt.offsetHeight;
    if (x + w > window.innerWidth  - 8) x = e.clientX - w - m;
    if (y + h > window.innerHeight - 8) y = window.innerHeight - h - 8;
    tt.style.left = `${x}px`;
    tt.style.top  = `${y}px`;
  }

  // ============================================================
  // DATA LOADING
  // ============================================================

  /** All matching scenes in one request (per_page: -1, as before 1.3.0). */
  async function loadScenes(filter, sceneFilter, status) {
    const vars = { filter };
    if (sceneFilter) vars.scene_filter = sceneFilter;
    debug(`Query variables:`, JSON.stringify(vars));
    status('⏳ Fetching scene data (this may take a moment for large libraries)…');

    const { count, scenes } = (await gqlQuery(Q_SCENES, vars)).findScenes;
    debug(`Received ${scenes.length} / ${count} scenes`);
    st.totalItems = count;
    st.allFiles   = extractFiles(scenes);
    return count;
  }

  /** Fetches every page of a find query; returns the concatenated items. */
  async function fetchAllPages(query, vars, pick, onPage) {
    const items = [];
    for (let page = 1; ; page++) {
      const data = pick(await gqlQuery(query, {
        ...vars,
        filter: { ...vars.filter, page, per_page: PAGE_SIZE, sort: 'id', direction: 'ASC' },
      }));
      items.push(...data.list);
      onPage(items.length, data.count);
      if (data.list.length < PAGE_SIZE || items.length >= data.count) return items;
    }
  }

  /**
   * All matching galleries, then the images of the folder galleries among
   * them (path and size only) to size those folders.
   */
  async function loadGalleries(filter, galleryFilter, status) {
    const gVars = { filter };
    if (galleryFilter) gVars.gallery_filter = galleryFilter;
    debug(`Query variables:`, JSON.stringify(gVars));

    const galleries = await fetchAllPages(
      Q_GALLERIES, gVars,
      d => ({ list: d.findGalleries.galleries, count: d.findGalleries.count }),
      (n, total) => status(`⏳ Fetching galleries… ${n.toLocaleString()} / ${total.toLocaleString()}`),
    );

    const folderSizes = new Map();
    for (const g of galleries) {
      if (!(g.files || []).length && g.folder?.path) folderSizes.set(normalizePath(g.folder.path), 0);
    }
    if (folderSizes.size) {
      // The images of the same galleries that are folders: the page's own
      // gallery filter, restricted to non-zip galleries.
      const imageFilter = { galleries_filter: { ...(galleryFilter || {}), is_zip: false } };
      const images = await fetchAllPages(
        Q_IMAGE_FILES, { filter: {}, image_filter: imageFilter },
        d => ({ list: d.findImages.images, count: d.findImages.count }),
        (n, total) => status(
          `⏳ Sizing folder galleries… ${n.toLocaleString()} / ${total.toLocaleString()} images`),
      );
      for (const img of images) {
        for (const f of img.visual_files || []) {
          const p = normalizePath(f.path);
          const dir = p.slice(0, p.lastIndexOf('/'));
          // Only images stored in the gallery's own folder count towards it
          if (folderSizes.has(dir)) folderSizes.set(dir, folderSizes.get(dir) + (Number(f.size) || 0));
        }
      }
    }

    st.allFiles = extractGalleries(galleries, folderSizes, st.libPaths);
    st.totalItems = galleries.length;
    st.unchartedGalleries = galleries.filter(g => !(g.files || []).length && !g.folder?.path).length;
    debug(`Received ${galleries.length} galleries, ${folderSizes.size} folder galleries`);
    return galleries.length;
  }

  async function loadData() {
    const area = document.getElementById(`${PLUGIN_ID}-chart-area`);
    const meta = document.getElementById(`${PLUGIN_ID}-hdr-meta`);
    if (!area) return;

    const noun = st.kind === 'galleries' ? 'gallery' : 'scene';
    area.innerHTML = `<div class="${PLUGIN_ID}-status">⏳ Fetching ${noun} data…</div>`;

    try {
      /* 1 — Retrieve library root paths from Stash config */
      const cfgData = await gqlQuery(Q_CONFIG);
      const stashes = cfgData?.configuration?.general?.stashes || [];
      st.libPaths = stashes
        .map(s => normalizePath(s.path || s))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length); // most specific first

      debug(`Library paths:`, st.libPaths);

      /* 2 — Build GraphQL filter variables from the current URL */
      const { filter, listFilter, filterLabels } = parseURLFilter(st.kind);

      /* 2b — Resolve implicit entity name for badge (async, non-blocking) */
      const implicit = getImplicitFilter();
      if (implicit) {
        const queryMap = {
          performers: [Q_PERFORMER_NAME, d => d?.findPerformer?.name],
          studios:    [Q_STUDIO_NAME,    d => d?.findStudio?.name],
          tags:       [Q_TAG_NAME,       d => d?.findTag?.name],
        };
        const [q, extract] = queryMap[implicit.type] || [];
        if (q) {
          gqlQuery(q, { id: implicit.filter.value[0] })
            .then(d => {
              const name = extract(d);
              if (!name) return;
              st.implicitEntityName = name;  // store for navigateToPathFilter
              // Update the first badge (implicit) with the real name
              const bar = document.getElementById(`${PLUGIN_ID}-filter-bar`);
              const first = bar?.querySelector(`.${PLUGIN_ID}-filter-tag`);
              if (first) {
                const label = { performers: 'Performer', studios: 'Studio', tags: 'Tag' }[implicit.type];
                first.textContent = `${label}: ${name}`;
              }
            })
            .catch(() => {}); // name resolution is best-effort
        }
      }

      /* Show active filter badges in the header */
      const filterBar = document.getElementById(`${PLUGIN_ID}-filter-bar`);
      if (filterBar) {
        filterBar.innerHTML = '';
        if (filterLabels.length) {
          const icon = document.createElement('em');
          icon.className = `${PLUGIN_ID}-filter-tag-icon`;
          icon.textContent = '🔍';
          filterBar.appendChild(icon);
          filterLabels.forEach(lbl => {
            const tag = document.createElement('span');
            tag.className = `${PLUGIN_ID}-filter-tag`;
            tag.textContent = lbl;
            filterBar.appendChild(tag);
          });
        }
      }

      const status = text => {
        const el = area.querySelector(`.${PLUGIN_ID}-status`);
        if (el) el.textContent = text;
      };

      /* 3 — Fetch ALL matching items */
      const count = st.kind === 'galleries'
        ? await loadGalleries(filter, listFilter, status)
        : await loadScenes(filter, listFilter, status);

      debug(`Total chart entries: ${st.allFiles.length}`);

      if (meta) {
        meta.textContent = st.kind === 'galleries'
          ? plural(count, 'gallery', 'galleries')
          : plural(count, 'scene', 'scenes');
      }

      /* 4 — Render initial chart */
      renderBreadcrumb();
      refreshChart();

    } catch (err) {
      console.error(`${LOG} Error loading data:`, err);
      area.innerHTML = `
        <div class="${PLUGIN_ID}-error">
          <strong>❌ Failed to load data</strong><br>
          ${escHtml(err.message)}<br>
          <small style="color:#888">Check the browser console (F12) for details.</small>
        </div>`;
    }
  }

  // ============================================================
  // OPEN / CLOSE MODAL
  // ============================================================

  function onKeyDown(e) {
    if (e.key === 'Escape') closeModal();
  }

  function closeModal() {
    document.getElementById(`${PLUGIN_ID}-overlay`)?.remove();
    document.getElementById(`${PLUGIN_ID}-tooltip`)?.remove();
    document.removeEventListener('keydown', onKeyDown);
    if (st) st.isOpen = false;
  }

  async function openModal() {
    if (st?.isOpen) return;

    injectStyles();
    resetState();
    st.isOpen = true;

    buildModal();
    renderBreadcrumb();
    document.addEventListener('keydown', onKeyDown);

    await loadData();
  }

  // ============================================================
  // TOOLBAR BUTTON INJECTION
  // ============================================================

  /*
   * Stash is a React SPA; the toolbar renders asynchronously.
   * We try a wide cascade of CSS selectors (ordered from most
   * specific to most generic). If none match after several
   * retries, a floating button is shown as a guaranteed fallback.
   */
  const TOOLBAR_SELECTORS = [
    // v0.27+ structure
    '.scenes .filter-container .btn-group',
    '.scenes .filter-container .btn-toolbar',
    '.scenes .filter-container',
    // older structures
    '.filter-container .btn-group',
    '.filter-container .btn-toolbar',
    '.filter-container',
    '.scenes .top .btn-group',
    '.scenes .top',
    // last resort: any visible top bar on the scenes page
    '.scenes header',
    '.scenes .navbar',
    '.scenes > div:first-child',
    '.scenes > div',
  ];

  const BTN_INNER = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
         width="1em" height="1em" fill="currentColor" style="vertical-align:-.1em">
      <path d="M3 3v18h18V3H3zm4 14H5v-6h2v6zm4 0H9V7h2v10zm4
               0h-2v-4h2v4zm4 0h-2v-8h2v8z"/>
    </svg>
    <span style="margin-left:5px;font-size:.83em">Files</span>
  `;

  /** Try to inject into the scenes toolbar. Returns true on success. */
  function injectButton() {
    if (!isListPage()) return false;
    if (document.getElementById(`${PLUGIN_ID}-trigger-btn`)) return true;

    let toolbar = null;
    for (const sel of TOOLBAR_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) { toolbar = el; break; }
    }
    if (!toolbar) return false;

    // Use <a> so browsers offer "Open in new tab" on right-click.
    // href is kept fresh on mouseenter (SPA URL may change).
    const btn = document.createElement('a');
    btn.id        = `${PLUGIN_ID}-trigger-btn`;
    btn.className = 'btn btn-info';
    btn.style.cssText = 'font-weight:600;opacity:.92;cursor:pointer;text-decoration:none;';
    btn.title     = 'File Distribution Chart';
    btn.setAttribute('aria-label', 'Open File Distribution Chart');
    btn.innerHTML = BTN_INNER;

    // Keep href fresh so "open in new tab" always points to the current page + hash
    const refreshHref = () => {
      const u = new URL(window.location.href);
      u.hash  = 'file-distribution';
      btn.href = u.toString();
    };
    refreshHref();
    btn.addEventListener('mouseenter', refreshHref);

    // Left-click: open modal in-place (prevent navigation)
    btn.addEventListener('click', e => {
      e.preventDefault();
      openModal();
    });

    toolbar.appendChild(btn);
    debug(`Toolbar button injected.`);
    return true;
  }

  function removeButton() {
    document.getElementById(`${PLUGIN_ID}-trigger-btn`)?.remove();
  }

  // ============================================================
  // NAVIGATION DETECTION  (React SPA)
  // ============================================================

  function onNavigate() {
    if (isListPage()) {
      injectButton();
      checkHashAutoOpen();
    } else {
      removeButton();
    }
  }

  /** If the URL hash is #file-distribution, auto-open the modal. */
  function checkHashAutoOpen() {
    if (window.location.hash === '#file-distribution' && isListPage() && !st.isOpen) {
      setTimeout(openModal, 600);
    }
  }

  // ============================================================
  // INITIALISATION
  // ============================================================

  function init() {
    injectStyles();

    const origPush = history.pushState.bind(history);
    history.pushState = function (...args) {
      origPush(...args);
      setTimeout(onNavigate, 400);
    };
    window.addEventListener('popstate', () => setTimeout(onNavigate, 400));
    window.addEventListener('hashchange', () => checkHashAutoOpen());

    let debounce = null;
    const mo = new MutationObserver(() => {
      clearTimeout(debounce);
      debounce = setTimeout(() => { if (isListPage()) injectButton(); }, 200);
    });
    mo.observe(document.body, { childList: true, subtree: true });

    if (window.PluginApi?.Event) {
      window.PluginApi.Event.addEventListener('stash:location', () => {
        setTimeout(onNavigate, 400);
      });
      debug(`Using PluginApi navigation events.`);
    }

    if (isListPage()) {
      setTimeout(injectButton, 600);
      setTimeout(injectButton, 1400);
      setTimeout(injectButton, 3000);
      checkHashAutoOpen();
    }

    debug(`Plugin loaded — File Distribution Chart v1.3.0`);
  }

  /* Run after DOM is ready */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();