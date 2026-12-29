// Renders docs/media/commission-story.{mp4,jpg,he.vtt} from scene.html, or with --scene=search
// docs/media/search-guide.{mp4,jpg,he.vtt} from search-scene.html (the search explainer).
// Numbers are read from docs/data/*.json at render time.
//
//   cd video && npm install && node render.mjs [--scene=search]
//
// Options:
//   --stills=3,15.5,40   only write PNG stills at those seconds to video/frames/ (QA)
//   --poster=5.6         time (s) of the poster frame
//   env CHROME_PATH, FFMPEG override the binaries.
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const statsPath = path.join(root, 'docs', 'data', 'stats.json');
const outDir = path.join(root, 'docs', 'media');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const SEARCH = args.scene === 'search';
const SCENE_FILE = SEARCH ? 'search-scene.html' : 'scene.html';
const BASE = SEARCH ? 'search-guide' : 'commission-story';
const OUT_MP4 = path.join(outDir, `${BASE}.mp4`);
const OUT_JPG = path.join(outDir, `${BASE}.jpg`);
const OUT_VTT = path.join(outDir, `${BASE}.he.vtt`);

const FPS = 30, W = 1280, H = 720;
const COLOR = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const MAX_MP4 = 8 * 1024 * 1024, MAX_JPG = 150 * 1024;

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const localFfmpeg = path.join(os.homedir(), '.local', 'bin', 'ffmpeg');
const FFMPEG = process.env.FFMPEG || (fs.existsSync(localFfmpeg) ? localFfmpeg : 'ffmpeg');

