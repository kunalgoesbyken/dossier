# Results

Written by `python -m bench.report` from `results/`. Do not edit by hand.

## TimeQA hard (official test split, n=3078)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 35.8% | 34.0% to 37.5% | 992 | $0.00171 | $0.00171 | 510 / 1145 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 39.1% | 37.4% to 40.9% | 994 | $0.00172 | $0.00172 | 1422 / 1691 ms |
| Full page given (oracle, not retrieval) | 39.4% | 37.6% to 41.1% | 2288 | $0.00377 | $0.00377 | 420 / 707 ms |
| Graph facts only | 47.3% | 45.5% to 49.1% | 195 | $0.00170 | $0.00858 | 1074 / 1356 ms |
| Graph facts + linked source page (first version) | 47.3% | 45.6% to 49.0% | 978 | $0.00293 | $0.00981 | 1528 / 2848 ms |
| Ablation: linked source page, graph facts removed | 39.3% | 37.6% to 41.1% | 966 | $0.00293 | $0.00980 | 1432 / 2469 ms |
| Graph facts ranked by date match | 46.4% | 44.6% to 48.1% | 170 | $0.00165 | $0.00852 | 1023 / 1321 ms |
| Dossier: graph facts ranked by date match + linked source page | 47.0% | 45.2% to 48.7% | 877 | $0.00276 | $0.00963 | 1318 / 2189 ms |

Paired tests: Dossier: graph facts ranked by date match + linked source page against each arm, on the same questions.

| Against | Difference (95% CI) | Only graph right | Only other right | McNemar p |
|---|---|---|---|---|
| Plain vector RAG | +11.2 pts (+9.1 to +13.3) | 726 | 381 | 1.9e-25 |
| Hybrid + rerank (BM25 + dense + cross-encoder) | +7.8 pts (+5.8 to +9.7) | 590 | 349 | 3.4e-15 |
| Full page given (oracle, not retrieval) | +7.6 pts (+5.6 to +9.6) | 605 | 372 | 8.8e-14 |
| Graph facts only | -0.3 pts (-1.7 to +1.0) | 231 | 240 | 0.71 |
| Graph facts + linked source page (first version) | -0.3 pts (-1.7 to +1.1) | 232 | 242 | 0.68 |
| Ablation: linked source page, graph facts removed | +7.6 pts (+5.7 to +9.6) | 591 | 356 | 2.1e-14 |
| Graph facts ranked by date match | +0.6 pts (-0.3 to +1.4) | 101 | 83 | 0.21 |

Graph build: store `hydradb`, extraction $21.16 (9,317,151 in / 2,367,631 out tokens), extract 0.5 s, ingest 233.4 s, failures 0.

### Screening view

For KYC the costly error is a missed record: saying no role was found when the page has one. Answerable questions have a gold answer; unanswerable ones have none. One-date questions ask about a single date ("in Oct 1996"), the form of a PEP check.

| Arm | Token F1 | Accuracy, answerable | Missed a record (95% CI) | Said no record when none exists | Accuracy, one-date questions |
|---|---|---|---|---|---|
| Plain vector RAG | 41.6% | 29.5% | 46.0% (44.0% to 47.9%) | 71.0% | 34.9% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 45.7% | 35.4% | 37.4% (35.4% to 39.2%) | 60.2% | 37.6% |
| Full page given (oracle, not retrieval) | 46.2% | 35.7% | 37.7% (35.8% to 39.5%) | 60.4% | 37.9% |
| Graph facts only | 56.1% | 47.6% | 15.5% (14.1% to 16.9%) | 45.4% | 46.2% |
| Graph facts + linked source page (first version) | 55.9% | 47.0% | 18.9% (17.3% to 20.4%) | 49.0% | 46.2% |
| Ablation: linked source page, graph facts removed | 45.8% | 35.2% | 37.9% (36.0% to 39.8%) | 62.6% | 37.6% |
| Graph facts ranked by date match | 56.1% | 50.1% | 7.6% (6.7% to 8.7%) | 25.6% | 44.6% |
| Dossier: graph facts ranked by date match + linked source page | 56.6% | 50.8% | 7.6% (6.7% to 8.7%) | 25.6% | 45.5% |

Answerable: 2613, unanswerable: 465, one-date: 1411. The one-date split is a regular expression on the question text, applied after the run.

### By question form

TimeQA hard asks in four forms. The form is read from the question text with a regular expression after the run.

| Arm | one date (n=1411) | between (n=1152) | before (n=252) | after (n=263) |
|---|---|---|---|---|
| Plain vector RAG | 34.9% | 35.2% | 34.5% | 43.7% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 37.6% | 40.0% | 36.1% | 46.8% |
| Full page given (oracle, not retrieval) | 37.9% | 39.9% | 33.3% | 50.9% |
| Graph facts only | 46.2% | 49.6% | 40.9% | 48.7% |
| Graph facts + linked source page (first version) | 46.2% | 49.1% | 41.3% | 50.9% |
| Ablation: linked source page, graph facts removed | 37.6% | 40.5% | 34.5% | 48.3% |
| Graph facts ranked by date match | 44.6% | 48.9% | 40.9% | 50.6% |
| Dossier: graph facts ranked by date match + linked source page | 45.5% | 48.6% | 43.2% | 51.3% |

## MultiHop-RAG (eval-only file, 40 pilot questions excluded, n=2516)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 47.3% | 45.4% to 49.3% | 1490 | $0.00264 | $0.00264 | 682 / 2978 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 51.8% | 49.8% to 53.8% | 1484 | $0.00261 | $0.00261 | 2802 / 6164 ms |
| Hybrid + rerank, 4,000-token context | 62.7% | 60.9% to 64.6% | 3988 | $0.00658 | $0.00658 | 2793 / 3159 ms |
| Graph facts only | 56.1% | 54.2% to 58.0% | 1118 | $0.00289 | $0.00521 | 1720 / 5569 ms |

Paired tests: Graph facts only against each arm, on the same questions.

| Against | Difference (95% CI) | Only graph right | Only other right | McNemar p |
|---|---|---|---|---|
| Plain vector RAG | +8.8 pts (+7.0 to +10.7) | 417 | 196 | 2.6e-19 |
| Hybrid + rerank (BM25 + dense + cross-encoder) | +4.3 pts (+2.5 to +6.2) | 373 | 265 | 2.2e-05 |
| Hybrid + rerank, 4,000-token context | -6.6 pts (-8.5 to -4.7) | 238 | 405 | 4.6e-11 |

Graph build: store `hydradb`, extraction $5.84 (2,471,527 in / 673,877 out tokens), extract 12.4 s, ingest 158.5 s, failures 0.

| Arm | inference | comparison | temporal | null |
|---|---|---|---|---|
| Plain vector RAG | 80.5% | 23.8% | 8.9% | 99.3% |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 75.8% | 37.0% | 16.2% | 98.3% |
| Hybrid + rerank, 4,000-token context | 87.6% | 52.7% | 23.9% | 99.3% |
| Graph facts only | 72.8% | 39.4% | 35.1% | 99.7% |

