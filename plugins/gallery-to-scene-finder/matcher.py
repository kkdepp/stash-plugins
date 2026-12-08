"""GalleryToSceneFinder: title parsing and scene scoring (pure functions, no I/O).

A gallery title (or zip file name) may hold any mix of studio, date, performers and scene title, in
many layouts, for example:

    [Studio.com] Performer A & Performer B - Scene Title (31-05-2018).zip
    [Studio] 2025-08-21 Performer - Scene Title.zip
    Performer - Scene TitleJune 16, 2023 l ZIP size; 114 MB l Picture resolution; 3000px l ... Cover.zip

parse_title() splits it into guesses; score_scene() rates how well a Stash scene matches them, and
decide() picks the best candidate only when it is both good enough and clearly ahead of the next one.
"""

import datetime
import difflib
import re
import unicodedata

# ── Text helpers ─────────────────────────────────────────────────────────────

ARCHIVE_EXT = re.compile(r"\.(zip|rar|7z|cbz|cbr|tar|tgz|gz)$", re.I)
TLD = re.compile(r"\.(com|net|org|xxx|tv|io|co\.uk|co|de|fr|eu|nl|es|it|cz)$", re.I)

# Segments made of file details ("ZIP size; 114 MB", "Picture resolution; 3000px", "Number of photos ...")
JUNK_WORDS = re.compile(
    r"\b(zip|rar|size|resolution|number of|photos?|pics?|pictures?|images?|imgs?|"
    r"\d+\s*(?:mb|gb|kb|px|p)|megapixels?)\b", re.I)
# File details glued to the end without a separator ("... Total images; 92 Size; 115 89 MB"): from the
# first "<label>;" or "<label>:" to the end
DETAILS_TAIL = re.compile(
    r"\s+(?:total\s+(?:images?|pics?|photos?)|number\s+of\s+(?:images?|pics?|photos?)|zip\s+size|size|"
    r"picture\s+resolution|resolution)\s*[;:].*$", re.I)
# Scene code: a standalone number of 5 to 8 digits ("[Studio] YY MM DD 123456 Names")
RE_CODE = re.compile(r"(?<![\w.])(\d{5,8})(?![\w.])")
# Separators between such segments: " l ", " | ", " • "
JUNK_SPLIT = re.compile(r"\s+[l|•·]\s+")
# Noise at the end of the text
TRAILING_NOISE = re.compile(
    r"[\s_.\-]*(?:\bcover\b|\b\d{3,5}\s*px\b|\b\d+\s*(?:photos?|pics?|pictures?|images?|imgs?)\b|"
    r"\bx\s?\d{1,4}\b|\b\d{3,4}p\b|\bset\b)\s*$", re.I)
# Bracket noise ("[96 pics]", "(3000px)", "[1080p]", "[HD]")
BRACKET_NOISE = re.compile(r"^(?:\d+\s*(?:photos?|pics?|pictures?|images?|imgs?)|x?\d+|\d{3,5}\s*px|"
                           r"\d{3,4}p|hd|uhd|4k|fhd|sd|zip|images?|pics?|photos?)$", re.I)

# Look-alike characters that downloaders write in file names instead of the ones a file name cannot hold
# ("08⁄07⁄18" with a fraction slash, " ¦ " with a broken bar): read as the ASCII character they stand for.
# Applied after the path is split off, so a slash here never cuts the name.
LOOKALIKES = str.maketrans({
    "⁄": "/",   # ⁄ fraction slash
    "∕": "/",   # ∕ division slash
    "⧸": "/",   # ⧸ big solidus
    "／": "/",   # ／ fullwidth solidus
    "¦": "|",   # ¦ broken bar
    "∣": "|",   # ∣ divides
    "｜": "|",   # ｜ fullwidth vertical line
    "│": "|",   # │ box drawings light vertical
})

NAME_SPLIT = re.compile(r"\s*(?:&|,|\+|/|\band\b|\bfeat\.?|\bft\.?|\bwith\b)\s*", re.I)
# Separators that mark a list of names on their own (a comma alone may be part of a title)
STRONG_NAME_SEP = re.compile(r"&|\+|\band\b|\bfeat\.?|\bft\.?", re.I)
SEGMENT_SPLIT = re.compile(r"\s+[-–—~]+\s+")


