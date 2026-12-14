import calendar
import datetime as dt
import hashlib
import itertools
import json
import logging
import os
import re
import secrets
import string
import threading
import time
from collections import OrderedDict
from pathlib import Path

from selfgraph.ids import entity_id

from bench.timeqa import run as tq
from dossier import core, providers
from dossier.checks import MAX_NAME, MAX_QUESTION, MAX_SOURCE, MIN_QUESTION, BusyError, ConfigError, InputError, check_date, check_since, check_text, name_words

log = logging.getLogger("dossier")

KINDS = ("cv", "employer_letter", "registry_extract", "annual_report", "news", "other")
ALPHABET = string.ascii_letters + string.digits
ID_LENGTH = 12
KEY_LENGTH = 6
MAX_DOCS = 12
MAX_CASES = 200
MAX_LABEL = 80
PROVIDER_DOCS = 3
LOOKBACK_MONTHS = int(os.environ.get("PEP_LOOKBACK_MONTHS", "12"))
PUBLIC_RETRY_SECONDS = 30
MAX_PUBLIC_CACHE = 500
BUSY = "Another document is being read. Try again in a moment."
SAMPLE_DIR = Path(__file__).resolve().parent.parent / "data" / "sample_case"
SEARCHABLE = ("sanctions lists", "PEP lists", "adverse media", "company registries")
FILLER_WORDS = {"ltd", "limited", "inc", "llc", "plc", "corp", "co", "gmbh", "the", "a", "an", "of", "at", "and"}
PUBLIC_SYSTEM = (
    "You help an analyst spot roles that may be a prominent public function in the FATF sense: "
    "head of state or government, minister, member of a legislature, senior judge, senior military or government official, "
    "executive of a state-owned company, political party leader, head of a central bank or international organisation. "
    "You get a numbered list of roles, each with the sentence it came from. Use only what the list says. "
    "Do not guess that a company is state-owned unless the list says so. A private-sector role is not a public function. "
    "Reply with only a JSON list of the numbers of the roles that may be a public function, like [0, 3], or [] when none."
)
CASE_ANSWER = (
    "You help an analyst read a customer file. Answer the question using only the numbered facts from the customer's documents. "
    "Reply in one or two short plain sentences, naming roles, organisations and dates as the facts give them, and cite the fact numbers like [2]. "
    "Call the customer by name. If the facts do not answer the question, reply exactly: unanswerable"
)
LOOKBACK_NOTE = "12 months is the minimum look-back in EU and UK rules; FATF says it is risk-based. For analyst review."

_cases = OrderedDict()
_cases_lock = threading.Lock()
_public = OrderedDict()
_public_lock = threading.Lock()


def listing(items):
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def check_case_id(value):
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise InputError("case_id must be text")
    return value


def clean_subject(value):
    name = " ".join(check_text(value, MAX_NAME, "name").replace("_", " ").split())
    if len(name) > MAX_NAME - 20:
        raise InputError(f"name is longer than {MAX_NAME - 20} characters")
    return name


def clean_label(value):
    if value is None:
        return ""
    return " ".join(check_text(value, MAX_LABEL, "label").split()) if str(value).strip() else ""


def clean_kind(value):
    kind = str(value or "").strip().lower()
    return kind if kind in KINDS else "other"


def fit_text(text):
    text = text.strip()
    if len(text) <= MAX_SOURCE:
        return text, False
    return text[:MAX_SOURCE].rsplit("\n", 1)[0].strip() or text[:MAX_SOURCE], True


def find_case(case_id):
    with _cases_lock:
        found = _cases.get(case_id) if isinstance(case_id, str) else None
    if found is None:
        raise LookupError("case")
    return found


def new_case(subject):
    with _cases_lock:
        while True:
            case_id = "".join(secrets.choice(ALPHABET) for _ in range(ID_LENGTH))
            if case_id not in _cases:
                break
    key = "".join(secrets.choice(ALPHABET) for _ in range(KEY_LENGTH))
    return {
        "id": case_id,
        "key": key,
        "subject": subject,
        "scoped": f"{subject} ({key})",
        "subject_type": None,
        "created_at": core.utc_now(),
        "documents": [],
        "by_source": {},
        "next": 1,
        "spent": {"inp": 0, "out": 0},
    }


