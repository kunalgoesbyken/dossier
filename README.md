# Dossier: dated customer timelines with source quotes

Every customer due diligence file asks the same questions: what roles has this person held, when, and did any of them make them a politically exposed person (PEP) on the date that matters? The answers sit in the customer's own documents: a CV, an employer letter, a company registry extract, an annual report, a news clip.

Dossier reads those documents and builds one dated timeline of roles, directorships and jobs. Every entry carries the exact sentence it came from, checked word for word against the document. Where two documents disagree on a date, Dossier puts both quotes side by side. Pick a date and it shows what the person held that day, what ended in the 12 months before, and which roles may be public office. The output is a file note an analyst can paste into the customer's record.

It works for any customer, not only famous ones: it reads what the customer hands you. Public sources such as Wikipedia, and paid data vendors, plug in as optional sources.

**Why the benchmark is the product.** TimeQA measures one skill: reading a dated role out of text and answering "what did this person hold on this date". The Customer file runs that same step on the customer's own documents. On TimeQA's official test split, with the same LLM, Dossier answered 47.0% right against 39.1% for hybrid search, and missed a dated record 7.6% of the time against 37.4% for hybrid search and 46.0% for vector search. The price: it says "no record" less often when there truly is none (see Results).

Built on [HydraDB](https://github.com/hydra-db/hydradb) (graph database) and [SelfGraph](https://github.com/hydra-db/selfgraph) (text to bi-temporal graph).

- Live app: https://dossier-kyc.onrender.com (sleeps when idle; the first visit wakes it in about a minute)
- Backup link: https://legendary-pancake-p95p99p7p7jh6j9j-7860.app.github.dev (GitHub shows a "development port" notice on the first visit; press Continue)
- Walkthrough video: https://www.loom.com/share/b5972eedb96d4aa684a2dc3da65df6b0
- Launch video: https://github.com/kunalgoesbyken/dossier/releases/download/launch-video/dossier-launch.mp4
- Write-up: [Dates, not chunks](docs/BLOG.md), why a graph reads a career better than vector search
- Benchmark harness: [`bench/`](bench), results: [`results/REPORT.md`](results/REPORT.md)

## Hosting notes

The live app runs on Render's free plan. The HydraDB store is built ahead of time and shipped inside the image, so a cold start only starts the database and the web server. Render puts the app to sleep after 15 minutes without visits; the next visit wakes it, which takes about a minute. Files added to a case live until the app sleeps. News questions need more than the free plan's 512 MB of memory, so on Render they point to the backup link; role questions, screening and case files all run there. The backup link runs the same image on a free GitHub Codespace and has no uptime guarantee.

Reading a new document or asking a question calls a Gemini model on the free tier, which has daily and per-minute limits. When the first model is limited the app falls back to Claude Haiku, the model the benchmark uses; if that also fails the page shows an error and you can try again in a minute. The sample case is stored with its model output, so it loads without a model call.

## Who it is for

Compliance and onboarding teams at banks, fintechs, crypto exchanges and payment firms. Every customer file, not only the famous ones, needs the customer's roles, directorships and jobs with dates. Today an analyst reads the CV, the registry extract and the employer letter by hand, retypes the dates, and hopes the sources agree.

Two checks depend on those dates:

- **Public office.** Did the customer hold a public role on the date that matters? Many rules (the EU's and the UK's, for example) keep treating a former office holder as a politically exposed person for at least 12 months after they leave. FATF calls the look-back risk-based.
- **Consistency.** Do the documents agree? A CV that says 2015 and a registry that says 2017 is a question for the analyst, and the auditor will ask what you saw.

## How a team uses it

| Step | In Dossier |
|---|---|
| **Add** | Open "Customer file", type the customer's name and add their documents: paste text, upload a .txt or .pdf, or give a web page address. The sample file is a synthetic customer. |
| **Read** | Each document becomes dated entries (role, organisation, start, end), each with the exact sentence it came from and a check that the sentence is in the document word for word. |
| **Compare** | Where two documents give different dates for the same role, Dossier shows both quotes side by side as a possible date conflict for analyst review. A role with no stated end is listed as "end not stated", never as held. |
| **Review** | Pick a date: what the customer held that day, what ended in the 12 months before, and which roles may be public office, marked for the analyst to decide. "Copy file note" gives the note for the customer's record, with the limits written into it. |
| **Look back** | Step through the file one document at a time: the timeline as it stood right after each document was added, and what that document added. This answers the auditor's question "what did you know when you decided?" It uses SelfGraph's bi-temporal `known_at` reads and `diff`, not a copy of old states. |
| **Ask** | "Ask this file" answers a question from this customer's dated entries only, citing each one. Before any model call, SelfGraph's answerability check splits the question into terms and Dossier checks each term against this file's own documents. If none is there ("Who won the World Cup?"), it says the file cannot answer, with no model call and no guess. |

**What Dossier does not do.** It extracts what the documents say and does not verify it: a forged CV gives a clean timeline. It does not search sanctions lists, PEP lists, adverse media or company registries unless you plug a source in, and "nothing found" never means "none exists". It does not rate risk or decide anything. The limits are printed on every file and in every note.

**Sources.** Your own documents come first. Other sources are optional providers behind one small interface ([`docs/PLUGINS.md`](docs/PLUGINS.md)): Wikipedia is built in and free, Companies House is built in and needs an API key (written from its documentation, untested here), and paid data vendors can be added the same way. Nothing paid is on by default.

**Public figures.** The "Public figure lookup" tab answers "what did this person hold on this date" for people on Wikipedia, from a graph, with the quote and the path.

Agents can call the same checks over MCP at `/mcp`: `case_timeline(case_id, as_of, known_at)`, `case_changes(case_id, since)`, `case_ask(case_id, question, as_of)`, `screen_person(name, date)`, `check_role(name, date)`, `ask_media(question, as_of)`, `entity_timeline(name, as_of)` and `changes(name, since)`.

## Results

TimeQA hard, official test split: 3,078 questions over 749 Wikipedia pages. Same text, same LLM (`claude-haiku-5-5`, thinking off), same answer prompt and the same context budget for every method.

| Method | Accuracy (95% range) | Cost per question | Median time |
|---|---|---|---|
| Plain vector RAG | 35.8% (34.0 to 37.5) | $0.0017 | 0.5 s |
| Hybrid: BM25 + dense + cross-encoder rerank | 39.1% (37.4 to 40.9) | $0.0017 | 1.4 s |
| **Dossier: graph facts ranked by date match + linked source page** | **47.0% (45.2 to 48.7)** | $0.0028, or $0.0096 with the graph build | 1.3 s |
| Ablation: the same page, graph facts removed | 39.3% (37.6 to 41.1) | $0.0029 | 1.4 s |
| Full page given (oracle, not retrieval) | 39.4% (37.6 to 41.1) | $0.0038 | 0.4 s |

Dossier is 7.8 points above the hybrid (95% range +5.8 to +9.7; right on 590 questions the hybrid missed, wrong on 349 it got; McNemar p = 3.4e-15) and 11.2 points above plain vector RAG (p = 1.9e-25).

**What this means for an analyst** (same rows, "Screening view" in the report):

| Method | Missed a record: said "no role found" when the page has one (2,613 answerable) | Said "no record" when there is none (465 unanswerable) | Right on one-date questions, the form of a PEP check (1,411) |
|---|---|---|---|
| Plain vector RAG | 46.0% (44.0 to 47.9) | 71.0% | 34.9% |
| Hybrid + rerank | 37.4% (35.4 to 39.2) | 60.2% | 37.6% |
| **Dossier** | **7.6% (6.7 to 8.7)** | 25.6% | **45.5%** |

A missed record is the costly error in screening: a role the documents state, reported as "nothing found". Dossier misses one in 13; the hybrid misses one in 3. **The trade-off is real:** when the page holds no answer, Dossier still offers its closest dated role three times out of four, where the hybrid says "no record" 60% of the time. For screening we chose to show the analyst a candidate with its quote rather than a false "nothing found", but it means more answers to check.

- **The gain comes from the graph.** The same source passages with the dated facts removed score 39.3%, the same as the hybrid (Dossier +7.6 points, p = 2.1e-14).
- **The ranking step did not raise accuracy.** Our first version (graph facts + page, no date ranking) scored 47.3%, a tie (p = 0.68). Ranking facts by how well their dates cover the question cut missed records from 18.9% to 7.6%, and that is why it is the shipped version.
- For context, the TimeQA paper's best fine-tuned reader (FiD) scored 46.8% on hard test. Different setup (trained on TimeQA, no LLM), so this is not a head-to-head.
- The graph build (one LLM pass over every page) cost $21.16. The "with the graph build" figure spreads it over the 3,078 questions.
- Accuracy by question form (one date, between, before, after) is in the report. Dossier leads the hybrid on all four.

**Secondary: MultiHop-RAG adverse-media questions** (news articles, 2,516 questions, no official split, same LLM):

| Method | Accuracy (95% range) | Context tokens | Cost per question |
|---|---|---|---|
| Plain vector RAG | 47.3% (45.4 to 49.3) | 1,490 | $0.0026 |
| Hybrid + rerank, same context budget | 51.8% (49.8 to 53.8) | 1,484 | $0.0026 |
| **Dossier: graph facts only** | **56.1% (54.2 to 58.0)** | 1,118 | $0.0029 |
| Hybrid + rerank, 4,000-token context | 62.7% (60.9 to 64.6) | 3,988 | $0.0066 |

Dossier beats both baselines at the same context budget (p = 2.6e-19 against vector, p = 2.2e-5 against hybrid). It loses to a hybrid that is given about 3.6 times as much context (p = 4.6e-11), which is why we call this run secondary and lead with TimeQA. Dossier is far ahead on time questions (35.1% against 16.2% for the hybrid at the same budget) and behind on inference questions.

The full table, p95 latencies, token counts and the MultiHop-RAG run are in [`results/REPORT.md`](results/REPORT.md), written by `python -m bench.report` from the per-question rows.

## How it works

1. **Extract.** An LLM reads each page once and returns typed facts: subject, relation, object, start and end dates, and a verbatim quote.
2. **Store.** SelfGraph writes the facts into HydraDB. Each role is a `Tenure` node with `start` and `end` datetimes, linked to its subject and object, with the quote as evidence.
3. **Ask.** One LLM call turns the question into `{entity, relation, mode, dates}`. The graph resolves the entity, keeps the tenures for the asked relation, ranks them by how well their dates cover the question date, and adds the best passages of the entity's own source page. The answer model sees only that context.
4. **Show.** The answer comes back with the path, the dates and the quote, and whether the quote was found word for word in its source.

## How we built it

1. **Product first.** The customer file: documents in, a dated timeline out, every entry with its source sentence, date conflicts side by side, and the roles held on a chosen date.
2. **Limits found by using it, and the fix for each:**
   - An analyst could not show what the file said when a decision was made, only what it says now. Fix: the history stepper, built on SelfGraph's `known_at` reads and `diff`.
   - Asking about something the file never mentions still went to a model, which could guess. Fix: an answerability check with no model call runs first, scoped to the one file.
   - On the TimeQA dev split, the answer often said "no role found" when the graph held the right fact. The fact had been crowded out by others with nearby dates. Fix: rank the facts by how well their dates cover the date asked about (designed on dev only). Missed records fell from 18.9% to 7.6% on test.
3. **Benchmark last,** on the official test split, with every row reported, including the ones where we tie or lose.

## Fairness

- **TimeQA hard, official test split** (BSD-3). All design choices were made on the dev split. The first test run (Actions run [49289893197](https://github.com/kunalgoesbyken/dossier/actions/runs/49289893197)) scored the first version. After it, we added date ranking, designed on dev only from the TimeQA task definition and question-to-program work such as QAaP. We picked the shipped arm on dev (run [49403313860](https://github.com/kunalgoesbyken/dossier/actions/runs/49403313860): first version 41.9%, ranked + page 47.5%) and committed that choice ([96a30ca](https://github.com/kunalgoesbyken/dossier/commit/96a30ca)) before the test run finished ([49403357871](https://github.com/kunalgoesbyken/dossier/actions/runs/49403357871)). On test it tied the first version, and both rows are reported.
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
- The Customer file, the date conflicts and the public-office flag are product features; the benchmark tests only the dated-role reading step behind them.
- The sample file's extractions are real model outputs saved with the repo, so the sample loads without a model call. Your own documents are read live.
- Dossier finds the role and flags roles that may be public office with one model call. Deciding is the analyst's call.
- Extraction misses facts, and TimeQA's gold answers have noise: some "unanswerable" questions can be answered from the page.
- When the page truly holds no answer, Dossier offers its closest dated role more often than the hybrid baseline (it says "no record" 25.6% of the time against 60.2%). Every answer carries its quote so the analyst can reject it, but it is more to check.
- The "cannot answer" check in Ask is word matching, not meaning: a question phrased in words the file never uses can be sent on to the model, and a synonym the file does use can be missed. A file's history is kept in memory and resets when the server restarts.
- "What changed" lists added entries only. Dossier never retires an entry on its own; a later document that disagrees shows up as a possible date conflict instead.
- The live app runs on Render's free plan: it sleeps when idle, documents added there reset when it sleeps, and news questions run only on the backup link because of the 512 MB memory cap.

## Layout

- `dossier/`: the app. `case.py` (customer files), `core.py` (checks against the graph), `providers.py` (pluggable sources), `fetch.py` (safe page fetch), `api.py` (FastAPI), `mcp_server.py`, `checks.py` (input limits)
- `data/sample_case/`: the synthetic customer file
- `web/`: the front end, plain HTML, CSS and JavaScript
- `bench/`: the harness. `timeqa/run.py`, `mhrag/run.py`, `report.py`, `common.py` (cached LLM calls, stats), `store.py` (Kuzu or HydraDB)
- `scripts/`: graph loader, server start, HydraDB smoke and store checks
- `docs/`: HydraDB notes, the walkthrough script and the write-up
