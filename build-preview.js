// Packs the whole app into one HTML file for sharing a quick preview. Not needed for GitHub Pages.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/app.js'], bundle: true, format: 'iife', write: false, minify: true,
  define: { __PREVIEW__: 'true' }, legalComments: 'inline', charset: 'utf8',
});
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const styles = await readFile('styles.css', 'utf8');
const fonts = (await readFile('index.html', 'utf8')).match(/<link rel="stylesheet" href="https:\/\/fonts[^>]+>/)[0];

await mkdir('preview', { recursive: true });
await writeFile('preview/overlap.html', `<title>Overlap</title>
<meta name="claude:search" content="A shared calendar app for friend groups. Make groups like group chats and see when people are free or studying at the same time. Import .ics files from Google or Apple Calendar, paint a weekly schedule, or swap share codes. A study group scheduler and availability heatmap.">
<meta name="claude:viewport-fit-sides" content="cover">
${fonts}
<style>
${styles}</style>
<div id="app"></div>
<script>${script}</script>
`);
console.log('Wrote preview/overlap.html');
