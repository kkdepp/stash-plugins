#!/usr/bin/env python3
"""File Browser: read-only backend (raw plugin interface, called through runPluginOperation).

Lists folders of the Stash library and creates the temporary links through which the page reads a
file (see kkdepp_lib/py/media_links.py). Zip archives are read by the browser itself.
The codec and frame rate of a video come from Stash's own ffprobe.
Nothing is written outside this plugin's own folder.
"""

import importlib.util
import json
import os
import subprocess
import sys
import traceback

PLUGIN_DIR = os.path.dirname(os.path.realpath(__file__))
LIB_ID = "kkdepp_lib"
LIB_VERSION = "1.4.0"
API_NEEDED = {"stash_client": 1, "media_links": 2, "file_listing": 1}
PROBE_TIMEOUT = 20           # seconds


class LibraryMissing(Exception):
    """The library plugin is missing or too old (message is shown to the user)."""


def lib_module(name):
    """A module of the kkdepp_lib plugin, installed next to this one."""
    path = os.path.join(os.path.dirname(PLUGIN_DIR), LIB_ID, "py", name + ".py")
    needed = f"File Browser needs the {LIB_ID} plugin {LIB_VERSION} or later: install or update it"
    if not os.path.isfile(path):
        raise LibraryMissing(needed)
    spec = importlib.util.spec_from_file_location(f"{LIB_ID}_{name}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if getattr(module, "API_VERSION", 0) < API_NEEDED[name]:
        raise LibraryMissing(needed)
    return module


def log_error(message):
    for line in str(message).splitlines():
        sys.stderr.write(f"\x01e\x02[File Browser] {line}\n")


def library_roots(connection):
    client = lib_module("stash_client").StashClient(connection)
    data = client.call_GQL("query { configuration { general { stashes { path } } } }")
    return [s["path"] for s in data["configuration"]["general"]["stashes"]]


def ffprobe_path(connection):
    client = lib_module("stash_client").StashClient(connection)
    return client.call_GQL("query { systemStatus { ffprobePath } }")["systemStatus"]["ffprobePath"] or "ffprobe"


class ProbeError(Exception):
    """The video could not be examined (message is shown to the user)."""


def parse_fps(text):
    """'30000/1001' -> 29.97. None when unknown ('0/0')."""
    try:
        number, _, divisor = str(text).partition("/")
        return round(float(number) / float(divisor or 1), 3) or None
    except (ValueError, ZeroDivisionError):
        return None


def probe(ffprobe, path, start=None, end=None):
    """Codec, dimensions and frame rate of a video file, or of the bytes [start, end) of an archive."""
    url = "file:" + path
    if start is not None:
        start, end = int(start), int(end)
        if not 0 <= start < end:
            raise ProbeError("invalid range")
        url = f"subfile,,start,{start},end,{end},,:{url}"
    command = [ffprobe, "-v", "error", "-protocol_whitelist", "file,subfile", "-select_streams", "V:0",
               "-show_entries", "stream=codec_name,width,height,avg_frame_rate,r_frame_rate", "-of", "json", "-i", url]
    try:
        done = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=PROBE_TIMEOUT)
        streams = json.loads(done.stdout or b"{}").get("streams")
    except subprocess.TimeoutExpired:
        raise ProbeError("reading the video took too long")
    except (OSError, ValueError) as e:
        raise ProbeError(f"ffprobe failed: {e}")
    if not streams:
        raise ProbeError("no video information found")
    s = streams[0]
    return {"codec": s.get("codec_name"), "width": s.get("width"), "height": s.get("height"),
            "fps": parse_fps(s.get("avg_frame_rate")) or parse_fps(s.get("r_frame_rate"))}


def handle(args, connection):
    action = args.get("action")
    links = lib_module("media_links").MediaLinks(PLUGIN_DIR)
    if action == "ping":
        return {"ok": links.ping(str(args.get("name") or ""))}
    if action == "unlink":
        links.remove(str(args.get("name") or ""))
        return {"ok": True}

    roots = library_roots(connection)
    if action == "roots":
        links.cleanup()                     # links left by tabs closed without notice
        return {"roots": roots}
    if action == "list":
        links.cleanup()
        return {"roots": roots, "entries": lib_module("file_listing").list_dir(args.get("path"), roots)}
    if action == "size":
        return {"size": lib_module("file_listing").measure_size(args.get("path"), roots)}
    if action == "probe":
        path = lib_module("file_listing").checked_path(args.get("path"), roots)
        return {"video": probe(ffprobe_path(connection), path, args.get("start"), args.get("end"))}
    if action == "link":
        return {"name": links.create(args.get("path"), roots, archives=True)}
    return {"error": "unknown action"}


def main():
    try:
        data = json.load(sys.stdin)
        result = handle(data.get("args") or {}, data.get("server_connection") or {})
    except Exception as e:
        # Errors meant for the user, from this file or from the library's modules
        if type(e).__name__ in ("LibraryMissing", "MediaLinkError", "ListingError", "ProbeError"):
            result = {"error": str(e)}
        else:
            log_error(traceback.format_exc())
            result = {"error": f"unexpected error: {e}"}
    print(json.dumps({"output": result}), file=sys.stdout)


if __name__ == "__main__":
    main()
