#!/usr/bin/env node
// mapreel CLI: render a story.json to an MP4 by frame-stepping player.html in headless Chrome
// and piping PNG frames into ffmpeg.
//
//   node render.mjs story.json out.mp4 [--size 1080x1920|1920x1080] [--fps 30]
//   node render.mjs story.json --check          (validate only)
//
// Env: MAPREEL_CHROME = path to Chrome/Chromium, MAPREEL_FFMPEG = path to ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { validateStory, buildTimeline } from './src/schema.mjs';
import { startServer, ROOT } from './lib/server.mjs';

function usage(msg) {
  if (msg) console.error(`error: ${msg}\n`);
  console.error('usage: node render.mjs story.json out.mp4 [--size 1080x1920|1920x1080] [--fps 30]\n       node render.mjs story.json --check');
  process.exit(msg ? 1 : 0);
}

const args = process.argv.slice(2);
if (!args.length || args.includes('-h') || args.includes('--help')) usage();
const opts = { size: '1080x1920', fps: 30, check: false };
const pos = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--size') opts.size = args[++i];
  else if (a === '--fps') opts.fps = Number(args[++i]);
  else if (a === '--check') opts.check = true;
  else if (a.startsWith('--')) usage(`unknown option ${a}`);
  else pos.push(a);
}
const [storyPath, outPath] = pos;
if (!storyPath) usage('missing story.json');
if (!opts.check && !outPath) usage('missing output path (e.g. out.mp4)');
if (!/^\d{2,5}x\d{2,5}$/.test(opts.size)) usage(`--size must look like 1080x1920, got ${opts.size}`);
const [W, H] = opts.size.split('x').map(Number);
if (W % 2 || H % 2) usage('--size width and height must be even numbers (H.264 needs that)');
if (!(opts.fps >= 1 && opts.fps <= 120)) usage('--fps must be between 1 and 120');

// ---- validate before launching anything
let storyText, story;
try { storyText = fs.readFileSync(storyPath, 'utf8'); } catch { usage(`cannot read ${storyPath}`); }
try { story = JSON.parse(storyText); } catch (e) { console.error(`${storyPath}: invalid JSON: ${e.message}`); process.exit(1); }
const topo = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/countries-110m.json'), 'utf8'));
const iso = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/iso-a3.json'), 'utf8'));
const known = new Set([...Object.entries(iso).filter(([k]) => k !== '_note').map(([, v]) => v.toUpperCase()),
  ...topo.objects.countries.geometries.map((g) => String(g.properties.name).toLowerCase())]);
const hasCountry = (c) => known.has(String(c).toUpperCase()) || known.has(String(c).toLowerCase());
const { errors, warnings } = validateStory(story, hasCountry);
for (const w of warnings) console.error(`warning: ${w}`);
if (errors.length) {
  console.error(`${storyPath}: ${errors.length} error(s)`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
const { duration } = buildTimeline(story);
if (opts.check) { console.log(`${storyPath}: OK (${story.scenes.length} scenes, ${duration.toFixed(1)} s)`); process.exit(0); }

// ---- find Chrome and ffmpeg
function findChrome() {
  const env = process.env.MAPREEL_CHROME || process.env.CHROME_PATH;
  if (env) return env;
  const candidates = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
  }[process.platform] || [];
  return candidates.find((p) => fs.existsSync(p));
}
const chromePath = findChrome();
if (!chromePath) { console.error('error: Chrome not found. Set MAPREEL_CHROME=/path/to/chrome'); process.exit(1); }
const ffmpegPath = process.env.MAPREEL_FFMPEG || 'ffmpeg';

let puppeteer;
try { puppeteer = (await import('puppeteer-core')).default; } catch { console.error('error: run `npm install` first (needs puppeteer-core)'); process.exit(1); }

const t0 = Date.now();
const { server, port } = await startServer({ storyText });
const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
});

let ff;
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://127.0.0.1:${port}/player.html?render=1&story=/__story.json&size=${W}x${H}&fps=${opts.fps}`, { waitUntil: 'load' });
  const ok = await page.evaluate(() => window.mapreel.ready);
  if (!ok) throw new Error(await page.evaluate(() => window.mapreel.error || 'player failed to start'));
  const frames = await page.evaluate(() => window.mapreel.frames);

  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  ff = spawn(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(opts.fps), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'medium', '-movflags', '+faststart', outPath], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((res, rej) => { ff.on('error', (e) => rej(new Error(`cannot start ffmpeg (${ffmpegPath}): ${e.message}. Set MAPREEL_FFMPEG.`))); ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with code ${code}`)))); });
  ffDone.catch(() => {});

  for (let i = 0; i < frames; i++) {
    const b64 = await page.evaluate((n) => { window.mapreel.renderFrame(n); return document.getElementById('c').toDataURL('image/png').slice(22); }, i);
    const buf = Buffer.from(b64, 'base64');
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % opts.fps === 0 || i === frames - 1) process.stderr.write(`\rframe ${i + 1}/${frames}`);
  }
  ff.stdin.end();
  await ffDone;
  process.stderr.write('\n');
  console.log(`wrote ${outPath} (${W}x${H}, ${opts.fps} fps, ${(frames / opts.fps).toFixed(1)} s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} catch (e) {
  console.error(`\nerror: ${e.message}`);
  if (ff) ff.kill();
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
