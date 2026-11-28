const http = require('http');
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { URL } = require('url');
const crypto = require('crypto');

// Load environment variables from .env
function loadEnv() {
    try {
        const envPath = path.join(__dirname, '.env');
        if (fsSync.existsSync(envPath)) {
            const content = fsSync.readFileSync(envPath, 'utf8');
            content.split('\n').forEach(line => {
                const trimmed = line.trim();
                if (trimmed && !trimmed.startsWith('#')) {
                    const idx = trimmed.indexOf('=');
                    if (idx !== -1) {
                        const key = trimmed.slice(0, idx).trim();
                        const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
                        if (!process.env[key]) process.env[key] = val;
                    }
                }
            });
        }
    } catch (e) {
        console.warn('Could not read .env file:', e.message);
    }
}
loadEnv();

const port = Number(process.env.PORT) || 10000;
const root = process.env.VERCEL ? process.cwd() : __dirname;

// Database + API layer (PostgreSQL + Cloudinary)
const { query, pool, checkDatabase } = require('./db/pool');
const apiHandler = require('./db/api');

const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.ico': 'image/x-icon'
};

const sseClients = new Set();

function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
        try {
            client.write(payload);
        } catch {
            sseClients.delete(client);
        }
    }
}

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
    response.writeHead(status, {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function readBody(request) {
    if (request.body !== undefined && request.body !== null) {
        if (typeof request.body === 'object') return request.body;
        if (typeof request.body === 'string') {
            try { return JSON.parse(request.body); } catch {}
            try {
                const params = new URLSearchParams(request.body);
                const obj = {};
                for (const [k, v] of params.entries()) obj[k] = v;
                return obj;
            } catch { return {}; }
        }
    }
    let body = '';
    try {
        for await (const chunk of request) body += chunk;
    } catch {}
    if (!body) return {};
    try {
        return JSON.parse(body);
    } catch {
        try {
            const params = new URLSearchParams(body);
            const obj = {};
            for (const [k, v] of params.entries()) obj[k] = v;
            return obj;
        } catch {
            return {};
        }
    }
}

async function initialize() {
    try {
        if (process.env.DATABASE_URL) {
            await checkDatabase();
            console.log('[PostgreSQL] Connection established.');
        } else {
            console.warn('[PostgreSQL] DATABASE_URL not set. Catalogue APIs will be unavailable.');
        }
    } catch (error) {
        console.error('[PostgreSQL] Startup check failed:', error.message);
        console.warn('[PostgreSQL] Run `npm run db:migrate` after configuring DATABASE_URL.');
    }
}

// -------------------------------------------------------------
// HTTP SERVER & API ROUTES
// -------------------------------------------------------------
async function handleRequest(request, response) {
    try {
        const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
        let pathname = requestUrl.pathname;

        // Vercel serverless rewrite support
        const routeParam = requestUrl.searchParams.get('__route') ||
                           (request.query && request.query.__route) ||
                           (request.query && (Array.isArray(request.query.slug) ? request.query.slug.join('/') : request.query.slug)) ||
                           (request.query && (Array.isArray(request.query.path) ? request.query.path.join('/') : request.query.path));

        if (routeParam) {
            const clean = routeParam.startsWith('/') ? routeParam.slice(1) : routeParam;
            pathname = `/api/${clean}`;
        } else if (pathname === '/api/index.js' || pathname === '/api/index' || pathname === '/api' || pathname === '/api/') {
            const raw = request.headers['x-matched-path'] ||
                        request.headers['x-invoke-path'] ||
                        request.headers['x-forwarded-uri'] ||
                        request.headers['x-real-url'] ||
                        request.headers['x-original-url'];
            if (raw && raw.startsWith('/api/') && !raw.startsWith('/api/index')) {
                pathname = raw.split('?')[0];
            } else {
                pathname = '/api/materials';
            }
        }

        if (pathname.length > 1 && pathname.endsWith('/')) {
            pathname = pathname.slice(0, -1);
        }

        const method = request.method;

        if (method === 'OPTIONS') {
            return send(response, 204, '');
        }

        // Favicon handler
        if (pathname === '/favicon.ico') {
            response.writeHead(204, {
                'Content-Type': 'image/x-icon',
                'Cache-Control': 'public, max-age=86400'
            });
            return response.end();
        }

        // Health check
        if (pathname === '/api/health') {
            const checks = { status: 'ok', checks: {} };
            let healthy = true;
            try {
                if (process.env.DATABASE_URL) {
                    const db = await checkDatabase();
                    checks.checks.database = { status: 'ok', database: db.database_name };
                } else {
                    checks.checks.database = { status: 'warn', message: 'DATABASE_URL not configured' };
                    healthy = false;
                }
            } catch (error) {
                checks.checks.database = { status: 'error', message: error.message };
                healthy = false;
            }
            try {
                checks.checks.cloudinary = {
                    status: process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET
                        ? 'configured'
                        : 'not_configured'
                };
            } catch {
                checks.checks.cloudinary = { status: 'error' };
                healthy = false;
            }
            checks.status = healthy ? 'ok' : 'degraded';
            return send(response, healthy ? 200 : 503, checks);
        }

        // SSE stream
        if (pathname === '/api/stream') {
            if (method !== 'GET') return send(response, 405, { error: 'Method not allowed' });
            response.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
                'Access-Control-Allow-Origin': '*'
            });
            response.write('event: connected\ndata: {"status":"connected"}\n\n');
            if (process.env.VERCEL) {
                return response.end();
            }
            sseClients.add(response);
            request.on('close', () => sseClients.delete(response));
            return;
        }

        // Delegate all /api/* routes to the database-backed API handler
        if (pathname.startsWith('/api/')) {
            const handled = await apiHandler(request, response, pathname, requestUrl);
            if (handled) return;
            return send(response, 404, { error: `API route not found: ${method} ${pathname}` });
        }

        // Static files handler
        let relativePath = decodeURIComponent(pathname);
        if (relativePath === '/') relativePath = '/index.html';
        const filePath = path.resolve(root, `.${relativePath}`);

        if (!filePath.startsWith(root + path.sep)) {
            return send(response, 403, 'Forbidden.', 'text/plain');
        }

        if (!fsSync.existsSync(filePath)) {
            return send(response, 404, { error: 'Not found' }, 'application/json; charset=utf-8');
        }

        const data = await fs.readFile(filePath);
        const extension = path.extname(filePath).toLowerCase();
        response.writeHead(200, {
            'Content-Type': mimeTypes[extension] || 'application/octet-stream',
            'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
            'Access-Control-Allow-Origin': '*'
        });
        response.end(data);
    } catch (error) {
        if (error.code === 'ENOENT') {
            return send(response, 404, { error: 'Not found' }, 'application/json; charset=utf-8');
        }
        console.error('Server error:', error);
        send(response, 500, { error: 'Internal Server Error', message: error.message });
    }
}

const server = http.createServer(handleRequest);

if (require.main === module) {
    initialize().then(() => {
        server.listen(port, () => {
            console.log('========================================================');
            console.log(`Course Correct : http://localhost:${port}`);
            console.log(`Student Portal : http://localhost:${port}/index.html`);
            console.log(`Admin Console  : http://localhost:${port}/admin.html`);
            console.log(`API Base       : http://localhost:${port}/api/materials`);
            console.log(`Health Check   : http://localhost:${port}/api/health`);
            console.log('========================================================');
        });
    });
}

module.exports = handleRequest;
