'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { JsonStore } = require('./store');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3000);
const SESSION_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const CATEGORIES = ['Meals', 'Snacks', 'Drinks'];
const NEXT_STATUS = { Received: 'Preparing', Preparing: 'Ready', Ready: 'Completed' };
const TRACKING_CODE = /^CC-[0-9A-F]{20}$/;
const store = new JsonStore(process.env.DATA_FILE || path.join(__dirname, 'data', 'cafeconnect.json'));
const sessions = new Map();
const loginFailures = new Map();

function makeCredential(password) {
  const salt = crypto.randomBytes(16);
  return { salt, digest: crypto.scryptSync(password, salt, 32) };
}

const credentials = new Map([
  ['staff', makeCredential(process.env.STAFF_PASSWORD ?? 'CafeStaff2026!')],
  ['admin', makeCredential(process.env.ADMIN_PASSWORD ?? 'CafeAdmin2026!')]
]);

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function respond(res, status, payload, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw new ApiError(415, 'Send the request as JSON.');
  }
  const parts = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 24_576) {
      req.resume();
      throw new ApiError(413, 'This request is too large.');
    }
    parts.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    throw new ApiError(400, 'The request contains invalid JSON.');
  }
  throw new ApiError(400, 'The request must be a JSON object.');
}

function textField(value, label, max, required = true) {
  if (value == null && !required) return '';
  if (typeof value !== 'string') throw new ApiError(400, 'Enter ' + label + '.');
  const clean = value.trim();
  if (required && !clean) throw new ApiError(400, 'Enter ' + label + '.');
  if (clean.length > max) throw new ApiError(400, label + ' must be at most ' + max + ' characters.');
  return clean;
}

function sid(req) {
  return (req.headers.cookie || '').match(/(?:^|;\s*)cc_session=([\da-f]{64})(?:;|$)/)?.[1];
}

function roleFor(req) {
  const token = sid(req);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expires <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session.role;
}

function requireRole(req, role) {
  const actual = roleFor(req);
  if (!actual) throw new ApiError(401, 'Sign in to continue.');
  if (actual !== role) throw new ApiError(403, 'This action requires the ' + role + ' role.');
}

function sessionCookie(token, age) {
  return 'cc_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age;
}

function login(req, res, body) {
  const credential = credentials.get(body.role);
  const password = typeof body.password === 'string' ? body.password : '';
  const address = req.socket.remoteAddress;
  const now = Date.now();
  const existing = loginFailures.get(address);
  const window = existing?.until > now ? existing : { count: 0, until: now + LOGIN_WINDOW_MS };
  if (window.count >= 8) throw new ApiError(429, 'Too many attempts. Try again in five minutes.');
  const valid = credential && password.length <= 256 &&
    crypto.timingSafeEqual(crypto.scryptSync(password, credential.salt, 32), credential.digest);
  if (!valid) {
    window.count += 1;
    loginFailures.set(address, window);
    throw new ApiError(401, 'The role or password is incorrect.');
  }

  loginFailures.delete(address);
  sessions.delete(sid(req));
  for (const [token, session] of sessions) {
    if (session.expires <= now) sessions.delete(token);
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { role: body.role, expires: now + SESSION_MS });
  return respond(res, 200, { role: body.role }, {
    'Set-Cookie': sessionCookie(token, SESSION_MS / 1000)
  });
}

function orderView({ code, status, items, total, createdAt, updatedAt, completedAt }) {
  return { code, status, items, total, createdAt, updatedAt, completedAt, payment: 'Cash at counter' };
}

