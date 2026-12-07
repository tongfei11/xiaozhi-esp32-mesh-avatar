#!/usr/bin/env node
/**
 * Part 1 (Decoupled): Offline .mavatar -> transparent animated GIF converter.
 *
 * Renders seamless looping animation clips for Xiaozhi states and emotions using
 * a local mesh-avatar-studio runtime + installed Chromium/Chrome, then encodes
 * compact transparent GIFs with ffmpeg for LVGL's gifdec decoder.
 *
 * This script only produces standard *.gif files and does NOT touch ESP-IDF
 * or firmware files.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

function detectChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

function printUsage() {
  console.log(`Usage:
  node tools/mesh-avatar/bake_mavatar.mjs \\
    --input <path/to/avatar.mavatar> \\
    --studio <path/to/mesh-avatar-studio> \\
    [--out ./assets_out/gif] \\
    [--chrome <path/to/chrome>] \\
    [--width 184] [--height 240] [--fps 10] [--colors 255] \\
    [--gamma 1.52] [--lift 18] [--only neutral,speaking]

Environment variables:
  MESH_AVATAR_STUDIO_ROOT  Default path for --studio
  CHROME_PATH              Default path for --chrome`);
}

function parseArgs(argv) {
  const opts = {
    input: '',
    studio: process.env.MESH_AVATAR_STUDIO_ROOT ? resolve(process.env.MESH_AVATAR_STUDIO_ROOT) : '',
    chrome: detectChromePath(),
    out: resolve(process.cwd(), 'assets_out/gif'),
    width: 184,
    height: 240,
    fps: 10,
    colors: 255,
    gamma: 1.52,
    lift: 18,
    only: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = resolve(argv[++i]);
    else if (a === '--studio' && argv[i + 1]) opts.studio = resolve(argv[++i]);
    else if (a === '--chrome' && argv[i + 1]) opts.chrome = resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.out = resolve(argv[++i]);
    else if (a === '--width' && argv[i + 1]) opts.width = Number(argv[++i]);
    else if (a === '--height' && argv[i + 1]) opts.height = Number(argv[++i]);
    else if (a === '--fps' && argv[i + 1]) opts.fps = Number(argv[++i]);
    else if (a === '--colors' && argv[i + 1]) opts.colors = Number(argv[++i]);
    else if (a === '--gamma' && argv[i + 1]) opts.gamma = Number(argv[++i]);
    else if (a === '--lift' && argv[i + 1]) opts.lift = Number(argv[++i]);
    else if (a === '--only' && argv[i + 1]) opts.only = argv[++i].split(',');
    else if (a === '--help' || a === '-h') {
      printUsage();
      process.exit(0);
    }
  }
  return opts;
}

/**
 * Animation clip definitions.
 * Every clip uses periodic sin/cos functions of phase (0..2*PI) so frame N loops seamlessly to frame 0.
 */
const CLIPS = [
  { name: 'neutral', frames: 24, expression: 'neutral', warmupSec: 1.2, type: 'neutral' },
  { name: 'listening', frames: 20, expression: 'neutral', warmupSec: 1.0, type: 'listening' },
  { name: 'speaking', frames: 20, expression: 'neutral', warmupSec: 1.0, type: 'speaking' },
  { name: 'happy', frames: 20, expression: 'smile', warmupSec: 1.0, type: 'happy' },
  { name: 'sad', frames: 20, expression: 'sad', warmupSec: 1.0, type: 'sad' },
  { name: 'angry', frames: 18, expression: 'angry', warmupSec: 1.0, type: 'angry' },
  { name: 'surprised', frames: 18, expression: 'surprise', warmupSec: 1.0, type: 'surprised' },
  { name: 'thinking', frames: 20, expression: 'halfLidded', warmupSec: 1.0, type: 'thinking' },
  { name: 'winking', frames: 20, expression: 'wink', warmupSec: 1.0, type: 'winking' },
  { name: 'shy', frames: 20, expression: 'shy', warmupSec: 1.0, type: 'shy' },
  { name: 'sleepy', frames: 24, expression: 'neutral', warmupSec: 1.2, type: 'sleepy' },
];