def norm(text):
    """Lower case, no accents, words separated by single spaces."""
    if not text:
        return ""
    text = unicodedata.normalize("NFKD", str(text))
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return " ".join(re.sub(r"[^0-9a-z]+", " ", text).split())


def compact(text):
    """norm() without spaces: "Ex Ample" and "ExAmple" compare equal."""
    return norm(text).replace(" ", "")


def contains_phrase(haystack_norm, phrase_norm):
    """Whole-word phrase test on norm()ed strings."""
    return bool(phrase_norm) and f" {phrase_norm} " in f" {haystack_norm} "


# ── Dates ────────────────────────────────────────────────────────────────────

MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8,
          "sep": 9, "oct": 10, "nov": 11, "dec": 12}
_MONTH = (r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
          r"sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)")
# "June 16, 2023", "Jun 16th 2023"
RE_MDY_TEXT = re.compile(_MONTH + r"\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)", re.I)
# "16 June 2023", "16th of June, 2023"
RE_DMY_TEXT = re.compile(r"(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?" + _MONTH + r"\.?,?\s+(\d{4})(?!\d)", re.I)
RE_YMD = re.compile(r"(?<!\d)((?:19|20)\d{2})[-._/](\d{1,2})[-._/](\d{1,2})(?!\d)")
RE_XXY = re.compile(r"(?<!\d)(\d{1,2})[-._/](\d{1,2})[-._/]((?:19|20)\d{2})(?!\d)")
# "31-07-11", "11-25-16": day or month first, two-digit year last (dashes or slashes)
RE_XXYY = re.compile(r"(?<![\d.\-/])(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?![\d.\-/])")
# "title-09-04-20-135-pictures": two-digit groups inside a hyphenated slug, order unknown (tried last)
RE_SLUG = re.compile(r"(?<![\d.])(\d{2})-(\d{2})-(\d{2})(?![\d.])")
RE_YMD_SHORT = re.compile(r"(?<!\d)(?<!\d\.)(\d{2})\.(\d{2})\.(\d{2})(?!\d)(?!\.\d)")   # scene releases: 18.05.31
RE_YMD_COMPACT = re.compile(r"(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)")
RE_YMD_SPACED = re.compile(r"(?<![\w.])(\d{2}) (\d{2}) (\d{2})(?![\w.])")   # scene releases: "[Studio] YY MM DD"


def _date(y, m, d):
    try:
        return datetime.date(int(y), int(m), int(d)).isoformat()
    except ValueError:
        return None


def _month_start_ok(text, start):
    """A month name must start a word, or be written "June" (capital, then lower case) when glued to the
    text before it ("TitleJune 16", "TitleABFebruary 3", "Part 1September 3"). This keeps "Omar 5, 2020" and
    "OMAR 5, 2020" from reading as March 5."""
    if start == 0 or not text[start - 1].isalnum():
        return True
    if text[start].isupper() and text[start + 1:start + 2].islower():
        return True
    # "3000xNOV 3": all capitals, glued to lower case or a number
    prev = text[start - 1]
    return text[start:start + 3].isupper() and (prev.islower() or prev.isdigit())


