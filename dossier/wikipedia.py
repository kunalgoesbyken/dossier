from urllib.parse import quote

import httpx

from dossier.checks import MAX_SOURCE, same_name

API = "https://en.wikipedia.org/w/api.php"
PAGE_URL = "https://en.wikipedia.org/wiki/"
HEADERS = {"User-Agent": "Dossier/1.0 (hackathon demo)"}
TIMEOUT = 20
TAIL_SECTIONS = {"references", "external links", "see also", "notes", "further reading", "bibliography", "sources", "footnotes", "citations"}
LIVING_PEOPLE = "Category:Living people"
PERSON_CATEGORY_ENDS = (" births", " deaths")


def page_url(name):
    return PAGE_URL + quote(name.replace(" ", "_"), safe="_(),")


def lookup(name):
    response = httpx.get(
        API,
        headers=HEADERS,
        timeout=TIMEOUT,
        params={
            "action": "query",
            "format": "json",
            "formatversion": 2,
            "generator": "search",
            "gsrsearch": name,
            "gsrnamespace": 0,
            "gsrlimit": 1,
            "prop": "extracts|pageprops|categories",
            "explaintext": 1,
            "exlimit": 1,
            "ppprop": "disambiguation",
            "cllimit": "max",
            "redirects": 1,
        },
    )
    response.raise_for_status()
    pages = (response.json().get("query") or {}).get("pages") or []
    return pages[0] if pages else None


def is_person(page):
    if "disambiguation" in (page.get("pageprops") or {}):
        return False
    titles = [c.get("title", "") for c in page.get("categories") or []]
    return LIVING_PEOPLE in titles or any(t.endswith(PERSON_CATEGORY_ENDS) for t in titles)


def article_text(extract):
    kept = []
    for line in extract.splitlines():
        heading = line.strip()
        if heading.startswith("==") and heading.strip("= ").lower() in TAIL_SECTIONS:
            break
        kept.append(line)
    text = "\n".join(kept).strip()
    return text if len(text) <= MAX_SOURCE else text[:MAX_SOURCE].rsplit("\n", 1)[0]


def fetch_person(name):
    page = lookup(name)
    if not page or not is_person(page) or not same_name(name, page["title"]):
        return None
    text = article_text(page.get("extract") or "")
    if not text:
        return None
    return {"title": page["title"], "url": page_url(page["title"]), "text": text}