async function extractMavatar(mavatarPath) {
  const workDir = await mkdtemp(join(tmpdir(), 'mavatar-bake-'));
  execFileSync('unzip', ['-q', '-o', mavatarPath, '-d', workDir]);
  const rig = JSON.parse(await readFile(join(workDir, 'rig.json'), 'utf8'));
  const builtDir = join(workDir, 'built');
  const assets = {};

  async function loadAsset(relName) {
    const full = join(builtDir, relName);
    const buf = await readFile(full);
    const mime = relName.endsWith('.png') ? 'image/png' : 'application/json';
    assets[relName] = `data:${mime};base64,${buf.toString('base64')}`;
  }

  await loadAsset('layers.json');
  const layers = JSON.parse(await readFile(join(builtDir, 'layers.json'), 'utf8'));
  const requiredPngs = [
    'base',
    'hairmask',
    ...(rig.cloth?.length ? ['base_cloth'] : []),
    ...Object.keys(layers.layers),
  ];
  await Promise.all(requiredPngs.map((n) => loadAsset(`${n}.png`)));

  const spritesJsonPath = join(builtDir, 'sprites/sprites.json');
  if (existsSync(spritesJsonPath)) {
    await loadAsset('sprites/sprites.json');
    const sprites = JSON.parse(await readFile(spritesJsonPath, 'utf8'));
    await Promise.all(Object.keys(sprites.layers).map((n) => loadAsset(`sprites/${n}.png`)));
  }

  return { workDir, rig, assets };
}

