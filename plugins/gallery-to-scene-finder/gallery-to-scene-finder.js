/*
 * GalleryToSceneFinder (UI): a "Find scene" button on a gallery's Edit tab and a "Find scenes…" entry in the
 * galleries list menu (for the selected galleries). Both open a review dialog fed by this plugin's backend
 * (runPluginOperation, relative /graphql, the user's session). Nothing is written before "Apply".
 */
(function () {
  "use strict";

  var PLUGIN_ID = "gallery-to-scene-finder";
  var DEBUG = false;
  var BATCH = 5;          // galleries per backend call while searching
  var NS = "gtsf";

  var S = {
    findButton: "Find scene",
    listOperation: "Find scenes…",
    title: "Find scenes for galleries",
    searching: "Searching",
    applying: "Applying…",
    apply: "Apply",
    cancel: "Cancel",
    close: "Close",
    closeReload: "Close and reload",
    skip: "Skip (no change)",
    fromTitle: "No scene: fill from the title",
    noCandidate: "No candidate scene found.",
    noChange: "Nothing would change.",
    parsed: "Parsed",
    current: "Gallery now",
    changes: "Changes",
    modeFill: "Mode: fill empty fields, add performers (setting \"Replace existing values\" off)",
    modeReplace: "Mode: replace studio, date and performers (setting \"Replace existing values\" on)",
    unsaved: "The page reloads after applying: unsaved edits in the Edit tab would be lost.",
    organized: "organized",
    none: "none",
    error: "Error",
    statusUpdated: "updated",
    statusUnchanged: "nothing to change",
    statusSkipped: "skipped",
    statusError: "error",
    selected: "selected",
    galleries: "galleries",
    images: "images",
    sceneCover: "Scene cover",
    galleryCover: "Gallery cover: move the mouse across it to preview the images"
  };

  var MAX_PREVIEW_IMAGES = 60;   // thumbnails used by the mouse-scrub preview of a gallery card

  function dbg() {
    if (DEBUG && window.console) window.console.log.apply(window.console, ["[" + PLUGIN_ID + "]"].concat([].slice.call(arguments))); // lint:allow-console
  }

  // ── Backend ────────────────────────────────────────────────────────────────

  function gql(query, variables) {
    return fetch("/graphql", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: query, variables: variables || {} })
    }).then(function (r) {
      return r.json().catch(function () { throw new Error("Stash answered " + r.status); });
    }).then(function (j) {
      if (j.errors && j.errors.length) throw new Error(j.errors.map(function (e) { return e.message; }).join("; "));
      return j.data;
    });
  }

  function op(args) {
    return gql("mutation GTSFOp($id: ID!, $a: Map) { runPluginOperation(plugin_id: $id, args: $a) }",
      { id: PLUGIN_ID, a: args }).then(function (d) {
      var out = d && d.runPluginOperation;
      if (!out) throw new Error("No answer from the plugin backend");
      return out;
    });
  }

  // ── Small DOM helpers ──────────────────────────────────────────────────────

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "text") e.textContent = v;
      else if (k === "class") e.className = v;
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    });
    (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }

  function fmt(v) {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return S.none;
    return Array.isArray(v) ? v.join(", ") : String(v);
  }

  function scoreClass(score, min) {
    return score >= min ? NS + "-score-good" : score >= 50 ? NS + "-score-mid" : NS + "-score-low";
  }

  // Stash builds media URLs from the request's host: keep only the path, served by the same origin.
  function relativeUrl(u) {
    return String(u || "").replace(/^[a-z]+:\/\/[^/]+/i, "");
  }

  // ── Gallery card with a mouse-scrub image preview ──────────────────────────

  function loadThumbnails(galleryId) {
    return gql("query GTSFImages($g: [ID!]) { findImages(image_filter: {galleries: {value: $g, modifier: INCLUDES}}, " +
      "filter: {per_page: -1, sort: \"path\", direction: ASC}) { images { paths { thumbnail } } } }", { g: [galleryId] })
      .then(function (d) {
        var all = ((d && d.findImages && d.findImages.images) || []).map(function (i) { return relativeUrl(i.paths && i.paths.thumbnail); })
          .filter(Boolean);
        if (all.length <= MAX_PREVIEW_IMAGES) return all;
        var step = all.length / MAX_PREVIEW_IMAGES, out = [];
        for (var k = 0; k < MAX_PREVIEW_IMAGES; k++) out.push(all[Math.floor(k * step)]);
        return out;
      });
  }

  function galleryCard(g) {
    var cover = "/gallery/" + encodeURIComponent(g.id) + "/cover";
    var img = el("img", { class: NS + "-gcard-img", src: cover, alt: "", loading: "lazy", draggable: "false" });
    var bar = el("div", { class: NS + "-gcard-bar" });
    var frame = el("div", { class: NS + "-gcard-frame", title: S.galleryCover }, [img, bar]);
    var card = el("a", { class: NS + "-gcard", href: "/galleries/" + g.id, target: "_blank", rel: "noopener" }, [
      frame,
      el("div", { class: NS + "-gcard-caption", text: (g.image_count || 0) + " " + S.images })
    ]);
    var thumbs = null, loading = null, shown = -1;

    function ensure() {
      if (!loading) {
        loading = loadThumbnails(g.id).then(function (list) {
          thumbs = list;
          list.slice(0, 3).forEach(function (u) { new Image().src = u; });   // warm the first frames
        }).catch(function (e) { dbg("thumbnails", g.id, e.message); thumbs = []; });
      }
      return loading;
    }
    function show(clientX) {
      if (!thumbs || !thumbs.length) return;
      var r = frame.getBoundingClientRect();
      var x = Math.min(Math.max(clientX - r.left, 0), r.width - 1);
      var i = Math.floor((x / r.width) * thumbs.length);
      if (i === shown) return;
      shown = i;
      img.src = thumbs[i];
      bar.style.width = ((i + 1) / thumbs.length * 100) + "%";
    }
    function reset() {
      shown = -1;
      img.src = cover;
      bar.style.width = "0";
    }
    frame.addEventListener("mouseenter", function (e) { var x = e.clientX; ensure().then(function () { show(x); }); });
    frame.addEventListener("mousemove", function (e) { show(e.clientX); });
    frame.addEventListener("mouseleave", reset);
    frame.addEventListener("touchmove", function (e) {
      if (e.touches && e.touches[0]) { var x = e.touches[0].clientX; ensure().then(function () { show(x); }); }
    }, { passive: true });
    frame.addEventListener("touchend", reset);
    return card;
  }

  // ── Review dialog ──────────────────────────────────────────────────────────

  function openDialog(galleryIds) {
    if (!galleryIds.length || document.querySelector("." + NS + "-backdrop")) return;
    var state = { results: [], choice: {}, settings: null, updated: false, busy: true };

    var body = el("div", { class: NS + "-body" });
    var status = el("div", { class: NS + "-status" });
    var applyBtn = el("button", { class: "btn btn-primary", type: "button", disabled: true, text: S.apply });
    var closeBtn = el("button", { class: "btn btn-secondary", type: "button", text: S.cancel });
    var dialog = el("div", { class: NS + "-dialog", role: "dialog", "aria-modal": "true" }, [
      el("div", { class: NS + "-header" }, [el("h4", { text: S.title + " (" + galleryIds.length + ")" })]),
      body,
      el("div", { class: NS + "-footer" }, [status, el("div", { class: NS + "-buttons" }, [closeBtn, applyBtn])])
    ]);
    var backdrop = el("div", { class: NS + "-backdrop" }, [dialog]);
    document.body.appendChild(backdrop);

    function close() {
      if (state.busy && state.applying) return;
      backdrop.remove();
      document.removeEventListener("keydown", onKey, true);
      if (state.updated) window.location.reload();
    }
    function onKey(e) { if (e.key === "Escape") { e.stopPropagation(); close(); } }
    document.addEventListener("keydown", onKey, true);
    closeBtn.addEventListener("click", close);

    function setStatus(text) { status.textContent = text || ""; }

    function countChosen() {
      return state.results.filter(function (g) { return state.choice[g.id] && state.choice[g.id] !== "skip"; }).length;
    }
    function refreshApply() {
      var n = countChosen();
      applyBtn.disabled = state.busy || n === 0;
      applyBtn.textContent = S.apply + (n ? " (" + n + ")" : "");
    }

    function changesTable(changes) {
      if (!changes || !changes.length) return el("div", { class: NS + "-muted", text: S.noChange });
      return el("table", { class: NS + "-changes" }, changes.map(function (c) {
        return el("tr", {}, [el("th", { text: c.field }), el("td", { class: NS + "-before", text: fmt(c.before) }),
          el("td", { text: "→" }), el("td", { class: NS + "-after", text: fmt(c.after) })]);
      }));
    }

    function renderGallery(g) {
      var outer = el("div", { class: NS + "-gallery", "data-gallery": g.id });
      var box = el("div", { class: NS + "-gmain" });
      outer.appendChild(box);
      if (!g.error) outer.appendChild(galleryCard(g));
      var head = el("div", { class: NS + "-ghead" }, [
        el("a", { href: "/galleries/" + g.id, target: "_blank", rel: "noopener", text: "#" + g.id }),
        el("span", { class: NS + "-gtitle", text: (g.texts && g.texts[0]) || "" }),
        g.organized ? el("span", { class: NS + "-tag", text: S.organized }) : null
      ]);
      box.appendChild(head);
      if (g.error) { box.appendChild(el("div", { class: NS + "-err", text: S.error + ": " + g.error })); return outer; }
      if (g.parsed) {
        var p = g.parsed;
        box.appendChild(el("div", { class: NS + "-meta" }, [
          el("b", { text: S.parsed + ": " }),
          "studio " + fmt(p.studio) + " · date " + fmt(p.dates) + " · performers " + fmt(p.performers) + " · title " + fmt(p.title)
        ]));
      }
      var cur = g.current || {};
      box.appendChild(el("div", { class: NS + "-meta" }, [
        el("b", { text: S.current + ": " }),
        "studio " + fmt(cur.studio) + " · date " + fmt(cur.date) + " · performers " + fmt(cur.performers) + " · scenes " + fmt(cur.scenes)
      ]));
      if (g.note) box.appendChild(el("div", { class: NS + "-note", text: g.note }));

      var preview = el("div", { class: NS + "-preview" });
      var options = [];
      (g.candidates || []).forEach(function (c) {
        options.push({ value: c.scene.id, changes: c.changes, label: el("span", {}, [
          el("span", { class: NS + "-score " + scoreClass(c.score, state.settings.minScore), text: String(c.score) }),
          el("a", { href: "/scenes/" + c.scene.id, target: "_blank", rel: "noopener", text: c.scene.title || ("#" + c.scene.id) }),
          el("span", { class: NS + "-muted", text: " " + [c.scene.date, c.scene.studio, (c.scene.performers || []).join(", ")]
            .filter(Boolean).join(" · ") })
        ]) });
      });
      if (g.fallback && g.fallback.changes && g.fallback.changes.length) {
        options.push({ value: "title", changes: g.fallback.changes, label: el("span", { text: S.fromTitle }) });
      }
      options.push({ value: "skip", changes: null, label: el("span", { text: S.skip }) });
      if (!(g.candidates || []).length) box.appendChild(el("div", { class: NS + "-muted", text: S.noCandidate }));

      function showPreview() {
        var v = state.choice[g.id];
        var o = options.filter(function (x) { return x.value === v; })[0];
        preview.innerHTML = "";
        if (!o || o.value === "skip") return;
        var isScene = o.value !== "title";
        var cols = [];
        if (isScene) {
          cols.push(el("a", { class: NS + "-scover", href: "/scenes/" + encodeURIComponent(o.value), target: "_blank",
            rel: "noopener", title: S.sceneCover }, [
            el("img", { src: "/scene/" + encodeURIComponent(o.value) + "/screenshot", alt: S.sceneCover, loading: "lazy" })
          ]));
        }
        cols.push(el("div", { class: NS + "-pchanges" }, [el("div", { class: NS + "-sub", text: S.changes }), changesTable(o.changes)]));
        preview.appendChild(el("div", { class: NS + "-prow" }, cols));
      }
      var list = el("div", { class: NS + "-options" });
      options.forEach(function (o) {
        var input = el("input", { type: "radio", name: NS + "-g" + g.id, value: o.value,
          onchange: function () { state.choice[g.id] = o.value; showPreview(); refreshApply(); } });
        input.checked = state.choice[g.id] === o.value;
        list.appendChild(el("label", { class: NS + "-option" }, [input, o.label]));
      });
      box.appendChild(list);
      box.appendChild(preview);
      showPreview();
      return outer;
    }

    function renderAll() {
      body.innerHTML = "";
      if (state.settings) {
        body.appendChild(el("div", { class: NS + "-muted", text: state.settings.replaceExisting ? S.modeReplace : S.modeFill }));
      }
      body.appendChild(el("div", { class: NS + "-muted", text: S.unsaved }));
      state.results.forEach(function (g) { body.appendChild(renderGallery(g)); });
    }

    function search(i) {
      if (i >= galleryIds.length) {
        state.busy = false;
        setStatus(state.results.length + " " + S.galleries + ", " + countChosen() + " " + S.selected);
        refreshApply();
        return;
      }
      setStatus(S.searching + " " + Math.min(i + BATCH, galleryIds.length) + "/" + galleryIds.length + "…");
      op({ action: "find", gallery_ids: galleryIds.slice(i, i + BATCH) }).then(function (out) {
        state.settings = out.settings;
        (out.galleries || []).forEach(function (g) {
          state.choice[g.id] = g.error ? "skip" : (g.selected || "skip");
          state.results.push(g);
        });
        renderAll();
        search(i + BATCH);
      }).catch(function (e) {
        state.busy = false;
        setStatus(S.error + ": " + e.message);
        refreshApply();
      });
    }

    applyBtn.addEventListener("click", function () {
      var items = state.results.filter(function (g) { return state.choice[g.id] && state.choice[g.id] !== "skip"; })
        .map(function (g) { var v = state.choice[g.id]; return { gallery_id: g.id, scene_id: v === "title" ? null : v }; });
      if (!items.length) return;
      state.busy = state.applying = true;
      refreshApply();
      closeBtn.disabled = true;
      setStatus(S.applying);
      op({ action: "apply", items: items }).then(function (out) {
        var labels = { updated: S.statusUpdated, unchanged: S.statusUnchanged, skipped: S.statusSkipped, error: S.statusError };
        var counts = {};
        (out.results || []).forEach(function (r) {
          counts[r.status] = (counts[r.status] || 0) + 1;
          if (r.status === "updated") state.updated = true;
          var box = body.querySelector("." + NS + '-gallery[data-gallery="' + String(r.id).replace(/\D/g, "") + '"] .' + NS + "-gmain");
          if (box) {
            box.appendChild(el("div", { class: NS + "-result " + NS + "-r-" + r.status,
              text: (labels[r.status] || r.status) + (r.message ? ": " + r.message : "") }));
            box.querySelectorAll("input").forEach(function (x) { x.disabled = true; });
          }
        });
        setStatus(Object.keys(counts).map(function (k) { return counts[k] + " " + (labels[k] || k); }).join(", "));
        applyBtn.disabled = true;
      }).catch(function (e) {
        setStatus(S.error + ": " + e.message);
      }).then(function () {
        state.applying = false;
        closeBtn.disabled = false;
        closeBtn.textContent = state.updated ? S.closeReload : S.close;
      });
    });

    search(0);
  }

  // ── Gallery page: button on the Edit tab ───────────────────────────────────

  function galleryIdFromPath() {
    var m = /^\/galleries\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? m[1] : null;
  }

  function injectButton() {
    var gid = galleryIdFromPath();
    if (!gid) return;
    document.querySelectorAll(".edit-buttons-container .edit-buttons").forEach(function (bar) {
      var existing = bar.querySelector("." + NS + "-find-btn");
      if (existing) { existing.setAttribute("data-gallery", gid); return; }
      bar.appendChild(el("button", { type: "button", class: "btn btn-secondary edit-button " + NS + "-find-btn",
        "data-gallery": gid, text: S.findButton,
        onclick: function (e) { openDialog([e.currentTarget.getAttribute("data-gallery")]); } }));
      dbg("button added for gallery", gid);
    });
  }

  var observer = null;
  var scheduled = false;
  function onMutations() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(function () { scheduled = false; injectButton(); });
  }
  function onLocation() {
    if (galleryIdFromPath()) {
      if (!observer) {
        observer = new MutationObserver(onMutations);
        observer.observe(document.body, { childList: true, subtree: true });
      }
      injectButton();
    } else if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  // ── Galleries list: entry in the list's menu, for the selected galleries ───

  function patchList(api) {
    api.patch.before("FilteredGalleryList", function (props) {
      var extra = (props.extraOperations || []).filter(function (o) { return o.text !== S.listOperation; });
      extra.push({
        text: S.listOperation,
        isDisplayed: function (result, filter, selectedIds) { return !!selectedIds && selectedIds.size > 0; },
        onClick: function (result, filter, selectedIds) { openDialog(Array.from(selectedIds || [])); }
      });
      return [Object.assign({}, props, { extraOperations: extra })];
    });
  }

  function init() {
    var api = window.PluginApi;
    if (!api) return;
    patchList(api);
    if (api.Event && api.Event.addEventListener) api.Event.addEventListener("stash:location", onLocation);
    window.addEventListener("popstate", onLocation);
    onLocation();
  }

  init();
})();
