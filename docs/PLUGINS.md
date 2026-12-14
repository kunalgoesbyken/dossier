# Adding a source

Anything that needs a key or costs money is a plug-in. It is off until its environment variables are set, and nothing in Dossier requires it.

A source is a small class with a name, a label, the environment variables it needs, whether it is free, and a `search(subject)` method that returns plain-text documents. Each document goes through the same reading and quote check as a pasted document, so every fact keeps its quote and a found-in-source mark.

Built in: `wikipedia` (free) and `companies_house` (free key in `COMPANIES_HOUSE_API_KEY`, not tested without a key).

A paid list, for example a sanctions or PEP list API, is added the same way: subclass `Provider`, list its key in `needs`, and turn each hit into a text sentence with its dates. Set `covers` to the kinds of list it searches (`"sanctions lists"`, `"PEP lists"`, `"adverse media"`, `"company registries"`) so the "Not searched" line in the case coverage stays true.

Example, saved as `my_source.py` on the server:

```python
import os
import httpx
from dossier.providers import Provider


class ExampleList(Provider):
    name = "example_list"
    label = "Example list"
    free = False
    needs = ("EXAMPLE_LIST_KEY",)
    covers = ("sanctions lists",)

    def search(self, subject):
        r = httpx.get("https://api.example.com/search", params={"q": subject}, headers={"Authorization": os.environ["EXAMPLE_LIST_KEY"]}, timeout=20)
        r.raise_for_status()
        sentences = [f"{h['name']} is listed since {h['listed_on']}: {h['reason']}." for h in r.json()["hits"]]
        return [{"label": "Example list hits", "kind": "other", "text": "\n".join(sentences)}] if sentences else []
```

Load it with `DOSSIER_PROVIDERS=my_source:ExampleList` (comma separated for several). A class that fails to import is logged and skipped. `GET /api/providers` shows each source and whether it is configured; `POST /api/case/provider` with `{"case_id": "...", "provider": "example_list"}` adds its documents to a case.

The model that reads documents is also a setting: `DOSSIER_LIVE_MODEL`.