def register_case(case):
    dropped = []
    with _cases_lock:
        _cases[case["id"]] = case
        while len(_cases) > MAX_CASES:
            dropped.append(_cases.popitem(last=False)[1])
    for old in dropped:
        forget_case(old)


def ingest(case_id, subject, label, kind, text, origin, truncated=False):
    case_id = check_case_id(case_id)
    label, kind = clean_label(label), clean_kind(kind)
    text = check_text(text, MAX_SOURCE, "text")
    wanted = clean_subject(subject) if subject not in (None, "") else None
    if case_id is None and wanted is None:
        raise InputError("name is required")
    with core.live_slot(core.SCREEN_WAIT, BUSY):
        existing = find_case(case_id) if case_id else None
        if existing is not None:
            if wanted and wanted.casefold() != existing["subject"].casefold():
                raise InputError("This file belongs to a different name.")
            if len(existing["documents"]) >= MAX_DOCS:
                raise InputError(f"A file holds at most {MAX_DOCS} documents.")
        case = existing or new_case(wanted)
        doc_id = f"d{case['next']}"
        began = time.time()
        added = core.read_source(case["scoped"], text, core.CASE_TAG, name=case["subject"], suffix=f"{case['key']}-{doc_id}", subject_type=case["subject_type"], cache=True, graph_key="cases")
        rows = added["facts"]
        doc = {
            "doc_id": doc_id,
            "label": label or f"Document {case['next']}",
            "kind": kind,
            "chars": len(text),
            "facts": len(rows),
            "dated": sum(1 for r in rows if r["start"] or r["end"]),
            "quotes_verified": sum(1 for r in rows if r["quote_verified"]),
            "added_at": added["screened_at"],
            "origin": origin,
            "truncated": truncated,
            "cached": added["cached"],
            "cost_usd": added["cost_usd"],
            "read_ms": round((time.time() - began) * 1000),
            "known_at": known_now(),
        }
        case["subject_type"] = case["subject_type"] or added["subject_type"]
        case["next"] += 1
        case["documents"].append(doc)
        case["by_source"][added["source_id"]] = doc
        case["spent"]["inp"] += added["tokens_in"]
        case["spent"]["out"] += added["tokens_out"]
        if existing is None:
            register_case(case)
    return case, {"inp": added["tokens_in"], "out": added["tokens_out"]}, added["cached"]


def add_document(case_id, subject, label, kind, text, origin="paste", truncated=False):
    started = time.time()
    case, usage, cached = ingest(case_id, subject, label, kind, text, origin, truncated)
    return build_view(case, started, [usage], None, cached)


def add_from_provider(case_id, name, query=None):
    started = time.time()
    case = find_case(check_case_id(case_id))
    provider = providers.PROVIDERS.get(name) if isinstance(name, str) else None
    if provider is None:
        raise LookupError("provider")
    if not provider.configured():
        raise ConfigError("This source is not configured on this server.")
    if provider.capped and not core.wiki_budget_left():
        raise BusyError("Too many new pages were read this hour. Try again later.")
    found = provider.search(query or case["subject"])
    if not found:
        raise LookupError("results")
    usages, cached = [], True
    for item in found[:PROVIDER_DOCS]:
        text, truncated = fit_text(str(item.get("text") or ""))
        _, usage, hit = ingest(case["id"], None, item.get("label"), item.get("kind"), text, provider.name, truncated)
        usages.append(usage)
        cached = cached and hit
    return build_view(case, started, usages, None, cached)


def forget_case(case):
    pages = core.state()["src"]
    for source in case["by_source"]:
        text = pages.pages.get(source)
        if text is not None:
            core.forget_extraction(case["subject"], text)
    core.drop_pages(pages, list(case["by_source"]))


