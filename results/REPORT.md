# Results

Written by `python -m bench.report` from `results/`. Do not edit by hand.

## TimeQA hard (official test split, n=3078)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 35.8% | 34.1% to 37.5% | 992 | $0.00171 | $0.00171 | 486 / 1121 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 39.1% | 37.4% to 40.9% | 994 | $0.00172 | $0.00172 | 910 / 1187 ms |
| Full page given (oracle, not retrieval) | 39.4% | 37.6% to 41.1% | 2288 | $0.00377 | $0.00377 | 420 / 707 ms |
| Graph facts only | 47.1% | 45.4% to 48.9% | 195 | $0.00170 | $0.00854 | 1048 / 1332 ms |
| Dossier: graph facts + linked source page | 47.2% | 45.4% to 48.9% | 975 | $0.00293 | $0.00977 | 1328 / 2161 ms |
| Ablation: linked source page, graph facts removed | 39.3% | 37.6% to 41.0% | 964 | $0.00292 | $0.00976 | 1275 / 1891 ms |

| Paired test | Only graph right | Only baseline right | McNemar p |
|---|---|---|---|
| Graph vs Plain vector RAG | 623 | 272 | 2e-32 |
| Graph vs Hybrid + rerank (BM25 + dense + cross-encoder) | 497 | 248 | 4.6e-20 |
| Graph vs Full page given (oracle, not retrieval) | 501 | 261 | 2.5e-18 |
| Graph vs Graph facts only | 196 | 194 | 0.96 |
| Graph vs Ablation: linked source page, graph facts removed | 490 | 247 | 2.3e-19 |

Graph build: store `hydradb`, extraction $21.05 (9,275,733 in / 2,355,120 out tokens), extract 323.8 s, ingest 196.8 s, failures 1.

### Screening view

For KYC the costly error is a missed record: saying no role was found when the page has one. Answerable questions have a gold answer; unanswerable ones have none. One-date questions ask about a single date ("in Oct 1996"), the form of a PEP check.

| Arm | Token F1 | Accuracy, answerable | Missed a record (95% CI) | Said no record when none exists | Accuracy, one-date questions |
|---|---|---|---|---|---|
| Plain vector RAG | 41.6% | 29.5% | 46.0% (44.1% to 47.9%) | 71.0% | 34.9% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 45.6% | 35.4% | 37.4% (35.4% to 39.2%) | 60.2% | 37.5% |
| Full page given (oracle, not retrieval) | 46.2% | 35.7% | 37.7% (35.8% to 39.5%) | 60.4% | 37.9% |
| Graph facts only | 56.0% | 47.4% | 15.7% (14.3% to 17.2%) | 45.6% | 46.0% |
| Dossier: graph facts + linked source page | 55.8% | 46.8% | 19.1% (17.6% to 20.7%) | 49.2% | 46.1% |
| Ablation: linked source page, graph facts removed | 45.8% | 35.2% | 38.1% (36.2% to 40.0%) | 62.6% | 37.6% |

Answerable: 2613, unanswerable: 465, one-date: 1411. The one-date split is a regular expression on the question text, applied after the run.

