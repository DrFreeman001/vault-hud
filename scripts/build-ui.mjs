import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

async function bundleEntry(entryRelPath) {
  const result = await esbuild.build({
    entryPoints: [path.join(rootDir, entryRelPath)],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    write: false,
    legalComments: 'none',
  });

  const output = result.outputFiles?.[0];
  if (!output) {
    throw new Error(`esbuild produced no output for ${entryRelPath}`);
  }
  return output.text;
}

function buildHtmlDocument({ title, modeClass, css, js }) {
  // Escape closing script sequences safely without String.prototype.replace('$') side-effects
  const safeJs = js.split('</script').join('<\\/script').split('</SCRIPT').join('<\\/SCRIPT');
  const safeCss = css.split('</style').join('<\\/style');

  return [
    '<!DOCTYPE html>',
    `<html lang="en" class="${modeClass}" data-theme="green" data-scanlines="true">`,
    '<head>',
    '  <meta charset="UTF-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${title}</title>`,
    `  <style>${safeCss}</style>`,
    '</head>',
    `<body class="${modeClass}">`,
    '  <div id="app"></div>',
    `  <script>${safeJs}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

async function main() {
  const cssPath = path.join(rootDir, 'src', 'ui', 'styles.css');
  const [css, panelJs, barJs] = await Promise.all([
    readFile(cssPath, 'utf8'),
    bundleEntry('src/ui/panel-entry.ts'),
    bundleEntry('src/ui/bar-entry.ts'),
  ]);

  const panelHtml = buildHtmlDocument({
    title: 'VAULT-HUD // TELEMETRY PANEL',
    modeClass: 'mode-panel',
    css,
    js: panelJs,
  });

  const barHtml = buildHtmlDocument({
    title: 'VAULT-HUD // FLOATING BAR',
    modeClass: 'mode-bar',
    css,
    js: barJs,
  });

  await mkdir(distDir, { recursive: true });
  const panelOut = path.join(distDir, 'panel.html');
  const barOut = path.join(distDir, 'bar.html');

  await Promise.all([
    writeFile(panelOut, panelHtml, 'utf8'),
    writeFile(barOut, barHtml, 'utf8'),
  ]);

  const panelKb = (Buffer.byteLength(panelHtml, 'utf8') / 1024).toFixed(1);
  const barKb = (Buffer.byteLength(barHtml, 'utf8') / 1024).toFixed(1);
  console.log(`[build-ui] Emitted dist/panel.html (${panelKb} KB) and dist/bar.html (${barKb} KB)`);
}

main().catch((err) => {
  console.error('[build-ui] Build failed:', err);
  process.exit(1);
});