function encodeGifWithFfmpeg(framesDir, outGifPath, width, height, fps, colors, gamma, lift) {
  const palettePath = join(framesDir, 'palette.png');
  const inputPattern = join(framesDir, 'frame_%03d.png');

  // Compensate for ILI9342C's dark native gamma directly in RGBA space (preserves exact alpha)
  const invG = (1 / gamma).toFixed(4);
  const expr = `clip(pow(val/255,${invG})*255+${lift},0,255)`;
  const toneFilter = `scale=${width}:${height}:flags=lanczos,format=rgba,lutrgb=r='${expr}':g='${expr}':b='${expr}'`;

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      inputPattern,
      '-vf',
      `${toneFilter},palettegen=max_colors=${colors}:reserve_transparent=1:stats_mode=diff`,
      palettePath,
    ],
    { stdio: 'pipe' }
  );

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-framerate',
      String(fps),
      '-i',
      inputPattern,
      '-i',
      palettePath,
      '-lavfi',
      `${toneFilter}[x];[x][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle:alpha_threshold=128`,
      '-loop',
      '0',
      outGifPath,
    ],
    { stdio: 'pipe' }
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.input || !existsSync(opts.input)) {
    printUsage();
    throw new Error(`Missing or invalid --input .mavatar file: ${opts.input || '(not provided)'}`);
  }
  if (!opts.studio || !existsSync(opts.studio)) {
    printUsage();
    throw new Error(
      `mesh-avatar-studio not found at ${opts.studio || '(not provided)'}. Pass --studio or set MESH_AVATAR_STUDIO_ROOT.`
    );
  }
  if (!opts.chrome || !existsSync(opts.chrome)) {
    throw new Error(`Chrome/Chromium binary not found. Pass --chrome or set CHROME_PATH.`);
  }

  const studioRequire = createRequire(join(opts.studio, 'package.json'));
  const { createServer } = studioRequire('vite');
  const { chromium } = studioRequire('playwright');

  const selectedClips = opts.only
    ? CLIPS.filter((c) => opts.only.includes(c.name))
    : CLIPS;

  if (!selectedClips.length) {
    throw new Error(`No matching clips for --only ${opts.only?.join(',')}`);
  }

  console.log(`Baking ${basename(opts.input)} -> ${opts.out}`);
  console.log(
    `Target: ${opts.width}x${opts.height} @ ${opts.fps}fps, ${opts.colors} colors, gamma=${opts.gamma}, lift=${opts.lift}, ${selectedClips.length} clips`
  );

  const { workDir, rig, assets } = await extractMavatar(opts.input);
  await mkdir(opts.out, { recursive: true });

  // Render at 2x supersampled resolution for crisp downscaling
  const renderW = opts.width * 2;
  const renderH = opts.height * 2;

  const server = await createServer({
    root: opts.studio,
    configFile: false,
    publicDir: false,
    appType: 'custom',
    cacheDir: 'node_modules/.vite-mavatar-bake',
    optimizeDeps: { noDiscovery: true, entries: [] },
    plugins: [
      {
        name: 'bake-page',
        configureServer(srv) {
          srv.middlewares.use((req, res, next) => {
            if (req.url !== '/__bake__') return next();
            res.setHeader('Content-Type', 'text/html');
            res.end(
              '<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden"><canvas id="avatar"></canvas></body></html>'
            );
          });
        },
      },
    ],
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      hmr: false,
      watch: null,
      preTransformRequests: false,
    },
    logLevel: 'error',
  });

  let browser;
  try {
    await server.listen();
    const { port } = server.httpServer.address();
    const origin = `http://127.0.0.1:${port}`;

    browser = await chromium.launch({ executablePath: opts.chrome });
    const page = await browser.newPage({
      viewport: { width: renderW, height: renderH },
      deviceScaleFactor: 1,
    });

    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
    );
    await page.goto(`${origin}/__bake__`);

    let totalBytes = 0;
    const summary = [];

    for (const clip of selectedClips) {
      const framesDataUrls = await page.evaluate(
        async ({ rig, assets, clip, renderW, renderH, fps }) => {
          const { createMeshAvatar, PARAMS } = await import('/packages/runtime/src/index.ts');
          const canvas = document.getElementById('avatar');
          canvas.width = renderW;
          canvas.height = renderH;
          canvas.style.width = `${renderW}px`;
          canvas.style.height = `${renderH}px`;

          const defaults = Object.fromEntries(PARAMS.map((p) => [p.id, p.def]));
          const av = await createMeshAvatar(canvas, {
            rig,
            assets,
            manual: true,
            padTop: 0.04,
            padSide: 0.04,
          });
          av.setAutoIdle(false);
          av.setAutoMotion(false);
          av.setParameters(defaults);
          if (clip.expression && clip.expression !== 'neutral') {
            av.setExpression(clip.expression);
          }

          function blinkCurve(u, center = 0.45, halfWidth = 0.08) {
            const d = Math.abs(u - center);
            if (d >= halfWidth) return 1.0;
            return 0.5 * (1 - Math.cos((d / halfWidth) * Math.PI));
          }

          function paramsAt(u) {
            const ph = u * Math.PI * 2;
            const s1 = Math.sin(ph);
            const c1 = Math.cos(ph);
            const s2 = Math.sin(ph * 2);
            const breath = 0.5 + 0.5 * Math.sin(ph - Math.PI / 2);

            switch (clip.type) {
              case 'neutral': {
                const eye = blinkCurve(u, 0.48, 0.08);
                return {
                  ...defaults,
                  breath,
                  angleX: 4.0 * s1,
                  angleY: 2.0 * c1,
                  angleZ: 2.5 * s1,
                  bodyAngleX: 1.5 * s1,
                  bodyAngleZ: 1.2 * s1,
                  eyeLOpen: eye,
                  eyeROpen: eye,
                  gazeX: 0.15 * s1,
                };
              }
              case 'listening': {
                const eye = blinkCurve(u, 0.52, 0.08);
                return {
                  ...defaults,
                  breath,
                  angleX: 5.0 * s1,
                  angleY: 4.5 + 3.0 * s2,
                  angleZ: 7.0 + 2.5 * s1,
                  bodyAngleX: 2.0 * s1,
                  bodyAngleZ: 2.5 + 1.0 * s1,
                  eyeLOpen: Math.min(1.12, eye * 1.08),
                  eyeROpen: Math.min(1.12, eye * 1.08),
                  browY: 0.25,
                  gazeY: 0.12,
                  mouthOpen: 0.0,
                };
              }
              case 'speaking': {
                const eye = blinkCurve(u, 0.62, 0.07);
                const wave = Math.sin(ph * 3) * 0.65 + Math.sin(ph * 5 + 0.6) * 0.35;
                const mouthOpen = wave > -0.15 ? Math.min(1.0, Math.max(0.0, (wave + 0.15) / 1.05)) : 0.0;
                const mouthForm = 0.75 * Math.sin(ph * 2 + 0.4);
                return {
                  ...defaults,
                  breath,
                  angleX: 6.5 * s1,
                  angleY: 2.5 * s2 + 1.5,
                  angleZ: 4.5 * Math.sin(ph + 0.5),
                  bodyAngleX: 2.5 * s1,
                  bodyAngleZ: 2.0 * s1,
                  eyeLOpen: eye,
                  eyeROpen: eye,
                  eyeSmile: 0.25,
                  mouthOpen,
                  mouthForm,
                  browY: 0.15 + 0.15 * Math.max(0, Math.sin(ph * 3)),
                };
              }
              case 'happy': {
                return {
                  ...defaults,
                  breath,
                  angleX: 6.0 * s1,
                  angleY: 3.5 + 3.0 * Math.abs(s2),
                  angleZ: 6.0 * s1,
                  bodyAngleX: 2.5 * s1,
                  bodyAngleZ: 3.0 * s1,
                  eyeSmile: 0.9,
                  blush: 0.55,
                  mouthOpen: 0.25 + 0.25 * (0.5 + 0.5 * s2),
                  mouthForm: -0.3,
                };
              }
              case 'sad': {
                const eye = blinkCurve(u, 0.5, 0.1);
                return {
                  ...defaults,
                  breath,
                  angleX: 3.0 * s1,
                  angleY: -8.0 + 1.5 * c1,
                  angleZ: -5.0 + 2.0 * s1,
                  bodyAngleZ: -2.0 + 1.0 * s1,
                  eyeLOpen: 0.8 * eye,
                  eyeROpen: 0.8 * eye,
                  browY: -0.5,
                  browAngle: -0.5,
                  gazeY: -0.45,
                };
              }
              case 'angry': {
                return {
                  ...defaults,
                  breath,
                  angleX: 9.0 * s2,
                  angleY: -3.0 + 2.0 * c1,
                  angleZ: -4.0 * s1,
                  bodyAngleX: 2.5 * s2,
                  browY: -0.6,
                  browAngle: 0.7,
                  blush: 0.35,
                  mouthOpen: 0.2 + 0.35 * (0.5 + 0.5 * s2),
                };
              }
              case 'surprised': {
                return {
                  ...defaults,
                  breath,
                  angleX: 3.0 * s1,
                  angleY: 6.0 + 2.5 * c1,
                  angleZ: 3.0 * s1,
                  bodyAngleZ: 1.5 * s1,
                  eyeLOpen: 1.2,
                  eyeROpen: 1.2,
                  browY: 0.75,
                  mouthOpen: 0.65 + 0.2 * c1,
                  mouthForm: 0.8,
                };
              }
              case 'thinking': {
                const eye = blinkCurve(u, 0.55, 0.08);
                return {
                  ...defaults,
                  breath,
                  angleX: 10.0 + 3.0 * s1,
                  angleY: 4.0 + 2.0 * c1,
                  angleZ: -9.0 + 2.0 * s1,
                  bodyAngleZ: -2.5 + 1.0 * s1,
                  eyeLOpen: 0.85 * eye,
                  eyeROpen: 0.85 * eye,
                  gazeX: 0.65,
                  gazeY: 0.45,
                  browY: 0.2,
                  mouthOpen: 0.0,
                };
              }
              case 'winking': {
                return {
                  ...defaults,
                  breath,
                  angleX: -5.0 + 4.0 * s1,
                  angleY: 2.5 * c1,
                  angleZ: 8.0 + 3.0 * s1,
                  bodyAngleZ: 2.5 + 1.5 * s1,
                  blush: 0.5,
                  mouthOpen: 0.2 + 0.15 * (0.5 + 0.5 * s1),
                };
              }
              case 'shy': {
                const eye = blinkCurve(u, 0.45, 0.09);
                return {
                  ...defaults,
                  breath,
                  angleX: -10.0 + 4.0 * s1,
                  angleY: -4.0 + 2.0 * c1,
                  angleZ: -6.0 + 3.0 * s1,
                  bodyAngleZ: -2.5 + 1.5 * s1,
                  eyeLOpen: 0.9 * eye,
                  eyeROpen: 0.9 * eye,
                  blush: 0.9,
                  gazeX: 0.45,
                  gazeY: -0.2,
                };
              }
              case 'sleepy': {
                const droop = 0.25 + 0.25 * (0.5 + 0.5 * c1);
                return {
                  ...defaults,
                  breath,
                  angleX: 2.0 * s1,
                  angleY: -6.0 - 4.0 * (0.5 - 0.5 * c1),
                  angleZ: 5.0 * s1,
                  bodyAngleZ: 2.0 * s1,
                  eyeLOpen: droop,
                  eyeROpen: droop,
                  gazeY: -0.35,
                  mouthOpen: 0.15 * Math.max(0, -c1),
                };
              }
              default:
                return defaults;
            }
          }

          // Warm up physics over one full cycle so start and end states match smoothly
          const frameDt = 1 / fps;
          const totalDuration = clip.frames * frameDt;
          const warmupSteps = Math.max(30, Math.round(clip.warmupSec * 60));
          for (let i = 0; i < warmupSteps; i++) {
            const u = ((i / 60) % totalDuration) / totalDuration;
            av.setParameters(paramsAt(u));
            av.advance(1 / 60, 60);
          }

          // Capture loop frames
          const out = [];
          const substeps = Math.max(1, Math.round(60 / fps));
          for (let f = 0; f < clip.frames; f++) {
            const u = f / clip.frames;
            av.setParameters(paramsAt(u));
            for (let s = 0; s < substeps; s++) {
              av.advance(frameDt / substeps, 60);
            }
            out.push(canvas.toDataURL('image/png'));
          }

          av.destroy();
          return out;
        },
        { rig, assets, clip, renderW, renderH, fps: opts.fps }
      );

      if (pageErrors.length) {
        throw new Error(`Browser page errors: ${pageErrors.join('; ')}`);
      }

      const clipFramesDir = join(workDir, `frames_${clip.name}`);
      await mkdir(clipFramesDir, { recursive: true });
      for (let i = 0; i < framesDataUrls.length; i++) {
        const b64 = framesDataUrls[i].split(',')[1];
        const fname = `frame_${String(i).padStart(3, '0')}.png`;
        await writeFile(join(clipFramesDir, fname), Buffer.from(b64, 'base64'));
      }

      const outGif = join(opts.out, `${clip.name}.gif`);
      encodeGifWithFfmpeg(
        clipFramesDir,
        outGif,
        opts.width,
        opts.height,
        opts.fps,
        opts.colors,
        opts.gamma,
        opts.lift
      );
      const st = await stat(outGif);
      totalBytes += st.size;
      summary.push({ name: clip.name, frames: clip.frames, bytes: st.size });
      console.log(
        `  [ok] ${clip.name}.gif (${clip.frames} frames, ${(st.size / 1024).toFixed(1)} KB)`
      );
    }

    console.log(
      `\nBaked ${summary.length} GIFs, total ${(totalBytes / 1024).toFixed(1)} KB (${(
        totalBytes /
        (1024 * 1024)
      ).toFixed(2)} MB)`
    );
  } finally {
    await browser?.close();
    await server.close();
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`bake_mavatar failed: ${err.stack || err.message}`);
  process.exitCode = 1;
});
