import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';

export const officeScheme = 'hive-office';
const appAssets = fileURLToPath(new URL('./office/', import.meta.url));
const entry = /^\/web-apps\/apps\/(documenteditor|spreadsheeteditor)\/main\/index\.html$/;
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.ttf': 'font/ttf', '.ttc': 'font/collection', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const policy = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'", "connect-src 'self' blob: data:",
  "img-src 'self' blob: data:", "font-src 'self' blob: data:", "media-src 'self' blob: data:",
  "worker-src 'self' blob:", "frame-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

export function registerOfficeScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{
    scheme: officeScheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  }]);
}

export function installOfficeProtocol(protocol, runtime) {
  const directories = {
    app: appAssets,
    sdkjs: path.join(runtime, 'web', 'sdkjs'),
    'web-apps': path.join(runtime, 'web', 'web-apps'),
    fonts: path.join(runtime, 'web', 'fonts'),
  };
  protocol.handle(officeScheme, async request => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    try {
      const url = new URL(request.url);
      const pathname = decodeURIComponent(url.pathname);
      const [mount, ...segments] = pathname.slice(1).split('/');
      if (url.hostname !== 'engine' || !Object.hasOwn(directories, mount) ||
          segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\:\u0000]/u.test(segment))) {
        return new Response(null, { status: 404 });
      }
      const root = await realpath(directories[mount]);
      const target = await realpath(path.join(root, ...segments));
      const relative = path.relative(root, target);
      if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
        return new Response(null, { status: 404 });
      }
      const info = await stat(target);
      if (!info.isFile()) return new Response(null, { status: 404 });
      const extension = path.extname(target).toLowerCase();
      const headers = {
        'Content-Type': contentTypes[extension] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      };
      if (extension === '.html') headers['Content-Security-Policy'] = policy;
      if (entry.test(pathname)) {
        const original = await readFile(target, 'utf8');
        const html = original
          .replace(/<head([^>]*)>/i, '$&<link rel="stylesheet" href="/app/chrome.css"><script src="/app/appearance.js"></script><script src="/app/native.js"></script>')
          .replace(/\+function registerServiceWorker\(\)\{[^\r\n]+\}\(\);/, '');
        if (html === original) throw new Error('ONLYOFFICE entry has no head');
        return new Response(request.method === 'HEAD' ? null : html, { headers });
      }
      headers['Content-Length'] = String(info.size);
      return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(target)), { headers });
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') console.error('Office asset:', error.message);
      return new Response(null, { status: 404 });
    }
  });
}
