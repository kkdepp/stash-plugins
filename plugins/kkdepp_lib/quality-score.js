/**
 * Shared video quality score, shipped by the kkdepp_lib library plugin. A plugin using it lists
 * kkdepp_lib under ui.requires so this file loads first.
 *
 *   const qs = window.stashPluginsShared.qualityScore;
 *   const settings = qs.parseSettings(pluginConfig);   // same keys as sceneDuplicateTweak's settings
 *   qs.rate([{ width, height, bitRate, codec }, ...], settings);
 *     // -> [{ score, ratio, rating: 'best' | 'equal' | 'lower', detail }, ...], same order
 *
 * bitRate is in bits per second. Same formula as sceneDuplicateTweak and videoQualityScorer: bitrate
 * normalised by codec efficiency, divided by a streaming target for the resolution, times a resolution bonus.
 * ratio is a percentage of the best score of the list.
 */
(function () {
  'use strict';

  const VERSION = 1;
  const NS = window.stashPluginsShared = window.stashPluginsShared || {};
  if (NS.qualityScore && NS.qualityScore.version >= VERSION) return;

  // Setting key -> default
  const DEFAULTS = {
    threshold_grey_low: 85,
    resolution_exponent: 0.4,
    eff_hevc: 0.5,
    eff_vc1: 1.5,
    eff_mpeg4: 1.4,
    eff_vp8: 1.15,
    eff_mpeg2: 1.8,
  };

  // Codec -> bitrate needed relative to H.264 (a string is the key of a setting)
  const EFFICIENCY = {
    h264: 1,
    hevc: 'eff_hevc', h265: 'eff_hevc',
    av1: 0.35, vp9: 0.45, vp8: 'eff_vp8',
    mpeg4: 'eff_mpeg4', divx: 'eff_mpeg4', xvid: 'eff_mpeg4', 'mpeg4 (mp4v)': 'eff_mpeg4', rv40: 'eff_mpeg4',
    wmv3: 'eff_vc1', vc1: 'eff_vc1', msmpeg4v3: 'eff_vc1',
    wmv2: 1.6, msmpeg4v2: 1.6, wmv1: 1.8, msmpeg4v1: 1.8,
    mpeg2: 'eff_mpeg2', mpeg2video: 'eff_mpeg2',
    vp6: 1.6, vp6f: 1.6, vp6a: 1.6, theora: 1.5,
    mpeg1: 2.5, mpeg1video: 2.5, mjpeg: 3,
  };
  const UNKNOWN_EFFICIENCY = 1.2;

  // Streaming bitrate targets, linearly interpolated by pixel count
  const TARGETS = [
    { pixels: 640 * 480, mbps: 1.5 },
    { pixels: 1280 * 720, mbps: 3 },
    { pixels: 1920 * 1080, mbps: 6 },
    { pixels: 3840 * 2160, mbps: 16 },
  ];
  const BASELINE_PIXELS = 1280 * 720;

  function parseSettings(config) {
    const out = {};
    for (const key of Object.keys(DEFAULTS)) {
      const value = parseFloat(config?.[key]);
      out[key] = Number.isFinite(value) ? value : DEFAULTS[key];
    }
    return out;
  }

  function efficiency(codec, settings) {
    const name = String(codec || '').toLowerCase();
    const entry = Object.hasOwn(EFFICIENCY, name) ? EFFICIENCY[name] : UNKNOWN_EFFICIENCY;
    return (typeof entry === 'string' ? settings[entry] : entry) || UNKNOWN_EFFICIENCY;
  }

  function targetMbps(pixels) {
    if (pixels <= TARGETS[0].pixels) return TARGETS[0].mbps;
    for (let i = 1; i < TARGETS.length; i++) {
      const lo = TARGETS[i - 1];
      const hi = TARGETS[i];
      if (pixels <= hi.pixels) {
        return lo.mbps + ((pixels - lo.pixels) / (hi.pixels - lo.pixels)) * (hi.mbps - lo.mbps);
      }
    }
    return TARGETS[TARGETS.length - 1].mbps;
  }

  function score(file, settings) {
    const pixels = file.width * file.height;
    if (!pixels || !file.bitRate) return 0;
    const effective = file.bitRate / 1e6 / efficiency(file.codec, settings);
    return (effective / targetMbps(pixels)) * Math.pow(pixels / BASELINE_PIXELS, settings.resolution_exponent);
  }

  function rate(files, settings) {
    const scores = files.map((f) => score(f, settings));
    const max = Math.max(0, ...scores);
    return files.map((f, i) => {
      const ratio = max > 0 ? (scores[i] / max) * 100 : 100;
      const eff = efficiency(f.codec, settings);
      const mbps = (f.bitRate || 0) / 1e6;
      return {
        score: scores[i],
        ratio,
        rating: ratio >= 99.9 ? 'best' : ratio >= settings.threshold_grey_low ? 'equal' : 'lower',
        detail: `Codec: ${String(f.codec || 'unknown').toUpperCase()} (efficiency ×${eff}) | ` +
          `${f.width}×${f.height} | ${mbps.toFixed(2)} Mbps → ${(mbps / eff).toFixed(2)} Mbps effective | ` +
          `score: ${scores[i].toFixed(4)}`,
      };
    });
  }

  NS.qualityScore = { version: VERSION, DEFAULTS, parseSettings, score, rate };
})();
