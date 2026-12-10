// Adapted from the official Obsidian Sample Plugin.
import esbuild from 'esbuild'
import { builtinModules } from 'node:module'

const production = process.argv[2] === 'production'
const options = {
  banner: { js: '/* NoteCards — generated from src/main.ts by esbuild. */' },
  entryPoints: ['src/main.ts'],
  bundle: true,
  platform: 'node',
  external: ['obsidian', 'electron', '@electron/remote', ...builtinModules],
  format: 'cjs',
  loader: { '.css': 'text', '.jpg': 'dataurl' },
  target: 'es2021',
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  minify: production,
}

if (production) await esbuild.build(options)
else await (await esbuild.context(options)).watch()
