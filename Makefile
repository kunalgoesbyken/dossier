PY ?= python
TQ = https://raw.githubusercontent.com/wenhuchen/Time-Sensitive-QA/main/dataset
MH = https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main
CACHE_URL ?= https://github.com/kunalgoesbyken/hydra-prove-it/releases/download/eval-cache/cache.tar.gz

.PHONY: data cache eval eval-timeqa eval-mhrag verify report app

data:
	mkdir -p data/timeqa data/mhrag
	curl -fsSL -o data/timeqa/test.hard.json $(TQ)/test.hard.json
	curl -fsSL -o data/timeqa/dev.hard.json $(TQ)/dev.hard.json
	curl -fsSL -o data/mhrag/MultiHopRAG.json $(MH)/MultiHopRAG.json
	curl -fsSL -o data/mhrag/corpus.json $(MH)/corpus.json
	sha256sum -c bench/SHA256SUMS

cache:
	curl -fsSL $(CACHE_URL) | tar -xz

eval: eval-timeqa eval-mhrag report

eval-timeqa:
	$(PY) -m bench.timeqa.run --split test --arms ABCD --graph-arms D,Dx,E

eval-mhrag:
	$(PY) -m bench.mhrag.run --set test --arms A,B,B4k,D

verify:
	BENCH_OFFLINE=1 $(MAKE) eval

report:
	$(PY) -m bench.report

app:
	$(PY) -m uvicorn dossier.api:app --port 8000
