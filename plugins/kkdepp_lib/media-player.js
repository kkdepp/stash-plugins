/**
 * Shared media player (ES5) — a preview modal for videos and images, shipped by the kkdepp_lib
 * library plugin. A plugin using it lists kkdepp_lib under ui.requires so this file loads first.
 *
 * The plugin gives the files and how to get a URL for each one; the player only shows them:
 *
 *   window.stashPluginsShared.mediaPlayer.open({
 *     items: [{ name: 'clip.mp4', path: '/library/clip.mp4', kind: 'video' | 'image' }, ...],
 *     index: 0,                                  // item shown first
 *     load: function (item) {},                  // -> Promise of { url, handle } or { error }
 *     release: function (handle) {},             // the item is not shown any more
 *     keepAlive: function (handle) {},           // called every minute while it is shown
 *     cancel: function (item) {},                // (version 2) left before load() answered: stop loading it
 *     details: function (item, media) {}         // (version 3) -> Promise of a line of text about the file (codec...);
 *                                                // media: its <img> or <video>, just added to the page
 *   });
 *
 * Plays what the browser can decode, as is: no transcoding, no fallback. Previous / Next,
 * arrow keys (when the video does not have the focus), Page Up / Page Down, Esc to close.
 * Images zoom with the mouse wheel or two fingers, and move by dragging (version 4).
 * Older plugins shipped their own copy of this file: the highest version stays installed.
 */
