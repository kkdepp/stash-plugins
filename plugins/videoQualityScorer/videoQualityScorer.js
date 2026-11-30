/**
 * videoQualityScorer.js — Stash plugin UI
 * Injects quality score badges into the Duplicate Scenes page.
 */

(function () {
  "use strict";

  // ---------------------------------------------------------------------------
  // Codec efficiency factors — families configurable through the Stash settings
  // (aliases point to their family's value at computation time)
  // ---------------------------------------------------------------------------
  const DEFAULT_EFFICIENCY = 1.2;

  function buildEfficiencyMap(s) {
    // s = getSettings(), called once settings are loaded
    const hevc  = s.effHevc;
    const vc1   = s.effVc1;
    const mpeg4 = s.effMpeg4;
    const vp8   = s.effVp8;
    const mpeg2 = s.effMpeg2;
    return {
      // Reference
      h264:           1.00,
      // Efficient modern codecs (fixed)
      hevc:           hevc,
      h265:           hevc,
      av1:            0.35,
      vp9:            0.45,
      // VP8
      vp8:            vp8,
      // MPEG-4 Part 2 (DivX/Xvid/AVI)
      mpeg4:          mpeg4,
      divx:           mpeg4,
      xvid:           mpeg4,
      "mpeg4 (mp4v)": mpeg4,
      rv40:           mpeg4,   // RealVideo 4 ≈ MPEG-4 Part 2
      // WMV / VC-1
      wmv3:           vc1,
      vc1:            vc1,
      msmpeg4v3:      vc1,
      wmv2:           1.60,    // WMV8 — fixed, between mpeg4 and vc1
      msmpeg4v2:      1.60,
      wmv1:           1.80,    // WMV7 ≈ mpeg2
      msmpeg4v1:      1.80,
      // MPEG-2
      mpeg2:          mpeg2,
      mpeg2video:     mpeg2,
      // Flash VP6
      vp6:            1.60,
      vp6f:           1.60,
      vp6a:           1.60,
      // Theora
      theora:         1.50,
      // Very old codecs (fixed)
      mpeg1:          2.50,
      mpeg1video:     2.50,
      mjpeg:          3.00,
    };
  }

  function getEfficiency(codec) {
    const map = buildEfficiencyMap(getSettings());
    return map[(codec || "").toLowerCase()] || DEFAULT_EFFICIENCY;
  }

  // Netflix streaming bitrate targets by pixel count (interpolation anchors)
  // Source: Netflix encoding recommendations
  const NETFLIX_TARGETS = [
    { pixels: 640 * 480,   mbps: 1.5 },  // 480p
    { pixels: 1280 * 720,  mbps: 3.0 },  // 720p
    { pixels: 1920 * 1080, mbps: 6.0 },  // 1080p
    { pixels: 3840 * 2160, mbps: 16.0 }, // 4K
  ];

  function netflixTarget(pixels) {
    // Clamp to known range
    if (pixels <= NETFLIX_TARGETS[0].pixels) return NETFLIX_TARGETS[0].mbps;
    if (pixels >= NETFLIX_TARGETS[NETFLIX_TARGETS.length - 1].pixels)
      return NETFLIX_TARGETS[NETFLIX_TARGETS.length - 1].mbps;
    // Linear interpolation between anchors
    for (let i = 1; i < NETFLIX_TARGETS.length; i++) {
      const lo = NETFLIX_TARGETS[i - 1];
      const hi = NETFLIX_TARGETS[i];
      if (pixels <= hi.pixels) {
        const t = (pixels - lo.pixels) / (hi.pixels - lo.pixels);
        return lo.mbps + t * (hi.mbps - lo.mbps);
      }
    }
    return 6.0;
  }

  const BASELINE_PIXELS = 1280 * 720; // 720p reference for resolution factor

  function computeScore(width, height, bitrateMbps, codec, fps = 30) {
    const pixels = width * height;
    if (!pixels || !fps || !bitrateMbps) return 0;
    const { resolutionExponent } = getSettings();
    // Ratio of actual bitrate to Netflix target for this resolution
    const target = netflixTarget(pixels);
    const netflixRatio = (bitrateMbps / getEfficiency(codec)) / target;
    // Resolution bonus: slight structural advantage for higher resolution
    const resFactor = Math.pow(pixels / BASELINE_PIXELS, resolutionExponent);
    return netflixRatio * resFactor;
  }

  // ---------------------------------------------------------------------------
  // Settings — loaded once from GraphQL, then cached
  // ---------------------------------------------------------------------------
  let _settings = null;
  const DEFAULTS = {
    threshold_grey_low:  85,
    resolution_exponent: 0.4,
    eff_hevc:            0.5,
    eff_vc1:             1.5,
    eff_mpeg4:           1.4,
    eff_vp8:             1.15,
    eff_mpeg2:           1.8,
  };

  function _parseSetting(cfg, key, fallback) {
    return cfg[key] != null ? parseFloat(cfg[key]) : fallback;
  }

  async function loadSettings() {
    try {
      const resp = await fetch("/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "{ configuration { plugins } }" }),
      });
      const data = await resp.json();
      // Read-only: a missing setting uses its default in memory. Never write
      // defaults back: configurePlugin replaces the plugin's whole settings
      // map, so writing only the missing keys would erase the others.
      const cfg = data?.data?.configuration?.plugins?.videoQualityScorer || {};

      _settings = {
        thresholdLow:       _parseSetting(cfg, "threshold_grey_low",  DEFAULTS.threshold_grey_low),
        resolutionExponent: _parseSetting(cfg, "resolution_exponent", DEFAULTS.resolution_exponent),
        effHevc:            _parseSetting(cfg, "eff_hevc",            DEFAULTS.eff_hevc),
        effVc1:             _parseSetting(cfg, "eff_vc1",             DEFAULTS.eff_vc1),
        effMpeg4:           _parseSetting(cfg, "eff_mpeg4",           DEFAULTS.eff_mpeg4),
        effVp8:             _parseSetting(cfg, "eff_vp8",             DEFAULTS.eff_vp8),
        effMpeg2:           _parseSetting(cfg, "eff_mpeg2",           DEFAULTS.eff_mpeg2),
      };
    } catch {
      _settings = {
        thresholdLow:       DEFAULTS.threshold_grey_low,
        resolutionExponent: DEFAULTS.resolution_exponent,
        effHevc:            DEFAULTS.eff_hevc,
        effVc1:             DEFAULTS.eff_vc1,
        effMpeg4:           DEFAULTS.eff_mpeg4,
        effVp8:             DEFAULTS.eff_vp8,
        effMpeg2:           DEFAULTS.eff_mpeg2,
      };
    }
  }

  function getSettings() {
    return _settings || {
      thresholdLow:       85,
      resolutionExponent: 0.4,
      effHevc:            0.5,
      effVc1:             1.5,
      effMpeg4:           1.4,
      effVp8:             1.15,
      effMpeg2:           1.8,
    };
  }

  // ---------------------------------------------------------------------------
  // Badge rendering
  // ---------------------------------------------------------------------------
  function makeBadge(ratioPct, score, codec, width, height, bitrate) {
    const { thresholdLow } = getSettings();

    let cls, icon, label, tip;

    // ratioPct is always relative to the group max (max = 100%)
    // Best = the top scorer(s); Equal = within thresholdLow% of best; Lower = below
    if (ratioPct >= 99.9) {
      cls = "vqs-badge vqs-best";
      icon = "✅";
      label = "Best";
      tip = `Best quality in group`;
    } else if (ratioPct >= thresholdLow) {
      cls = "vqs-badge vqs-grey";
      icon = "⚠️";
      label = "~Equal";
      tip = `Grey zone — quality similar to best`;
    } else {
      cls = "vqs-badge vqs-worst";
      icon = "❌";
      label = "Lower";
      tip = `Lower quality`;
    }

    const { resolutionExponent } = getSettings();
    const eff = getEfficiency(codec);  // actual value from the settings
    const effBitrate = bitrate / eff;
    const detail =
      `Codec: ${codec.toUpperCase()} (eff ×${eff}) | ` +
      `${width}×${height} | ` +
      `${bitrate.toFixed(2)} Mbps → ${effBitrate.toFixed(2)} Mbps effective | ` +
      `score: ${score.toFixed(4)} | ` +
      `ratio: ${ratioPct.toFixed(1)}% | ` +
      `res_exp: ${resolutionExponent}`;

    const badge = document.createElement("span");
    badge.className = cls;
    badge.setAttribute("title", `${tip}\n${detail}`);
    badge.setAttribute("data-vqs-tip", `${tip}\n${detail}`);
    badge.innerHTML = `${icon} <span class="vqs-label">${label}</span><span class="vqs-ratio">${ratioPct.toFixed(0)}%</span>`;
    return badge;
  }

  // ---------------------------------------------------------------------------
  // Parse a row in the duplicate table
  // ---------------------------------------------------------------------------
  function parseRow(row) {
    const cells = row.querySelectorAll("td");
    if (cells.length < 9) return null;

    // Resolution cell (index 6): "3840x2160"
    const resTxt = cells[6]?.textContent?.trim() || "";
    const resMatch = resTxt.match(/(\d+)\s*[x×]\s*(\d+)/i);
    if (!resMatch) return null;
    const width = parseInt(resMatch[1]);
    const height = parseInt(resMatch[2]);

    // Bit Rate cell (index 7): "25.08 mbps"
    const bitTxt = cells[7]?.textContent?.trim() || "";
    const bitMatch = bitTxt.match(/([\d.]+)/);
    if (!bitMatch) return null;
    const bitrate = parseFloat(bitMatch[1]);

    // Codec cell (index 8): "h264"
    const codec = cells[8]?.textContent?.trim().toLowerCase() || "unknown";

    return { width, height, bitrate, codec, cells };
  }

  // ---------------------------------------------------------------------------
  // Process one duplicate group (a set of sibling rows separated by <tr> spacers)
  // ---------------------------------------------------------------------------
  function processGroup(rows) {
    const parsed = rows.map(parseRow).filter(Boolean);
    if (parsed.length === 0) return;

    // Compute hybrid score for each
    const scored = parsed.map((p) => ({
      ...p,
      score: computeScore(p.width, p.height, p.bitrate, p.codec),
    }));

    const maxScore = Math.max(...scored.map((s) => s.score));

    scored.forEach((s) => {
      const ratioPct = maxScore > 0 ? (s.score / maxScore) * 100 : 100;

      // Find or create the score cell
      const codecCell = s.cells[8];
      let scoreCell = codecCell.nextElementSibling;
      if (!scoreCell || !scoreCell.classList.contains("vqs-cell")) {
        scoreCell = document.createElement("td");
        scoreCell.className = "vqs-cell";
        codecCell.after(scoreCell);
      }
      const badge = makeBadge(ratioPct, s.score, s.codec, s.width, s.height, s.bitrate);
      // Rebuild the cell only when its badge changes: rewriting it on every
      // pass is a DOM mutation that re-triggers the page MutationObserver,
      // which would redraw every badge in a loop (every ~400 ms).
      const key = `${badge.className}|${badge.innerHTML}|${badge.getAttribute("data-vqs-tip")}`;
      if (scoreCell.dataset.vqsKey === key) return;
      scoreCell.dataset.vqsKey = key;
      scoreCell.replaceChildren(badge);
      scoreCell.title = badge.getAttribute("data-vqs-tip") || "";
    });
  }

  // ---------------------------------------------------------------------------
  // Insert the "Score" column header
  // ---------------------------------------------------------------------------
  function injectHeaderIfNeeded(table) {
    const headerRow = table.querySelector("thead tr");
    if (!headerRow) return;
    if (headerRow.querySelector(".vqs-header")) return;

    const codecTh = Array.from(headerRow.querySelectorAll("th")).find(
      (th) => th.textContent.trim().toLowerCase() === "video codec"
    );
    if (!codecTh) return;

    const th = document.createElement("th");
    th.className = "vqs-header";
    th.textContent = "Quality Score";
    codecTh.after(th);
  }

  // ---------------------------------------------------------------------------
  // Main: find and annotate the duplicate scenes table
  // ---------------------------------------------------------------------------
  async function annotateTable() {
    if (!_settings) await loadSettings();
    // Stash renders the duplicate checker as a table with class that varies by version
    const tables = document.querySelectorAll("table");
    tables.forEach((table) => {
      // Check this is the duplicates table by looking for "Video Codec" column
      const headers = Array.from(table.querySelectorAll("th")).map((th) =>
        th.textContent.trim().toLowerCase()
      );
      if (!headers.includes("video codec")) return;

      injectHeaderIfNeeded(table);

      // Group rows: Stash separates duplicate groups with a full-width separator row
      const bodyRows = Array.from(table.querySelectorAll("tbody tr"));
      let currentGroup = [];

      bodyRows.forEach((row) => {
        // Separator row detection: Stash uses various separator styles
        // - A single <td colspan=N> spanning the whole row
        // - A row with fewer cells than a real scene row (which has 9-10 cells)
        // - A row whose resolution cell (index 6) contains no WxH pattern
        const cells = row.querySelectorAll("td");
        const hasResolution = cells.length >= 7 &&
          /\d+\s*[x×]\s*\d+/i.test(cells[6]?.textContent || "");
        const isSeparator = !hasResolution;

        if (isSeparator) {
          if (currentGroup.length > 0) {
            processGroup(currentGroup);
            currentGroup = [];
          }
        } else {
          currentGroup.push(row);
        }
      });

      // Process last group
      if (currentGroup.length > 0) {
        processGroup(currentGroup);
      }

      injectPathFilter(table);
      applyPathFilter(table);
    });
  }

  // ---------------------------------------------------------------------------
  // Path filter — hides the displayed duplicate groups in which no scene path
  // contains the typed text (case-insensitive). Works on the current page only:
  // Stash paginates the groups client-side and only renders one page.
  // ---------------------------------------------------------------------------
  const FILTER_STRINGS = {
    placeholder: "Filter displayed groups by file path…",
    clearTitle: "Clear filter (Esc)",
    count: (shown, total) => `${shown} / ${total} groups shown on this page`,
    hint: "Hidden groups stay selectable: the Select menu and checked rows still include them.",
  };
  const FILTER_ID = "vqs-path-filter";
  const FILTER_HIDDEN_CLASS = "vqs-filter-hidden";
  const FILTER_DEBOUNCE_MS = 150;
  let _filterText = "";

  function findDuplicateTable() {
    return Array.from(document.querySelectorAll("table")).find((table) =>
      Array.from(table.querySelectorAll("th")).some(
        (th) => th.textContent.trim().toLowerCase() === "video codec"
      )
    ) || null;
  }

  // Returns [{ rows: [tr, ...], paths: ["lowercased path", ...] }, ...].
  // A group starts at a "separator" row (absent before the first group of a
  // page) or at a "duplicate-group" row (first scene of each group).
  function getPathGroups(table) {
    const groups = [];
    let current = null;
    for (const row of table.querySelectorAll(":scope > tbody > tr")) {
      const isSeparator = row.classList.contains("separator");
      const startsGroup = row.classList.contains("duplicate-group");
      const separatorOnly = current && current.paths.length === 0;
      if (!current || isSeparator || (startsGroup && !separatorOnly)) {
        current = { rows: [], paths: [] };
        groups.push(current);
      }
      current.rows.push(row);
      const pathEl = row.querySelector("p.scene-path");
      if (pathEl) current.paths.push(pathEl.textContent.trim().toLowerCase());
    }
    return groups.filter((g) => g.paths.length > 0);
  }

  function setTextIfChanged(el, text) {
    // Avoid useless DOM mutations: the page MutationObserver re-runs annotateTable
    if (el && el.textContent !== text) el.textContent = text;
  }

  function applyPathFilter(table) {
    if (!table) return;
    const needle = _filterText.trim().toLowerCase();
    const groups = getPathGroups(table);
    let shown = 0;
    groups.forEach((g) => {
      const visible = !needle || g.paths.some((p) => p.includes(needle));
      if (visible) shown++;
      g.rows.forEach((row) => row.classList.toggle(FILTER_HIDDEN_CLASS, !visible));
    });
    setTextIfChanged(
      document.getElementById(`${FILTER_ID}-count`),
      needle ? FILTER_STRINGS.count(shown, groups.length) : ""
    );
    setTextIfChanged(
      document.getElementById(`${FILTER_ID}-hint`),
      needle && shown < groups.length ? FILTER_STRINGS.hint : ""
    );
  }

  function injectPathFilter(table) {
    if (document.getElementById(FILTER_ID)) return;
    const anchor = table.closest(".table-responsive") || table;
    if (!anchor.parentElement) return;

    const wrap = document.createElement("div");
    wrap.id = FILTER_ID;
    wrap.className = "vqs-filter";

    const input = document.createElement("input");
    input.type = "search";
    input.className = "form-control form-control-sm vqs-filter-input";
    input.placeholder = FILTER_STRINGS.placeholder;
    input.title = FILTER_STRINGS.clearTitle;
    input.value = _filterText;
    input.setAttribute("aria-label", FILTER_STRINGS.placeholder);

    const count = document.createElement("span");
    count.id = `${FILTER_ID}-count`;
    count.className = "vqs-filter-count text-muted";

    const hint = document.createElement("span");
    hint.id = `${FILTER_ID}-hint`;
    hint.className = "vqs-filter-hint text-warning";

    let timer = null;
    const update = () => {
      _filterText = input.value;
      applyPathFilter(findDuplicateTable());
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(update, FILTER_DEBOUNCE_MS);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      clearTimeout(timer);
      input.value = "";
      update();
    });

    wrap.append(input, count, hint);
    anchor.parentElement.insertBefore(wrap, anchor);
  }

  // ---------------------------------------------------------------------------
  // Tooltip (JS-driven, fixed position to avoid table overflow clipping)
  // ---------------------------------------------------------------------------
  const _tip = document.createElement("div");
  _tip.id = "vqs-tooltip";
  document.body.appendChild(_tip);

  document.body.addEventListener("mouseover", (e) => {
    const badge = e.target.closest(".vqs-badge");
    if (!badge) return;
    const text = badge.getAttribute("data-vqs-tip");
    if (!text) return;
    _tip.textContent = text;
    _tip.style.display = "block";
  });

  document.body.addEventListener("mousemove", (e) => {
    if (_tip.style.display !== "block") return;
    const x = e.clientX + 14;
    const y = e.clientY - 10;
    // Keep tooltip inside viewport
    const rect = _tip.getBoundingClientRect();
    _tip.style.left = (x + rect.width > window.innerWidth ? e.clientX - rect.width - 10 : x) + "px";
    _tip.style.top  = (y - rect.height < 0 ? e.clientY + 14 : y - rect.height) + "px";
  });

  document.body.addEventListener("mouseout", (e) => {
    if (!e.target.closest(".vqs-badge")) return;
    _tip.style.display = "none";
  });

  // ---------------------------------------------------------------------------
  // Navigation & mutation observer (Stash is a React SPA)
  // ---------------------------------------------------------------------------
  let lastUrl = location.href;

  function onUrlChange() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    if (isDuplicatePage()) {
      setTimeout(annotateTable, 800);
    }
  }

  function isDuplicatePage() {
    return /\/sceneDuplicateChecker/i.test(location.pathname + location.search + location.hash) ||
      document.title.toLowerCase().includes("duplicate");
  }

  // Watch for React router navigation
  const _pushState = history.pushState.bind(history);
  history.pushState = function (...args) {
    _pushState(...args);
    onUrlChange();
  };
  window.addEventListener("popstate", onUrlChange);

  // Watch for DOM mutations (table renders asynchronously)
  const observer = new MutationObserver(() => {
    if (isDuplicatePage()) {
      // Debounce
      clearTimeout(observer._timer);
      observer._timer = setTimeout(annotateTable, 400);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Preload settings, then run if already on the duplicate page
  loadSettings().then(() => {
    if (isDuplicatePage()) {
      setTimeout(annotateTable, 1000);
    }
  });
})();
