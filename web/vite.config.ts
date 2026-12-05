import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const LOADER = `<script>
  (function () {
    var token = new URLSearchParams(window.location.search).get('token');
    if (!token) {
      try { token = window.localStorage.getItem('sc.token'); } catch (error) { token = null; }
    }
    var suffix = token ? '?token=' + encodeURIComponent(token) : '';
    var link = document.querySelector('link[data-sc-asset][data-href]');
    if (link) {
      link.setAttribute('href', link.getAttribute('data-href') + suffix);
    }
    var entry = document.querySelector('script[data-sc-entry][data-src]');
    if (entry) {
      var script = document.createElement('script');
      script.type = 'module';
      script.src = entry.getAttribute('data-src') + suffix;
      document.head.appendChild(script);
    }
  })();
</script>`;

function tokenAwareAssets(): Plugin {
  return {
    name: 'startup-controller-token-assets',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const withLink = html.replace(
          /<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g,
          (_match, href: string) => `<link rel="stylesheet" data-sc-asset data-href="${href}" />`,
        );
        const withScript = withLink.replace(
          /<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g,
          (_match, src: string) => `<script data-sc-entry data-src="${src}"></script>`,
        );
        return withScript.replace('</head>', `${LOADER}</head>`);
      },
    },
  };
}

function operatorDocs(): Plugin {
  return {
    name: 'startup-controller-operator-docs',
    apply: 'build',
    async closeBundle() {
      const webRoot = fileURLToPath(new URL('.', import.meta.url));
      const markdown = await readFile(resolve(webRoot, '..', 'docs', 'UI.md'), 'utf8');
      const escaped = markdown.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      const target = resolve(webRoot, '..', 'public', 'docs', 'UI.html');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(
        target,
        `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <title>Interface guide · bootdeck</title>
    <style>
      body { margin: 0; background: #0f1216; color: #e7eaee; font: 14px/1.7 "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif; }
      pre { margin: 0 auto; max-width: 78ch; padding: 40px 28px 80px; white-space: pre-wrap; overflow-wrap: anywhere; }
    </style>
  </head>
  <body>
    <pre>${escaped}</pre>
  </body>
</html>
`,
        'utf8',
      );
    },
  };
}

export default defineConfig(({ mode }) => ({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: mode === 'production' ? [react(), tokenAwareAssets(), operatorDocs()] : [react()],
  build: {
    outDir: fileURLToPath(new URL('../public', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    reportCompressedSize: true,
  },
}));