(function () {
  'use strict';

  var VERSION = 4;
  var NS = window.stashPluginsShared = window.stashPluginsShared || {};
  if (NS.mediaPlayer && NS.mediaPlayer.version >= VERSION) return;

  var KEEP_ALIVE_MS = 60000;
  var MAX_ZOOM = 8;        // times the size on screen; more for an image with more pixels than that
  var DRAG_PIXELS = 4;     // a smaller movement is a click
  var TEXT = {
    loading: 'Preparing the preview…',
    prev: 'Previous',
    next: 'Next',
    close: 'Close (Esc)',
    unsupported: 'Your browser cannot play this file: its format or codec is not supported. ' +
      'The preview only plays what the browser can decode, without conversion.',
    unreadable: 'The file could not be read.',
    imageError: 'The image could not be shown.',
    failed: 'Preview not available: '
  };

  var CSS = [
    '.smp-ov{position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.88);display:flex;flex-direction:column}',
    '.smp-hdr{display:flex;align-items:center;gap:12px;padding:10px 16px;color:#e0e4f0;font:14px system-ui,sans-serif}',
    '.smp-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}',
    '.smp-count{color:#8b93b0;font-size:12px;white-space:nowrap}',
    '.smp-btn{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);color:#e0e4f0;border-radius:6px;',
    'padding:6px 12px;font-size:13px;cursor:pointer;white-space:nowrap}',
    '.smp-btn:hover:not(:disabled){background:rgba(255,255,255,.16)}',
    '.smp-btn:disabled{opacity:.35;cursor:default}',
    '.smp-x{font-size:22px;line-height:1;padding:2px 10px}',
    '.smp-stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:0 12px}',
    '.smp-stage video,.smp-stage img{max-width:100%;max-height:100%;object-fit:contain;background:#000;outline:none}',
    '.smp-zoom{overflow:hidden;touch-action:none}',
    '.smp-zoom img{user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}',
    '.smp-msg{color:#e0e4f0;font:14px system-ui,sans-serif;max-width:560px;text-align:center;line-height:1.5}',
    '.smp-msg.err{color:#f0a830}',
    '.smp-info{color:#e0e4f0;font:13px system-ui,sans-serif;padding:8px 16px 0;text-align:center;min-height:26px;box-sizing:border-box}',
    '.smp-path{color:#8b93b0;font:11px monospace;padding:8px 16px 12px;word-break:break-all;text-align:center}',
    '@media (max-width:700px){.smp-hdr{padding:8px 10px;gap:8px}.smp-stage{padding:0}.smp-btn{padding:6px 9px}}'
  ].join('');

  var cur = null;          // the open player

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function injectCss() {
    if (document.getElementById('smp-style')) return;
    var st = document.createElement('style');
    st.id = 'smp-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function releaseCurrent(p) {
    if (p.timer) { clearInterval(p.timer); p.timer = null; }
    if (p.loading) {
      var left = p.loading;
      p.loading = null;
      if (p.opts.cancel) p.opts.cancel(left);
    }
    var stage = p.el.querySelector('.smp-stage');
    var v = stage && stage.querySelector('video');
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }   // stop the download before the link goes
    if (p.handle != null) {
      try { p.opts.release(p.handle); } catch (e) { /* the plugin's own cleanup catches up */ }
      p.handle = null;
    }
  }

  function message(p, text, isError) {
    p.el.querySelector('.smp-stage').innerHTML = '<div class="smp-msg' + (isError ? ' err' : '') + '">' + esc(text) + '</div>';
  }

  function show(p, i) {
    var items = p.opts.items;
    if (i < 0 || i >= items.length) return;
    p.dragged = false;
    releaseCurrent(p);
    p.index = i;
    var item = items[i];
    var seq = ++p.seq;
    p.el.querySelector('.smp-name').textContent = item.name || '';
    p.el.querySelector('.smp-count').textContent = (i + 1) + ' / ' + items.length;
    p.el.querySelector('.smp-path').textContent = item.path || '';
    var info = p.el.querySelector('.smp-info');
    info.textContent = '';
    p.el.querySelector('.smp-prev').disabled = i === 0;
    p.el.querySelector('.smp-next').disabled = i === items.length - 1;
    message(p, TEXT.loading, false);
    p.loading = item;
    Promise.resolve(p.opts.load(item)).then(function (res) {
      res = res || {};
      if (cur === p && seq === p.seq) p.loading = null;
      if (cur !== p || seq !== p.seq) {           // closed or moved on meanwhile
        if (res.handle != null) p.opts.release(res.handle);
        return;
      }
      if (!res.url) { message(p, TEXT.failed + (res.error || 'unknown error'), true); return; }
      p.handle = res.handle;
      if (p.opts.keepAlive && res.handle != null) {
        p.timer = setInterval(function () { p.opts.keepAlive(res.handle); }, KEEP_ALIVE_MS);
      }
      var stage = p.el.querySelector('.smp-stage');
      var media;
      if (item.kind === 'image') {
        media = document.createElement('img');
        media.alt = item.name || '';
        media.onerror = function () { if (seq === p.seq) message(p, TEXT.imageError, true); };
      } else {
        media = document.createElement('video');
        media.controls = true;
        media.autoplay = true;
        media.setAttribute('playsinline', '');
        media.onerror = function () {
          if (seq !== p.seq) return;
          var code = media.error && media.error.code;
          message(p, code === 2 ? TEXT.unreadable : TEXT.unsupported, true);   // 2 = network, 3/4 = decode / format
        };
      }
      media.src = res.url;
      stage.innerHTML = '';
      stage.appendChild(item.kind === 'image' ? zoomable(p, media) : media);
      if (media.focus) media.focus();
      if (p.opts.details) {
        Promise.resolve(p.opts.details(item, media)).then(function (text) {
          if (cur === p && seq === p.seq) info.textContent = text || '';
        }, function () { /* no details: the file is still shown */ });
      }
    }, function (e) {
      if (cur !== p || seq !== p.seq) return;
      p.loading = null;
      message(p, TEXT.failed + (e && e.message ? e.message : e), true);
    });
  }

  /** Wheel, two fingers and dragging on an image. The listeners go with the stage's zoom layer, at the next file. */
  function zoomable(p, img) {
    var box = document.createElement('div');
    box.className = 'smp-stage smp-zoom';
    box.style.cssText = 'align-self:stretch;padding:0;min-width:0';
    box.appendChild(img);
    img.draggable = false;
    var scale = 1, x = 0, y = 0;
    var fingers = {};                // pointerId -> last position
    var start = null;                // where the gesture began

    function apply() {
      // No empty space beside an image larger than the stage; a smaller one stays centred
      var mx = Math.max(0, (img.offsetWidth * scale - box.clientWidth) / 2);
      var my = Math.max(0, (img.offsetHeight * scale - box.clientHeight) / 2);
      x = Math.max(-mx, Math.min(mx, x));
      y = Math.max(-my, Math.min(my, y));
      img.style.transform = scale === 1 ? '' : 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      box.style.cursor = mx || my ? 'grab' : '';
    }

    /** Zoom by `factor`, keeping the point of the image under (cx, cy) in place. */
    function zoom(factor, cx, cy) {
      var r = box.getBoundingClientRect();
      var max = Math.max(MAX_ZOOM, img.offsetWidth ? 2 * img.naturalWidth / img.offsetWidth : 0);
      var next = Math.max(1, Math.min(max, scale * factor));
      var px = cx - r.left - r.width / 2;
      var py = cy - r.top - r.height / 2;
      x = px - (px - x) * next / scale;
      y = py - (py - y) * next / scale;
      scale = next;
      apply();
    }

    function middle() {
      var ids = Object.keys(fingers);
      var a = fingers[ids[0]], b = fingers[ids[1]] || a;
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2)) };
    }

    box.addEventListener('wheel', function (e) {
      e.preventDefault();
      var pixels = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
      // ctrlKey: two fingers on a touchpad, which send small steps
      zoom(Math.exp(-Math.max(-200, Math.min(200, pixels)) * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY);
    }, { passive: false });

    box.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!Object.keys(fingers).length) start = { x: e.clientX, y: e.clientY };
      if (Object.keys(fingers).length >= 2) return;
      fingers[e.pointerId] = { x: e.clientX, y: e.clientY };
    });
    box.addEventListener('pointermove', function (e) {
      if (!fingers[e.pointerId]) return;
      var two = Object.keys(fingers).length === 2;
      if (!p.dragged) {
        if (!two && Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) < DRAG_PIXELS) return;
        p.dragged = true;
      }
      try { box.setPointerCapture(e.pointerId); } catch (err) { /* already lifted */ }
      var before = middle();
      fingers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var after = middle();
      x += after.x - before.x;
      y += after.y - before.y;
      if (two && before.gap > 0) zoom(after.gap / before.gap, after.x, after.y);
      else apply();
    });
    ['pointerup', 'pointercancel'].forEach(function (name) {
      box.addEventListener(name, function (e) { delete fingers[e.pointerId]; });
    });
    return box;
  }

  function onKey(e) {
    var p = cur;
    if (!p) return;
    var inVideo = e.target && e.target.tagName === 'VIDEO';
    var k = e.key;
    if (k === 'Escape') close();
    else if (k === 'PageDown' || (k === 'ArrowRight' && !inVideo)) show(p, p.index + 1);
    else if (k === 'PageUp' || (k === 'ArrowLeft' && !inVideo)) show(p, p.index - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();       // the dialogs behind the player do not see these keys
  }

  function close() {
    var p = cur;
    if (!p) return;
    releaseCurrent(p);
    cur = null;
    document.removeEventListener('keydown', onKey, true);
    if (p.el.parentNode) p.el.parentNode.removeChild(p.el);
  }

  function open(opts) {
    if (!opts || !opts.items || !opts.items.length || typeof opts.load !== 'function') return;
    close();
    injectCss();
    opts.release = opts.release || function () {};
    var el = document.createElement('div');
    el.className = 'smp-ov';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML =
      '<div class="smp-hdr">' +
        '<button class="smp-btn smp-prev" title="' + TEXT.prev + ' (Page Up)">&#8249; ' + TEXT.prev + '</button>' +
        '<div class="smp-name"></div><div class="smp-count"></div>' +
        '<button class="smp-btn smp-next" title="' + TEXT.next + ' (Page Down)">' + TEXT.next + ' &#8250;</button>' +
        '<button class="smp-btn smp-x" title="' + TEXT.close + '" aria-label="' + TEXT.close + '">&times;</button>' +
      '</div>' +
      '<div class="smp-stage"></div>' +
      (opts.details ? '<div class="smp-info" role="status"></div>' : '<div class="smp-info" hidden></div>') +
      '<div class="smp-path"></div>';
    var p = { el: el, opts: opts, index: -1, seq: 0, loading: null, handle: null, timer: null };
    el.querySelector('.smp-prev').onclick = function () { show(p, p.index - 1); };
    el.querySelector('.smp-next').onclick = function () { show(p, p.index + 1); };
    el.querySelector('.smp-x').onclick = close;
    el.addEventListener('pointerdown', function (e) { if (e.isPrimary) p.dragged = false; }, true);
    el.onclick = function (e) {
      if (p.dragged) { p.dragged = false; return; }        // end of a move or a zoom, not a click
      if (e.target === el || e.target.classList.contains('smp-stage')) close();
    };
    document.body.appendChild(el);
    document.addEventListener('keydown', onKey, true);
    cur = p;
    show(p, Math.max(0, Math.min(opts.index || 0, opts.items.length - 1)));
  }

  NS.mediaPlayer = { version: VERSION, open: open, close: close };
})();