def delete_case(case_id):
    with core.live_slot(core.SCREEN_WAIT, BUSY):
        with _cases_lock:
            case = _cases.pop(case_id, None) if isinstance(case_id, str) else None
        if case is None:
            raise LookupError("case")
        forget_case(case)
    return {"deleted": True}


def view(case_id, as_of=None, known_at=None):
    started = time.time()
    case = find_case(case_id)
    return build_view(case, started, [], check_date(as_of), None, check_known(case, known_at))


def known_now():
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def moment(value):
    found = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    return found if found.tzinfo else found.replace(tzinfo=dt.timezone.utc)


def check_known(case, value):
    if value is None or value == "":
        return None
    text = check_since(value)
    if moment(text) < moment(case["created_at"]):
        raise InputError("known_at is before this file was opened")
    return text


def sample():
    index = json.loads((SAMPLE_DIR / "index.json").read_text(encoding="utf-8"))
    return {
        "subject": index["subject"],
        "documents": [{"label": d["label"], "kind": d["kind"], "text": (SAMPLE_DIR / d["file"]).read_text(encoding="utf-8")} for d in index["documents"]],
    }


def warm_sample():
    try:
        found = sample()
        subject = clean_subject(found["subject"])
        for doc in found["documents"]:
            core.warm_extraction(subject, doc["text"].strip())
        shown = None
        for doc in found["documents"]:
            shown = add_document(shown and shown["case_id"], found["subject"], doc["label"], doc["kind"], doc["text"])
        delete_case(shown["case_id"])
    except Exception:
        log.exception("sample warm-up failed")


def span_lo(value):
    found = tq.span(value)
    return found[0] if found else None


def span_hi(value):
    found = tq.span(value)
    return found[1] if found else None


def valid_date(value):
    return value if value and tq.span(value) else None


def make_entry(tenure, case, verified):
    props = tenure["props"]
    page = props.get("page")
    doc = case["by_source"].get(page)
    if doc is None:
        return None
    start, end = valid_date(props.get("start_text")), valid_date(props.get("end_text"))
    return {
        "entry_id": str(tenure["id"]),
        "relation": props.get("relation") or "other",
        "object": tenure["object"],
        "object_type": tenure["object_type"],
        "organisation": None,
        "start": start,
        "end": end,
        "end_state": "ended" if end else "present" if props.get("ongoing") else "unknown",
        "quote": props.get("quote") or "",
        "quote_verified": bool(verified(props, page)),
        "doc_id": doc["doc_id"],
        "doc_label": doc["label"],
        "doc_kind": doc["kind"],
    }


def period_of(entry):
    return entry["doc_id"], entry["start"], entry["end"], entry["end_state"]


def linked(role, employer):
    said, other = role["quote"].casefold(), employer["quote"].casefold()
    return bool(said and other) and (said in other or other in said or employer["object"].casefold() in said)


def merge_organisations(entries):
    employers = [e for e in entries if e["relation"] == "employer"]
    for employer in employers:
        employer["organisation"] = employer["object"]
    merged = set()
    for role in entries:
        if role["relation"] in core.HELD_RELATIONS and role["relation"] != "employer":
            found = [e for e in employers if period_of(e) == period_of(role) and linked(role, e)]
            if len(found) == 1:
                role["organisation"] = found[0]["object"]
                merged.add(found[0]["entry_id"])
    return [e for e in entries if e["entry_id"] not in merged]


def timeline_key(entry):
    start = span_lo(entry["start"]) or span_lo(entry["end"])
    return (start is None, start or dt.date.min, entry["object"].casefold(), entry["entry_id"])


async def case_subject(graph, case):
    if case["subject_type"] is None:
        return None
    return await graph.entities.get(entity_id(case["subject_type"], case["scoped"]))