function placeOrder(body) {
  const requestId = body.requestId;
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{20,100}$/.test(requestId)) {
    throw new ApiError(400, 'Start checkout again to get a valid request ID.');
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 25) {
    throw new ApiError(400, 'Add between 1 and 25 order lines.');
  }
  const selection = body.items.map(line => {
    if (!line || typeof line.menuId !== 'string' || !Number.isInteger(line.quantity) ||
        line.quantity < 1 || line.quantity > 20 || !Number.isInteger(line.expectedPrice) ||
        line.expectedPrice < 1 || line.expectedPrice > 100_000) {
      throw new ApiError(400, 'Each line needs an item, a quoted price and a quantity from 1 to 20.');
    }
    return {
      menuId: line.menuId,
      quantity: line.quantity,
      expectedPrice: line.expectedPrice,
      note: textField(line.note, 'customization note', 120, false)
    };
  });

  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(selection)).digest('hex');
  const previous = store.data.orders.find(order => order.requestId === requestId);
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new ApiError(409, 'This request ID already belongs to a different order.');
    return { order: orderView(previous), replayed: true };
  }

  const items = selection.map(line => {
    const item = store.data.menu.find(menuItem => menuItem.id === line.menuId);
    if (!item?.available) throw new ApiError(409, 'An item is no longer available. Review your cart.');
    if (line.expectedPrice !== item.price) throw new ApiError(409, 'A menu price changed. Review the updated total and confirm again.');
    return { menuId: item.id, name: item.name, unitPrice: item.price, quantity: line.quantity, note: line.note };
  });

  let code;
  do {
    code = 'CC-' + crypto.randomBytes(10).toString('hex').toUpperCase();
  } while (store.data.orders.some(order => order.code === code));

  const now = new Date().toISOString();
  const order = {
    code, requestId, fingerprint, items,
    total: items.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0),
    status: 'Received', createdAt: now, updatedAt: now, completedAt: null
  };
  store.transaction(draft => draft.orders.push(order));
  return { order: orderView(order), replayed: false };
}

function updateOrder(code, status) {
  if (!TRACKING_CODE.test(code)) throw new ApiError(404, 'Order not found.');
  return store.transaction(draft => {
    const order = draft.orders.find(record => record.code === code);
    if (!order) throw new ApiError(404, 'Order not found.');
    if (!NEXT_STATUS[order.status] || NEXT_STATUS[order.status] !== status) {
      throw new ApiError(409, 'Order status has changed or this step is invalid. Refresh the queue.');
    }
    order.status = status;
    order.updatedAt = new Date().toISOString();
    if (status === 'Completed') order.completedAt = order.updatedAt;
    return orderView(order);
  });
}

function saveMenuItem(id, body) {
  const name = textField(body.name, 'item name', 70);
  const description = textField(body.description, 'item description', 200);
  if (!CATEGORIES.includes(body.category)) throw new ApiError(400, 'Choose a menu category.');
  if (!Number.isInteger(body.price) || body.price < 1 || body.price > 100_000) {
    throw new ApiError(400, 'Enter a whole PKR price from 1 to 100,000.');
  }
  if (typeof body.available !== 'boolean') throw new ApiError(400, 'Set item availability.');
  return store.transaction(draft => {
    const item = { id: id || crypto.randomUUID(), name, description, category: body.category, price: body.price, available: body.available };
    if (id) {
      const index = draft.menu.findIndex(record => record.id === id);
      if (index < 0) throw new ApiError(404, 'Menu item not found.');
      draft.menu[index] = item;
    } else {
      draft.menu.push(item);
    }
    return item;
  });
}

function createReport(body) {
  if (!['Lost', 'Found'].includes(body.kind)) throw new ApiError(400, 'Choose Lost or Found.');
  const report = {
    id: crypto.randomUUID(),
    kind: body.kind,
    title: textField(body.title, 'item name', 80),
    description: textField(body.description, 'item description', 240),
    location: textField(body.location, 'cafeteria location', 80),
    status: 'Open',
    createdAt: new Date().toISOString(),
    resolvedAt: null
  };
  store.transaction(draft => draft.reports.push(report));
  return report;
}

function resolveReport(id) {
  return store.transaction(draft => {
    const report = draft.reports.find(record => record.id === id);
    if (!report) throw new ApiError(404, 'Report not found.');
    if (report.status === 'Resolved') throw new ApiError(409, 'This report was already resolved.');
    report.status = 'Resolved';
    report.resolvedAt = new Date().toISOString();
    return report;
  });
}

