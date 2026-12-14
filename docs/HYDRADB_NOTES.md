# HydraDB notes

Facts from running SelfGraph `HydraDBStore` against `ghcr.io/hydra-db/hydradb:0.5.0` in GitHub Actions.
SelfGraph is pinned at commit `ab2c77b` (version 0.3.1.dev0).

## Where it runs

- This PC has no Docker and no WSL. Every HydraDB run happens in GitHub Actions.
- `.github/workflows/hydradb-smoke.yml` proves the container starts and Bolt works.
- `.github/workflows/sg-store-check.yml` ingests two fixtures into Kuzu and HydraDB and diffs the results.
- `.github/workflows/eval.yml` is the reusable runner. Dispatch it with `cmd`, for example `python bench/timeqa/run.py`.
  It starts HydraDB, installs SelfGraph, runs the command, and uploads `results/` and `cache/`.
- In the runner, HydraDB listens on `bolt://127.0.0.1:7687` with the token `local-development-token-32-bytes`.
  Both are also exported as `HYDRADB_URI` and `HYDRADB_TOKEN`.

## Setup problems and workarounds

- The container runs as uid 10001. The store folder and the token file must be owned by it, or the node exits with `Permission denied`.
  The workflow does `sudo chown -R 10001:10001 .hydradb/store .hydradb/auth-token` before `docker run`.
- The token file must be `chmod 600`.
- The node needs a few seconds before Bolt answers. The workflow polls `http://127.0.0.1:9090/readyz` for up to 60 seconds.
- Plain Bolt needs `GRAPH_ALLOW_PLAINTEXT=true`, and the advertised address must be `127.0.0.1:7687`.
- `HydraDBStore(uri, auth=token)` takes the bare token. The database name defaults to `default`.
- The Kuzu comparison needs the `kuzu` extra. Install with `pip install "selfgraph[kuzu] @ git+https://github.com/hydra-db/selfgraph@ab2c77b"`.
  The `neo4j` driver comes in as a core dependency, so HydraDBStore needs no extra.
- Several fixtures can share one container. The check script gives each fixture its own SelfGraph `namespace` so they do not mix.

## Results (run 49232131692)

Same ingest code on both stores, no LLM calls. Zero differences on both fixtures.
The diff covers entity ids, types, names, aliases, source counts, every property (datetime ones too), relation endpoints, event time, current flag,
evidence quotes per relation, `neighbors(depth=2, direction="out")` sets, and the top 5 `search` hits.

| fixture | store | ingest | find p50/p95 | neighbors p50/p95 | search p50/p95 |
| --- | --- | --- | --- | --- | --- |
| timeqa (30 pages, 988 tenures) | kuzu | 2.1 s | 3.9 / 4.3 ms | 14.5 / 25.8 ms | 6.8 / 9.0 ms |
| timeqa | hydradb | 4.7 s | 2.8 / 3.2 ms | 17.5 / 33.9 ms | 7.5 / 9.1 ms |
| mhrag (153 articles, 5450 relations) | kuzu | 10.5 s | 7.0 / 8.3 ms | 20.0 / 24.1 ms | 16.5 / 22.1 ms |
| mhrag | hydradb | 24.7 s | 3.3 / 4.5 ms | 19.3 / 36.2 ms | 15.3 / 21.8 ms |

- Ingest on HydraDB is about 2.3 times slower than Kuzu. Reads are about the same.
- After the mhrag run the HydraDB container used 186 MiB of memory.
- The timeqa fixture has datetime properties (`start`, `end`) on 765 of 988 tenures. They round trip identically.
- The mhrag fixture has an `Article.published_at` datetime property and 522 relations of a type not in the schema.
  Both stores accept them with an `unknown_relation_type` warning and return the same data.

## Gotchas

- The HydraDB log has `query plan warrants attention` warnings with `AllVertexScan` and `full_scan` for some SelfGraph queries.
  They are only warnings. Results were correct. This will matter for large graphs.
- HydraDB keeps every relation under one edge type, `RELATES`. SelfGraph hides this, and typed relations come back with the right type.
- Writes take a lease on one `_SgWriteLock` node per database. Only one writer at a time. Do not ingest from two processes at once.
- Entity ids are hashed to int64 inside the store. Our ids (`entity_id(type, name)`) come back unchanged, so nothing to do.
- Datetimes in `event_time` come back as the same text on both stores when compared with `str()`.
- `GRAPH_WAL_FLUSH_INTERVAL_MS=1` on the server should shorten the write wait (SelfGraph docs, 0.5.0). Not tried yet.

## Not tested yet

- Known bug #318: an unclean stop of the container can break local-disk writes. The workflows never stop the node uncleanly. Always let CI tear it down.
- One insert with more than 1000 entities or relations (SelfGraph splits batches at 1000 and deletes at 1024). The biggest insert here had about 140 rows (68 facts in one timeqa page, as 2 relations and 2 entities each at most).
- Variable-length paths without bounds. Only `neighbors(depth=2)` was used.
- Large graphs. The fixtures are small, so p95 numbers say little about scale.
