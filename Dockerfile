FROM ghcr.io/hydra-db/hydradb:0.5.0

USER root

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1 \
    MALLOC_ARENA_MAX=2 \
    MALLOC_TRIM_THRESHOLD_=131072 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:/usr/local/bin:/usr/bin:/bin \
    HOME=/tmp \
    FASTEMBED_CACHE_PATH=/opt/models/fastembed \
    TIKTOKEN_CACHE_DIR=/opt/models/tiktoken

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv git curl ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    python3 -m venv /opt/venv

WORKDIR /app

COPY requirements.txt requirements-app.txt ./
RUN pip install "selfgraph[kuzu] @ git+https://github.com/hydra-db/selfgraph@ab2c77b" \
      -r requirements.txt -r requirements-app.txt

RUN mkdir -p /opt/models && \
    python -c "from fastembed import TextEmbedding; TextEmbedding('BAAI/bge-small-en-v1.5'); from fastembed.rerank.cross_encoder import TextCrossEncoder; TextCrossEncoder('Xenova/ms-marco-MiniLM-L-6-v2'); import tiktoken; tiktoken.get_encoding('cl100k_base')" && \
    chown -R 1000:1000 /opt/models

ARG STORE_URL=""
RUN if [ -n "$STORE_URL" ]; then mkdir -p /opt/store && curl -fsSL "$STORE_URL" | tar -xz -C /opt/store && chown -R 1000:1000 /opt/store; fi

COPY bench ./bench
COPY dossier ./dossier
COPY scripts ./scripts
COPY web ./web
COPY results ./results
COPY data/sample_case ./data/sample_case
COPY Makefile ./

RUN mkdir -p data/mhrag && \
    curl -fsSL -o data/mhrag/MultiHopRAG.json https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main/MultiHopRAG.json && \
    curl -fsSL -o data/mhrag/corpus.json https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main/corpus.json

RUN sed -i 's/\r$//' scripts/serve.sh && chmod +x scripts/serve.sh && \
    chown -R 1000:1000 /app /var/cache/slatedb /tmp/graph

ENV DOSSIER_STORE=hydradb \
    HYDRADB_URI=bolt://127.0.0.1:7687 \
    PORT=7860

USER 1000:1000
EXPOSE 7860
ENTRYPOINT ["/app/scripts/serve.sh"]
CMD []