async def tenures_known(graph, subject, known_at):
    around = await graph.neighbors(subject.id, depth=2, direction="out", limit=2000, known_at=known_at)
    found = {n.entity.id: n.entity for n in around.neighbors}
    roles = {r.to_entity: r for r in around.relations if r.type == "SUBJECT" and r.from_entity == subject.id}
    objects = {r.from_entity: r.to_entity for r in around.relations if r.type == "OBJECT"}
    out = []
    for tenure_id, rel in roles.items():
        tenure = found.get(tenure_id)
        if tenure is None:
            continue
        obj = found.get(objects.get(tenure_id))
        out.append({"id": tenure_id, "rel": rel.id, "props": tenure.properties, "object": obj.name if obj else "?", "object_id": objects.get(tenure_id), "object_type": obj.type if obj else "Thing"})
    return out


async def read_tenures(graph, case, known_at=None):
    subject = await case_subject(graph, case)
    if subject is None:
        return []
    return await tenures_known(graph, subject, known_at) if known_at else await tq.tenures_of(graph, subject)


async def read_diff(graph, case, since):
    subject = await case_subject(graph, case)
    return None if subject is None else (subject, await graph.diff(since, entity=str(subject.id)))


def subject_of(entry):
    return entry["organisation"] or entry["object"]


def words_of(entry):
    text = f"{entry['object']} {entry['organisation'] or ''}".replace("(", " ").replace(")", " ")
    return name_words(text) - FILLER_WORDS


def same_subject(a, b):
    small, large = sorted((words_of(a), words_of(b)), key=len)
    return bool(small) and small <= large and (small == large or len(small) >= 2)


def family(entry):
    return "held" if entry["relation"] in core.HELD_RELATIONS else entry["relation"]


def apart(left, right):
    a, b = tq.span(left), tq.span(right)
    return bool(a and b and (a[1] < b[0] or b[1] < a[0]))


def stint(entry):
    return span_lo(entry["start"]) or dt.date.min, span_hi(entry["end"]) or dt.date.max


def overlaps(a, b):
    first, second = stint(a), stint(b)
    return first[0] <= second[1] and second[0] <= first[1]


def says(entry, what):
    if what == "start":
        return f"{entry['doc_label']} says started {entry['start']}"
    if entry["end_state"] == "present":
        return f"{entry['doc_label']} says still held"
    return f"{entry['doc_label']} says ended {entry['end']}"


def pair_conflicts(a, b):
    kinds = []
    if apart(a["start"], b["start"]):
        kinds.append(("start_differs", "start"))
    if {a["end_state"], b["end_state"]} == {"present", "ended"}:
        kinds.append(("ended_vs_ongoing", "end"))
    elif a["end_state"] == b["end_state"] == "ended" and apart(a["end"], b["end"]):
        kinds.append(("end_differs", "end"))
    return [{"kind": kind, "object": subject_of(a), "plain": f"{says(a, what)}; {says(b, what)}", "a": a, "b": b} for kind, what in kinds]


def find_conflicts(entries):
    dated = [e for e in entries if e["start"] or e["end"]]
    found = []
    for a, b in itertools.combinations(dated, 2):
        if a["doc_id"] == b["doc_id"] or family(a) != family(b) or not same_subject(a, b) or not overlaps(a, b):
            continue
        first, second = sorted((a, b), key=lambda e: int(e["doc_id"][1:]))
        found.extend(pair_conflicts(first, second))
    found.sort(key=lambda c: (c["kind"], c["object"].casefold(), c["a"]["entry_id"], c["b"]["entry_id"]))
    return [dict(c, conflict_id=f"c{i}") for i, c in enumerate(found, 1)]


def months_before(day, months):
    index = day.year * 12 + day.month - 1 - months
    year, month = divmod(index, 12)
    return dt.date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def public_prompt(roles):
    lines = []
    for i, e in enumerate(roles):
        period = f"{e['start'] or '?'} to {e['end'] or e['end_state']}"
        where = f" at {e['organisation']}" if e["organisation"] and e["organisation"] != e["object"] else ""
        lines.append(f"{i}: {e['relation']}: {e['object']}{where} ({period}) | {e['quote']}")
    return "\n".join(lines)


