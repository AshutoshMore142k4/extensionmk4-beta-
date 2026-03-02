const esbuild = require('esbuild');
const fs = require('fs');

const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const baseOptions = {
  bundle: true,
  minify: !watch,
  sourcemap: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: [
    'vscode',
    'onnxruntime-node',
    'sharp',
  ],
};

async function build() {
  if (!fs.existsSync('out')) fs.mkdirSync('out');

  const contexts = [
    // Extension entry point
    await esbuild.context({
      ...baseOptions,
      entryPoints: ['src/extension.ts'],
      outfile: 'out/extension.js',
    }),
    // MCP Server entry point
    await esbuild.context({
      ...baseOptions,
      entryPoints: ['src/memoryServer.ts'],
      outfile: 'out/memoryServer.js',
    }),
  ];

  if (watch) {
    console.log('Watching for changes...');
    await Promise.all(contexts.map(ctx => ctx.watch()));
  } else {
    await Promise.all(contexts.map(ctx => ctx.rebuild()));
    await Promise.all(contexts.map(ctx => ctx.dispose()));
    console.log('Build complete.');
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
