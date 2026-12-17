/**
 * Flexible Date Input – Stash plugin
 * Compatible with Stash 0.32.x
 *
 * Stash's date boxes only accept YYYY-MM-DD (or YYYY / YYYY-MM). This plugin wraps Stash's own
 * patchable "DateInput" component, so every date box (scene, gallery, performer, group, bulk edit,
 * filters) turns what is typed or pasted into that format:
 *   2021.03.05 · 2021/03/05 · 2021_03_05 · 2021 03 05 · 20210305  →  2021-03-05
 * A single-digit month is padded once its separator is typed; a single-digit day (or a month with
 * no day) is padded when the box loses focus. Date-and-time boxes are left untouched, and Stash's
 * own validation still runs on the result.
 */

(function () {
  "use strict";

  const PLUGIN_ID = "flexible-date-input";
  const DEBUG = false;

  function debug(...args) {
    if (DEBUG) console.debug(`[${PLUGIN_ID}]`, ...args); // eslint-disable-line no-console
  }

  // A 4-digit year, then up to two more number groups, each after any run of separators
  // (anything that is neither a digit nor a letter). A trailing run of separators is kept.
  const SHAPE = /^\d{4}(?:[^\dA-Za-z]+\d{1,2}){0,2}[^\dA-Za-z]*$/;
  const COMPACT = /^(\d{4})(\d{2})(\d{2})$/;

  function pad2(s) {
    return s.length === 1 ? "0" + s : s;
  }

  /** Normalizes a value while it is typed: separators become "-", a finished month is padded. */
  function normalize(value) {
    if (typeof value !== "string") return value;
    const v = value.trim();
    const compact = COMPACT.exec(v);
    if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
    if (!SHAPE.test(v)) return value;            // anything else: leave it to Stash's validation
    const parts = v.split(/[^\d]+/);
    const trailing = parts[parts.length - 1] === "";
    if (trailing) parts.pop();
    // A group followed by a separator is finished: pad it (month only; the day is never followed).
    for (let i = 1; i < parts.length; i++) {
      if (i < parts.length - 1 || trailing) parts[i] = pad2(parts[i]);
    }
    let out = parts.join("-");
    if (trailing && parts.length < 3) out += "-";
    return out;
  }

  /** Finishes a value when the box loses focus: pads a single-digit month or day, drops a trailing "-". */
  function finish(value) {
    const v = normalize(value);
    if (typeof v !== "string" || !SHAPE.test(v)) return v;
    return v.replace(/-+$/, "").split("-").map((p, i) => (i === 0 ? p : pad2(p))).join("-");
  }

  // ── Live normalization: wrap DateInput's onValueChange ─────────────────────

  function patchDateInput(api) {
    api.patch.before("DateInput", function (props) {
      if (!props || props.isTime || typeof props.onValueChange !== "function" || props.__fdiWrapped) {
        return [props];
      }
      const original = props.onValueChange;
      return [Object.assign({}, props, {
        __fdiWrapped: true,
        onValueChange(value) {
          const out = normalize(value);
          if (out !== value) debug("normalized", value, "→", out);
          original(out);
        },
      })];
    });
  }

  // ── On blur: pad what can only be padded once typing is over ───────────────

  const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;

  function onFocusOut(event) {
    const el = event.target;
    if (!(el instanceof HTMLInputElement) || !el.classList.contains("date-input")) return;
    const out = finish(el.value);
    if (typeof out !== "string" || out === el.value) return;
    debug("finished", el.value, "→", out);
    setNativeValue.call(el, out);                 // lets React see the change as user input
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function init() {
    const api = window.PluginApi;
    if (!api || !api.patch || typeof api.patch.before !== "function") return;
    if (window[PLUGIN_ID]) return;                // loaded twice: keep the first copy
    window[PLUGIN_ID] = { normalize, finish };
    patchDateInput(api);
    document.addEventListener("focusout", onFocusOut, true);
  }

  init();
})();
