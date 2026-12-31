"""Read-only listing of folders and measuring of folder sizes, limited to given root folders.

Part of the kkdepp_lib library plugin: loaded by file path like media_links.py (see its header),
then API_VERSION is checked. API_VERSION grows by one with each backward-compatible addition.
"""

import os
import stat as statmod
import time

API_VERSION = 1

SIZE_BUDGET = 30         # seconds spent measuring one folder


class ListingError(Exception):
    """A path that may not be read (message is shown to the user)."""


def checked_path(path, roots):
    """The normalised path, if it is one of the roots or below one. Raises ListingError otherwise."""
    if not isinstance(path, str) or not path.startswith("/") or "\0" in path:
        raise ListingError("invalid path")
    path = "/" + os.path.normpath(path).lstrip("/")
    for root in roots or []:
        if not isinstance(root, str) or not root.startswith("/"):
            continue
        root = "/" + os.path.normpath(root).lstrip("/")
        if path == root or path.startswith(root.rstrip("/") + "/"):
            return path
    raise ListingError("only folders of the Stash library can be browsed")


def list_dir(path, roots):
    """Entries of a folder: [{path, name, dir, mtime, size}]. mtime and size are None when unknown
    (the size of a folder needs measure_size)."""
    path = checked_path(path, roots)
    entries = []
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    st = e.stat()                    # follows links, like Stash's scan
                    is_dir = statmod.S_ISDIR(st.st_mode)
                    mtime, size = st.st_mtime, (None if is_dir else st.st_size)
                except OSError:                      # broken link, or a file removed meanwhile
                    is_dir, mtime, size = False, None, None
                # A name that is not valid UTF-8 cannot travel in JSON: shown, but not openable
                name = e.name.encode("utf-8", "replace").decode("utf-8")
                entries.append({"path": path.rstrip("/") + "/" + name, "name": name, "dir": is_dir,
                                "mtime": mtime, "size": size})
    except OSError as e:
        raise ListingError(e.strerror or str(e))
    return entries


def measure_size(path, roots, budget=SIZE_BUDGET):
    """Total size of the files under a folder (links not followed): {bytes, files, complete}.
    Stops after `budget` seconds with complete=False, so a huge or slow tree never holds the call."""
    deadline = time.monotonic() + budget
    stack = [checked_path(path, roots)]
    total = files = 0
    complete = True
    while stack:
        folder = stack.pop()
        try:
            with os.scandir(folder) as it:
                for e in it:
                    if time.monotonic() > deadline:
                        return {"bytes": total, "files": files, "complete": False}
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(e.path)
                        elif e.is_file(follow_symlinks=False):
                            total += e.stat(follow_symlinks=False).st_size
                            files += 1
                    except OSError:
                        complete = False
        except OSError:
            complete = False
    return {"bytes": total, "files": files, "complete": complete}
