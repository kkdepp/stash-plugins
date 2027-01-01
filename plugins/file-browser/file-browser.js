/**
 * File Browser — Stash plugin
 *
 * A page (route /file-browser, entry in the main menu) to browse the folders of the Stash library and preview
 * their videos and images. A zip / cbz archive opens like a folder. Read-only.
 *
 * - Folders are listed by the Python backend. A file is read through a temporary link of kkdepp_lib (media_links.py),
 *   served by Stash behind its login.
 * - An archive is read by the browser through one such link (zip-reader.js): only the parts needed are downloaded.
 * - Stash's Content-Security-Policy allows blob: addresses for videos but not for images, which use data: ones.
 * - Address: ?path=<folder>, or ?path=<archive>&in=<folder inside the archive>.
 */
(function () {
  'use strict';

  const PLUGIN_ID = 'file-browser';
  const ROUTE = '/file-browser';
  const MEDIA_URL = `/plugin/${PLUGIN_ID}/assets/media/`;
  const VIEW_KEYS = {                               // localStorage: list or thumbnails, for folders and for archives
    folder: `${PLUGIN_ID}.folderView`,
    archive: `${PLUGIN_ID}.archiveView`,
  };
  const COVER_PAGE = 250;                           // covers asked to Stash at a time
  const SORT_KEY = `${PLUGIN_ID}.sort`;             // localStorage: last sort, as "size:down"
  const NAMES_KEY = `${PLUGIN_ID}.names`;           // sessionStorage: name filter of each folder, by address
  const SIZE_KEY = `${PLUGIN_ID}.size.`;              // localStorage: size of the list and of the thumbnails
  const PLAYER_NEEDED = 3;                          // mediaPlayer.version

  const MB = 1024 * 1024;
  const PING_MS = 60000;
  const PAGE_ROWS = 500;                            // rows added to the page at a time
  const SIZES = {                                   // slider, for each view
    list: { min: 70, max: 200, step: 5, start: 100, unit: '%' },
    grid: { min: 40, max: 500, step: 10, start: 160, unit: 'px' },
  };
  const MIN_CAPTION = 70;                           // pixels: below, the name of a thumbnail is only in its tooltip
  const MIN_LISTING = 240;                          // pixels: on a smaller screen the whole page scrolls
  const THUMB_PIXELS = 512;
  const THUMB_PARALLEL = 4;
  const MAX_THUMB = 64 * MB;                        // larger images: no thumbnail, preview only
  const MAX_VIDEO = 1024 * MB;                      // a file of an archive is downloaded whole before it is shown
  const MAX_IMAGE = 128 * MB;
  const MAX_COMPRESSED = 256 * MB;                  // and a compressed one is decompressed in memory
  const STASH_BATCH = 100;                          // folders counted per GraphQL request

  const MIME = {
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  };
  const ARCHIVES = ['zip', 'cbz'];

  const TEXT = {
    title: 'File Browser',
    menu: 'Files',
    menuHelp: 'Browse the files of the library',
    library: 'Library',
    filterName: 'Filter by name',
    from: 'Modified from',
    to: 'to',
    min: 'Size from',
    max: 'to',
    mb: 'MB',
    inStash: 'In Stash',
    all: 'All',
    yes: 'Yes',
    no: 'No',
    clear: 'Clear filters',
    reload: 'Reload',
    list: 'List',
    thumbnails: 'Thumbnails',
    size: 'Display size',
    fps: (n) => `${n} fps`,
    columns: { name: 'Name', mtime: 'Date modified', size: 'Size', known: 'In Stash' },
    loading: 'Loading…',
    readingArchive: 'Reading the archive…',
    empty: 'Empty folder.',
    noMatch: 'Nothing matches the filters.',
    summary: (folders, files, bytes) => `${folders} folder${folders === 1 ? '' : 's'}, ${files} file${files === 1 ? '' : 's'}${files ? ` (${bytes})` : ''}`,
    measure: 'Measure',
    measureHelp: 'Compute the total size of this folder',
    partial: 'Partial total: some files could not be read, or measuring took too long',
    more: (n) => `Show ${n} more`,
    preview: 'Preview',
    checkFailed: 'Could not check Stash: ',
    failed: 'Error: ',
    noLib: 'This plugin needs the kkdepp_lib plugin 1.4.0 or later: install or update it, then reload the page.',
    tooLarge: (limit) => `this file is too large to be read from an archive (limit: ${limit})`,
    noRange: 'the server did not send the requested part of the archive',
    http: (status) => `the server answered ${status}`,
    unexpected: 'unexpected response from the plugin',
  };

  const api = window.PluginApi;
  if (!api?.React || !api.register?.route || !api.patch?.before) {
    console.warn(`[${PLUGIN_ID}] This version of Stash has no PluginApi.register.route: plugin not started.`);
    return;
  }
  const { React } = api;
  const h = React.createElement;
  const { useState, useEffect, useLayoutEffect, useMemo, useRef } = React;
  const { Bootstrap, ReactRouterDOM, FontAwesomeSolid: Icons, ReactFontAwesome } = api.libraries;
  const icon = (name) => h(ReactFontAwesome.FontAwesomeIcon, { icon: Icons[name], fixedWidth: true });

  // ── Server ─────────────────────────────────────────────────────────────────

  async function gql(query, variables) {
    const response = await fetch('/graphql', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const result = await response.json().catch(() => null);
    if (result?.errors?.length) throw new Error(result.errors.map((e) => e.message).join('; '));
    if (!result?.data) throw new Error(TEXT.http(response.status));
    return result.data;
  }

  /** Run an action of the backend. */
  async function call(args) {
    const data = await gql('mutation ($id: ID!, $args: Map) { runPluginOperation(plugin_id: $id, args: $args) }', { id: PLUGIN_ID, args });
    const result = data.runPluginOperation;
    if (!result || typeof result !== 'object') throw new Error(TEXT.unexpected);
    if (result.error) throw new Error(result.error);
    return result;
  }

  const quiet = (promise) => promise.catch(() => {});       // housekeeping: the backend's own cleanup catches up

  // ── Archives ───────────────────────────────────────────────────────────────

  /** An open archive: keeps its temporary link alive until close(). */
  function openArchive(path) {
    let link = null;             // promise of the link's name
    let closed = false;
    const unlink = (promise) => promise && quiet(promise.then((name) => call({ action: 'unlink', name })));
    const getLink = () => {
      if (closed) return Promise.reject(new DOMException('closed', 'AbortError'));
      if (!link) {
        const mine = call({ action: 'link', path }).then((r) => r.name);
        link = mine;
        mine.catch(() => { if (link === mine) link = null; });
      }
      return link;
    };
    const timer = setInterval(() => link && quiet(link.then((name) => call({ action: 'ping', name }))), PING_MS);

    /** Bytes [start, end), or the last -start bytes, as a Response. */
    async function request(start, end, signal) {
      for (let attempt = 0; ; attempt++) {
        const used = getLink();
        const name = await used;
        const response = await fetch(MEDIA_URL + encodeURIComponent(name), {
          credentials: 'same-origin', cache: 'no-store', signal,
          headers: { Range: start < 0 ? `bytes=${start}` : `bytes=${start}-${end - 1}` },
        });
        // The link may have expired, for instance after the computer was asleep: make a new one, once
        if (response.status === 404 && attempt === 0) {
          if (link === used) link = null;
          continue;
        }
        if (response.status !== 206) {
          response.body?.cancel();
          throw new Error(response.ok ? TEXT.noRange : TEXT.http(response.status));
        }
        return response;
      }
    }

    async function read(start, end, signal) {
      const response = await request(start, end, signal);
      const total = Number((response.headers.get('Content-Range') || '').split('/')[1]);
      if (!total) throw new Error(TEXT.noRange);
      return { bytes: new Uint8Array(await response.arrayBuffer()), total };
    }

    const zip = window.fileBrowserZip.open(read);
    return {
      entries: zip.then((z) => z.entries),
      /** [start, end) of an uncompressed file in the archive. */
      locate: async (entry, signal) => (await zip).locate(entry, signal),
      /** A file of the archive as a Blob the browser can show. */
      async blob(entry, signal) {
        const z = await zip;
        const type = MIME[extension(entry.name)] || 'application/octet-stream';
        const limit = !type.startsWith('video/') ? MAX_IMAGE : entry.method === 0 ? MAX_VIDEO : MAX_COMPRESSED;
        if (entry.size > limit) throw new Error(TEXT.tooLarge(formatBytes(limit)));
        if (entry.method === 0 && entry.size > 16 * MB) {
          // Large file: straight into a Blob, which the browser can keep on disk
          const [start, end] = await z.locate(entry, signal);
          return (await (await request(start, end, signal)).blob()).slice(0, entry.size, type);
        }
        return new Blob([await z.read(entry, signal)], { type });
      },
      close() {
        closed = true;
        clearInterval(timer);
        unlink(link);
        link = null;
      },
    };
  }

  // ── Rows ───────────────────────────────────────────────────────────────────

  function extension(name) {
    const dot = name.lastIndexOf('.');
    return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  }

  const join = (folder, name) => `${folder.replace(/\/+$/, '')}/${name}`;
  const baseName = (path) => path.replace(/\/+$/, '').split('/').pop() || path;

  function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let unit = 0;
    let value = bytes;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    return `${unit ? value.toFixed(value < 10 ? 2 : 1) : value} ${units[unit]}`;
  }

  /** What the page needs to know of an entry. path: as Stash names it, also inside an archive. */
  function toRow(entry, path, inArchive) {
    const ext = entry.dir ? '' : extension(entry.name);
    return {
      ...entry,
      path,
      archive: !entry.dir && !inArchive && ARCHIVES.includes(ext),
      kind: MIME[ext] ? MIME[ext].split('/')[0] : null,
    };
  }

  const collator = new window.Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  /** Folders first; unknown values last. */
  function sortRows(rows, { key, down }, valueOf) {
    const sign = down ? -1 : 1;
    return rows.slice().sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      if (key !== 'name') {
        const va = valueOf(a, key);
        const vb = valueOf(b, key);
        if (va == null || vb == null) {
          if (va != null) return -1;
          if (vb != null) return 1;
        } else if (va !== vb) return va < vb ? -sign : sign;
      }
      const order = collator.compare(a.name, b.name);
      return key === 'name' ? sign * order : order;
    });
  }

  const NO_FILTERS = { from: '', to: '', min: '', max: '', known: '' };

  /** A value not known yet never hides a row: the folder would look emptier than it is. */
  function filterRows(rows, name, filters, valueOf) {
    const text = name.trim().toLowerCase();
    const day = (value, end) => (value ? new Date(`${value}T${end ? '23:59:59.999' : '00:00:00'}`).getTime() / 1000 : null);
    const from = day(filters.from, false);
    const to = day(filters.to, true);
    const min = filters.min === '' ? null : Number(filters.min) * MB;
    const max = filters.max === '' ? null : Number(filters.max) * MB;
    return rows.filter((row) => {
      if (text && !row.name.toLowerCase().includes(text)) return false;
      const mtime = valueOf(row, 'mtime');
      const size = valueOf(row, 'size');
      const known = valueOf(row, 'known');
      return !((from != null && mtime != null && mtime < from) || (to != null && mtime != null && mtime > to) ||
        (min != null && size != null && size < min) || (max != null && size != null && size > max) ||
        (filters.known && known != null && known !== (filters.known === 'yes')));
    });
  }

  // ── In Stash ───────────────────────────────────────────────────────────────
  // Stash files the images of an archive under a folder that has the archive's path, so the same queries work there.

  const CONTENT = ['scene_count', 'image_count', 'gallery_count'];

  /** File filter: `where`, and used by a scene, an image or (only the archive itself) a gallery. */
  function usedFiles(where, counts) {
    return counts.reduceRight((rest, count) =>
      `{${where}, ${count}: {value: 0, modifier: GREATER_THAN}${rest ? `, OR: ${rest}` : ''}}`, '');
  }

  const under = (id, depth) => `parent_folder: {value: [${JSON.stringify(id)}], modifier: INCLUDES, depth: ${depth}}`;

  /** Folders by path. Not findFolder(path:), which answers an error for an unknown folder. EQUALS ignores case. */
  async function findFolders(paths, fields) {
    const found = new Map();
    for (let i = 0; i < paths.length; i += STASH_BATCH) {
      const part = paths.slice(i, i + STASH_BATCH);
      const data = await gql(`{${part.map((path, k) => `f${k}: findFolders(folder_filter: {path: {value: ${JSON.stringify(path)}, modifier: EQUALS}}, filter: {per_page: -1}) {folders {id path ${fields}}}`).join(' ')}}`);
      part.forEach((path, k) => {
        const folder = data[`f${k}`].folders.find((f) => f.path === path);
        if (folder) found.set(path, folder);
      });
    }
    return found;
  }

  /** Tell which rows Stash knows, through report({ path: true | false, ... }), as the answers come. */
  async function checkStash(folder, rows, cancelled, report) {
    const tell = (list, value) => report(Object.fromEntries(list.map((row) => [row.path, value(row)])));
    const dirs = rows.filter((row) => row.dir);
    const files = rows.filter((row) => !row.dir);
    const ids = new Map();
    if (folder) {
      const self = (await findFolders([folder], 'sub_folders {id path}')).get(folder);
      if (cancelled()) return;
      if (!self) { tell(rows, () => false); return; }
      self.sub_folders.forEach((f) => ids.set(f.path, f.id));
      if (files.length) {
        const data = await gql(`{findFiles(file_filter: ${usedFiles(under(self.id, 0), CONTENT)}, filter: {per_page: -1}) {files {path}}}`);
        if (cancelled()) return;
        const known = new Set(data.findFiles.files.map((f) => f.path));
        tell(files, (row) => known.has(row.path));
      }
    } else {
      (await findFolders(dirs.map((row) => row.path), '')).forEach((f, path) => ids.set(path, f.id));
      if (cancelled()) return;
    }
    tell(dirs.filter((row) => !ids.has(row.path)), () => false);
    const counted = dirs.filter((row) => ids.has(row.path));
    for (let i = 0; i < counted.length; i += STASH_BATCH) {
      const part = counted.slice(i, i + STASH_BATCH);
      const data = await gql(`{${part.map((row, k) => `c${k}: findFiles(file_filter: ${usedFiles(under(ids.get(row.path), -1), CONTENT)}, filter: {per_page: 0}) {count}`).join(' ')}}`);
      if (cancelled()) return;
      report(Object.fromEntries(part.map((row, k) => [row.path, data[`c${k}`].count > 0])));
    }
  }

  // What Stash already has for each kind of file, so that no thumbnail is made from a video
  const COVERS = [
    { has: (row) => row.kind === 'video', field: 'findScenes', filter: 'scene_filter', items: 'scenes', cover: 'screenshot', files: 'files {path}' },
    { has: (row) => row.kind === 'image', field: 'findImages', filter: 'image_filter', items: 'images', cover: 'thumbnail', files: 'files: visual_files {... on ImageFile {path} ... on VideoFile {path}}' },
    { has: (row) => row.archive, field: 'findGalleries', filter: 'gallery_filter', items: 'galleries', cover: 'cover', files: 'files {path}' },
  ];

  /** Addresses of the covers Stash has for the files of a folder, through report({ path: address | null, ... }). */
  async function findCovers(folder, rows, cancelled, report) {
    const wanted = COVERS.map((type) => ({ ...type, rows: rows.filter((row) => !row.dir && type.has(row)) })).filter((type) => type.rows.length);
    if (!wanted.length) return;
    const self = (await findFolders([folder], '')).get(folder);
    for (const type of wanted) {
      const left = new Set(type.rows.map((row) => row.path));
      for (let page = 1; self && left.size; page++) {
        if (cancelled()) return;
        const data = await gql(`{${type.field}(${type.filter}: {files_filter: {${under(self.id, 0)}}}, filter: {per_page: ${COVER_PAGE}, page: ${page}, sort: "id", direction: ASC}) {items: ${type.items} {paths {${type.cover}} ${type.files}}}}`);
        const { items } = data[type.field];
        const found = {};
        items.forEach((item) => item.files.forEach(({ path }) => {
          const address = item.paths[type.cover];
          if (!address || !left.delete(path)) return;
          const url = new URL(address, window.location.href);
          found[path] = url.pathname + url.search;          // same address as the page, whatever Stash thinks its own is
        }));
        if (cancelled()) return;
        report(found);
        if (items.length < COVER_PAGE) break;
      }
      if (cancelled()) return;
      report(Object.fromEntries([...left].map((path) => [path, null])));
    }
  }

  // ── Preview ────────────────────────────────────────────────────────────────

  const dataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  /** Real format of an image, from its first bytes: the extension can be wrong. */
  function imageFormat(bytes) {
    const text = String.fromCharCode(...bytes.slice(0, 16));
    if (text.startsWith('\xff\xd8')) return 'JPEG';
    if (text.startsWith('\x89PNG')) return 'PNG';
    if (text.startsWith('GIF8')) return 'GIF';
    if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'WebP';
    if (/^ftyp(avif|avis|mif1)/.test(text.slice(4))) return 'AVIF';
    return null;
  }

  const describe = (codec, width, height, fps) =>
    [codec, width && height ? `${width} × ${height}` : null, fps ? TEXT.fps(fps) : null].filter(Boolean).join('  ·  ');

  /** Once the browser knows the dimensions, or has given up on the file. */
  const settled = (media, event) => new Promise((resolve) => {
    if (media.naturalWidth || media.videoWidth) { resolve(); return; }
    [event, 'error'].forEach((name) => media.addEventListener(name, resolve, { once: true }));
  });

  /** head: () => promise of the first bytes. */
  async function imageDetails(media, head) {
    const [bytes] = await Promise.all([head().catch(() => []), settled(media, 'load')]);
    return describe(imageFormat(bytes), media.naturalWidth, media.naturalHeight);
  }

  /** where: () => promise of the arguments of the backend's probe. */
  async function videoDetails(media, where) {
    const [video] = await Promise.all([
      where().then((args) => call({ action: 'probe', ...args })).then((r) => r.video).catch(() => ({})),
      settled(media, 'loadedmetadata'),
    ]);
    // The browser's dimensions take the rotation of the video into account
    return describe(video.codec?.toUpperCase(), media.videoWidth || video.width, media.videoHeight || video.height, video.fps);
  }

  /** Open the player of kkdepp_lib on `row`, with the other files on screen before and after it. */
  function preview(rows, row, archive, archivePath) {
    const player = window.stashPluginsShared?.mediaPlayer;
    const items = rows.filter((r) => r.kind && !r.entry?.reason).map((r) => ({ name: r.name, path: r.path, kind: r.kind, row: r }));
    const index = Math.max(0, items.findIndex((item) => item.row === row));
    if (!archive) {
      player.open({
        items, index,
        load: async (item) => {
          const { name } = await call({ action: 'link', path: item.path });
          return { url: MEDIA_URL + encodeURIComponent(name), handle: name };
        },
        release: (name) => quiet(call({ action: 'unlink', name })),
        keepAlive: (name) => quiet(call({ action: 'ping', name })),
        details: (item, media) => (item.kind === 'video' ? videoDetails(media, async () => ({ path: item.path }))
          : imageDetails(media, async () => {
            const response = await fetch(media.src, { credentials: 'same-origin', headers: { Range: 'bytes=0-31' } });
            if (response.status !== 206) { response.body?.cancel(); return []; }
            return new Uint8Array(await response.arrayBuffer());
          })),
      });
      return;
    }
    const reads = new Map();                 // item -> { blob: promise, stop }, the shown one and the next
    const start = (item) => {
      if (!reads.has(item)) {
        const control = new AbortController();
        const blob = archive.blob(item.row.entry, control.signal);
        reads.set(item, { blob, stop: () => control.abort() });
        blob.catch(() => reads.delete(item));
      }
      return reads.get(item).blob;
    };
    player.open({
      items, index,
      load: async (item) => {
        const next = items[items.indexOf(item) + 1];
        [...reads.keys()].filter((i) => i !== item && i !== next).forEach((i) => { reads.get(i).stop(); reads.delete(i); });
        const blob = await start(item);
        const url = item.kind === 'image' ? await dataUrl(blob) : URL.createObjectURL(blob);
        if (next?.kind === 'image') quiet(start(next));        // read ahead
        return { url, handle: url };
      },
      release: (url) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); },
      details: (item, media) => {
        const { entry } = item.row;
        if (item.kind === 'image') {
          return imageDetails(media, async () => new Uint8Array(await (await start(item)).slice(0, 32).arrayBuffer()));
        }
        return videoDetails(media, async () => {
          const [from, end] = await archive.locate(entry);        // fails for a compressed video: dimensions only
          return { path: archivePath, start: from, end };
        });
      },
      cancel: (item) => { reads.get(item)?.stop(); reads.delete(item); },
    });
  }

  // ── Thumbnails ─────────────────────────────────────────────────────────────

  const waiting = [];
  let running = 0;

  /** Run at most THUMB_PARALLEL tasks at a time. Returns a function that gives up the task. */
  function enqueue(task) {
    const control = new AbortController();
    const job = () => task(control.signal);
    waiting.push(job);
    pump();
    return () => {
      const at = waiting.indexOf(job);
      if (at >= 0) waiting.splice(at, 1);
      control.abort();
    };
  }

  function pump() {
    while (running < THUMB_PARALLEL && waiting.length) {
      running++;
      waiting.shift()().finally(() => { running--; pump(); });
    }
  }

  /** Address of a small copy, so that a page of thumbnails does not keep all the original images in memory. */
  async function shrink(blob) {
    const image = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, THUMB_PIXELS / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/webp', 0.8);
    } finally {
      image.close();
    }
  }

  /** Resolves once the browser has the image. */
  const loaded = (url, signal) => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(url);
    image.onerror = reject;
    signal.addEventListener('abort', () => { image.src = ''; reject(signal.reason); }, { once: true });
    image.src = url;
  });

  /** An image file of a folder, through a temporary link. */
  async function fileBlob(path, signal) {
    const { name } = await call({ action: 'link', path });
    try {
      const response = await fetch(MEDIA_URL + encodeURIComponent(name), { credentials: 'same-origin', cache: 'no-store', signal });
      if (!response.ok) throw new Error(TEXT.http(response.status));
      return await response.blob();
    } finally {
      quiet(call({ action: 'unlink', name }));
    }
  }

  /** cover: address of the image Stash has for this file, null if none, undefined when not known yet. */
  function Thumbnail({ archive, row, cover }) {
    const box = useRef(null);
    const [url, setUrl] = useState(null);
    const readable = row.kind === 'image' && !row.entry?.reason && row.size <= MAX_THUMB;
    const possible = archive ? readable : Boolean(cover) || (cover === null && readable);
    useEffect(() => {
      if (!possible) return undefined;
      let stop = null;
      let gone = false;
      const observer = new IntersectionObserver((seen) => {
        const visible = seen[seen.length - 1].isIntersecting;
        if (visible && !stop) {
          stop = enqueue(async (signal) => {
            try {
              const small = cover ? await loaded(cover, signal)
                : await shrink(await (archive ? archive.blob(row.entry, signal) : fileBlob(row.path, signal)));
              if (gone) return;
              observer.disconnect();
              setUrl(small);
            } catch { /* unreadable image: the icon stays */ }
          });
        } else if (!visible && stop) {          // scrolled past before it was ready
          stop();
          stop = null;
        }
      }, { root: box.current.closest('.fbrowser-listing'), rootMargin: '300px' });
      observer.observe(box.current);
      return () => {
        gone = true;
        observer.disconnect();
        if (stop) stop();
      };
    }, [archive, row.entry, row.path, cover, possible]);
    return h('span', { ref: box, className: 'fbrowser-thumb' }, url ? h('img', { src: url, alt: '' }) : icon(rowIcon(row)));
  }

  // ── Page ───────────────────────────────────────────────────────────────────

  function rowIcon(row) {
    if (row.dir) return 'faFolder';
    if (row.archive) return 'faFileZipper';
    return row.kind === 'video' ? 'faFileVideo' : row.kind === 'image' ? 'faFileImage' : 'faFile';
  }

  function address(path, inside) {
    const query = new URLSearchParams();
    if (path) query.set('path', path);
    if (inside != null) query.set('in', inside);
    const text = query.toString();
    return ROUTE + (text ? `?${text}` : '');
  }

  /** Link of the breadcrumb: marked, because it brings back the name filter of a folder, unlike the other links. */
  const crumbLink = (to) => ({ pathname: ROUTE, search: to.slice(ROUTE.length), state: { fromCrumb: true } });

  function Breadcrumb({ roots, path, inside }) {
    const crumbs = [{ label: TEXT.library, to: address('') }];
    if (path) {
      const root = roots.filter((r) => path === r || path.startsWith(join(r, ''))).sort((a, b) => b.length - a.length)[0];
      if (root) crumbs.push({ label: root, to: address(root) });
      let at = root || '';
      path.slice(at.length).split('/').filter(Boolean).forEach((part) => {
        at = join(at, part);
        crumbs.push({ label: part, to: address(at, inside != null && at === path ? '' : null) });
      });
      let folder = '';
      (inside || '').split('/').filter(Boolean).forEach((part) => {
        folder += `${part}/`;
        crumbs.push({ label: part, to: address(path, folder) });
      });
    }
    return h('nav', { className: 'fbrowser-crumbs', 'aria-label': 'Breadcrumb' }, crumbs.map((crumb, i) =>
      h(React.Fragment, { key: i },
        i > 0 && h('span', { className: 'text-muted' }, '/'),
        i === crumbs.length - 1 ? h('strong', { 'aria-current': 'page' }, crumb.label) : h(ReactRouterDOM.Link, { to: crumbLink(crumb.to) }, crumb.label))));
  }

  function Filters({ name, setName, filters, setFilters }) {
    const input = (key, type, props) => h(Bootstrap.Form.Control, {
      size: 'sm', type, value: filters[key], onChange: (e) => setFilters({ ...filters, [key]: e.target.value }), ...props,
    });
    const active = name || Object.values(filters).some(Boolean);
    return h('div', { className: 'fbrowser-bar' },
      h(Bootstrap.Form.Control, {
        size: 'sm', className: 'fbrowser-name', placeholder: TEXT.filterName, 'aria-label': TEXT.filterName,
        value: name, onChange: (e) => setName(e.target.value),
      }),
      h('label', null, TEXT.from, input('from', 'date')),
      h('label', null, TEXT.to, input('to', 'date')),
      h('label', null, TEXT.min, input('min', 'number', { min: 0, className: 'fbrowser-size' })),
      h('label', null, TEXT.max, input('max', 'number', { min: 0, className: 'fbrowser-size' }), TEXT.mb),
      h('label', null, TEXT.inStash, h(Bootstrap.Form.Control, {
        as: 'select', size: 'sm', value: filters.known, onChange: (e) => setFilters({ ...filters, known: e.target.value }),
      }, h('option', { value: '' }, TEXT.all), h('option', { value: 'yes' }, TEXT.yes), h('option', { value: 'no' }, TEXT.no))),
      h(Bootstrap.Button, {
        size: 'sm', variant: 'secondary', disabled: !active, onClick: () => { setName(''); setFilters(NO_FILTERS); },
      }, TEXT.clear));
  }

  /** A folder or an archive is a link (it can open in a tab), a playable file a button. */
  function Target({ row, to, onPreview, className, children }) {
    if (to) return h(ReactRouterDOM.Link, { to, className }, children);
    if (row.kind && !row.entry?.reason) {
      return h('button', { type: 'button', className: `btn btn-link ${className}`, title: TEXT.preview, onClick: () => onPreview(row) }, children);
    }
    return h('span', { className, title: row.entry?.reason || undefined }, children);
  }

  const Spinner = () => h(Bootstrap.Spinner, { animation: 'border', size: 'sm', role: 'status' });

  function FolderSize({ row, size, onMeasure }) {
    if (size?.loading) return h(Spinner);
    if (size?.error) return h('span', { className: 'text-warning', title: size.error }, '?');
    if (size) return h('span', { title: size.complete ? undefined : TEXT.partial }, `${size.complete ? '' : '≥ '}${formatBytes(size.bytes)}`);
    if (row.size != null) return formatBytes(row.size);
    return row.dir ? h('button', { type: 'button', className: 'btn btn-link fbrowser-measure', title: TEXT.measureHelp, onClick: () => onMeasure(row) }, TEXT.measure) : null;
  }

  function Table({ rows, target, sort, setSort, sizes, onMeasure, known, checking }) {
    const header = (key) => h('th', {
      key, className: `fbrowser-${key}`, 'aria-sort': sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined,
    }, h('button', {
      type: 'button', className: 'btn btn-link', onClick: () => setSort({ key, down: sort.key === key ? !sort.down : key !== 'name' }),
    }, TEXT.columns[key], sort.key === key && (sort.down ? ' ▼' : ' ▲')));
    return h('table', { className: 'table table-sm fbrowser-table' },
      h('thead', null, h('tr', null, Object.keys(TEXT.columns).map(header))),
      h('tbody', null, rows.map((row) => h('tr', { key: `${row.dir}${row.path}` },
        h('td', { className: 'fbrowser-name' }, target(row, 'fbrowser-target', icon(rowIcon(row)), h('span', null, row.name))),
        h('td', { className: 'fbrowser-mtime' }, row.mtime ? new Date(row.mtime * 1000).toLocaleString() : ''),
        h('td', { className: 'fbrowser-size' }, h(FolderSize, { row, size: sizes[row.path], onMeasure })),
        h('td', { className: 'fbrowser-known' }, known[row.path] == null ? (checking ? h(Spinner) : '') : known[row.path] ? TEXT.yes : TEXT.no)))));
  }

  function Grid({ rows, target, archive, covers, captions }) {
    return h('div', { className: 'fbrowser-grid' }, rows.map((row) => h('div', { key: `${row.dir}${row.path}`, className: 'fbrowser-tile', title: row.name },
      target(row, 'fbrowser-target',
        row.dir ? h('span', { className: 'fbrowser-thumb' }, icon('faFolder')) : h(Thumbnail, { archive, row, cover: covers[row.path] }),
        h('span', { className: captions ? 'fbrowser-caption' : 'sr-only' }, (row.archive || row.kind === 'video') && icon(rowIcon(row)), row.name)))));
  }

  function savedView(place) {
    let view = null;
    try { view = localStorage.getItem(VIEW_KEYS[place]); } catch { /* not remembered */ }
    return view === 'list' || view === 'grid' ? view : place === 'archive' ? 'grid' : 'list';
  }

  function savedSort() {
    let text = null;
    try { text = localStorage.getItem(SORT_KEY); } catch { /* not remembered */ }
    const [key, direction] = (text || '').split(':');
    return Object.keys(TEXT.columns).includes(key) ? { key, down: direction === 'down' } : { key: 'name', down: false };
  }

  function savedNames() {
    try {
      const names = JSON.parse(sessionStorage.getItem(NAMES_KEY));
      return Object.fromEntries(Object.entries(names || {}).filter(([, name]) => typeof name === 'string'));
    } catch { return {}; }
  }

  function savedSize(view) {
    const { min, max, start } = SIZES[view];
    let size = NaN;
    try { size = parseInt(localStorage.getItem(SIZE_KEY + view), 10); } catch { /* not remembered */ }
    return size >= min && size <= max ? size : start;
  }

  /** Height left on the screen for the page, so that only the listing scrolls. */
  function useScreenHeight(box) {
    const [height, setHeight] = useState(null);
    useLayoutEffect(() => {
      const measure = () => {
        if (!box.current) return;
        const top = box.current.getBoundingClientRect().top + window.scrollY;
        const bottom = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;     // navigation bar on phones
        setHeight(Math.floor(window.innerHeight - top - bottom));
      };
      measure();
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }, []);
    return height;
  }

  function BrowserPage() {
    const location = ReactRouterDOM.useLocation();
    const history = ReactRouterDOM.useHistory();
    const query = new URLSearchParams(location.search);
    const path = query.get('path') || '';
    const inside = path && query.has('in') ? query.get('in').replace(/([^/])$/, '$1/') : null;   // null: a real folder
    const inArchive = inside != null;

    const [reloads, setReloads] = useState(0);
    const [content, setContent] = useState(null);         // { source, roots, entries, archive } or { source, error }
    const [roots, setRoots] = useState([]);
    const [names, setNames] = useState(savedNames);       // name filter of each folder, for a return to it
    const here = address(path, inside);
    const name = names[here] || '';
    const [filters, setFilters] = useState(NO_FILTERS);
    const [sort, setSort] = useState(savedSort);
    const [views, setViews] = useState(() => ({ folder: savedView('folder'), archive: savedView('archive') }));
    const place = inArchive ? 'archive' : 'folder';
    const shape = views[place];                           // list or grid
    const [itemSizes, setItemSizes] = useState(() => ({ list: savedSize('list'), grid: savedSize('grid') }));
    const [limit, setLimit] = useState(PAGE_ROWS);
    const pageBox = useRef(null);
    const listing = useRef(null);
    const height = useScreenHeight(pageBox);
    const [sizes, setSizes] = useState({});
    const [known, setKnown] = useState({});
    const [covers, setCovers] = useState({});
    const [check, setCheck] = useState({ busy: false, error: null });

    const libraryOk = window.stashPluginsShared?.mediaPlayer?.version >= PLAYER_NEEDED;
    const source = `${inArchive ? 'archive' : 'folder'}:${path}:${reloads}`;

    useLayoutEffect(() => {              // undone before the next page sets its own title
      const before = document.title;
      // Stash sets its own title shortly after a page change
      const set = () => { if (document.title !== TEXT.title) document.title = TEXT.title; };
      const observer = new MutationObserver(set);
      observer.observe(document.head, { childList: true, subtree: true, characterData: true });
      set();
      return () => { observer.disconnect(); document.title = before; };
    }, []);

    // Read the folder, or the archive (once: its folders are all in its table of contents)
    useEffect(() => {
      let gone = false;
      const done = (result) => { if (!gone) setContent({ source, ...result }); };
      const failed = (e) => done({ error: e.message });
      let archive = null;
      if (inArchive) {
        archive = openArchive(path);
        archive.entries.then((entries) => done({ entries, archive }), failed);
        call({ action: 'roots' }).then((r) => { if (!gone) setRoots(r.roots); }, () => {});
      } else {
        call(path ? { action: 'list', path } : { action: 'roots' }).then((r) => {
          if (gone) return;
          setRoots(r.roots);
          done({ entries: path ? r.entries : r.roots.map((root) => ({ path: root, name: root, dir: true, mtime: null, size: null })) });
        }, failed);
      }
      return () => { gone = true; if (archive) archive.close(); };
    }, [source]);

    useLayoutEffect(() => {              // opened by a link (listing, menu), not a return (breadcrumb, Back, refresh): no name filter
      if (history.action !== 'POP' && !location.state?.fromCrumb) setName('');
    }, [path, inside]);
    useEffect(() => { setLimit(PAGE_ROWS); if (listing.current) listing.current.scrollTop = 0; }, [path, inside]);
    useEffect(() => { setSizes({}); }, [reloads]);

    const current = content?.source === source ? content : null;      // not the previous folder's
    const rows = useMemo(() => {
      if (!current?.entries) return [];
      if (!inArchive) return current.entries.map((e) => toRow(e, e.path, false));
      return window.fileBrowserZip.listFolder(current.entries, inside).map((e) => toRow(e, join(path, inside + e.name), true));
    }, [current, inside]);

    useEffect(() => {
      setKnown({});
      setCheck({ busy: rows.length > 0, error: null });
      if (!rows.length) return undefined;
      let gone = false;
      const folder = inArchive ? join(path, inside).replace(/\/+$/, '') : path === '/' ? path : path.replace(/\/+$/, '');
      checkStash(folder, rows, () => gone, (part) => setKnown((old) => ({ ...old, ...part }))).then(
        () => { if (!gone) setCheck({ busy: false, error: null }); },
        (e) => { if (!gone) setCheck({ busy: false, error: e.message }); });
      return () => { gone = true; };
    }, [rows]);

    // Covers: only for thumbnails on screen, and none inside an archive, whose images are read from the archive
    useEffect(() => {
      setCovers({});
      if (inArchive || shape !== 'grid' || !path || !rows.length) return undefined;
      let gone = false;
      findCovers(path === '/' ? path : path.replace(/\/+$/, ''), rows, () => gone, (part) => setCovers((old) => ({ ...old, ...part })))
        .catch(() => { /* the icons stay */ });
      return () => { gone = true; };
    }, [rows, shape]);

    const valueOf = (row, key) => (key === 'known' ? known[row.path] : key === 'size' ? row.size ?? sizes[row.path]?.bytes : row[key]);
    const shown = useMemo(() => sortRows(filterRows(rows, name, filters, valueOf), sort, valueOf), [rows, name, filters, sort, sizes, known]);

    const measure = (row) => {
      const set = (value) => setSizes((old) => ({ ...old, [row.path]: value }));
      set({ loading: true });
      call({ action: 'size', path: row.path }).then((r) => set(r.size), (e) => set({ error: e.message }));
    };
    const setName = (text) => {
      const next = { ...names, [here]: text };
      if (!text) delete next[here];
      setNames(next);
      try { sessionStorage.setItem(NAMES_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
    };
    const changeSort = (next) => {
      setSort(next);
      try { localStorage.setItem(SORT_KEY, `${next.key}:${next.down ? 'down' : 'up'}`); } catch { /* not remembered */ }
    };
    const changeView = (next) => {
      setViews((old) => ({ ...old, [place]: next }));
      try { localStorage.setItem(VIEW_KEYS[place], next); } catch { /* not remembered */ }
    };
    const range = SIZES[shape];
    const changeSize = (e) => {
      const size = Number(e.target.value);
      setItemSizes((old) => ({ ...old, [shape]: size }));
      try { localStorage.setItem(SIZE_KEY + shape, size); } catch { /* not remembered */ }
    };
    const target = (row, className, ...children) => h(Target, {
      row, className,
      to: row.dir ? (inArchive ? address(path, `${inside}${row.name}/`) : address(row.path)) : row.archive ? address(row.path, '') : null,
      onPreview: (r) => preview(shown, r, current.archive, path),
    }, ...children);

    if (!libraryOk) return h('div', { className: 'fbrowser-page' }, h('p', { className: 'text-warning' }, TEXT.noLib));

    const files = shown.filter((row) => !row.dir);
    const page = shown.slice(0, limit);
    return h('div', { className: 'fbrowser-page', ref: pageBox, style: height ? { height } : undefined },
      h(Breadcrumb, { roots, path, inside }),
      h(Filters, { name, setName, filters, setFilters }),
      h('div', { className: 'fbrowser-bar' },
        h('span', { role: 'status' }, current?.error ? '' : !current ? (inArchive ? TEXT.readingArchive : TEXT.loading)
          : TEXT.summary(shown.length - files.length, files.length, formatBytes(files.reduce((sum, row) => sum + (row.size || 0), 0)))),
        h(Bootstrap.Button, { size: 'sm', variant: 'secondary', onClick: () => setReloads((n) => n + 1) }, TEXT.reload),
        h(Bootstrap.ButtonGroup, { size: 'sm' }, [['list', TEXT.list], ['grid', TEXT.thumbnails]].map(([key, label]) =>
          h(Bootstrap.Button, { key, variant: 'secondary', active: shape === key, 'aria-pressed': shape === key, onClick: () => changeView(key) }, label))),
        h('label', { className: 'fbrowser-slider' }, TEXT.size,
          h('input', { type: 'range', min: range.min, max: range.max, step: range.step, value: itemSizes[shape], onChange: changeSize, 'aria-valuetext': `${itemSizes[shape]}${range.unit}` }))),
      current?.error && h('p', { className: 'text-danger', role: 'alert' }, TEXT.failed + current.error),
      check.error && h('p', { className: 'text-warning' }, TEXT.checkFailed + check.error),
      h('div', {
        ref: listing, className: 'fbrowser-listing',
        style: { minHeight: MIN_LISTING, '--fbrowser-size': shape === 'grid' ? `${itemSizes.grid}px` : itemSizes.list / 100 },
      },
      !current && h(Spinner),
      current?.entries && !shown.length && h('p', { className: 'text-muted' }, rows.length ? TEXT.noMatch : TEXT.empty),
      page.length > 0 && (shape === 'grid'
        ? h(Grid, { rows: page, target, archive: current.archive, covers, captions: itemSizes.grid >= MIN_CAPTION })
        : h(Table, { rows: page, target, sort, setSort: changeSort, sizes, onMeasure: measure, known, checking: check.busy })),
      shown.length > limit && h(Bootstrap.Button, { variant: 'secondary', onClick: () => setLimit(limit + PAGE_ROWS) },
        TEXT.more(Math.min(PAGE_ROWS, shown.length - limit)))));
  }

  api.register.route(ROUTE, BrowserPage);
  // Same markup as Stash's own entries (Scenes, Images...), which use a component plugins cannot reach
  function MenuItem() {
    const history = ReactRouterDOM.useHistory();
    const active = ReactRouterDOM.useLocation().pathname === ROUTE;
    const open = (e) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;      // new tab or window: the browser's job
      e.preventDefault();
      history.push(ROUTE);
    };
    return h(Bootstrap.Nav.Link, { eventKey: ROUTE, as: 'div', className: 'col-4 col-sm-3 col-md-2 col-lg-auto' },
      h(Bootstrap.Button, {
        href: ROUTE, onClick: open, title: TEXT.menuHelp, active,
        className: 'minimal p-4 p-xl-2 d-flex d-xl-inline-block flex-column justify-content-between align-items-center',
      },
      h(ReactFontAwesome.FontAwesomeIcon, { icon: Icons.faFolderOpen, className: 'fa-icon nav-menu-icon d-block d-xl-inline mb-2 mb-xl-0' }),
      h('span', null, TEXT.menu)));
  }
  api.patch.before('MainNavBar.MenuItems', (props) => [{
    ...props,
    children: h(React.Fragment, null, props.children, h(MenuItem)),
  }]);
  window.fileBrowser = { sortRows, filterRows, formatBytes, usedFiles, imageFormat, describe };
})();