def extract_dates(text):
    """Find the first date in `text`. Returns (dates, text without it): `dates` lists the possible
    readings (two for an ambiguous 05-06-2018: day-month first, then month-day), empty if none."""
    for rx, kind in ((RE_MDY_TEXT, "mdy_text"), (RE_DMY_TEXT, "dmy_text"), (RE_YMD, "ymd"),
                     (RE_XXY, "xxy"), (RE_YMD_COMPACT, "ymd"), (RE_YMD_SHORT, "short"), (RE_XXYY, "xxyy"),
                     (RE_SLUG, "slug"), (RE_YMD_SPACED, "short")):
        for m in rx.finditer(text):
            if kind == "mdy_text":
                if not _month_start_ok(text, m.start()):
                    continue
                dates = [_date(m.group(3), MONTHS[m.group(1)[:3].lower()], m.group(2))]
            elif kind == "dmy_text":
                dates = [_date(m.group(3), MONTHS[m.group(2)[:3].lower()], m.group(1))]
            elif kind == "ymd":
                dates = [_date(m.group(1), m.group(2), m.group(3))]
            elif kind in ("xxy", "xxyy"):
                a, b = int(m.group(1)), int(m.group(2))
                y = m.group(3) if kind == "xxy" else "20" + m.group(3)
                dates = [_date(y, b, a), _date(y, a, b)] if a != b else [_date(y, b, a)]
            elif kind == "slug":
                a, b, c = m.group(1), m.group(2), m.group(3)
                dates = [_date("20" + a, b, c), _date("20" + c, b, a), _date("20" + c, a, b)]
            else:
                dates = [_date("20" + m.group(1), m.group(2), m.group(3))]
            dates = [d for i, d in enumerate(dates) if d and d not in dates[:i]]
            if dates:
                return dates, (text[:m.start()] + " " + text[m.end():])
    return [], text


# ── Title parsing ────────────────────────────────────────────────────────────


def _strip_junk_segments(text):
    parts = JUNK_SPLIT.split(text)
    if len(parts) > 1 and any(JUNK_WORDS.search(p) for p in parts[1:]):
        parts = [parts[0]] + [p for p in parts[1:] if not JUNK_WORDS.search(p)]
    return " ".join(parts)


def _strip_trailing_noise(text):
    prev = None
    while prev != text:
        prev = text
        text = TRAILING_NOISE.sub("", text).strip(" -_.,;")
    return text


def _clean_studio(name):
    name = TLD.sub("", name.strip())
    return " ".join(name.replace("_", " ").split())


def split_names(text):
    return [n.strip(" .-_") for n in NAME_SPLIT.split(text or "") if n and n.strip(" .-_")]


def looks_like_names(segment):
    """True when a segment reads as a list of performer names: a strong separator (&, +, and, feat),
    or comma-separated parts that are all short and digit-free ("Ann Sample, Bea Test")."""
    if STRONG_NAME_SEP.search(segment):
        return True
    parts = split_names(segment)
    return len(parts) >= 2 and all(1 <= len(p.split()) <= 4 and not re.search(r"\d", p) for p in parts)


def parse_title(raw):
    """Split a gallery title or zip name into guesses:
    {raw, text, studio, dates, performers, title, segments}. `text` is the cleaned whole text (dates,
    studio and file details removed), used for whole-text matching when the layout is unknown."""
    text = (raw or "").strip()
    text = text.replace("\\", "/").rsplit("/", 1)[-1]     # a full path: keep the file name
    text = text.translate(LOOKALIKES)
    text = ARCHIVE_EXT.sub("", text)
    text = _strip_junk_segments(text)
    text = DETAILS_TAIL.sub("", text)

    dates, text = extract_dates(text)

    # Bracketed groups ("[Studio.com]"): the first one that is not file noise is the studio, the
    # others are dropped (a bracketed date was already taken out above, leaving "()").
    # The first group that is not file noise is the studio; the next one ("(Scene Title)") is kept as a
    # title for names whose only other part is a list of performers.
    studio, bracket_title = None, None
    for m in re.finditer(r"[\[({]([^\])}]*)[\])}]", text):
        inner = m.group(1).strip()
        if inner and not BRACKET_NOISE.match(inner):
            if studio is None:
                studio = _clean_studio(inner)
            else:
                bracket_title = " ".join(inner.split())
                break
    text = re.sub(r"[\[({][^\])}]*[\])}]", " ", text)

    # A code inside a part is taken out of it; a code that is a part of its own ("Studio - Name - 12345") is
    # left in place, so that the layout of the parts (studio first when there are three) is unchanged.
    code = None
    m = RE_CODE.search(text)
    if m:
        code = m.group(1)
        before, after = text[:m.start()].rstrip(), text[m.end():].lstrip()
        alone = (not before or before[-1] in "-–—~") and (not after or after[0] in "-–—~")
        if not alone:
            text = before + " " + after

    # Dotted / underscored names ("Ann.Sample") when the text has no real spaces
    text = text.replace("_", " ")
    if text.count(".") > text.count(" "):
        text = text.replace(".", " ")
    text = " ".join(text.split())
    text = _strip_trailing_noise(text)
    text = text.strip(" -–—~_.,;")

    segments = [s.strip(" -_.,;") for s in SEGMENT_SPLIT.split(text) if s.strip(" -_.,;")]
    performers, title = [], None
    if len(segments) >= 2:
        if studio is None and len(segments) >= 3:
            studio = _clean_studio(segments[0])
            rest = segments[1:]
        else:
            rest = segments
        perf_idx = next((i for i, s in enumerate(rest) if looks_like_names(s)), 0)
        performers = split_names(rest[perf_idx])
        title = " - ".join(s for i, s in enumerate(rest) if i != perf_idx) or None
    elif segments:
        title = segments[0]
    if bracket_title and not performers and (not segments or looks_like_names(segments[0])) and len(segments) <= 1:
        performers = split_names(segments[0]) if segments else []
        title = bracket_title

    return {"raw": raw or "", "text": text, "studio": studio or None, "dates": dates,
            "performers": performers, "title": title, "segments": segments, "code": code}


