#!/bin/bash
# Rebuild everything after new decisions are published. Run from the project root.
#  1. refresh data/meta_raw.json (see README: needs a browser, gov.il blocks scripted API calls)
set -e
cd "$(dirname "$0")/.."
python3 -I scripts/01_download.py
.venv/bin/python -I scripts/02_extract.py
python3 "$HOME/AI-Studio/scripts/heavy_guard.py" --label "judges-ombudsman e5 embeddings" -- .venv/bin/python -I scripts/03_build_rag.py
.venv/bin/python -I scripts/04_build_graph.py
.venv/bin/python -I scripts/05_build_site_data.py
