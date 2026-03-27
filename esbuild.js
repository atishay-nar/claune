const esbuild = require('esbuild');
const isWatch = process.argv.includes('--watch');
const isMinify = process.argv.includes('--minify');

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: true,
  minify: isMinify,
  mainFields: ['main', 'module'],
};

/** @type {import('esbuild').BuildOptions} */
const webviewConfig = {
  entryPoints: ['webview-src/index.tsx'],
  bundle: true,
  outfile: 'webview/chat.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  sourcemap: true,
  minify: isMinify,
};

if (isWatch) {
  Promise.all([
    esbuild.context(extensionConfig).then(ctx => ctx.watch()),
    esbuild.context(webviewConfig).then(ctx => ctx.watch()),
  ]).then(() => console.log('Watching for changes...'));
} else {
  Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(webviewConfig),
  ]).then(() => {
    console.log('Build complete.');
  }).catch(() => process.exit(1));
}