def parse_indices(text, count):
    found = json.loads(text[text.find("["):text.rfind("]") + 1])
    if not isinstance(found, list):
        raise ValueError("not a list")
    return sorted({i for i in found if type(i) is int and 0 <= i < count})


def public_roles(case, entries, usages):
    roles = sorted((e for e in entries if e["relation"] in core.HELD_RELATIONS), key=lambda e: (e["relation"], e["object"], e["organisation"] or "", e["start"] or "", e["end"] or "", e["quote"]))
    if not roles:
        return [], False
    key = hashlib.sha256(json.dumps([[e["relation"], e["object"], e["organisation"], e["start"], e["end"], e["end_state"], e["quote"]] for e in roles]).encode("utf-8")).hexdigest()
    with _public_lock:
        cached = _public.get(key)
        if cached is None or (cached["failed"] and time.time() - cached["at"] >= PUBLIC_RETRY_SECONDS):
            try:
                text, usage = core.gemini(PUBLIC_SYSTEM, public_prompt(roles), 400, timeout=20, retries=1)
                usages.append(usage)
                case["spent"]["inp"] += usage["inp"]
                case["spent"]["out"] += usage["out"]
                cached = {"picked": parse_indices(text, len(roles)), "failed": False, "at": time.time()}
            except Exception:
                log.exception("public-office call failed")
                cached = {"picked": [], "failed": True, "at": time.time()}
            _public[key] = cached
            while len(_public) > MAX_PUBLIC_CACHE:
                _public.popitem(last=False)
    return [roles[i]["entry_id"] for i in cached["picked"]], cached["failed"]


def as_of_block(entries, public, date_text):
    day = dt.date.fromisoformat(date_text)
    cutoff = months_before(day, LOOKBACK_MONTHS)
    held, unknown, recent = [], [], []
    for e in entries:
        if e["relation"] not in core.HELD_RELATIONS:
            continue
        start, end = span_lo(e["start"]), span_hi(e["end"])
        in_force = False
        if start and start <= day:
            if e["end_state"] == "present" or (end and end >= day):
                held.append(e["entry_id"])
                in_force = True
            elif e["end_state"] == "unknown":
                unknown.append(e["entry_id"])
        if not in_force and e["entry_id"] in public and end and cutoff <= end < day:
            recent.append(e["entry_id"])
    noun = lambda n: "role" if n == 1 else "roles"
    if held:
        headline = f"Held {len(held)} {noun(len(held))} on {date_text}"
    elif unknown or recent:
        headline = f"No role in the documents is confirmed on {date_text}"
    else:
        headline = f"Nothing in the documents covers {date_text}"
    if unknown:
        headline += f"; {len(unknown)} {'more ' if held else ''}{noun(len(unknown))} with no end date"
    if recent:
        headline += f"; {len(recent)} possible public-office {noun(len(recent))} ended within {LOOKBACK_MONTHS} months before this date, for analyst review"
    return {
        "date": date_text,
        "held": held,
        "ended_recently": recent,
        "unknown_end": unknown,
        "lookback_months": LOOKBACK_MONTHS,
        "ended_recently_note": f"Ended within {LOOKBACK_MONTHS} months before this date. {LOOKBACK_NOTE}",
        "headline": headline,
    }


def coverage_block(case, public_failed):
    docs = case["documents"]
    lines = []
    for d in docs:
        line = f"{d['label']}: {d['dated']} dated roles, {d['quotes_verified']} quotes found word for word"
        lines.append(line + (f" (first {MAX_SOURCE} characters read)" if d["truncated"] else ""))
    wiki = any(d["origin"] == "wikipedia" for d in docs)
    lines.append("Wikipedia: page added" if wiki else "Wikipedia: not added")
    used = {d["origin"] for d in docs} - {"wikipedia"}
    for name in sorted(used & set(providers.PROVIDERS)):
        lines.append(f"{providers.PROVIDERS[name].label}: {sum(1 for d in docs if d['origin'] == name)} documents read")
    covered = {c for name in used if name in providers.PROVIDERS for c in providers.PROVIDERS[name].covers}
    missing = [c for c in SEARCHABLE if c not in covered]
    limits = ["Extracted from the documents provided and not independently verified.", "Only the documents added here were read."]
    if missing:
        limits.append(f"Not searched: {listing(missing)}.")
    limits.append("No result here means nothing was found in these documents, not that none exists.")
    if public_failed:
        limits.append("The public-office check did not run, so no role is marked.")
    return {"documents": len(docs), "wikipedia": "added" if wiki else "not added", "lines": lines, "limits": " ".join(limits)}


