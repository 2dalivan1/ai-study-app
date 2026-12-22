const fs = require('fs');
const http = require('http');
const path = require('path');
const generateHandler = require('./api/generate');
const recordsHandler = require('./api/records');

const PORT = 3001;
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const ENV_FILE = path.join(ROOT_DIR, '.env.local');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }
    const [, key, rawValue] = match;
    const value = rawValue.replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function sendNotFound(res) {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('Not Found');
}

function serveStatic(pathname, req, res) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendNotFound(res);
  }

  const requested = decoded === '/' ? '/index.html' : decoded;
  const filePath = path.resolve(PUBLIC_DIR, `.${requested}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return sendNotFound(res);
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream');
  if (req.method === 'HEAD') {
    return res.end();
  }
  fs.createReadStream(filePath).pipe(res);
}

loadEnvFile(ENV_FILE);

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    ({ pathname } = new URL(req.url, `http://localhost:${PORT}`));
  } catch {
    return sendNotFound(res);
  }

  if (pathname === '/api/generate' || pathname === '/api/records') {
    try {
      await (pathname === '/api/generate' ? generateHandler : recordsHandler)(req, res);
    } catch (error) {
      console.error(`${pathname} failed:`, error.message);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify({ error: '서버 오류가 발생했습니다.' }));
    }
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(pathname, req, res);
  }
  return sendNotFound(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`http://localhost:${PORT} 에서 실행 중입니다.`);
});
