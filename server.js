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
const dataDir = path.join(root, 'data');
const materialsPath = path.join(dataDir, 'materials.json');
const hierarchyPath = path.join(dataDir, 'hierarchy.json');
const documentsDir = path.join(root, 'documents');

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

const memoryCache = new Map();

function createDocPdfBuffer(doc) {
    const title = (doc?.title || 'Examination Resource').replace(/[\(\)\r\n]/g, ' ');
    const unitCode = (doc?.unitCode || 'UNIT').replace(/[\(\)\r\n]/g, ' ');
    const unitName = (doc?.unitName || '').replace(/[\(\)\r\n]/g, ' ');
    const type = (doc?.type || 'Past Paper').replace(/[\(\)\r\n]/g, ' ');
    const faculty = (doc?.faculty || 'School of Computing & Informatics').replace(/[\(\)\r\n]/g, ' ');
    const year = doc?.year || new Date().getFullYear();

    const streamText = `BT\n/F1 16 Tf\n50 780 Td\n(Course Correct - ${title}) Tj\n0 -26 Td\n/F1 12 Tf\n(Unit: ${unitCode} - ${unitName}) Tj\n0 -22 Td\n(Type: ${type} | Year: ${year} | ${faculty}) Tj\n0 -22 Td\n(Official Academic Document & Marking Guide) Tj\n0 -35 Td\n/F1 11 Tf\n(INSTRUCTIONS: Answer all questions in Section A and two in Section B.) Tj\nET`;
    const streamLen = Buffer.byteLength(streamText, 'utf8');
    return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamText}\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000252 00000 n \n0000000300 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n370\n%%EOF`);
}

async function readJson(filePath, fallback) {
    if (memoryCache.has(filePath)) {
        return memoryCache.get(filePath);
    }
    try {
        let target = filePath;
        const tmpFile = path.join('/tmp', path.basename(filePath));
        if (fsSync.existsSync(tmpFile)) {
            target = tmpFile;
        } else if (!fsSync.existsSync(target)) {
            const rel = path.relative(root, filePath);
            const alt = path.resolve(process.cwd(), rel);
            if (fsSync.existsSync(alt)) target = alt;
        }
        const content = await fs.readFile(target, 'utf8');
        const parsed = JSON.parse(content);
        memoryCache.set(filePath, parsed);
        return parsed;
    } catch {
        return fallback;
    }
}

async function writeJson(filePath, data) {
    memoryCache.set(filePath, data);
    try {
        const tempPath = `${filePath}.${Date.now()}.tmp`;
        await fs.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
        await fs.rename(tempPath, filePath);
    } catch (err) {
        try {
            const baseName = path.basename(filePath);
            const tmpFile = path.join('/tmp', baseName);
            await fs.writeFile(tmpFile, JSON.stringify(data, null, 2), 'utf8');
        } catch {}
    }
}

function slugify(name) {
    return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function findHierarchyNode(tree, type, id) {
    if (type === 'institutions') {
        const node = tree.find(n => n.id === id);
        return node ? { node, parent: tree, key: 'institutions' } : null;
    }
    for (const inst of tree) {
        if (type === 'faculties') {
            const node = inst.faculties.find(n => n.id === id);
            if (node) return { node, parent: inst.faculties, key: 'faculties', inst };
        }
        for (const fac of inst.faculties) {
            if (type === 'departments') {
                const node = fac.departments.find(n => n.id === id);
                if (node) return { node, parent: fac.departments, key: 'departments', inst, fac };
            }
            for (const dept of fac.departments) {
                if (type === 'units') {
                    const node = dept.units.find(n => n.code === id);
                    if (node) return { node, parent: dept.units, key: 'units', inst, fac, dept };
                }
            }
        }
    }
    return null;
}

function countMaterialsByPath(materials, instId, facId, deptId, unitCode) {
    return materials.filter(m => {
        const instMatch = !instId || m.institutionId === instId || m.institution === instId;
        if (!instMatch) return false;
        if (facId && m.facultyId !== facId && m.faculty !== facId) return false;
        if (deptId && m.departmentId !== deptId && m.department !== deptId) return false;
        if (unitCode && m.unitCode !== unitCode) return false;
        return true;
    }).length;
}

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
    response.writeHead(status, {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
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

function generateDownloadToken() {
    return 'token_' + crypto.randomBytes(16).toString('hex');
}

// -------------------------------------------------------------
// HTTP SERVER & API ROUTES
// -------------------------------------------------------------
async function handleRequest(request, response) {
    try {
        const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
        let pathname = requestUrl.pathname;

        // Vercel serverless rewrite, catch-all & query slug resolution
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

        // GET /api/materials: List or search catalog
        if (pathname === '/api/materials') {
            if (method === 'GET') {
                const materials = await readJson(materialsPath, []);
                const q = (requestUrl.searchParams.get('q') || '').toLowerCase().trim();
                const institution = requestUrl.searchParams.get('institution');
                const faculty = requestUrl.searchParams.get('faculty');
                const department = requestUrl.searchParams.get('department');
                const category = requestUrl.searchParams.get('category');
                const unit = requestUrl.searchParams.get('unit');

                let filtered = materials;
                if (institution && institution !== 'all') {
                    filtered = filtered.filter(m => m.institutionId === institution || m.institution.toLowerCase().includes(institution.toLowerCase()));
                }
                if (faculty && faculty !== 'all') {
                    filtered = filtered.filter(m => m.facultyId === faculty || m.faculty.toLowerCase().includes(faculty.toLowerCase()));
                }
                if (department && department !== 'all') {
                    filtered = filtered.filter(m => m.departmentId === department || m.department.toLowerCase().includes(department.toLowerCase()));
                }
                if (category && category !== 'all') {
                    filtered = filtered.filter(m => m.category === category || m.type.toLowerCase().includes(category.toLowerCase()));
                }
                if (unit && unit !== 'all') {
                    filtered = filtered.filter(m => m.unitCode === unit || m.unitName.toLowerCase().includes(unit.toLowerCase()));
                }
                if (q) {
                    filtered = filtered.filter(m =>
                        (m.title && m.title.toLowerCase().includes(q)) ||
                        (m.unitCode && m.unitCode.toLowerCase().includes(q)) ||
                        (m.unitName && m.unitName.toLowerCase().includes(q)) ||
                        (m.fileName && m.fileName.toLowerCase().includes(q)) ||
                        (m.keywords && m.keywords.some(k => k.toLowerCase().includes(q))) ||
                        (m.description && m.description.toLowerCase().includes(q)) ||
                        (m.faculty && m.faculty.toLowerCase().includes(q)) ||
                        (m.institution && m.institution.toLowerCase().includes(q)) ||
                        (m.department && m.department.toLowerCase().includes(q))
                    );
                }

                // Build 4-level hierarchy: institution -> faculty -> department -> unit
                const institutions = {};
                for (const item of materials) {
                    const instName = item.institution || 'University Examination Board';
                    const instId = item.institutionId || instName.toLowerCase().replace(/[^a-z0-9]/g, '-');
                    if (!institutions[instId]) {
                        institutions[instId] = { id: instId, name: instName, faculties: {} };
                    }
                    const inst = institutions[instId];

                    const fName = item.faculty;
                    const fId = item.facultyId || fName.toLowerCase().replace(/[^a-z0-9]/g, '-');
                    if (!inst.faculties[fId]) {
                        inst.faculties[fId] = { id: fId, name: fName, departments: {} };
                    }
                    const fac = inst.faculties[fId];

                    const deptName = item.department || 'General Department';
                    const deptId = item.departmentId || deptName.toLowerCase().replace(/[^a-z0-9]/g, '-');
                    if (!fac.departments[deptId]) {
                        fac.departments[deptId] = { id: deptId, name: deptName, units: {} };
                    }
                    const dept = fac.departments[deptId];

                    if (!dept.units[item.unitCode]) {
                        dept.units[item.unitCode] = {
                            code: item.unitCode,
                            name: item.unitName,
                            pastPapersCount: 0,
                            catsCount: 0,
                            specialCount: 0,
                            totalCount: 0
                        };
                    }
                    const u = dept.units[item.unitCode];
                    u.totalCount++;
                    if (item.category === 'past-paper') u.pastPapersCount++;
                    else if (item.category === 'cat') u.catsCount++;
                    else if (item.category === 'special') u.specialCount++;
                }

                // Flatten institutions tree
                const institutionsTree = Object.values(institutions).map(inst => ({
                    ...inst,
                    faculties: Object.values(inst.faculties).map(fac => ({
                        ...fac,
                        departments: Object.values(fac.departments).map(dept => ({
                            ...dept,
                            units: Object.values(dept.units)
                        }))
                    }))
                }));

                return send(response, 200, {
                    total: filtered.length,
                    materials: filtered,
                    institutionsTree
                });
            }

            if (method === 'POST') {
                const newDoc = await readBody(request);
                if (!newDoc.title || !newDoc.unitCode || !newDoc.type) {
                    return send(response, 400, { error: 'Missing required fields: title, unitCode, type.' });
                }

                const materials = await readJson(materialsPath, []);
                const id = newDoc.id || `doc-${Date.now()}`;
                const category = newDoc.type.toLowerCase().includes('cat') ? 'cat' : (newDoc.type.toLowerCase().includes('special') ? 'special' : 'past-paper');

                const facultySlug = (newDoc.facultyId || 'general').toLowerCase().replace(/[^a-z0-9]/g, '-');
                let adoptedFileName = (newDoc.fileName || '').trim();
                if (!adoptedFileName.toLowerCase().endsWith('.pdf')) {
                    adoptedFileName = adoptedFileName ? `${adoptedFileName}.pdf` : `${newDoc.unitCode}_${newDoc.title}.pdf`;
                }
                const cleanFileName = adoptedFileName.replace(/[^a-zA-Z0-9_\-\.]/g, '_');
                const relFilePath = path.join('documents', facultySlug, cleanFileName);
                const fullFilePath = path.join(root, relFilePath);

                const dir = path.dirname(fullFilePath);
                if (!fsSync.existsSync(dir)) fsSync.mkdirSync(dir, { recursive: true });

                let calculatedFileSize = '320 KB';
                if (newDoc.fileBase64) {
                    const base64Data = newDoc.fileBase64.replace(/^data:application\/pdf;base64,/, '').replace(/^data:.*?;base64,/, '');
                    const pdfBuffer = Buffer.from(base64Data, 'base64');
                    await fs.writeFile(fullFilePath, pdfBuffer);
                    calculatedFileSize = `${Math.max(1, Math.round(pdfBuffer.length / 1024))} KB`;
                } else if (!fsSync.existsSync(fullFilePath)) {
                    const streamText = `BT\n/F1 14 Tf\n50 780 Td\n(Course Correct - ${newDoc.title.replace(/[\(\)]/g, '')}) Tj\n0 -25 Td\n/F1 11 Tf\n(Unit: ${newDoc.unitCode} - ${newDoc.unitName || ''}) Tj\n0 -20 Td\n(Official Student Copy) Tj\nET`;
                    const streamLen = Buffer.byteLength(streamText, 'utf8');
                    const pdfBuffer = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamText}\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\nxref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000252 00000 n \n0000000300 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n370\n%%EOF`);
                    await fs.writeFile(fullFilePath, pdfBuffer);
                }

                // Index keywords for search
                const rawKeywords = [
                    ...cleanFileName.toLowerCase().replace(/[^a-z0-9]/g, ' ').split(/\s+/),
                    ...newDoc.title.toLowerCase().replace(/[^a-z0-9]/g, ' ').split(/\s+/),
                    ...newDoc.unitCode.toLowerCase().replace(/[^a-z0-9]/g, ' ').split(/\s+/),
                    ...(newDoc.unitName || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').split(/\s+/),
                    newDoc.unitCode.toLowerCase().replace(/[^a-z0-9]/g, ''),
                    cleanFileName.toLowerCase().replace(/\.pdf$/, '')
                ];
                const keywords = Array.from(new Set(rawKeywords.filter(k => k && k.length > 1)));

                const docRecord = {
                    id,
                    institution: newDoc.institution || 'University Examination Board',
                    institutionId: (newDoc.institutionId || newDoc.institution || 'general').toLowerCase().replace(/[^a-z0-9]/g, '-'),
                    faculty: newDoc.faculty || 'School of Computing & Informatics',
                    facultyId: facultySlug,
                    department: newDoc.department || 'General Department',
                    departmentId: (newDoc.departmentId || newDoc.department || 'general').toLowerCase().replace(/[^a-z0-9]/g, '-'),
                    unitCode: newDoc.unitCode,
                    unitName: newDoc.unitName || newDoc.unitCode,
                    title: newDoc.title,
                    type: newDoc.type,
                    category,
                    year: Number(newDoc.year) || new Date().getFullYear(),
                    semester: newDoc.semester || 'Semester 1',
                    pages: Number(newDoc.pages) || 5,
                    fileSize: newDoc.fileSize || calculatedFileSize,
                    hasSolutions: Boolean(newDoc.hasSolutions ?? true),
                    description: newDoc.description || 'Verified past academic resource with marking scheme.',
                    fileName: cleanFileName,
                    filePath: relFilePath,
                    keywords,
                    previewQuestions: newDoc.previewQuestions || [
                        '1. Compulsory questions with marking guide included.'
                    ]
                };

                materials.push(docRecord);
                await writeJson(materialsPath, materials);
                broadcast('material-added', docRecord);
                return send(response, 201, { success: true, material: docRecord });
            }

            return send(response, 405, { error: 'Method not allowed' });
        }

        // -------------------------------------------------------------
        // Hierarchy CRUD API (Institution → Faculty → Department → Unit)
        // -------------------------------------------------------------
        if (pathname === '/api/hierarchy') {
            if (method === 'GET') {
                const tree = await readJson(hierarchyPath, []);
                return send(response, 200, tree);
            }
            return send(response, 405, { error: 'Method not allowed' });
        }

        if (pathname === '/api/hierarchy/institutions' && method === 'POST') {
            const body = await readBody(request);
            const name = (body.name || '').trim();
            if (!name) return send(response, 400, { error: 'Institution name is required.' });
            const tree = await readJson(hierarchyPath, []);
            const id = body.id || slugify(name);
            if (tree.find(n => n.id === id)) return send(response, 409, { error: 'Institution already exists.' });
            tree.push({ id, name, faculties: [] });
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'add-institution', id, name });
            return send(response, 201, { success: true, institution: { id, name, faculties: [] } });
        }

        if (pathname === '/api/hierarchy/faculties' && method === 'POST') {
            const body = await readBody(request);
            const { institutionId, name } = body;
            if (!institutionId || !name) return send(response, 400, { error: 'institutionId and name are required.' });
            const tree = await readJson(hierarchyPath, []);
            const inst = tree.find(n => n.id === institutionId);
            if (!inst) return send(response, 404, { error: 'Institution not found.' });
            const id = body.id || slugify(name);
            if (inst.faculties.find(n => n.id === id)) return send(response, 409, { error: 'Faculty already exists in this institution.' });
            inst.faculties.push({ id, name, departments: [] });
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'add-faculty', institutionId, id, name });
            return send(response, 201, { success: true, faculty: { id, name, departments: [] } });
        }

        if (pathname === '/api/hierarchy/departments' && method === 'POST') {
            const body = await readBody(request);
            const { institutionId, facultyId, name } = body;
            if (!institutionId || !facultyId || !name) return send(response, 400, { error: 'institutionId, facultyId and name are required.' });
            const tree = await readJson(hierarchyPath, []);
            const inst = tree.find(n => n.id === institutionId);
            if (!inst) return send(response, 404, { error: 'Institution not found.' });
            const fac = inst.faculties.find(n => n.id === facultyId);
            if (!fac) return send(response, 404, { error: 'Faculty not found.' });
            const id = body.id || slugify(name);
            if (fac.departments.find(n => n.id === id)) return send(response, 409, { error: 'Department already exists in this faculty.' });
            fac.departments.push({ id, name, units: [] });
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'add-department', institutionId, facultyId, id, name });
            return send(response, 201, { success: true, department: { id, name, units: [] } });
        }

        if (pathname === '/api/hierarchy/units' && method === 'POST') {
            const body = await readBody(request);
            const { institutionId, facultyId, departmentId, code, name } = body;
            if (!institutionId || !facultyId || !departmentId || !code) return send(response, 400, { error: 'institutionId, facultyId, departmentId and code are required.' });
            const tree = await readJson(hierarchyPath, []);
            const inst = tree.find(n => n.id === institutionId);
            if (!inst) return send(response, 404, { error: 'Institution not found.' });
            const fac = inst.faculties.find(n => n.id === facultyId);
            if (!fac) return send(response, 404, { error: 'Faculty not found.' });
            const dept = fac.departments.find(n => n.id === departmentId);
            if (!dept) return send(response, 404, { error: 'Department not found.' });
            const unitName = name || code;
            if (dept.units.find(n => n.code === code)) return send(response, 409, { error: 'Unit already exists in this department.' });
            dept.units.push({ code, name: unitName });
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'add-unit', institutionId, facultyId, departmentId, code, name: unitName });
            return send(response, 201, { success: true, unit: { code, name: unitName } });
        }

        if (pathname.startsWith('/api/hierarchy/') && method === 'PUT') {
            const parts = pathname.slice('/api/hierarchy/'.length).split('/');
            const type = parts[0];
            const id = parts[1];
            const body = await readBody(request);
            const newName = (body.name || '').trim();
            if (!['institutions', 'faculties', 'departments'].includes(type)) return send(response, 400, { error: 'Cannot rename this level.' });
            if (!newName) return send(response, 400, { error: 'Name is required.' });
            const tree = await readJson(hierarchyPath, []);
            const found = findHierarchyNode(tree, type, id);
            if (!found) return send(response, 404, { error: `${type} not found.` });
            found.node.name = newName;
            if (type === 'institutions') found.node.id = slugify(newName);
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'rename', type, id, newName });
            return send(response, 200, { success: true, node: found.node });
        }

        if (pathname.startsWith('/api/hierarchy/') && method === 'DELETE') {
            const parts = pathname.slice('/api/hierarchy/'.length).split('/');
            const type = parts[0];
            const id = parts[1];
            const tree = await readJson(hierarchyPath, []);
            const found = findHierarchyNode(tree, type, id);
            if (!found) return send(response, 404, { error: `${type} not found.` });

            // Cascade protection: cannot delete a level that still has children
            if (type === 'institutions' && found.node.faculties.length) return send(response, 409, { error: 'Cannot delete institution with existing faculties.' });
            if (type === 'faculties' && found.node.departments.length) return send(response, 409, { error: 'Cannot delete faculty with existing departments.' });
            if (type === 'departments' && found.node.units.length) return send(response, 409, { error: 'Cannot delete department with existing units.' });
            if (type === 'units') {
                const materials = await readJson(materialsPath, []);
                const used = countMaterialsByPath(materials, found.inst && found.inst.id, found.fac && found.fac.id, found.dept && found.dept.id, id);
                if (used) return send(response, 409, { error: 'Cannot delete unit that still has exam materials.' });
            }

            found.parent.splice(found.parent.indexOf(found.node), 1);
            await writeJson(hierarchyPath, tree);
            broadcast('hierarchy-changed', { action: 'delete', type, id });
            return send(response, 200, { success: true });
        }

        // GET /api/documents/download/:id: Download PDF file (open access, no payment required)
        if (pathname.startsWith('/api/documents/download/')) {
            const docId = pathname.replace('/api/documents/download/', '');

            const materials = await readJson(materialsPath, []);
            const item = materials.find(m => m.id === docId);

            let filePath = item ? path.join(root, item.filePath) : null;
            if (!filePath || !fsSync.existsSync(filePath)) {
                const altPath = item ? path.resolve(process.cwd(), item.filePath) : null;
                if (altPath && fsSync.existsSync(altPath)) {
                    filePath = altPath;
                } else {
                    const fallbackPath = path.join(documentsDir, 'computing', 'BCS_201_Data_Structures_2024_Main_Exam.pdf');
                    if (fsSync.existsSync(fallbackPath)) {
                        filePath = fallbackPath;
                    }
                }
            }

            let fileData;
            if (filePath && fsSync.existsSync(filePath)) {
                fileData = await fs.readFile(filePath);
            } else {
                fileData = createDocPdfBuffer(item);
            }

            const downloadFileName = item ? item.fileName : `CourseCorrect_${docId}.pdf`;

            response.writeHead(200, {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="${downloadFileName}"`,
                'Content-Length': fileData.length,
                'Cache-Control': 'no-cache',
                'Access-Control-Allow-Origin': '*'
            });
            return response.end(fileData);
        }

        // If an /api/* route was requested but not handled above, return clean 404 JSON
        if (pathname.startsWith('/api/')) {
            return send(response, 404, { error: `API route not found: ${method} ${pathname}` });
        }

        // Static files handler
        let relativePath = decodeURIComponent(pathname);
        if (relativePath === '/') relativePath = '/index.html';
        const filePath = path.resolve(root, `.${relativePath}`);

        if (!filePath.startsWith(root + path.sep)) {
            return send(response, 403, 'Forbidden.', 'text/plain');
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
            return send(response, 404, { error: 'Not found' });
        }
        console.error('Server error:', error);
        send(response, 500, { error: 'Internal Server Error', message: error.message });
    }
}

const server = http.createServer(handleRequest);

if (require.main === module) {
    server.listen(port, () => {
        console.log(`========================================================`);
        console.log(`Course Correct Student Portal : http://localhost:${port}`);
        console.log(`Admin Console : http://localhost:${port}/admin.html`);
        console.log(`API Base               : http://localhost:${port}/api/materials`);
        console.log(`========================================================`);
    });
}

module.exports = handleRequest;
