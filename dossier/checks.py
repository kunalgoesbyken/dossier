from datetime import date

MAX_QUESTION = 1000
MAX_NAME = 200
MIN_QUESTION = 3


class InputError(ValueError):
    pass


def check_date(value):
    if value is None or value == "":
        return None
    try:
        date.fromisoformat(value)
    except (TypeError, ValueError):
        raise InputError("as_of must be a date like 2019-06-30")
    return value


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


def find_entity(core, name, kind, as_of=None):
    try:
        found = core.entity(name, kind, as_of)
    except LookupError:
        raise LookupError(name)
    if not found or not found.get("entity"):
        raise LookupError(name)
    return found
