"""GalleryToSceneFinder backend: find the Stash scene a gallery belongs to, from its title or zip name.

Called from the plugin's UI through runPluginOperation, with args:
  {"action": "find",  "gallery_ids": ["1", ...]}
      Read only. For each gallery: the parsed title, the best candidate scenes with their scores, the
      pre-selected one (when the match is clear) and, per choice, the changes it would bring.
  {"action": "apply", "items": [{"gallery_id": "1", "scene_id": "2" | null}, ...]}
      Writes. The changes are computed again here from Stash's current data (never taken from the UI):
      scene_id = link that scene and copy its studio, date and performers; null = fill the gallery from
      its parsed title (only studios and performers that already exist in Stash, matched exactly).

Stash is reached only through server_connection (the user's session), with the kkdepp_lib client.
"""

import datetime
import importlib.util
import json
import os
import re
import sys
import traceback

PLUGIN_ID = "gallery-to-scene-finder"
PLUGIN_NAME = "GalleryToSceneFinder"
PLUGIN_DIR = os.path.dirname(os.path.realpath(__file__))

MAX_GALLERIES = 200         # per call; the UI sends smaller batches
MAX_CANDIDATES = 5          # candidates returned per gallery
PER_SOURCE = 100            # scenes read per candidate query

# ── Modules: own matcher, library plugin (kkdepp_lib) ───────────────────────

LIB_ID = "kkdepp_lib"
STASH_API_NEEDED = 1


class LibraryMissing(Exception):
    """The library plugin is missing or too old (message is shown to the user)."""


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def lib_module(name, api_needed):
    path = os.path.join(os.path.dirname(PLUGIN_DIR), LIB_ID, "py", name + ".py")
    if not os.path.isfile(path):
        raise LibraryMissing(f"{PLUGIN_NAME} needs the {LIB_ID} plugin (1.1.0 or later), installed next to it")
    mod = _load(path, f"{LIB_ID}_{name}")
    if getattr(mod, "API_VERSION", 0) < api_needed:
        raise LibraryMissing(f"{PLUGIN_NAME} needs a newer version of the {LIB_ID} plugin: update it")
    return mod


class _FallbackLog(object):
    """Stash's plugin log format, used only when the library cannot be loaded."""

    def _w(self, lvl, m):
        sys.stderr.write(f"\x01{lvl}\x02{m}\n")
        sys.stderr.flush()

    def debug(self, m):   self._w("d", m)
    def info(self, m):    self._w("i", m)
    def warning(self, m): self._w("w", m)
    def error(self, m):   self._w("e", m)


matcher = _load(os.path.join(PLUGIN_DIR, "matcher.py"), "gallery_to_scene_finder_matcher")

try:
    _stash_client = lib_module("stash_client", STASH_API_NEEDED)
    log = _stash_client.log
    StashClient = _stash_client.StashClient
    LIB_ERROR = None
except Exception as e:  # noqa: BLE001 - reported to Stash by main()
    LIB_ERROR = str(e) if isinstance(e, LibraryMissing) else f"could not load the {LIB_ID} plugin: {e}"
    log = _FallbackLog()
    StashClient = None

# ── GraphQL ──────────────────────────────────────────────────────────────────

SCENE_FIELDS = ("id title date files { basename } studio { id name aliases } "
                "performers { id name disambiguation alias_list gender }")
GALLERY_FIELDS = ("id title date organized image_count files { basename } folder { path } studio { id name } "
                  "performers { id name } scenes { id title }")

