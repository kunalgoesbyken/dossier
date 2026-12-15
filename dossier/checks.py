import unicodedata
from datetime import date, datetime, timezone

MAX_QUESTION = 1000
MAX_NAME = 200
MAX_TITLE = 200
MAX_SOURCE = 40000
MIN_QUESTION = 3


class BusyError(RuntimeError):
    pass


class InputError(ValueError):
    pass


class ConfigError(RuntimeError):
    pass


def check_date(value):
    if value is None or value == "":
        return None
    try:
        date.fromisoformat(value)
    except (TypeError, ValueError):
        raise InputError("as_of must be a date like 2019-06-30")
    return value


def parse_moment(text):
    found = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return found if found.tzinfo else found.replace(tzinfo=timezone.utc)


def check_since(value):
    if not isinstance(value, str) or not value.strip():
        raise InputError("since is required, like 2026-12-01 or 2026-12-01T10:30:00Z")
    text = value.strip()
    try:
        moment = parse_moment(text)
    except ValueError:
        raise InputError("since must be a date or timestamp like 2026-12-01 or 2026-12-01T10:30:00Z")
    if moment > datetime.now(timezone.utc):
        raise InputError("since is in the future")
    return text


def need_date(value):
    checked = check_date(value)
    if checked is None:
        raise InputError("date is required, like 2019-06-30")
    return checked


def check_text(value, limit, label, minimum=1):
    if not isinstance(value, str):
        raise InputError(f"{label} must be text")
    text = value.strip()
    if len(text) < minimum:
        raise InputError(f"{label} is too short")
    if len(text) > limit:
        raise InputError(f"{label} is longer than {limit} characters")
    return text


def name_words(value):
    plain = unicodedata.normalize("NFKD", value.split("(")[0].casefold())
    return set("".join(ch if ch.isalnum() else " " for ch in plain if not unicodedata.combining(ch)).split())


def same_name(left, right):
    a, b = name_words(left), name_words(right)
    if not a or not b:
        return False
    small, large = sorted((a, b), key=len)
    return small == large or (len(small) >= 2 and small <= large)


def find_entity(core, name, kind, as_of=None):
    try:
        found = core.entity(name, kind, as_of)
    except LookupError:
        raise LookupError(name)
    if not found or not found.get("entity"):
        raise LookupError(name)
    return found
