# Dates, not chunks: why a graph reads a career better than vector search

*Kunal Roy Choudhury, December 2026. Code: [kunalgoesbyken/dossier](https://github.com/kunalgoesbyken/dossier). Live app: [dossier-kyc.onrender.com](https://dossier-kyc.onrender.com).*

Every customer due diligence file asks one plain question again and again: what did this person hold, and when? A bank onboarding a new client needs their jobs and directorships with dates, because the rules care about dates. Someone who left a public office 8 months ago may still count as a politically exposed person; someone who left 8 years ago usually does not.

Most customers are not on Wikipedia. The facts are in what they hand you: a CV, an employer letter, a company registry extract. Today an analyst reads those by hand, retypes the dates into a form, and hopes the documents agree. When they don't, nobody notices until an audit.

I built Dossier to do that reading. Documents go in. Out comes one dated timeline of roles, where every date carries the exact sentence it came from, and two documents that disagree sit side by side.

This post is about why that needed a graph, and what the numbers say when you test it fairly.

## Why chunk search struggles with "on this date"

Take a question from the TimeQA benchmark: *"What position did Michael Cullen take in Oct 2001?"*

The answer is on his Wikipedia page, in this sentence: *"Labour's electoral victory in 1999 resulted in Cullen becoming Minister of Finance."* Nothing in that sentence says 2001. Nothing says "October". The end date is in a different paragraph. A retriever that scores chunks by how much they look like the question has no reason to rank that sentence first, and a strong hybrid retriever (BM25 + dense embeddings + cross-encoder rerank) answered "Chief finance spokesperson", a role he held earlier, in opposition.

The question is not "find text like this". It is "find the role whose period covers October 2001". That is a range check, and range checks are what structured data is for.

## What Dossier does

1. **Extract.** An LLM reads each document once and returns typed facts: who, what role, which organisation, start, end, and a verbatim quote. The quote is checked word for word against the document.
2. **Store.** [SelfGraph](https://github.com/hydra-db/selfgraph) writes the facts into [HydraDB](https://github.com/hydra-db/hydradb). Each role is a `Tenure` node with real `start` and `end` datetimes, linked to the person and the organisation, with the quote as evidence.
3. **Ask.** One LLM call turns the question into a small program: `{entity, relation, mode, dates}`. For the Cullen question that is `{"Michael Cullen", "position held", "point", "2001-10"}`. The graph finds the person, keeps their tenures, and ranks them by how well each period covers the date asked about.
4. **Answer.** The answer model sees the top dated facts plus the best passages from the person's own page, and nothing else. The answer comes back with the path, the dates and the quote.

For Cullen, the top fact is `Minister of Finance, 1999 to 2008`, with the 1999 sentence as its quote. The answer is right, and the analyst can see why.

## What the graph gives you that an index cannot

Three things in the product only work because the facts live in a bi-temporal graph, not in a vector index.

- **An as-of date.** Pick 1 March 2024 and Dossier shows what the customer held that day, what ended in the 12 months before, and which roles may be public office, flagged for the analyst to decide. That is a query over `start` and `end`, not a similarity search.
- **File history.** SelfGraph records when each fact became known (`known_at`). Dossier can show the timeline as it stood right after each document was added, and `diff` lists what each document changed. That answers the auditor's question: *what did you know when you decided?* There is no copy of old states; the graph keeps both times.
- **Saying "this file cannot answer".** Before any model call, SelfGraph's answerability check splits the question into terms and Dossier checks each one against this customer's own documents. Ask the file "Who won the World Cup?" and it says the file cannot answer, with no model call and no guess.

## The test

I used the **official test split of TimeQA hard**: 3,078 questions over 749 Wikipedia pages. Every method gets the same text, the same LLM (`claude-haiku-5-5`, thinking off), the same answer prompt and the same context budget.

| Method | Accuracy (95% range) | Missed a record | Cost per question | Median time |
|---|---|---|---|---|
| Plain vector RAG (bge-small) | 35.8% (34.0 to 37.5) | 46.0% | $0.0017 | 0.5 s |
| Hybrid: BM25 + dense + cross-encoder rerank | 39.1% (37.4 to 40.9) | 37.4% | $0.0017 | 1.4 s |
| **Dossier** | **47.0% (45.2 to 48.7)** | **7.6%** | $0.0028 | 1.3 s |

Dossier is 7.8 points above the hybrid (paired McNemar p = 3.4e-15) and 11.2 points above vector RAG.

"Missed a record" is the number I care most about for this job. It counts questions where the page holds a role and the system said "no role found". In due diligence that is the expensive mistake: a role the documents state, reported as nothing. The hybrid makes it about one time in three. Dossier makes it about one time in thirteen.

## How I tried not to fool myself

- **The gain comes from the graph, and I can show it.** An ablation gives the answer model the same source passages with the dated facts removed. It scores 39.3%, the same as the hybrid. Put the facts back and it is 47.0%.
- **Every design choice was made on the dev split.** The date-ranking step was designed on dev, the shipped version was picked on dev and committed ([96a30ca](https://github.com/kunalgoesbyken/dossier/commit/96a30ca)) before the test run finished.
- **I report the rows where it did not help.** On test, the ranked version tied my first version on accuracy (47.0% vs 47.3%, p = 0.68). What ranking did change was missed records: 18.9% down to 7.6%. That is why it ships, and both rows are in the report.
- **I report the trade-off.** When the page truly holds no answer, Dossier still offers its closest dated role three times out of four; the hybrid says "no record" 60% of the time. For this job I chose a candidate with its quote over a false "nothing found", but it means more answers for the analyst to check.
- **I report where it loses.** On MultiHop-RAG news questions, Dossier beats both baselines at the same context budget, but a hybrid given 3.6 times more context beats it (62.7% vs 56.1%). So that benchmark is labelled secondary.
- **Anyone can rerun it.** `make eval` reruns every number, and `make cache` downloads every LLM reply I got, so `make verify` reproduces the report offline for free.

For context, the TimeQA paper's best fine-tuned reader scored 46.8% on the same test set. Different setup, so not a head-to-head, but it says 47% with a small general model and no training is a fair place to be.

## Rough edges, and what fixed them

Building on a young database means finding its corners. A few I hit, all written up in [`docs/HYDRADB_NOTES.md`](HYDRADB_NOTES.md):

- **One unlabelled lookup scanned the whole graph.** Adding one document to a case took over four minutes on the live app. The cause was a query that matched nodes by id without a label (`MATCH (n) WHERE n.id IN $ids`), which HydraDB runs as a full vertex scan. Adding the label (`MATCH (n:Label) ...`) brought it to 3.9 seconds.
- **A free host has 512 MB.** The live app runs on Render's free plan. The graph store is built ahead of time and shipped in the image, so a cold start only starts the database and the web server; the news graph, the one part that does not fit, runs on a backup host.
- **Setup details.** The HydraDB container runs as uid 10001, so the store folder and token file must be owned by it, and only one writer can hold the write lease at a time. HydraDB and Kuzu returned identical graphs on both fixtures through SelfGraph, so the benchmark runs on either.

## What it does not do

Dossier extracts what documents say; it does not prove them. A forged CV gives a clean timeline. It does not search sanctions or watch lists unless you plug a source in, and "nothing found" never means "none exists". It does not rate risk or decide anything. Those limits are printed on every file and in every note it writes, because an analyst should never have to guess what a tool skipped.

## Try it

- Live app: [dossier-kyc.onrender.com](https://dossier-kyc.onrender.com) (it sleeps when idle; the first visit takes about a minute). Press "Build the sample timeline" to load a synthetic customer.
- Code, benchmark harness and every per-question result: [github.com/kunalgoesbyken/dossier](https://github.com/kunalgoesbyken/dossier)
- Agents can call the same checks over MCP at `/mcp`.

The lesson I keep coming back to: when the question has a date in it, store the date as a date. Similarity search is good at finding text that sounds like the question. A career is not text that sounds like a question; it is a list of periods, and a graph lets you ask which one covers the day you care about.