Q_GALLERY = "query GTSF_Gallery($id: ID!) { findGallery(id: $id) { %s } }" % GALLERY_FIELDS
Q_SCENE = "query GTSF_Scene($id: ID!) { findScene(id: $id) { %s } }" % SCENE_FIELDS
Q_SCENES = """
query GTSF_Scenes($f: SceneFilterType, $p: Int) {
  findScenes(scene_filter: $f, filter: {per_page: $p, sort: "date", direction: DESC}) { scenes { %s } }
}""" % SCENE_FIELDS
Q_STUDIOS = """
query GTSF_Studios($v: String!) {
  findStudios(studio_filter: {name: {value: $v, modifier: EQUALS}, OR: {aliases: {value: $v, modifier: EQUALS}}},
              filter: {per_page: 10}) { studios { id name } }
}"""
Q_STUDIOS_LOOSE = """
query GTSF_StudiosLoose($v: String!) {
  findStudios(studio_filter: {name: {value: $v, modifier: MATCHES_REGEX},
                              OR: {aliases: {value: $v, modifier: MATCHES_REGEX}}},
              filter: {per_page: 10}) { studios { id name } }
}"""
Q_PERFORMERS = """
query GTSF_Performers($v: String!) {
  findPerformers(performer_filter: {name: {value: $v, modifier: EQUALS},
                                    OR: {aliases: {value: $v, modifier: EQUALS}}},
                 filter: {per_page: 10}) { performers { id name disambiguation } }
}"""
Q_SETTINGS = 'query { configuration { plugins(include: ["%s"]) } }' % PLUGIN_ID
M_GALLERY_UPDATE = """
mutation GTSF_Update($input: GalleryUpdateInput!) { galleryUpdate(input: $input) { id } }"""

DEFAULT_MIN_SCORE = 70
MARGIN = 10

# ── Settings ─────────────────────────────────────────────────────────────────


def read_settings(client):
    try:
        data = client.call_GQL(Q_SETTINGS) or {}
        conf = ((data.get("configuration") or {}).get("plugins") or {}).get(PLUGIN_ID) or {}
    except Exception as e:  # noqa: BLE001 - fall back to the safe defaults
        log.warning(f"Could not read the plugin settings, using the defaults: {e}")
        conf = {}
    try:
        min_score = int(conf.get("minScore") or 0)
    except (TypeError, ValueError):
        min_score = 0
    if not 1 <= min_score <= 100:
        min_score = DEFAULT_MIN_SCORE           # unset (0) or out of range
    return {"replaceExisting": bool(conf.get("replaceExisting")),
            "includeOrganized": bool(conf.get("includeOrganized")),
            "minScore": min_score}

# ── Name resolution (exact name or alias, case ignored) ─────────────────────


class Resolver(object):
    """Looks names up once per call."""

    def __init__(self, client):
        self.client = client
        self.cache = {}

    def _find(self, kind, name):
        key = (kind, matcher.norm(name))
        if not key[1]:
            return []
        if key not in self.cache:
            q, field = (Q_STUDIOS, "findStudios") if kind == "studio" else (Q_PERFORMERS, "findPerformers")
            data = (self.client.call_GQL(q, {"v": name.strip()}) or {}).get(field) or {}
            self.cache[key] = data.get("studios" if kind == "studio" else "performers") or []
        return self.cache[key]

    def studios(self, name):
        """Exact name or alias first; if none, the same name whatever its spaces ("ExampleStudio")."""
        if not name:
            return []
        found = self._find("studio", name)
        if found:
            return found
        key = ("studio-loose", matcher.compact(name))
        if key not in self.cache:
            rx = matcher.compact_regex(name)
            data = (self.client.call_GQL(Q_STUDIOS_LOOSE, {"v": rx}) or {}).get("findStudios") or {} if rx else {}
            self.cache[key] = data.get("studios") or []
        return self.cache[key]

    def performers(self, name):
        return self._find("performer", name)


def resolve(resolver, parsed):
    """Stash studios / performers matching the parsed names: {studio: {...}|None, studio_ids, performers:
    [{name, matches}], performer_ids}. A name matching several entries is ambiguous: kept for scoring, never
    used to fill a gallery."""
    studios = resolver.studios(parsed.get("studio"))
    perfs = [{"name": n, "matches": resolver.performers(n)} for n in parsed.get("performers") or []]
    return {
        "studio": studios[0] if len(studios) == 1 else None,
        "studio_ids": {str(s["id"]) for s in studios},
        "performers": perfs,
        "performer_ids": {str(m["id"]) for p in perfs for m in p["matches"]},
    }

# ── Candidates ───────────────────────────────────────────────────────────────


def _shift(day, n):
    return (datetime.date.fromisoformat(day) + datetime.timedelta(days=n)).isoformat()


def _phrase_regex(text):
    words = [re.escape(w) for w in matcher.norm(text).split()]
    if not words or sum(len(w) for w in words) < 4:
        return None
    return "(?i)" + r"\W+".join(words)


