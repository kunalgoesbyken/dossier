# Dossier: KYC screening with receipts

A director was a minister until 2019. Your bank onboards him in 2020. Was he a politically exposed person (PEP) that day, and can you show the auditor why you decided what you did?

Dossier answers from a graph of dated facts. Enter a customer and the onboarding date. Every answer comes with the role, its start and end dates, the exact source sentence, the path through the graph, and a case note you can paste into the customer's file.

Built on [HydraDB](https://github.com/hydra-db/hydradb) (graph database) and [SelfGraph](https://github.com/hydra-db/selfgraph) (text to bi-temporal graph) for the HydraDB "Prove It" hackathon.

- Live app: https://legendary-pancake-p95p99p7p7jh6j9j-7860.app.github.dev (GitHub shows a "development port" notice on the first visit; press Continue)
- Walkthrough video: WALKTHROUGH_URL
- Benchmark harness: [`bench/`](bench), results: [`results/REPORT.md`](results/REPORT.md)

## Who it is for

Compliance teams at banks, fintechs, crypto exchanges and payment firms screen every customer and their directors before onboarding and again at each periodic review. Two of those checks depend on dates:

- **PEP status.** Did this person hold a public role on the onboarding date? Many rules (the EU's, for one) keep treating a former office holder as a PEP for at least 12 months after they leave, so the dates matter as much as the role.
- **Adverse media.** What did the news say about them, and what was known on the day you decided?

Today that means paid list vendors plus analysts reading search results by hand. Search hands the analyst a paragraph and leaves the dates to them, and the auditor's question, "what did you know then?", gets answered from memory.

## How a team uses it

| Step | In Dossier |
|---|---|
| **Onboard** | "Screen a customer": enter a name and the onboarding date. Dossier lists the roles that person held that day, each with its dates and the exact sentence it came from, and says whether that sentence is in the source. A name that is not in the graph is looked up on Wikipedia, read, added to the graph, then answered. "Screen a list" does the same for a pasted list and gives a CSV. |
| **Monitor** | A filing or article arrives. Paste it under "A new document arrives". Dossier reads the dated roles, links them to the person already in the graph, and checks each quote against the text. |
| **Review** | "What changed since the last check" lists only the records the graph learned after a given moment. |
| **Audit** | "Copy case note" gives the subject, the date checked, the answer, the quote, the source link, the model and the cost, stamped with the time of the check. When Dossier cannot answer it says so and why, and that goes in the note too. |

Agents can call the same checks over MCP at `/mcp`: `screen_person(name, date)`, `check_role(name, date)`, `ask_media(question, as_of)`, `entity_timeline(name, as_of)` and `changes(name, since)`.

## Results

TimeQA hard, official test split: 3,078 questions over 749 Wikipedia pages. Same text, same LLM (`claude-haiku-5-5`, thinking off), same answer prompt and the same context budget for every method.

| Method | Accuracy (95% range) | Cost per question | Median time |
|---|---|---|---|
| Plain vector RAG | 35.8% (34.0 to 37.5) | $0.0017 | 0.5 s |
| Hybrid: BM25 + dense + cross-encoder rerank | 39.1% (37.4 to 40.9) | $0.0017 | 1.4 s |
| **Dossier: graph facts + linked source page** | **47.3% (45.6 to 49.0)** | $0.0029, or $0.0098 with the graph build | 1.5 s |
| Ablation: the same page, graph facts removed | 39.3% (37.6 to 41.1) | $0.0029 | 1.4 s |
| Full page given (oracle, not retrieval) | 39.4% (37.6 to 41.1) | $0.0038 | 0.4 s |

**What this means for a screening team** (same rows, "Screening view" in the report):

| Method | Missed a record: said "no role found" when the page has one (2,613 answerable questions) | Right on one-date questions, the form of a PEP check (1,411) |
|---|---|---|
| Plain vector RAG | 46.0% (44.1 to 47.9) | 34.9% |
| Hybrid + rerank | 37.4% (35.4 to 39.2) | 37.6% |
| **Dossier** | **18.9% (17.3 to 20.4)** | **46.2%** |

A missed record is the costly error in screening: a PEP cleared as "nothing found". Dossier halves it (graph facts alone miss even fewer, 15.5%). The trade-off, also in the report: on the 465 questions with no gold answer, Dossier correctly says "no record" 49% of the time against the hybrid's 60%, so it sends more answers to the analyst to check, each with its quote.

- Against the hybrid, Dossier alone was right on 499 questions and the hybrid alone on 248 (McNemar p = 2.6e-20).
- The gain comes from the graph: the same source passages without the dated facts score the same as the hybrid.
- Graph facts alone score 47.3%, a tie with Dossier (p = 1.0). The linked page is kept because it lets the answer quote a full sentence, not because it scores higher.
- The graph build (one LLM pass over every page) cost $21.16. The "with the graph build" figure spreads it over the 3,078 questions.

The full table, p95 latencies, token counts and the MultiHop-RAG adverse-media run are in [`results/REPORT.md`](results/REPORT.md), written by `python -m bench.report` from the per-question rows.

## How it works

1. **Extract.** An LLM reads each page once and returns typed facts: subject, relation, object, start and end dates, and a verbatim quote.
2. **Store.** SelfGraph writes the facts into HydraDB. Each role is a `Tenure` node with `start` and `end` datetimes, linked to its subject and object, with the quote as evidence.
3. **Ask.** One LLM call turns the question into `{entity, relation, mode, dates}`. The graph resolves the entity, keeps the tenures whose dates overlap the question, and adds the best passages of the entity's own source page. The answer model sees only that context.
4. **Show.** The answer comes back with the path, the dates and the quote, and whether the quote was found word for word in its source.

## Fairness

- **TimeQA hard, official test split** (BSD-3). All design choices were made on the dev split. The test split was run once, then rerun once after fixing one truncated extraction, with no design change.
- **MultiHop-RAG** (609 news articles, ODC-BY) ships one evaluation file and no split, so we report the questions left after removing the 40 we used to debug, and label it secondary.
- **Baselines** see the same text: plain vector RAG (bge-small) and a strong hybrid (BM25 + dense, RRF, cross-encoder rerank, title prefix).
- **Statistics:** 95% bootstrap intervals and paired McNemar tests on every comparison.
- **Cost:** per question at $1 / $5 per million input / output tokens.
- No tuning on the test split, no question-type or evidence fields at query time, no gold answers in prompts or schema. Failed extractions and failed calls count as wrong.

## Rerun every number

```bash
pip install "selfgraph[kuzu] @ git+https://github.com/hydra-db/selfgraph@ab2c77b" -r requirements.txt
make data          # downloads TimeQA and MultiHop-RAG, checks sha256
make cache         # optional: every LLM reply we got, so reruns cost nothing
make eval          # runs all arms and writes results/REPORT.md
make verify        # same, offline from the cache; numbers must match
```

`make eval` runs on Kuzu by default. Set `DOSSIER_STORE=hydradb` with a HydraDB node to run on HydraDB, as the published numbers were (GitHub Actions workflow [`eval.yml`](.github/workflows/eval.yml)). [`docs/HYDRADB_NOTES.md`](docs/HYDRADB_NOTES.md) shows SelfGraph on HydraDB and on Kuzu return identical graphs.

`make app` runs the site locally. It needs `GEMINI_API_KEY` and the built graphs.

## Limits

- The live site answers with Gemini flash-lite (about $0.0002 a question); the benchmark uses Claude Haiku. Live answers can differ from the benchmark rows.
- The as-of date picker and "A new document arrives" are product features; the benchmark does not test them.
- Dossier finds the role. Deciding whether a role is a public function is still the analyst's call.
- Extraction misses facts, and TimeQA's gold answers have noise: some "unanswerable" questions can be answered from the page.
- The live demo runs in a GitHub Codespace. It stops after 4 idle hours, and documents added there reset on restart.

## Layout

- `dossier/`: the app. `core.py` (checks against the graph), `api.py` (FastAPI), `mcp_server.py`, `checks.py` (input limits)
- `web/`: the front end, plain HTML, CSS and JavaScript
- `bench/`: the harness. `timeqa/run.py`, `mhrag/run.py`, `report.py`, `common.py` (cached LLM calls, stats), `store.py` (Kuzu or HydraDB)
- `scripts/`: graph loader, server start, HydraDB smoke and store checks
- `docs/`: HydraDB notes and the walkthrough script