def history_of(case):
    return [{"doc_id": d["doc_id"], "label": d["label"], "kind": d["kind"], "known_at": d["known_at"]} for d in case["documents"]]


def change_row(kind, relation, entries):
    entry = entries.get(str(relation.to_entity))
    if entry is None:
        return None
    return {"change": kind, "at": relation.created_at.isoformat(), **{k: entry[k] for k in ("entry_id", "relation", "object", "organisation", "start", "end", "end_state", "quote", "doc_id", "doc_label")}}


def changes(case_id, since=None):
    started = time.time()
    case = find_case(check_case_id(case_id))
    since = check_since(since) if since not in (None, "") else case["created_at"]
    S = core.state()
    graph = S["cases"]
    found = core.run_async(read_diff(graph, case, since))
    history = history_of(case)
    for step in history:
        step["changes"] = {"added": [], "revised": [], "retired": []}
    if found is None:
        return core.reply(started, [], case_id=case["id"], since=since, until=known_now(), changes=[], history=history)
    subject, diff = found
    verified = core.quote_checker(S["src"].pages)
    entries = {e["entry_id"]: e for e in merge_organisations(list(filter(None, (make_entry(t, case, verified) for t in core.run_async(tq.tenures_of(graph, subject))))))}
    rows = []
    for kind, relations in (("added", diff.relations_added), ("revised", diff.relations_revised), ("retired", diff.relations_retired)):
        for relation in relations:
            if relation.type == "SUBJECT" and relation.from_entity == subject.id:
                row = change_row(kind, relation, entries)
                if row:
                    rows.append(row)
    rows.sort(key=lambda r: r["at"])
    windows = list(zip([case["created_at"]] + [h["known_at"] for h in history], history))
    for low, step in windows:
        lo, hi = moment(low), moment(step["known_at"])
        for row in rows:
            if lo < moment(row["at"]) <= hi:
                step["changes"][row["change"]].append(row)
    return core.reply(started, [], case_id=case["id"], since=since, until=diff.until.isoformat(), changes=rows, history=history)


def build_view(case, started, usages, as_of, cached, known_at=None):
    if known_at:
        case = dict(case, documents=[d for d in case["documents"] if moment(d["known_at"]) <= moment(known_at)])
    S = core.state()
    verified = core.quote_checker(S["src"].pages)
    tenures = core.run_async(read_tenures(S["cases"], case, known_at))
    entries = sorted(merge_organisations(list(filter(None, (make_entry(t, case, verified) for t in tenures)))), key=timeline_key)
    public, failed = public_roles(case, entries, usages)
    spent = [{"inp": case["spent"]["inp"], "out": case["spent"]["out"]}]
    docs = case["documents"]
    return core.reply(
        started,
        usages,
        case_id=case["id"],
        subject=case["subject"],
        created_at=case["created_at"],
        documents=[dict(d) for d in docs],
        timeline=entries,
        conflicts=find_conflicts(entries),
        public_roles=public,
        coverage=coverage_block(case, failed),
        as_of=as_of_block(entries, set(public), as_of) if as_of else None,
        totals=dict(documents=len(docs), tokens_in=spent[0]["inp"], tokens_out=spent[0]["out"], cost_usd=core.spend(spent)["cost_usd"], seconds=round(sum(d["read_ms"] for d in docs) / 1000, 1)),
        cached=cached,
        screened_at=core.utc_now(),
        history=history_of(case) if not known_at else history_of(find_case(case["id"])),
        known_at=known_at,
    )


