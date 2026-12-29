/* The site's own data and engine, loaded in Node. */
import fs from "node:fs";
import {fileURLToPath} from "node:url";
export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = f => fs.readFileSync(ROOT + "docs/data/" + f), json = f => JSON.parse(read(f));
const {Engine} = await import("../docs/js/engine.js");
const {Semantic, byPassage} = await import("../docs/js/semantic.js");
export const D = json("decisions.json"), TEXT = {...json("texts.json"), ...json("texts-reports.json")};
export const ENG = new Engine(D); ENG.setTexts(TEXT);
export const OPT = {prefix: true, suffix: true, derive: true, substring: true, fuzzy: false, syn: true, field: "all"};
/** the browser's meaning search, with question vectors made beforehand by tests/embed_questions.py */
export function semantic(file) {
  const Q = JSON.parse(fs.readFileSync(file)), S = new Semantic(), buf = f => { const b = read(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
  S.P = {meta: json("passages.json"), V: byPassage(new Int8Array(buf("passages.col.i8")), 384), S: new Float32Array(buf("passages.scale.f32")), dim: 384};
  S.one = async t => { if (!Q[t]) throw new Error("no vector for: " + t); return Q[t]; };
  return S;
}
