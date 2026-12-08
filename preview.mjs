#!/usr/bin/env node
// Live preview: serves the player and prints a URL to open in any browser.
//   node preview.mjs examples/coffee-journey.json [--size 1920x1080] [--port 8787]
import fs from 'node:fs';
import { startServer } from './lib/server.mjs';

const args = process.argv.slice(2);
let size = '1080x1920', port = 8787, storyPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--size') size = args[++i];
  else if (args[i] === '--port') port = Number(args[++i]);
  else storyPath = args[i];
}
const storyText = storyPath ? fs.readFileSync(storyPath, 'utf8') : null;
const { port: p } = await startServer({ storyText, port });
const story = storyText ? '/__story.json' : 'examples/coffee-journey.json';
console.log(`mapreel preview: http://127.0.0.1:${p}/player.html?story=${story}&size=${size}`);
console.log('Add &frame=90&fps=30 to the URL to see one exact frame. Ctrl+C to stop.');