# ── Scoring ──────────────────────────────────────────────────────────────────

WEIGHTS = {"title": 0.40, "date": 0.25, "performers": 0.20, "studio": 0.15}


def _tokens(s):
    return set(norm(s).split())


def text_similarity(a, b):
    """0..1: the better of a character ratio and a token overlap (Dice)."""
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return 0.0
    ratio = difflib.SequenceMatcher(None, na, nb).ratio()
    ta, tb = set(na.split()), set(nb.split())
    dice = 2.0 * len(ta & tb) / (len(ta) + len(tb))
    return max(ratio, dice)


def _scene_names(perf):
    names = [perf.get("name")] + list(perf.get("alias_list") or [])
    return [n for n in (norm(x) for x in names) if n]


def _date_score(dates, scene_date):
    if not dates:
        return None
    if not scene_date:
        return 0.5
    try:
        sd = datetime.date.fromisoformat(scene_date[:10])
    except ValueError:
        return 0.5
    best = 0.0
    for d in dates:
        gap = abs((datetime.date.fromisoformat(d) - sd).days)
        best = max(best, 1.0 if gap == 0 else 0.8 if gap == 1 else 0.3 if gap <= 7 else 0.0)
    return best


def _studio_score(parsed, scene, studio_ids):
    st = scene.get("studio")
    guess = parsed.get("studio")
    if not st:
        return 0.5 if guess else None
    if studio_ids and str(st.get("id")) in studio_ids:
        return 1.0
    names = [st.get("name")] + list(st.get("aliases") or [])
    cnames = {compact(n) for n in names if compact(n)}
    if guess and compact(guess) in cnames:
        return 1.0
    ctext = compact(parsed.get("text"))
    if any(len(c) >= 4 and c in ctext for c in cnames):
        return 0.8
    return 0.0 if guess else None


def _performer_score(parsed, scene, performer_ids):
    perfs = scene.get("performers") or []
    guesses = [norm(n) for n in parsed.get("performers") or [] if norm(n)]
    if not perfs:
        return 0.5 if guesses else None
    text = norm(parsed.get("text"))
    performer_ids = performer_ids or set()
    all_names = [n for p in perfs for n in _scene_names(p)]
    # Titles usually leave male performers out: when the scene has others, only those must be found.
    expected = [p for p in perfs if p.get("gender") != "MALE"] or perfs
    matched_scene = sum(1 for p in expected if str(p.get("id")) in performer_ids
                        or any(contains_phrase(text, n) for n in _scene_names(p)))
    precision = matched_scene / len(expected)
    if not guesses:
        return precision if matched_scene else None
    cnames = {n.replace(" ", "") for n in all_names}
    recall = sum(1 for g in guesses if g.replace(" ", "") in cnames) / len(guesses)
    return (precision + recall) / 2.0


def _file_stem(basename):
    return re.sub(r"\.\w{2,4}$", "", basename or "")


