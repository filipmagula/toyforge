import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import tailwindcss from '@tailwindcss/vite';

/** Clean URLs for the dev server, matching the production server's routes. */
const PRETTY_ROUTES: Record<string, string> = {
  '/toyforge': 'toyforge.html',
  '/kidcad': 'kidcad.html',
  '/teacher': 'teacher.html',
  '/privacy': 'privacy.html',
};

export default defineConfig({
  plugins: [
    tailwindcss(),
    {
      name: 'pretty-routes',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          const path = (req.url ?? '').split('?')[0]!.replace(/\/$/, '');
          const page = PRETTY_ROUTES[path];
          if (page) req.url = `/${page}${(req.url ?? '').slice(path.length)}`;
          next();
        });
      },
    },
  ],
  build: {
    target: ['safari16', 'chrome110', 'firefox115'],
    // CSP is font-src 'self': never inline fonts as data: URIs (the latin-ext subset carries č/ř/ł/ż).
    assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        toyforge: resolve(import.meta.dirname, 'toyforge.html'),
        teacher: resolve(import.meta.dirname, 'teacher.html'),
        privacy: resolve(import.meta.dirname, 'privacy.html'),
        kidcad: resolve(import.meta.dirname, 'kidcad.html'),
      },
    },
  },
  server: { proxy: { '/api': 'http://localhost:3000' } },
  test: { environment: 'node', include: ['test/**/*.test.ts'], exclude: ['e2e/**'] },
});
