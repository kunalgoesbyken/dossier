import importlib
import logging
import os

import httpx

from dossier import wikipedia
from dossier.checks import same_name

log = logging.getLogger("dossier")

RESERVED = {"paste", "file", "url"}
CH_API = "https://api.company-information.service.gov.uk"
CH_TIMEOUT = 20
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")


class Provider:
    name = ""
    label = ""
    needs = ()
    free = True
    capped = False
    covers = ()

    def configured(self):
        return all(os.environ.get(var) for var in self.needs)

    def search(self, subject):
        raise NotImplementedError

    def describe(self):
        return {"name": self.name, "label": self.label, "free": self.free, "needs": list(self.needs), "configured": self.configured()}


class WikipediaProvider(Provider):
    name = "wikipedia"
    label = "Wikipedia"
    capped = True

    def search(self, subject):
        page = wikipedia.fetch_person(subject)
        if page is None:
            return []
        return [{"label": f"Wikipedia: {page['title']}", "kind": "other", "text": page["text"]}]


def month_year(born):
    if not isinstance(born, dict) or not born.get("year"):
        return ""
    month = born.get("month")
    return f"{MONTHS[month - 1]} {born['year']}" if isinstance(month, int) and 1 <= month <= 12 else str(born["year"])


def appointment_sentence(name, item):
    appointed = item.get("appointed_to") or {}
    company = appointed.get("company_name") or "an unnamed company"
    number = appointed.get("company_number")
    role = (item.get("officer_role") or "officer").replace("-", " ")
    where = f"{company} (company number {number})" if number else company
    parts = [f"{name} is recorded as {role} of {where}."]
    if item.get("appointed_on"):
        parts.append(f"{name} was appointed as {role} of {company} on {item['appointed_on']}.")
    if item.get("resigned_on"):
        parts.append(f"{name} resigned as {role} of {company} on {item['resigned_on']}.")
    else:
        parts.append(f"No resignation date is recorded for {name} at {company}.")
    return " ".join(parts)


class CompaniesHouseProvider(Provider):
    name = "companies_house"
    label = "UK Companies House officer records (free key, untested without a key)"
    needs = ("COMPANIES_HOUSE_API_KEY",)
    covers = ("company registries",)

    def get(self, path, **params):
        response = httpx.get(CH_API + path, params=params, auth=(os.environ["COMPANIES_HOUSE_API_KEY"], ""), headers=wikipedia.HEADERS, timeout=CH_TIMEOUT)
        response.raise_for_status()
        return response.json()

    def search(self, subject):
        found = self.get("/search/officers", q=subject, items_per_page=20).get("items") or []
        matches = [o for o in found if same_name(subject, (o.get("title") or "").replace(",", " "))]
        if len(matches) != 1:
            return []
        officer = matches[0]
        link = (officer.get("links") or {}).get("self") or ""
        if not link.startswith("/officers/"):
            return []
        appointments = self.get(link).get("items") or []
        title = officer.get("title") or subject
        header = [f"Companies House officer record for {title}."]
        born = month_year(officer.get("date_of_birth"))
        if born:
            header.append(f"Born {born}.")
        if officer.get("address_snippet"):
            header.append(f"Address on record: {officer['address_snippet']}.")
        lines = [appointment_sentence(title, item) for item in appointments]
        return [{"label": f"Companies House: {title}", "kind": "registry_extract", "text": "\n".join([" ".join(header), *lines])}] if lines else []


PROVIDERS = {}


def register(provider):
    if not provider.name or provider.name in RESERVED:
        raise ValueError("provider name is not allowed")
    PROVIDERS[provider.name] = provider


def load_env(specs):
    for spec in (s.strip() for s in specs.split(",")):
        if not spec:
            continue
        try:
            module, _, cls = spec.partition(":")
            register(getattr(importlib.import_module(module), cls)())
        except Exception:
            log.exception("provider %s skipped", spec)


register(WikipediaProvider())
register(CompaniesHouseProvider())
load_env(os.environ.get("DOSSIER_PROVIDERS", ""))