def _one_title_score(parsed, st):
    """0..1: how well the parsed title / text matches one scene title or file name."""
    title = parsed.get("title")
    best = text_similarity(title, st) if title else 0.0
    st_tokens = _tokens(st)
    text_tokens = _tokens(parsed.get("text"))
    if st_tokens:
        # the scene title inside the gallery name ("Performer - Title (date)")
        contained = len(st_tokens & text_tokens) / len(st_tokens)
        best = max(best, 0.9 * contained if len(st_tokens) >= 2 else 0.6 * contained)
        # the gallery title inside a longer scene title ("Big Party" in "Big Party: ... for A & B")
        title_tokens = _tokens(title)
        if len(title_tokens) >= 2:
            best = max(best, 0.85 * len(title_tokens & st_tokens) / len(title_tokens))
    best = max(best, 0.8 * text_similarity(parsed.get("text"), st))
    # "Part 1" vs "Part 2": titles of a series are near-identical, a short number tells them apart
    ours = set(re.findall(r"\b\d{1,3}\b", norm(title or parsed.get("text"))))
    theirs = set(re.findall(r"\b\d{1,3}\b", norm(st)))
    if ours and theirs and not ours & theirs:
        best *= 0.7
    return best


def _title_score(parsed, scene):
    """Best match against the scene's title and its file names (a gallery is often named after the file)."""
    names = [scene.get("title")] + [_file_stem(f.get("basename")) for f in scene.get("files") or []]
    names = [n for n in names if n and norm(n)]
    if not names:
        return None
    return max(_one_title_score(parsed, n) for n in names)


def is_weak(parsed):
    """Too little to go on for a pre-selected match: a single word and no date ("name.zip")."""
    return not parsed.get("dates") and len(norm(parsed.get("text")).split()) < 2


def compact_regex(text):
    """Case-insensitive regex matching `text` whatever its spaces and punctuation ("ExampleStudio" ->
    "Example Studio"), anchored on the whole value. None when nothing is left to match."""
    chars = compact(text)
    if len(chars) < 3:
        return None
    return "(?i)^" + "[\\W_]*".join(re.escape(c) for c in chars) + "$"


def words_regex(text, max_words=5):
    """Case-insensitive regex for the first words of `text` in order, separated by anything
    ("AB_123_name" matches "ab 123 name"). None for fewer than 2 words."""
    words = norm(text).split()[:max_words]
    if len(words) < 2:
        return None
    return "(?i)" + "[\\W_]+".join(re.escape(w) for w in words)


def score_scene(parsed, scene, studio_ids=None, performer_ids=None):
    """Rate one scene against a parsed title. Returns {score (0-100), parts {name: 0..1 or None}}.
    `studio_ids` / `performer_ids` are the Stash ids the parsed names resolved to (sets of str)."""
    parts = {
        "title": _title_score(parsed, scene),
        "date": _date_score(parsed.get("dates"), scene.get("date")),
        "studio": _studio_score(parsed, scene, studio_ids),
        "performers": _performer_score(parsed, scene, performer_ids),
    }
    used = {k: v for k, v in parts.items() if v is not None}
    if not used:
        return {"score": 0, "parts": parts}
    total = sum(WEIGHTS[k] * v for k, v in used.items()) / sum(WEIGHTS[k] for k in used)
    if len(used) < 2:
        total *= 0.8        # a single kind of evidence is never a sure match
    return {"score": round(100 * total), "parts": parts}


def rank(parsed, scenes, studio_ids=None, performer_ids=None):
    """Score every scene, best first. Each entry: {scene, score, parts}."""
    out = []
    for sc in scenes:
        r = score_scene(parsed, sc, studio_ids, performer_ids)
        out.append({"scene": sc, "score": r["score"], "parts": r["parts"]})
    out.sort(key=lambda e: (-e["score"], str(e["scene"].get("id"))))
    return out


def decide(ranked, threshold=70, margin=10):
    """The best entry when its score reaches `threshold` and beats the next one by `margin`, else None."""
    if not ranked or ranked[0]["score"] < threshold:
        return None
    if len(ranked) > 1 and ranked[0]["score"] - ranked[1]["score"] < margin:
        return None
    return ranked[0]
