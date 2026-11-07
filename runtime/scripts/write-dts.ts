// Write dist/see-through-avatar.d.ts (entry types next to the bundle) and dist/VERSION.
const dist = new URL('../dist/', import.meta.url);
const pkg = await Bun.file(new URL('../package.json', import.meta.url)).json();

await Bun.write(new URL('see-through-avatar.d.ts', dist), "export * from './types/index.js';\n");

let rev = 'unknown';
const git = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { stderr: 'ignore' });
if (git.exitCode === 0) rev = git.stdout.toString().trim();
await Bun.write(new URL('VERSION', dist), `${pkg.version} (${rev})\n`);
