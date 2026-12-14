# Results

Written by `python -m bench.report` from `results/`. Do not edit by hand.

## TimeQA hard (official test split, n=3078)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 35.8% | 34.0% to 37.5% | 992 | $0.00171 | $0.00171 | 510 / 1145 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 39.1% | 37.4% to 40.9% | 994 | $0.00172 | $0.00172 | 1422 / 1691 ms |
| Full page given (oracle, not retrieval) | 39.4% | 37.6% to 41.1% | 2288 | $0.00377 | $0.00377 | 420 / 707 ms |
| Graph facts only | 47.3% | 45.5% to 49.1% | 195 | $0.00170 | $0.00858 | 1074 / 1356 ms |
| Dossier: graph facts + linked source page | 47.3% | 45.6% to 49.0% | 978 | $0.00293 | $0.00981 | 1528 / 2848 ms |
| Ablation: linked source page, graph facts removed | 39.3% | 37.6% to 41.1% | 966 | $0.00293 | $0.00980 | 1432 / 2469 ms |

| Paired test | Only graph right | Only baseline right | McNemar p |
|---|---|---|---|
| Graph vs Plain vector RAG | 626 | 271 | 4.5e-33 |
| Graph vs Hybrid + rerank (BM25 + dense + cross-encoder) | 499 | 248 | 2.6e-20 |
| Graph vs Full page given (oracle, not retrieval) | 503 | 260 | 9.9e-19 |
| Graph vs Graph facts only | 196 | 195 | 1 |
| Graph vs Ablation: linked source page, graph facts removed | 493 | 248 | 1.5e-19 |

Graph build: store `hydradb`, extraction $21.16 (9,317,151 in / 2,367,631 out tokens), extract 38.1 s, ingest 298.9 s, failures 0.

### Screening view

For KYC the costly error is a missed record: saying no role was found when the page has one. Answerable questions have a gold answer; unanswerable ones have none. One-date questions ask about a single date ("in Oct 1996"), the form of a PEP check.

| Arm | Token F1 | Accuracy, answerable | Missed a record (95% CI) | Said no record when none exists | Accuracy, one-date questions |
|---|---|---|---|---|---|
| Plain vector RAG | 41.6% | 29.5% | 46.0% (44.0% to 47.9%) | 71.0% | 34.9% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 45.7% | 35.4% | 37.4% (35.4% to 39.2%) | 60.2% | 37.6% |
| Full page given (oracle, not retrieval) | 46.2% | 35.7% | 37.7% (35.8% to 39.5%) | 60.4% | 37.9% |
| Graph facts only | 56.1% | 47.6% | 15.5% (14.1% to 16.9%) | 45.4% | 46.2% |
| Dossier: graph facts + linked source page | 55.9% | 47.0% | 18.9% (17.3% to 20.4%) | 49.0% | 46.2% |
| Ablation: linked source page, graph facts removed | 45.8% | 35.2% | 37.9% (36.0% to 39.8%) | 62.6% | 37.6% |

Answerable: 2613, unanswerable: 465, one-date: 1411. The one-date split is a regular expression on the question text, applied after the run.

## MultiHop-RAG (eval-only file, 40 pilot questions excluded, n=2516)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 47.3% | 45.4% to 49.3% | 1490 | $0.00264 | $0.00264 | 682 / 2978 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 51.8% | 49.8% to 53.8% | 1484 | $0.00261 | $0.00261 | 2802 / 6164 ms |
| Hybrid + rerank, 4,000-token context | 62.7% | 60.9% to 64.6% | 3988 | $0.00658 | $0.00658 | 2793 / 3159 ms |
| Graph facts only | 56.1% | 54.2% to 58.0% | 1118 | $0.00289 | $0.00521 | 1720 / 5569 ms |

| Paired test | Only graph right | Only baseline right | McNemar p |
|---|---|---|---|
| Graph vs Plain vector RAG | 417 | 196 | 2.6e-19 |
| Graph vs Hybrid + rerank (BM25 + dense + cross-encoder) | 373 | 265 | 2.2e-05 |
| Graph vs Hybrid + rerank, 4,000-token context | 238 | 405 | 4.6e-11 |

Graph build: store `hydradb`, extraction $5.84 (2,471,527 in / 673,877 out tokens), extract 12.4 s, ingest 158.5 s, failures 0.

| Arm | inference | comparison | temporal | null |
|---|---|---|---|---|
| Plain vector RAG | 80.5% | 23.8% | 8.9% | 99.3% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 75.8% | 37.0% | 16.2% | 98.3% |
| Hybrid + rerank, 4,000-token context | 87.6% | 52.7% | 23.9% | 99.3% |
| Graph facts only | 72.8% | 39.4% | 35.1% | 99.7% |