function run(bin, argv) {
  return new Promise((res, rej) => {
    const p = spawn(bin, argv, { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('error', rej);
    p.on('close', c => (c === 0 ? res() : rej(new Error(`${path.basename(bin)} exited ${c}`))));
  });
}
const vttTime = s => { const ms = Math.round(s * 1000); const hh = Math.floor(ms / 3600000), mm = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60, mmm = ms % 1000; return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(mmm).padStart(3, '0')}`; };

const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
// official yearly totals from the annual reports (docs/data/official.json, scripts/05a_official_stats.py)
const offPath = path.join(root, 'docs', 'data', 'official.json');
if (fs.existsSync(offPath)) {
  const off = JSON.parse(fs.readFileSync(offPath, 'utf8'));
  stats.official_years = off.years.filter(r => r.year >= 2004 && r.year <= 2023 && r.complaints_received).map(r => [r.year, r.complaints_received]);
  stats.published_share = off.summary.published_share_pct;
}
// numbers for the search explainer: passages in the browser index, model size, how common two example words are
if (SEARCH) {
  const passages = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'data', 'passages.json'), 'utf8'));
  const texts = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'data', 'texts.json'), 'utf8'));
  const vals = Object.values(texts).map(v => (typeof v === 'string' ? v : JSON.stringify(v)));
  const modelDir = path.join(root, 'docs', 'models', 'e5-small-he-2');
  const du = d => fs.readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? du(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
  stats.search = {
    passages: passages.length, n_decisions: vals.length,
    df_judge: vals.filter(v => v.includes('שופט')).length, df_record: vals.filter(v => v.includes('הקלט')).length,
    model_mb: Math.round(du(modelDir) / 1048576),
  };
  // narration clips (video/narration/search/<id>.wav + lines.tsv), if present
  const nd = path.join(here, 'narration', 'search');
  const linesPath = path.join(nd, 'lines.tsv');
  if (fs.existsSync(linesPath) && !args['no-narration']) {
    stats.search.narration = {};
    for (const line of fs.readFileSync(linesPath, 'utf8').split('\n').filter(Boolean)) {
      const [id, text] = line.split('\t');
      const wav = path.join(nd, `${id}.wav`);
      if (!fs.existsSync(wav)) continue;
      const buf = fs.readFileSync(wav);
      // PCM WAV: find the "data" chunk and the byte rate in "fmt "
      let off = 12, byteRate = 0, dataLen = 0;
      while (off < buf.length - 8) {
        const tag = buf.toString('ascii', off, off + 4), len = buf.readUInt32LE(off + 4);
        if (tag === 'fmt ') byteRate = buf.readUInt32LE(off + 16);
        if (tag === 'data') { dataLen = len; break; }
        off += 8 + len + (len % 2);
      }
      stats.search.narration[id] = { dur: dataLen / byteRate, wav, text: text.replace(/[\u0591-\u05C7]/g, '').replace(/(^|\s)(ו?מ?)כול(?=\s)/g, '$1$2כל').replace(/מל(ים|ה)(?=[\s.,]|$)/g, 'מיל$1') };   // plene spelling once the niqqud is gone   // phonetic כּוֹל in the script, standard spelling in captions
    }
  }
  console.log('search:', JSON.stringify({ ...stats.search, narration: Object.keys(stats.search.narration || {}).length }));
}
console.log(`stats: total_unique=${stats.total_unique}, ${stats.by_year?.length} years, ${stats.by_outcome?.length} outcomes, ${stats.history?.length} history items`);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--allow-file-access-from-files', '--hide-scrollbars', '--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
});
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('page error:', e.message));
  page.on('console', m => { if (m.type() === 'error') console.error('page console:', m.text()); });
  await page.evaluateOnNewDocument(s => { window.STATS = s; }, stats);
  await page.goto(pathToFileURL(path.join(here, SCENE_FILE)).href, { waitUntil: 'networkidle0', timeout: 60000 });
  const info = await page.evaluate(() => window.sceneReady);
  if (info.missing.length) throw new Error('fonts not loaded (network?): ' + info.missing.join(', '));
  const duration = info.duration;
  console.log(`scene ready, duration ${duration}s`);

  const shot = async (t, opts) => {
    await page.evaluate(tt => window.renderFrame(tt), t);
    return Buffer.from(await page.screenshot({ optimizeForSpeed: true, captureBeyondViewport: false, ...opts }));
  };

  if (args.stills) {
    const dir = path.join(here, 'frames');
    fs.mkdirSync(dir, { recursive: true });
    for (const s of String(args.stills).split(',').map(Number)) {
      const f = path.join(dir, `still-${s.toFixed(2)}.png`);
      fs.writeFileSync(f, await shot(s, { type: 'png' }));
      console.log('wrote', f);
    }
  } else {
    // 1. video: pipe JPEG frames to ffmpeg
    fs.mkdirSync(outDir, { recursive: true });
    const tmp = OUT_MP4.replace(/\.mp4$/, '.tmp.mp4');
    const encode = (extra) => ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      '-an', '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p', ...COLOR,
      '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', ...extra,
      '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.0', '-r', String(FPS), '-movflags', '+faststart', tmp];
    const ff = spawn(FFMPEG, encode(['-crf', '21', '-maxrate', '2400k', '-bufsize', '4800k']), { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res, rej) => { ff.on('error', rej); ff.on('close', c => (c === 0 ? res() : rej(new Error('ffmpeg exited ' + c)))); });
    const N = Math.round(duration * FPS);
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      const buf = await shot(i / FPS, { type: 'jpeg', quality: 94 });
      if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
      if (i % 150 === 0) process.stdout.write(`\rframe ${i}/${N} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
    ff.stdin.end();
    await done;
    process.stdout.write(`\rframes ${N}/${N} in ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
    let size = fs.statSync(tmp).size;
    if (size > MAX_MP4) {
      // re-encode to a bitrate that fits under the size target (two-pass)
      const kbps = Math.floor((7.6 * 8 * 1024) / duration);
      console.log(`mp4 ${(size / 1048576).toFixed(2)} MB > 8 MB, re-encoding at ${kbps}k`);
      const src = tmp.replace(/\.tmp\.mp4$/, '.src.mp4');
      fs.renameSync(tmp, src);
      const passlog = path.join(os.tmpdir(), `${BASE}-pass`);
      const common = ['-y', '-loglevel', 'error', '-i', src, '-an', '-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-b:v', `${kbps}k`, ...COLOR, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.0', '-passlogfile', passlog];
      await run(FFMPEG, [...common, '-pass', '1', '-f', 'mp4', os.platform() === 'win32' ? 'NUL' : '/dev/null']);
      await run(FFMPEG, [...common, '-pass', '2', '-movflags', '+faststart', tmp]);
      fs.rmSync(src);
      size = fs.statSync(tmp).size;
    }
    // narration: each clip delayed to its scene, mixed into one track and muxed (video stream copied)
    const narr = SEARCH ? stats.search.narration : null;
    if (narr && Object.keys(narr).length) {
      const times = await page.evaluate(() => window.SCENE_TIMES);
      const clips = times.filter(t => t.narr != null && narr[t.id]);
      const inputs = clips.flatMap(c => ['-i', narr[c.id].wav]);
      const chains = clips.map((c, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(c.narr * 1000)}:all=1[a${i}]`).join(';');
      const mix = `${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,apad,atrim=0:${duration.toFixed(3)}[aout]`;
      const withAudio = tmp.replace(/\.tmp\.mp4$/, '.av.mp4');
      await run(FFMPEG, ['-y', '-loglevel', 'error', '-i', tmp, ...inputs, '-filter_complex', `${chains};${mix}`,
        '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-ac', '1', '-movflags', '+faststart', withAudio]);
      fs.renameSync(withAudio, tmp);
      size = fs.statSync(tmp).size;
      // captions: the spoken words, one cue per scene, timed to the clip
      const cap = 'WEBVTT\n\n' + clips.map((c, i) => `${i + 1}\n${vttTime(c.narr)} --> ${vttTime(c.narr + narr[c.id].dur)}\n${narr[c.id].text}\n`).join('\n');
      fs.writeFileSync(OUT_VTT.replace(/\.he\.vtt$/, '.he.captions.vtt'), cap);
      console.log(`narration: ${clips.length} clips mixed; captions written`);
    }
    fs.renameSync(tmp, OUT_MP4);
    console.log(`wrote ${OUT_MP4} (${(size / 1048576).toFixed(2)} MB)`);

    // 2. poster
    const posterT = Number(args.poster ?? 5.6);
    let q = 88, jpg;
    do { jpg = await shot(posterT, { type: 'jpeg', quality: q }); q -= 6; } while (jpg.length > MAX_JPG && q > 30);
    fs.writeFileSync(OUT_JPG, jpg);
    console.log(`wrote ${OUT_JPG} (${(jpg.length / 1024).toFixed(0)} KB, q=${q + 6})`);

    // 3. WebVTT descriptions (one cue per scene)
    const cues = await page.evaluate(() => window.describe());
    const vtt = 'WEBVTT\n\n' + cues.map((c, i) => `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text}\n`).join('\n');
    fs.writeFileSync(OUT_VTT, vtt);
    console.log(`wrote ${OUT_VTT} (${cues.length} cues)`);
  }
} finally {
  await browser.close();
}
