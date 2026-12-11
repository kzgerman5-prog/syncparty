// Tiny static server for the tests. Swaps the real supabase-js for the tab-to-tab mock.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.webm': 'video/webm', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

module.exports = function start(videoFile) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/vendor/supabase.js') p = '/test/mock-supabase.js';
    const file = p === '/media/test.webm' ? videoFile : path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
    if (!file || !file.startsWith(ROOT) && file !== videoFile || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    const stat = fs.statSync(file);
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const [s, e] = range.replace('bytes=', '').split('-');
      const startB = Number(s), end = e ? Number(e) : stat.size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${startB}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - startB + 1 });
      return fs.createReadStream(file, { start: startB, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(0, () => r({ server, base: 'http://localhost:' + server.address().port + '/' })));
};