function salesSummary() {
  const statusCounts = { Received: 0, Preparing: 0, Ready: 0, Completed: 0 };
  const byItem = new Map();
  let completedSales = 0;
  for (const order of store.data.orders) {
    statusCounts[order.status] += 1;
    if (order.status !== 'Completed') continue;
    completedSales += order.total;
    for (const line of order.items) {
      const totals = byItem.get(line.menuId) || { name: line.name, quantity: 0, sales: 0 };
      totals.quantity += line.quantity;
      totals.sales += line.quantity * line.unitPrice;
      byItem.set(line.menuId, totals);
    }
  }
  const items = [...byItem.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
  return { orderCount: store.data.orders.length, statusCounts, completedSales, items };
}

const routes = [
  ['GET', /^\/api\/menu$/, (req, res) => respond(res, 200, store.data.menu)],
  ['POST', /^\/api\/orders$/, async (req, res) => {
    const { order, replayed } = placeOrder(await readBody(req));
    respond(res, replayed ? 200 : 201, order);
  }],
  ['GET', /^\/api\/orders\/(CC-[0-9A-F]{20})$/i, (req, res, code) => {
    const order = store.data.orders.find(record => record.code === code.toUpperCase());
    if (!order) throw new ApiError(404, 'Order not found. Check your tracking code.');
    respond(res, 200, orderView(order));
  }],
  ['GET', /^\/api\/lost-found$/, (req, res) => {
    respond(res, 200, store.data.reports.filter(report => report.status === 'Open').reverse());
  }],
  ['POST', /^\/api\/lost-found$/, async (req, res) => respond(res, 201, createReport(await readBody(req)))],
  ['GET', /^\/api\/session$/, (req, res) => respond(res, 200, { role: roleFor(req) })],
  ['POST', /^\/api\/session$/, async (req, res) => login(req, res, await readBody(req))],
  ['DELETE', /^\/api\/session$/, (req, res) => {
    sessions.delete(sid(req));
    respond(res, 200, { role: null }, { 'Set-Cookie': sessionCookie('', 0) });
  }],
  ['GET', /^\/api\/staff\/orders$/, (req, res) => {
    requireRole(req, 'staff');
    respond(res, 200, store.data.orders.map(orderView));
  }],
  ['PATCH', /^\/api\/staff\/orders\/(CC-[0-9A-F]{20})$/, async (req, res, code) => {
    requireRole(req, 'staff');
    const { status } = await readBody(req);
    respond(res, 200, updateOrder(code, status));
  }],
  ['PATCH', /^\/api\/staff\/lost-found\/([a-f0-9-]+)$/, (req, res, id) => {
    requireRole(req, 'staff');
    respond(res, 200, resolveReport(id));
  }],
  ['POST', /^\/api\/admin\/menu$/, async (req, res) => {
    requireRole(req, 'admin');
    respond(res, 201, saveMenuItem(null, await readBody(req)));
  }],
  ['PUT', /^\/api\/admin\/menu\/([a-zA-Z0-9-]+)$/, async (req, res, id) => {
    requireRole(req, 'admin');
    respond(res, 200, saveMenuItem(id, await readBody(req)));
  }],
  ['GET', /^\/api\/admin\/summary$/, (req, res) => {
    requireRole(req, 'admin');
    respond(res, 200, salesSummary());
  }]
];

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']]
]);

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");

  if (url.pathname.startsWith('/api/')) {
    const isWrite = !['GET', 'HEAD'].includes(req.method);
    const origin = req.headers.origin;
    const browserOrigin = 'http://' + req.headers.host;
    if (isWrite && ((origin && origin !== browserOrigin) || req.headers['sec-fetch-site'] === 'cross-site')) {
      throw new ApiError(403, 'Cross-site requests are blocked.');
    }
    for (const [method, pattern, controller] of routes) {
      if (method !== req.method) continue;
      const match = url.pathname.match(pattern);
      if (match) return controller(req, res, ...match.slice(1));
    }
    throw new ApiError(404, 'This API route does not exist.');
  }

  const asset = assets.get(url.pathname);
  if (!asset || !['GET', 'HEAD'].includes(req.method)) throw new ApiError(404, 'Page not found.');
  const [file, type] = asset;
  const data = fs.readFileSync(path.join(__dirname, 'public', file));
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Content-Length': data.length });
  return res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer((req, res) => {
  const port = server.address().port;
  if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host)) {
    req.resume();
    return respond(res, 400, { error: 'Use localhost or 127.0.0.1 to access CafeConnect.' });
  }
  handle(req, res).catch(error => {
    if (!(error instanceof ApiError)) console.error(error);
    if (!res.headersSent) respond(res, error.status || 500, { error: error.status ? error.message : 'The operation could not be completed. Try again.' });
  });
});

server.listen(PORT, HOST, () => console.log('CafeConnect at http://' + HOST + ':' + server.address().port));