def candidate_filters(parsed, res):
    """The scene filters that gather candidates (each one bounded, results merged by scene id)."""
    filters = []
    phrase = _phrase_regex(parsed.get("title") or parsed.get("text"))
    if phrase:
        filters.append({"title": {"value": phrase, "modifier": "MATCHES_REGEX"}})
    for day in parsed.get("dates") or []:
        filters.append({"date": {"value": _shift(day, -1), "value2": _shift(day, 1), "modifier": "BETWEEN"}})
    if parsed.get("code"):
        filters.append({"code": {"value": parsed["code"], "modifier": "EQUALS"}})
    perf_ids = sorted({str(m["id"]) for p in res["performers"] if len(p["matches"]) == 1 for m in p["matches"]})
    studio_ids = sorted(res["studio_ids"])
    if perf_ids:
        f = {"performers": {"value": perf_ids, "modifier": "INCLUDES_ALL"}}
        if studio_ids:
            f["studios"] = {"value": studio_ids, "modifier": "INCLUDES", "depth": 0}
        filters.append(f)
    if studio_ids:
        for day in parsed.get("dates") or []:
            filters.append({"studios": {"value": studio_ids, "modifier": "INCLUDES", "depth": 0},
                            "date": {"value": _shift(day, -7), "value2": _shift(day, 7), "modifier": "BETWEEN"}})
    return filters


def path_filters(parsed_list):
    """Fallback source (slow: ~1.3 s on a large library): scenes whose file path holds the first words of
    the name, in order ("AB_123_name_caps" -> the scene file "AB_123_name.mp4")."""
    out = []
    for parsed in parsed_list:
        rx = matcher.words_regex(parsed.get("text"))
        if rx and all(f["path"]["value"] != rx for f in out):
            out.append({"path": {"value": rx, "modifier": "MATCHES_REGEX"}})
    return out


def gather_candidates(client, parsed_list, res_list, filters=None, seen=None):
    seen = {} if seen is None else seen
    if filters is None:
        filters = [f for parsed, res in zip(parsed_list, res_list) for f in candidate_filters(parsed, res)]
    for f in filters:
        data = (client.call_GQL(Q_SCENES, {"f": f, "p": PER_SOURCE}) or {}).get("findScenes") or {}
        for sc in data.get("scenes") or []:
            seen.setdefault(str(sc["id"]), sc)
    return seen


def gallery_texts(gallery):
    """The texts to parse: the title, then the zip / folder name when it differs."""
    out = []
    title = (gallery.get("title") or "").strip()
    if title:
        out.append(title)
    files = gallery.get("files") or []
    name = files[0].get("basename") if files else None
    if not name and gallery.get("folder"):
        name = (gallery["folder"].get("path") or "").replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
    if name and matcher.norm(matcher.ARCHIVE_EXT.sub("", name)) != matcher.norm(title):
        out.append(name)
    return out

# ── Plans ────────────────────────────────────────────────────────────────────


def _ref(obj):
    return {"id": str(obj["id"]), "name": obj.get("name") or obj.get("title") or ""} if obj else None


def scene_source(scene):
    return {"scene": {"id": str(scene["id"]), "name": scene.get("title") or ""},
            "title": (scene.get("title") or "").strip() or None,
            "studio": _ref(scene.get("studio")), "date": scene.get("date") or None,
            "performers": [_ref(p) for p in scene.get("performers") or []]}


def title_source(parsed, res):
    """What the parsed title alone can fill: only exact, unambiguous Stash matches; the date only when it
    has a single reading."""
    perfs = [p["matches"][0] for p in res["performers"] if len(p["matches"]) == 1]
    dates = parsed.get("dates") or []
    return {"scene": None, "studio": _ref(res["studio"]), "date": dates[0] if len(dates) == 1 else None,
            "performers": [_ref(p) for p in perfs]}


