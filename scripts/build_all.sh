#!/bin/bash
# Rebuild everything after new decisions are published. Run from the project root.
#  0. refresh data/meta_raw.json (see README: needs a browser, gov.il blocks scripted API calls)
set -e
cd "$(dirname "$0")/.."
GUARD="$HOME/AI-Studio/scripts/heavy_guard.py"
python3 -I scripts/01_download.py
python3 -I scripts/01b_download_sources.py                    # authorized decisions, opinions, positions, the digest book
.venv/bin/python -I scripts/02_extract.py                     # essences: text, fields, data/quality.json (uses data/manual_review.json)
.venv/bin/python -I scripts/02c_reports.py                    # annual reports -> chapters (data/reports_sections.jsonl)
.venv/bin/python -I scripts/02b_extract_sources.py            # other sources + book sections + glued-word repair -> data/corpus.jsonl
python3 "$GUARD" --label "judges e5-large embeddings" -- .venv/bin/python -I scripts/03_build_rag.py
.venv/bin/python -I scripts/04_build_graph.py                 # graph, topics (names from rag/topic_names.json)
.venv/bin/python -I scripts/05a_official_stats.py             # official statistics from data/report_stats/*.json, re-checked -> docs/data/official.json
.venv/bin/python -I scripts/05_build_site_data.py             # docs/data/*
python3 "$GUARD" --label "judges web model" -- .venv/bin/python -I scripts/06_build_web_model.py   # must follow 05
python3 "$GUARD" --label "judges slim model" -- .venv/bin/python scripts/06b_slim_model.py       # smaller download, same vectors (stops if one differs)
.venv/bin/python scripts/07_answers.py --check                 # prepared answers: every quote is still in its document (without --check: rebuild, through $GUARD)
.venv/bin/python scripts/08_statutes.py                       # laws the documents name -> docs/data/statutes.json
(cd video && npm install --silent && node render.mjs)          # silent video, reads docs/data/stats.json
