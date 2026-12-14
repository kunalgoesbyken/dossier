# Results

Written by `python -m bench.report` from `results/`. Do not edit by hand.

## TimeQA hard (official test split, n=3078)

| Arm | Accuracy | 95% CI | Context tokens | $ / question | $ / question incl. graph build | p50 / p95 latency |
|---|---|---|---|---|---|---|
| Plain vector RAG | 35.8% | 34.1% to 37.5% | 992 | $0.00171 | $0.00171 | 486 / 1121 ms |
| Hybrid + rerank (BM25 + dense + cross-encoder) | 39.1% | 37.4% to 40.9% | 994 | $0.00172 | $0.00172 | 910 / 1187 ms |
| Full page given (oracle, not retrieval) | 39.4% | 37.6% to 41.1% | 2288 | $0.00377 | $0.00377 | 420 / 707 ms |
| Graph facts only | 47.1% | 45.4% to 48.9% | 195 | $0.00170 | $0.00854 | 1048 / 1332 ms |
| Dossier: graph facts + linked source page | 47.2% | 45.4% to 48.9% | 975 | $0.00293 | $0.00293 | 1328 / 2161 ms |
| Ablation: linked source page, graph facts removed | 39.3% | 37.6% to 41.0% | 964 | $0.00292 | $0.00292 | 1275 / 1891 ms |

| Paired test | Only graph right | Only baseline right | McNemar p |
|---|---|---|---|
| Graph vs Plain vector RAG | 623 | 272 | 2e-32 |
| Graph vs Hybrid + rerank (BM25 + dense + cross-encoder) | 497 | 248 | 4.6e-20 |
| Graph vs Full page given (oracle, not retrieval) | 501 | 261 | 2.5e-18 |
| Graph vs Graph facts only | 196 | 194 | 0.96 |
| Graph vs Ablation: linked source page, graph facts removed | 490 | 247 | 2.3e-19 |

Graph build: store `hydradb`, extraction $21.05 (9,275,733 in / 2,355,120 out tokens), extract 323.8 s, ingest 196.8 s, failures 1.