def plan_changes(gallery, source, replace):
    """GalleryUpdateInput fields (only those that change) and a readable list of the changes."""
    changes, diff = {}, []
    linked = [str(s["id"]) for s in gallery.get("scenes") or []]
    if source.get("scene") and source["scene"]["id"] not in linked:
        changes["scene_ids"] = linked + [source["scene"]["id"]]
        diff.append({"field": "scene", "before": [s.get("title") or s["id"] for s in gallery.get("scenes") or []],
                     "after": source["scene"]["name"] or source["scene"]["id"]})

    # The gallery takes the chosen scene's title, whatever the mode: the gallery title is usually the raw
    # zip / folder name the match was made from. A scene without a title changes nothing.
    cur_title, new_title = (gallery.get("title") or "").strip() or None, source.get("title")
    if new_title and cur_title != new_title:
        changes["title"] = new_title
        diff.append({"field": "title", "before": cur_title, "after": new_title})

    cur_studio = _ref(gallery.get("studio"))
    new_studio = source.get("studio")
    if new_studio and (cur_studio is None or (replace and cur_studio["id"] != new_studio["id"])):
        changes["studio_id"] = new_studio["id"]
        diff.append({"field": "studio", "before": cur_studio and cur_studio["name"], "after": new_studio["name"]})

    cur_date, new_date = gallery.get("date") or None, source.get("date")
    if new_date and (cur_date is None or (replace and cur_date != new_date)):
        changes["date"] = new_date
        diff.append({"field": "date", "before": cur_date, "after": new_date})

    cur_perfs = [_ref(p) for p in gallery.get("performers") or []]
    cur_ids = [p["id"] for p in cur_perfs]
    new_perfs = source.get("performers") or []
    if new_perfs:
        if replace:
            wanted = [p["id"] for p in new_perfs]
        else:
            wanted = cur_ids + [p["id"] for p in new_perfs if p["id"] not in cur_ids]
        if sorted(wanted) != sorted(cur_ids):
            changes["performer_ids"] = wanted
            names = {p["id"]: p["name"] for p in cur_perfs + new_perfs}
            diff.append({"field": "performers", "before": [names[i] for i in cur_ids],
                         "after": [names[i] for i in wanted]})
    return changes, diff

# ── Actions ──────────────────────────────────────────────────────────────────


def _ids(values):
    out = []
    for v in values or []:
        s = str(v).strip()
        if s.isdigit() and s not in out:
            out.append(s)
    return out


def _scene_summary(sc):
    return {"id": str(sc["id"]), "title": sc.get("title") or "", "date": sc.get("date"),
            "studio": (sc.get("studio") or {}).get("name"),
            "performers": [p.get("name") for p in sc.get("performers") or []],
            "file": ((sc.get("files") or [{}])[0] or {}).get("basename")}


def analyse(client, resolver, gallery, settings):
    """Everything the review dialog shows for one gallery."""
    texts = gallery_texts(gallery)
    parsed_list = [matcher.parse_title(t) for t in texts]
    res_list = [resolve(resolver, p) for p in parsed_list]
    out = {"id": str(gallery["id"]), "texts": texts,
           "current": {"studio": (gallery.get("studio") or {}).get("name"), "date": gallery.get("date"),
                       "performers": [p.get("name") for p in gallery.get("performers") or []],
                       "scenes": [s.get("title") or s["id"] for s in gallery.get("scenes") or []]},
           "organized": bool(gallery.get("organized")), "image_count": gallery.get("image_count") or 0}
    if not parsed_list:
        out.update(parsed=None, candidates=[], selected=None, fallback=None,
                   note="The gallery has no title and no file name to search with")
        return out

    def ranking(scenes):
        best = {}
        for parsed, res in zip(parsed_list, res_list):
            for e in matcher.rank(parsed, list(scenes.values()), res["studio_ids"], res["performer_ids"]):
                sid = str(e["scene"]["id"])
                if sid not in best or e["score"] > best[sid]["score"]:
                    best[sid] = e
        return sorted(best.values(), key=lambda e: (-e["score"], str(e["scene"]["id"])))

    scenes = gather_candidates(client, parsed_list, res_list)
    ranked = ranking(scenes)
    if not ranked or ranked[0]["score"] < settings["minScore"]:
        gather_candidates(client, parsed_list, res_list, path_filters(parsed_list), scenes)
        ranked = ranking(scenes)
    chosen = None if all(matcher.is_weak(p) for p in parsed_list) else matcher.decide(ranked, settings["minScore"], MARGIN)

    replace = settings["replaceExisting"]
    cands = []
    for e in ranked[:MAX_CANDIDATES]:
        _, diff = plan_changes(gallery, scene_source(e["scene"]), replace)
        cands.append({"scene": _scene_summary(e["scene"]), "score": e["score"], "parts": e["parts"], "changes": diff})

    main = parsed_list[0]
    _, fb_diff = plan_changes(gallery, title_source(main, res_list[0]), replace)
    out.update(
        parsed={k: main[k] for k in ("studio", "dates", "performers", "title")},
        resolved={"studio": (res_list[0]["studio"] or {}).get("name"),
                  "performers": [{"name": p["name"], "found": len(p["matches"])} for p in res_list[0]["performers"]]},
        candidates=cands,
        selected=str(chosen["scene"]["id"]) if chosen else None,
        fallback={"changes": fb_diff},
    )
    if out["organized"] and not settings["includeOrganized"]:
        out["note"] = "Organized gallery: it will not be changed (see the plugin settings)"
    return out


