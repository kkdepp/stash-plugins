/**
 * Reads a zip archive from the browser with HTTP Range requests: the table of contents first, then only the
 * bytes of the files asked for. Nothing is extracted on the server.
 *
 *   const zip = await window.fileBrowserZip.open(read);
 *   zip.entries            // [{ name, size, mtime, reason }] files only; reason: why it cannot be read, or null
 *   await zip.read(entry, signal)          // content of a file, as a Uint8Array
 *   await zip.locate(entry, signal)        // [start, end) of the content in the archive, for a stored file
 *
 * read(start, end, signal): bytes [start, end) as { bytes: Uint8Array, total }; with start < 0, the last -start
 * bytes. `total` is the size of the archive.
 *
 * Supports stored (level 0) and deflated files, and ZIP64. Not supported: encryption, archives in several parts,
 * other compression methods.
 */
(function () {
  'use strict';

  const TAIL = 65557;                      // end record (22) + longest archive comment (65535)
  const MAX_DIRECTORY = 64 * 1024 * 1024;  // table of contents larger than this: refused
  const HEADER_SLACK = 1024;               // the local header can be longer than the central one tells
  const UTF8 = new TextDecoder('utf-8', { fatal: true });
  // Names without the UTF-8 flag that are not valid UTF-8 use the original PC character set
  const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

  const TEXT = {
    notZip: 'this file is not a valid zip archive, or it is damaged',
    parts: 'archives in several parts are not supported',
    tooBig: 'the table of contents of this archive is too large',
    encrypted: 'encrypted file',
    method: (n) => `compression method ${n} is not supported`,
    damaged: 'this file is damaged in the archive',
    noInflate: 'this browser cannot read compressed files in an archive',
  };

  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u64 = (view, at) => view.getUint32(at, true) + view.getUint32(at + 4, true) * 0x100000000;

  function decodeName(bytes) {
    try {
      return UTF8.decode(bytes);
    } catch {
      return Array.from(bytes, (b) => (b < 128 ? String.fromCharCode(b) : CP437[b - 128])).join('');
    }
  }

  /** "a\\b//./c" -> "a/b/c". */
  function cleanName(name) {
    return name.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.').join('/');
  }

  /** Table of contents records -> files. `shift`: bytes added in front of the archive. */
  function parseDirectory(bytes, shift) {
    const view = viewOf(bytes);
    const entries = [];
    let at = 0;
    while (at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50) {
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const time = view.getUint16(at + 12, true);
      const date = view.getUint16(at + 14, true);
      let packed = view.getUint32(at + 20, true);
      let size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      let offset = view.getUint32(at + 42, true);
      const nameEnd = at + 46 + nameLength;
      const extraEnd = nameEnd + extraLength;
      if (extraEnd > bytes.length) throw new Error(TEXT.notZip);
      let mtime = new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime() / 1000;
      for (let x = nameEnd; x + 4 <= extraEnd;) {
        const id = view.getUint16(x, true);
        const end = x + 4 + view.getUint16(x + 2, true);
        if (end > extraEnd) break;
        let p = x + 4;
        if (id === 0x0001) {                                  // ZIP64: only the values that did not fit
          const next = (value) => {
            if (value !== 0xffffffff || p + 8 > end) return value;
            p += 8;
            return u64(view, p - 8);
          };
          size = next(size);
          packed = next(packed);
          offset = next(offset);
        } else if (id === 0x5455 && end >= p + 5 && (view.getUint8(p) & 1)) {
          mtime = view.getInt32(p + 1, true);                 // exact time (the standard one has no time zone)
        }
        x = end;
      }
      const raw = decodeName(bytes.subarray(at + 46, nameEnd));
      const name = cleanName(raw);
      if (name && !/[\\/]$/.test(raw)) {
        const reason = flags & 1 ? TEXT.encrypted : method !== 0 && method !== 8 ? TEXT.method(method) : null;
        entries.push({ name, size, packed, method, mtime, reason, offset: offset + shift, headLength: 30 + nameLength + extraLength });
      }
      at = extraEnd + commentLength;
    }
    return entries;
  }

  async function readDirectory(read) {
    const { bytes: tail, total } = await read(-TAIL);
    const view = viewOf(tail);
    const tailStart = total - tail.length;
    // Its comment normally reaches the end of the file; a looser match only serves files with data added after
    const isEnd = (at) => view.getUint32(at, true) === 0x06054b50 && at + 22 + view.getUint16(at + 20, true);
    let end = -1;
    for (let at = tail.length - 22; at >= 0; at--) {
      const reach = isEnd(at);
      if (reach && reach <= tail.length && (end < 0 || reach === tail.length)) end = at;
      if (reach === tail.length) break;
    }
    if (end < 0) throw new Error(TEXT.notZip);
    let count = view.getUint16(end + 10, true);
    let size = view.getUint32(end + 12, true);
    let offset = view.getUint32(end + 16, true);
    let directoryEnd = tailStart + end;
    let disk = view.getUint16(end + 4, true);
    const locator = end - 20;
    if (locator >= 0 && view.getUint32(locator, true) === 0x07064b50) {
      // ZIP64: its end record normally sits just before the locator, so it is usually in the tail already
      const at = u64(view, locator + 8);
      const record = at >= tailStart && at + 56 <= total
        ? tail.subarray(at - tailStart, at - tailStart + 56) : (await read(at, at + 56)).bytes;
      const v = viewOf(record);
      if (record.length < 56 || v.getUint32(0, true) !== 0x06064b50) throw new Error(TEXT.notZip);
      disk = v.getUint32(16, true);
      count = u64(v, 32);
      size = u64(v, 40);
      offset = u64(v, 48);
      directoryEnd = at;
    }
    if (disk !== 0 && disk !== 0xffff) throw new Error(TEXT.parts);
    if (size > MAX_DIRECTORY) throw new Error(TEXT.tooBig);
    const start = directoryEnd - size;
    if (start < 0 || start < offset) throw new Error(TEXT.notZip);
    if (!size) return { entries: [], total };
    const bytes = start >= tailStart
      ? tail.subarray(start - tailStart, start - tailStart + size) : (await read(start, start + size)).bytes;
    const entries = parseDirectory(bytes, start - offset);
    if (count && !entries.length && viewOf(bytes).getUint32(0, true) !== 0x02014b50) throw new Error(TEXT.notZip);
    return { entries, total };
  }

  /** Decompress, never beyond the size the archive announces. */
  async function inflate(bytes, size) {
    if (typeof DecompressionStream === 'undefined') throw new Error(TEXT.noInflate);
    const out = new Uint8Array(size);
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let at = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (at + value.length > size) throw new Error(TEXT.damaged);
        out.set(value, at);
        at += value.length;
      }
    } catch {
      reader.cancel().catch(() => {});
      throw new Error(TEXT.damaged);
    }
    if (at !== size) throw new Error(TEXT.damaged);
    return out;
  }

  /** Where the content starts after a file's local header. */
  function dataStart(header) {
    const view = viewOf(header);
    if (header.length < 30 || view.getUint32(0, true) !== 0x04034b50) throw new Error(TEXT.damaged);
    return 30 + view.getUint16(26, true) + view.getUint16(28, true);
  }

  async function open(read) {
    const { entries, total } = await readDirectory(read);
    return {
      entries,
      async locate(entry, signal) {
        if (entry.reason) throw new Error(entry.reason);
        const { bytes } = await read(entry.offset, Math.min(total, entry.offset + 30), signal);
        const start = entry.offset + dataStart(bytes);
        if (entry.method !== 0 || entry.packed !== entry.size || start + entry.size > total) throw new Error(TEXT.damaged);
        return [start, start + entry.size];
      },
      async read(entry, signal) {
        if (entry.reason) throw new Error(entry.reason);
        // Header and data in one request; a second one only when the local header is unusually long
        const from = entry.offset;
        const guess = Math.min(total, from + entry.headLength + HEADER_SLACK + entry.packed);
        if (from + 30 > total) throw new Error(TEXT.damaged);
        let { bytes } = await read(from, guess, signal);
        const start = dataStart(bytes);
        if (from + start + entry.packed > total) throw new Error(TEXT.damaged);
        if (start + entry.packed > bytes.length) ({ bytes } = await read(from + start, from + start + entry.packed, signal));
        else bytes = bytes.subarray(start, start + entry.packed);
        if (bytes.length !== entry.packed) throw new Error(TEXT.damaged);
        if (entry.method === 8) return inflate(bytes, entry.size);
        if (entry.packed !== entry.size) throw new Error(TEXT.damaged);
        return bytes;
      },
    };
  }

  /** Content of one folder of the archive (prefix: '' or 'a/b/'), as rows like those of a real folder. */
  function listFolder(entries, prefix) {
    const folders = new Map();
    const files = [];
    entries.forEach((entry) => {
      if (!entry.name.startsWith(prefix)) return;
      const rest = entry.name.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash < 0) {
        files.push({ name: rest, dir: false, size: entry.size, mtime: entry.mtime, entry });
        return;
      }
      const name = rest.slice(0, slash);
      const folder = folders.get(name) || { name, dir: true, size: 0, mtime: null };
      folder.size += entry.size;
      if (entry.mtime > (folder.mtime || 0)) folder.mtime = entry.mtime;
      folders.set(name, folder);
    });
    return [...folders.values(), ...files];
  }

  window.fileBrowserZip = { open, listFolder };
})();
