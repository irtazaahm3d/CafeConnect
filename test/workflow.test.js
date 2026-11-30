'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

async function launch(dataFile) {
  const child = spawn(process.execPath, [join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: '0', DATA_FILE: dataFile, STAFF_PASSWORD: 'test-staff-password', ADMIN_PASSWORD: 'test-admin-password' }
  });
  const url = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error('Server ended before listening, exit code ' + code)));
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) resolve(address);
    });
  });
  return { url, child };
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    child.once('exit', resolve);
    child.kill();
  });
}

test('order checkout, workflow, role boundaries, lost and found, sales and persistence', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cafeconnect-'));
  const dataFile = join(directory, 'data.json');
  let server;
  try {
    server = await launch(dataFile);
    async function api(path, status, { method = 'GET', body, cookie } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(server.url + '/api' + path, { method, headers, body: JSON.stringify(body) });
      const json = await response.json();
      assert.equal(response.status, status, path + ' ' + JSON.stringify(json));
      return { json, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    for (const path of ['/', '/styles.css', '/app.js']) {
      const response = await fetch(server.url + path);
      assert.equal(response.status, 200);
      assert.ok((await response.text()).length > 100);
    }
    const { json: menu } = await api('/menu', 200);
    const item = menu[0];
    const items = [{ menuId: item.id, expectedPrice: item.price, quantity: 2, note: 'No onions' }];
    const orderData = { requestId: randomUUID(), items };
    await api('/orders', 400, { method: 'POST', body: { requestId: randomUUID(), items: [] } });
    await api('/orders', 409, { method: 'POST', body: { requestId: randomUUID(), items: [{ ...items[0], expectedPrice: 1 }] } });

    const { json: order } = await api('/orders', 201, { method: 'POST', body: orderData });
    assert.match(order.code, /^CC-[0-9A-F]{20}$/);
    assert.equal(order.total, item.price * 2);
    assert.equal(order.status, 'Received');
    assert.equal(order.items[0].note, 'No onions');
    const { json: replay } = await api('/orders', 200, { method: 'POST', body: orderData });
    assert.equal(replay.code, order.code);
    await api('/orders', 409, { method: 'POST', body: { ...orderData, items: [{ ...items[0], quantity: 3 }] } });

    await api('/staff/orders', 401);
    await api('/session', 401, { method: 'POST', body: { role: 'staff', password: 'wrong' } });
    const { cookie: staff } = await api('/session', 200, { method: 'POST', body: { role: 'staff', password: 'test-staff-password' } });
    const { cookie: admin } = await api('/session', 200, { method: 'POST', body: { role: 'admin', password: 'test-admin-password' } });
    const { json: queue } = await api('/staff/orders', 200, { cookie: staff });
    assert.equal(queue.length, 1);
    await api('/staff/orders', 403, { cookie: admin });
    await api('/admin/summary', 403, { cookie: staff });
    const { json: unpaid } = await api('/admin/summary', 200, { cookie: admin });
    assert.equal(unpaid.completedSales, 0);

    const staffOrder = '/staff/orders/' + order.code;
    await api(staffOrder, 409, { method: 'PATCH', body: { status: 'Ready' }, cookie: staff });
    for (const status of ['Preparing', 'Ready', 'Completed']) {
      const { json: result } = await api(staffOrder, 200, { method: 'PATCH', body: { status }, cookie: staff });
      assert.equal(result.status, status);
      const { json: tracked } = await api('/orders/' + order.code, 200);
      assert.equal(tracked.status, status);
    }

    const { json: report } = await api('/lost-found', 201, {
      method: 'POST', body: { kind: 'Lost', title: 'Water bottle', description: 'Blue lid', location: 'Near the pickup counter' }
    });
    const { json: open } = await api('/lost-found', 200);
    assert.equal(open[0].id, report.id);
    await api('/staff/lost-found/' + report.id, 403, { method: 'PATCH', body: {}, cookie: admin });
    await api('/staff/lost-found/' + report.id, 200, { method: 'PATCH', body: {}, cookie: staff });
    const { json: resolved } = await api('/lost-found', 200);
    assert.deepEqual(resolved, []);

    await api('/admin/menu/' + item.id, 200, { method: 'PUT', cookie: admin, body: { ...item, available: false, price: item.price + 10 } });
    await api('/orders', 409, { method: 'POST', body: { requestId: randomUUID(), items } });
    const { json: reportSummary } = await api('/admin/summary', 200, { cookie: admin });
    assert.equal(reportSummary.orderCount, 1);
    assert.equal(reportSummary.statusCounts.Completed, 1);
    assert.equal(reportSummary.completedSales, order.total);
    assert.equal(reportSummary.items[0].quantity, 2);
    await api('/session', 200, { method: 'DELETE', cookie: staff });
    await api('/staff/orders', 401, { cookie: staff });

    await stop(server.child);
    server = await launch(dataFile);
    const { json: saved } = await api('/orders/' + order.code, 200);
    assert.equal(saved.total, order.total);
    assert.equal(saved.status, 'Completed');
    const { json: retriedAfterRestart } = await api('/orders', 200, { method: 'POST', body: orderData });
    assert.equal(retriedAfterRestart.code, order.code);
  } finally {
    if (server) await stop(server.child);
    await rm(directory, { recursive: true, force: true });
  }
});