def action_find(client, args, settings):
    ids = _ids(args.get("gallery_ids"))[:MAX_GALLERIES]
    resolver = Resolver(client)
    results = []
    for i, gid in enumerate(ids):
        gallery = (client.call_GQL(Q_GALLERY, {"id": gid}) or {}).get("findGallery")
        if not gallery:
            results.append({"id": gid, "error": "Gallery not found"})
            continue
        try:
            results.append(analyse(client, resolver, gallery, settings))
        except Exception as e:  # noqa: BLE001 - one failing gallery does not stop the others
            log.error(f"Gallery {gid}: {traceback.format_exc()}")
            results.append({"id": gid, "error": str(e)})
        log.progress((i + 1) / len(ids))
    return {"settings": settings, "galleries": results}


def apply_one(client, resolver, gid, scene_id, settings):
    gallery = (client.call_GQL(Q_GALLERY, {"id": gid}) or {}).get("findGallery")
    if not gallery:
        return {"id": gid, "status": "error", "message": "Gallery not found"}
    if gallery.get("organized") and not settings["includeOrganized"]:
        return {"id": gid, "status": "skipped", "message": "Organized gallery"}
    if scene_id:
        scene = (client.call_GQL(Q_SCENE, {"id": scene_id}) or {}).get("findScene")
        if not scene:
            return {"id": gid, "status": "error", "message": f"Scene {scene_id} not found"}
        source = scene_source(scene)
    else:
        texts = gallery_texts(gallery)
        if not texts:
            return {"id": gid, "status": "skipped", "message": "No title or file name"}
        parsed = matcher.parse_title(texts[0])
        source = title_source(parsed, resolve(resolver, parsed))
    changes, diff = plan_changes(gallery, source, settings["replaceExisting"])
    if not changes:
        return {"id": gid, "status": "unchanged", "message": "Nothing to change"}
    client.call_GQL(M_GALLERY_UPDATE, {"input": dict(changes, id=gid)})
    text = "; ".join(f"{d['field']}: {d['before'] or 'none'} -> {d['after']}" for d in diff)
    log.info(f"Gallery {gid} updated" + (f" from scene {scene_id}" if scene_id else " from its title") + f": {text}")
    return {"id": gid, "status": "updated", "changes": diff}


def action_apply(client, args, settings):
    items = [i for i in (args.get("items") or []) if isinstance(i, dict)][:MAX_GALLERIES]
    resolver = Resolver(client)
    results = []
    for item in items:
        gid = (_ids([item.get("gallery_id")]) or [None])[0]
        if not gid:
            continue
        sid = (_ids([item.get("scene_id")]) or [None])[0] if item.get("scene_id") is not None else None
        try:
            results.append(apply_one(client, resolver, gid, sid, settings))
        except Exception as e:  # noqa: BLE001 - one failing gallery does not stop the others
            log.error(f"Gallery {gid}: {traceback.format_exc()}")
            results.append({"id": gid, "status": "error", "message": str(e)})
    return {"results": results}


ACTIONS = {"find": action_find, "apply": action_apply}


def main():
    try:
        plugin_input = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return {"error": "Invalid JSON received on stdin"}
    if LIB_ERROR:
        log.error(LIB_ERROR)
        return {"error": LIB_ERROR}
    args = plugin_input.get("args") or {}
    action = ACTIONS.get(args.get("action"))
    if not action:
        return {"error": f"Unknown action {args.get('action')!r} (expected: {', '.join(ACTIONS)})"}
    try:
        client = StashClient(plugin_input.get("server_connection"), check=False)
        return {"output": action(client, args, read_settings(client))}
    except Exception as e:  # noqa: BLE001 - every failure is reported to Stash
        log.error(traceback.format_exc())
        return {"error": str(e)}


if __name__ == "__main__":
    sys.stdout.write(json.dumps(main()) + "\n")
