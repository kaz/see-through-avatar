// Vite config for the preview page.
//   bun run preview          dev server (http://localhost:5173/), the runtime is used straight from runtime/src
//   bun run preview:build    static build in preview/dist/, deployable as is (GitHub Pages: .github/workflows/pages.yml)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const AVATARS = fileURLToPath(new URL('../avatars', import.meta.url));

// build.json points into work/ and stays local; dotfiles (.DS_Store) are not published either.
const publishable = (rel: string): boolean => !rel.split(/[\\/]/).some(p => p === 'build.json' || p.startsWith('.'));

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? listFiles(join(dir, e.name)) : [relative(AVATARS, join(dir, e.name))]);
}

const TYPES: Record<string, string> = { '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png' };

/** Serves avatars/ (repository root) in the dev server and copies it into the build. */
function avatars(): Plugin {
  return {
    name: 'see-through-avatars',
    configureServer(server) {
      server.middlewares.use('/avatars', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '');
        const path = resolve(AVATARS, rel);
        if (!path.startsWith(AVATARS + sep) || !publishable(rel)) return next();
        try {
          const data = readFileSync(path);
          res.setHeader('Content-Type', TYPES[extname(path)] ?? 'application/octet-stream');
          res.setHeader('Cache-Control', 'no-store'); // rebuilt avatars show on reload
          res.end(data);
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      if (!existsSync(AVATARS)) return; // no avatars yet: the page says so
      for (const rel of listFiles(AVATARS).filter(publishable)) {
        this.emitFile({ type: 'asset', fileName: `avatars/${rel.split(sep).join('/')}`, source: readFileSync(join(AVATARS, rel)) });
      }
    },
  };
}

export default defineConfig({
  base: './', // relative URLs: the build works at any path, e.g. https://USER.github.io/REPO/
  plugins: [avatars()],
  build: { outDir: 'dist', emptyOutDir: true },
});
