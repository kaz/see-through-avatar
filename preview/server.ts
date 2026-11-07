// Preview server. Bun bundles the page and the runtime it imports (the see-through-avatar workspace package)
// on the fly, and serves avatars/ from the repository root without caching, so rebuilt avatars show on reload.
//
//   bun run preview            (from the repository root; PORT defaults to 8791)
import { resolve, sep } from 'node:path';
import index from './index.html';

const AVATARS = resolve(import.meta.dir, '..', 'avatars');
const port = Number(process.env.PORT ?? 8791);

const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  development: true,
  routes: {
    '/': index,
    '/avatars/*': async req => {
      const rel = decodeURIComponent(new URL(req.url).pathname.slice('/avatars/'.length));
      const path = resolve(AVATARS, rel);
      if (!path.startsWith(AVATARS + sep)) return new Response('Forbidden', { status: 403 });
      const file = Bun.file(path);
      if (!(await file.exists())) return new Response('Not found', { status: 404 });
      return new Response(file, { headers: { 'Cache-Control': 'no-store' } });
    },
  },
  fetch: () => new Response('Not found', { status: 404 }),
});

console.log(`preview: ${server.url}`);
