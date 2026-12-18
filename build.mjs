import * as esbuild from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'es2022' };

const copyStatic = {
  name: 'copy-static',
  setup(b) {
    b.onEnd(() => {
      fs.mkdirSync('dist/renderer', { recursive: true });
      for (const f of ['index.html', 'styles.css', 'wake.html']) fs.copyFileSync(`src/renderer/${f}`, `dist/renderer/${f}`);
      const faceSrc = 'node_modules/@vladmandic/face-api/model';
      fs.mkdirSync('dist/models/face', { recursive: true });
      for (const f of fs.readdirSync(faceSrc))
        if (/^(ssd_mobilenetv1|face_landmark_68_model|face_recognition_model)/.test(f)) fs.copyFileSync(`${faceSrc}/${f}`, `dist/models/face/${f}`);
    });
  },
};

const builds = [
  { ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.js', platform: 'node', format: 'cjs', external: ['electron', 'koffi', '@huggingface/transformers', 'onnxruntime-node', 'sharp', 'sherpa-onnx-node', 'playwright-core', '@modelcontextprotocol/sdk'] },
  { ...common, entryPoints: ['src/main/watchdog.ts'], outfile: 'dist/main/watchdog.js', platform: 'node', format: 'cjs' },
  { ...common, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload/index.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/renderer/main.ts'], outfile: 'dist/renderer/main.js', platform: 'browser', format: 'iife', plugins: [copyStatic] },
  { ...common, entryPoints: ['src/renderer/wake-frame.ts'], outfile: 'dist/renderer/wake-frame.js', platform: 'browser', format: 'iife' },
];

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
