const esbuild = require('esbuild');
const isWatch = process.argv.includes('--watch');
const isMinify = process.argv.includes('--minify');

/** @type {import('esbuild').BuildOptions} */
const config = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  external: ['vscode'],   // vscode is provided by the VS Code runtime, never bundle it
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: true,
  minify: isMinify,
  // The SDK spawns its own subprocess (the Claude Code CLI), so any node-specific
  // modules it uses at runtime are fine — we only need the JS wrapper bundled.
  mainFields: ['main', 'module'],
};

if (isWatch) {
  esbuild.context(config).then(ctx => {
    ctx.watch();
    console.log('Watching for changes...');
  });
} else {
  esbuild.build(config).then(() => {
    console.log('Build complete.');
  }).catch(() => process.exit(1));
}