async def every_record(graph, case, subject):
    tenures = await tq.tenures_of(graph, subject)
    if not tenures:
        return subject, [], "no_records"
    lines = [f"Facts about {case['subject']} from the customer's documents (relation: object | period | evidence):"]
    lines += [tq.fmt(i + 1, t) for i, t in enumerate(tenures)]
    return subject, tenures, "all_records", tq.clip_tokens("\n".join(lines), tq.CAP)


SCHEMA_COVER = {"type", "relation", "property", "schema_only"}


def file_answerability(graph, S, case, question):
    report = core.run_async(graph.check_answerable(question))
    tenures = core.run_async(read_tenures(graph, case))
    parts = [case["subject"], *(S["src"].pages.get(page, "") for page in case["by_source"])]
    parts += [f'{t["object"]} {t["props"].get("relation") or ""}' for t in tenures]
    words = lambda value: " " + " ".join(re.findall(r"\w+", value.casefold())) + " "
    text = words(" ".join(parts))
    terms = [t for t in report.terms if t.term.strip()]
    missing = [t.term for t in terms if t.status not in SCHEMA_COVER and not t.term.isdigit() and words(t.term) not in text]
    verdict = "not_answerable" if terms and len(missing) == len(terms) else "partial" if missing else "answerable"
    return {"verdict": verdict, "missing": missing}


def ask(case_id, question, as_of=None):
    started = time.time()
    case = find_case(check_case_id(case_id))
    question = check_text(question, MAX_QUESTION, "question", MIN_QUESTION)
    as_of = check_date(as_of)
    S = core.state()
    graph = S["cases"]
    subject = core.run_async(case_subject(graph, case))
    if subject is None:
        return core.reply(started, [], case_id=case["id"], answer="This file has no documents yet.", abstained=True, cannot_answer=True, missing_terms=[], answerability=None, records=[], why="empty_file")
    answerability = file_answerability(graph, S, case, question)
    missing = answerability["missing"]
    if answerability["verdict"] == "not_answerable":
        return core.reply(started, [], case_id=case["id"], answer="Nothing in this file covers that question.", abstained=True, cannot_answer=True, missing_terms=missing, answerability=answerability, records=[], why="not_answerable")
    parsed, parse_usage = core.parse_question(tq.PARSE, tq.parse_json, question)
    parsed["entity"] = case["scoped"]
    if as_of:
        parsed.update({"mode": "point", "from": as_of, "to": None})
    found = core.run_async(tq.graph_context(graph, parsed, question, None, "F")) if tq.span(parsed.get("from")) else core.run_async(every_record(graph, case, subject))
    if len(found) < 4:
        return core.reply(started, [parse_usage], case_id=case["id"], answer=core.ROLE_GAPS.get(found[2], core.ROLE_NO_RECORD), abstained=True, cannot_answer=False, missing_terms=missing, answerability=answerability, records=[], why=found[2], parse=parsed)
    _, tenures, why, context = found
    asked = core.as_of_question(case["subject"], parsed.get("relation"), as_of) if as_of else question
    answer, answer_usage = core.gemini(CASE_ANSWER, tq.answer_user(context, asked), 200)
    abstained = tq.is_abstain(answer)
    verified = core.quote_checker(S["src"].pages)
    records = [dict(e, n=i + 1) for i, e in ((i, make_entry(t, case, verified)) for i, t in enumerate(tenures)) if e]
    usage = [parse_usage, answer_usage]
    case["spent"]["inp"] += sum(u["inp"] for u in usage)
    case["spent"]["out"] += sum(u["out"] for u in usage)
    return core.reply(started, usage, case_id=case["id"], answer=core.ROLE_UNSETTLED if abstained else answer, abstained=abstained, cannot_answer=False, missing_terms=missing, answerability=answerability, records=records, why=why, parse=parsed)
