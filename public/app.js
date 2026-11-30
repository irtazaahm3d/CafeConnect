'use strict';

const $ = selector => document.querySelector(selector);
const pages = [...document.querySelectorAll('[data-view]')];
const statuses = ['Received', 'Preparing', 'Ready', 'Completed'];
const categories = ['All', 'Meals', 'Snacks', 'Drinks'];
const currency = new Intl.NumberFormat('en-PK');
const dateTime = new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short' });
const cart = [];
let menu = [];
let category = 'All';
let page;
let role = null;
let trackingCode = null;
let trackingSnapshot = '';
let dashboardSnapshot = '';
let checkoutId;
let checkoutBusy = false;
let dashboardBusy = false;

const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => escapeMap[character]);
}

function price(value) {
  return 'PKR ' + currency.format(value);
}

function notice(id, message, error = false) {
  const element = $('#' + id);
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle('error', error);
}

async function api(path, method = 'GET', body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch('/api' + path, options);
  } catch {
    throw new Error('Could not reach CafeConnect. Check the connection and retry.');
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(payload.error || 'The request failed.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function renderMenu() {
  $('#categories').innerHTML = categories.map(name =>
    `<button type="button" class="quiet small" data-category="${name}" aria-pressed="${category === name}">${name}</button>`
  ).join('');
  const visible = menu.filter(item => category === 'All' || item.category === category);
  $('#menu-items').innerHTML = visible.map(item => `
    <article class="menu-item">
      <p class="type">${escape(item.category)}</p>
      <h3>${escape(item.name)}</h3>
      <p class="description">${escape(item.description)}</p>
      <div class="item-bottom">
        <strong>${price(item.price)}</strong>
        ${item.available
          ? `<button type="button" class="primary small" data-add="${escape(item.id)}" aria-label="Add ${escape(item.name)}" ${checkoutBusy ? 'disabled' : ''}>Add</button>`
          : '<span class="tag">Unavailable</span>'}
      </div>
    </article>`).join('') || '<p class="muted">No items in this category.</p>';
}

function renderCart() {
  $('#cart-lines').innerHTML = cart.map((line, index) => `
    <div class="cart-line">
      <div class="line-head"><strong>${escape(line.name)}</strong><strong>${price(line.expectedPrice * line.quantity)}</strong></div>
      <div class="qty">
        <button type="button" class="quiet" data-change="${index}" data-delta="-1" aria-label="Decrease ${escape(line.name)}" ${checkoutBusy || line.quantity === 1 ? 'disabled' : ''}>&minus;</button>
        <span>${line.quantity}</span>
        <button type="button" class="quiet" data-change="${index}" data-delta="1" aria-label="Increase ${escape(line.name)}" ${checkoutBusy || line.quantity === 20 ? 'disabled' : ''}>+</button>
        <button type="button" class="quiet small" data-remove="${index}" aria-label="Remove ${escape(line.name)}" ${checkoutBusy ? 'disabled' : ''}>Remove</button>
      </div>
      <label>Customization<input data-note="${index}" value="${escape(line.note)}" maxlength="120" placeholder="For example, no onions" ${checkoutBusy ? 'disabled' : ''}></label>
    </div>`).join('') || '<p class="muted">Add an item from the menu to get started.</p>';
  $('#cart-footer').hidden = !cart.length;
  $('#cart-total').textContent = price(cart.reduce((total, line) => total + line.quantity * line.expectedPrice, 0));
  const submit = $('#confirm-order');
  submit.disabled = checkoutBusy;
  submit.textContent = checkoutBusy ? 'Confirming…' : 'Confirm order';
}

function cartChanged() {
  checkoutId = undefined;
  notice('order-notice', '');
  renderCart();
}

async function loadMenu(reconcile = false) {
  menu = await api('/menu');
  if (reconcile) {
    for (let index = cart.length - 1; index >= 0; index -= 1) {
      const line = cart[index];
      const item = menu.find(record => record.id === line.menuId);
      if (!item?.available) cart.splice(index, 1);
      else Object.assign(line, { name: item.name, expectedPrice: item.price });
    }
    checkoutId = undefined;
    renderCart();
  }
  renderMenu();
}

async function checkout() {
  if (!cart.length || checkoutBusy) return;
  checkoutId ||= crypto.randomUUID();
  checkoutBusy = true;
  notice('order-notice', '');
  renderMenu();
  renderCart();
  try {
    const items = cart.map(({ menuId, quantity, expectedPrice, note }) =>
      ({ menuId, quantity, expectedPrice, note }));
    const order = await api('/orders', 'POST', { requestId: checkoutId, items });
    cart.length = 0;
    checkoutId = undefined;
    localStorage.setItem('cafeconnect_tracking', order.code);
    selectTracking(order.code);
    location.hash = 'track';
  } catch (error) {
    if (error.status === 409) {
      try {
        await loadMenu(true);
        notice('order-notice', error.message + ' Your cart has been updated.', true);
      } catch {
        notice('order-notice', error.message + ' The menu could not refresh. Try again.', true);
      }
    } else {
      notice('order-notice', error.message, true);
    }
  } finally {
    checkoutBusy = false;
    renderMenu();
    renderCart();
  }
}

function orderItems(order) {
  return `<ul class="order-items">${order.items.map(item =>
    `<li>${item.quantity} × ${escape(item.name)}${item.note ? ' — ' + escape(item.note) : ''}</li>`
  ).join('')}</ul>`;
}

function selectTracking(code) {
  trackingCode = code;
  trackingSnapshot = '';
  $('#tracking-form').elements.code.value = code;
  $('#tracking-result').hidden = true;
}

async function loadTracking() {
  const code = trackingCode;
  if (!code) return;
  try {
    const order = await api('/orders/' + encodeURIComponent(code));
    if (code !== trackingCode) return;
    const snapshot = JSON.stringify(order);
    notice('track-notice', '');
    if (trackingSnapshot === snapshot) return;
    trackingSnapshot = snapshot;
    const result = $('#tracking-result');
    result.innerHTML = `<span class="tag">${escape(order.status)}</span>
      <h2>Order ${escape(order.code)}</h2>
      <ol class="order-steps">${statuses.map(status =>
        `<li ${status === order.status ? 'aria-current="step"' : ''}>${status}</li>`
      ).join('')}</ol>
      ${orderItems(order)}<p><strong>${price(order.total)}</strong> · ${escape(order.payment)}</p>
      <p class="muted">Updated ${escape(dateTime.format(new Date(order.updatedAt)))}</p>`;
    result.hidden = false;
    if (order.status === 'Completed') trackingCode = null;
  } catch (error) {
    if (code !== trackingCode) return;
    notice('track-notice', error.message, true);
    if (error.status === 404) trackingCode = null;
  }
}

function reportCards(reports, staff = false) {
  return reports.map(report => `<article class="record">
    <header><h3>${escape(report.title)}</h3><span class="tag">${escape(report.kind)}</span></header>
    <p>${escape(report.description)}</p><p class="muted">${escape(report.location)} · ${escape(dateTime.format(new Date(report.createdAt)))}</p>
    ${staff ? `<button type="button" class="quiet small" data-resolve="${escape(report.id)}">Mark resolved</button>` : ''}
    </article>`).join('') || '<p class="muted">There are no open reports.</p>';
}

async function loadReports() {
  try {
    $('#report-list').innerHTML = reportCards(await api('/lost-found'));
  } catch (error) {
    $('#report-list').textContent = error.message;
  }
}

function showWorkspace() {
  $('#login-form').hidden = Boolean(role);
  $('#dashboard').hidden = !role;
  $('#dashboard-title').textContent = role === 'admin' ? 'Administrator workspace' : 'Staff workspace';
}

function staffDashboard(orders, reports) {
  const active = orders.filter(order => order.status !== 'Completed');
  const completed = orders.filter(order => order.status === 'Completed').reverse();
  function card(order) {
    const next = statuses[statuses.indexOf(order.status) + 1];
    return `<article class="record"><header><h3>${escape(order.code)}</h3><span class="tag">${escape(order.status)}</span></header>
      ${orderItems(order)}<p><strong>${price(order.total)}</strong> · ${escape(dateTime.format(new Date(order.createdAt)))}</p>
      ${next ? `<button type="button" class="primary small" data-order="${escape(order.code)}" data-status="${next}">${next === 'Completed' ? 'Complete after payment and collection' : 'Mark ' + next.toLowerCase()}</button>` : ''}
      </article>`;
  }
  return `<div class="split">
    <div>
      <h3 class="section-title">Active orders</h3>
      <div class="record-list">${active.map(card).join('') || '<p class="muted">No active orders.</p>'}</div>
      <h3 class="section-title">Completed orders</h3>
      <div class="record-list">${completed.map(card).join('') || '<p class="muted">No completed orders.</p>'}</div>
    </div>
    <div><h3 class="section-title">Open lost &amp; found reports</h3><div class="record-list">${reportCards(reports, true)}</div></div>
  </div>`;
}

function adminDashboard(items, summary) {
  return `<div class="split">
    <section aria-label="Menu administration">
      <form id="menu-editor" class="panel">
        <h2>Menu editor</h2><input type="hidden" name="id">
        <label>Item name<input name="name" required maxlength="70"></label>
        <label>Description<textarea name="description" required maxlength="200" rows="2"></textarea></label>
        <label>Category<select name="category">${categories.slice(1).map(name => '<option>' + name + '</option>').join('')}</select></label>
        <label>Price in PKR<input name="price" required type="number" min="1" max="100000" step="1"></label>
        <label class="check"><input name="available" type="checkbox" checked> Available to order</label>
        <div class="actions"><button class="primary">Save item</button><button type="reset" class="quiet">Clear editor</button></div>
        <p class="notice" id="menu-editor-notice" role="status" hidden></p>
      </form>
      <h3 class="section-title">Current items</h3>
      <div class="record-list">${items.map(item => `<article class="record">
        <header><h3>${escape(item.name)}</h3><span class="tag">${item.available ? 'Available' : 'Unavailable'}</span></header>
        <p>${escape(item.category)} · ${price(item.price)}</p>
        <button type="button" class="quiet small" data-edit="${escape(item.id)}">Edit item</button>
      </article>`).join('')}</div>
    </section>
    <section class="panel">
      <h2>Sales and orders</h2><p class="muted">Sales reflect completed orders across all dates.</p>
      <dl class="metrics"><div><dt>Orders placed</dt><dd>${summary.orderCount}</dd></div><div><dt>Completed sales</dt><dd>${price(summary.completedSales)}</dd></div></dl>
      <dl class="metrics">${statuses.map(status => `<div><dt>${status}</dt><dd>${summary.statusCounts[status]}</dd></div>`).join('')}</dl>
      ${summary.items.length ? `<div class="table-scroll"><table>
        <caption>Completed sales by item</caption>
        <thead><tr><th scope="col">Item</th><th scope="col">Units</th><th scope="col">Sales</th></tr></thead>
        <tbody>${summary.items.map(item => `<tr><td>${escape(item.name)}</td><td>${item.quantity}</td><td>${price(item.sales)}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted">No completed sales yet.</p>'}
    </section>
  </div>`;
}

async function loadDashboard(force = false) {
  if (dashboardBusy || !role) return;
  dashboardBusy = true;
  const loadedRole = role;
  try {
    const endpoints = role === 'staff' ? ['/staff/orders', '/lost-found'] : ['/menu', '/admin/summary'];
    const data = await Promise.all(endpoints.map(endpoint => api(endpoint)));
    if (loadedRole !== role) return;
    const snapshot = JSON.stringify(data);
    if (!force && dashboardSnapshot === snapshot) return;
    dashboardSnapshot = snapshot;
    if (role === 'admin') menu = data[0];
    $('#dashboard-content').innerHTML = role === 'staff' ? staffDashboard(...data) : adminDashboard(...data);
  } catch (error) {
    if (loadedRole !== role) return;
    if (error.status === 401) {
      role = null;
      dashboardSnapshot = '';
      showWorkspace();
      notice('login-notice', 'Your session expired. Sign in again.', true);
    } else {
      notice('dashboard-notice', error.message, true);
    }
  } finally {
    dashboardBusy = false;
  }
}

async function navigate() {
  const hash = location.hash.slice(1);
  page = pages.some(view => view.dataset.view === hash) ? hash : 'menu';
  for (const view of pages) view.hidden = view.dataset.view !== page;
  for (const link of document.querySelectorAll('[data-page]')) {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (page === 'menu') {
    try {
      await loadMenu();
    } catch (error) {
      $('#menu-items').textContent = error.message;
    }
  }
  if (page === 'track') await loadTracking();
  if (page === 'lost') await loadReports();
  if (page === 'workspace') {
    try {
      ({ role } = await api('/session'));
      showWorkspace();
      await loadDashboard();
    } catch (error) {
      notice('login-notice', error.message, true);
    }
  }
}

$('#categories').addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  category = button.dataset.category;
  renderMenu();
  $('#categories').querySelector('[aria-pressed="true"]').focus();
});

$('#menu-items').addEventListener('click', event => {
  const button = event.target.closest('[data-add]');
  if (!button || checkoutBusy) return;
  const item = menu.find(record => record.id === button.dataset.add && record.available);
  if (!item) return;
  const line = cart.find(record => record.menuId === item.id);
  if (line?.quantity >= 20 || (!line && cart.length >= 25)) {
    notice('order-notice', 'An order can have up to 25 lines and 20 units per line.', true);
    return;
  }
  if (line) line.quantity += 1;
  else cart.push({ menuId: item.id, name: item.name, expectedPrice: item.price, quantity: 1, note: '' });
  cartChanged();
  notice('order-notice', item.name + ' added. ' + cart.length + ' item types in your order.');
});

$('#cart-lines').addEventListener('click', event => {
  const button = event.target.closest('[data-remove], [data-change]');
  if (!button || checkoutBusy) return;
  const index = Number(button.dataset.remove ?? button.dataset.change);
  if (button.dataset.remove !== undefined) cart.splice(index, 1);
  else cart[index].quantity += Number(button.dataset.delta);
  cartChanged();
  const selector = button.dataset.remove !== undefined
    ? '[data-remove="' + Math.min(index, cart.length - 1) + '"]'
    : '[data-change="' + index + '"][data-delta="' + button.dataset.delta + '"]';
  const replacement = $('#cart-lines').querySelector(selector);
  if (replacement && !replacement.disabled) replacement.focus();
  else if (cart.length) $('#confirm-order').focus();
  else $('#menu-items button')?.focus();
});

$('#cart-lines').addEventListener('input', event => {
  const input = event.target.closest('[data-note]');
  if (!input) return;
  checkoutId = undefined;
  cart[Number(input.dataset.note)].note = input.value;
});
$('#confirm-order').addEventListener('click', checkout);

$('#tracking-form').addEventListener('submit', async event => {
  event.preventDefault();
  const code = new FormData(event.target).get('code').trim().toUpperCase();
  selectTracking(code);
  if (!/^CC-[0-9A-F]{20}$/.test(code)) {
    trackingCode = null;
    notice('track-notice', 'Enter the full tracking code from your confirmation.', true);
    return;
  }
  await loadTracking();
});

$('#refresh-reports').addEventListener('click', loadReports);
$('#report-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('/lost-found', 'POST', Object.fromEntries(new FormData(form)));
    form.reset();
    notice('report-notice', 'Your report is now listed.');
    await loadReports();
  } catch (error) {
    notice('report-notice', error.message, true);
  } finally {
    button.disabled = false;
  }
});

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    ({ role } = await api('/session', 'POST', Object.fromEntries(new FormData(form))));
    form.elements.password.value = '';
    notice('login-notice', '');
    showWorkspace();
    await loadDashboard(true);
  } catch (error) {
    notice('login-notice', error.message, true);
  } finally {
    button.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  try {
    await api('/session', 'DELETE');
    role = null;
    dashboardSnapshot = '';
    $('#dashboard-content').replaceChildren();
    notice('dashboard-notice', '');
    showWorkspace();
  } catch (error) {
    notice('dashboard-notice', error.message, true);
  }
});
$('#refresh-dashboard').addEventListener('click', () => loadDashboard());

$('#dashboard-content').addEventListener('click', async event => {
  const button = event.target.closest('[data-order], [data-resolve], [data-edit]');
  if (!button) return;
  if (button.dataset.edit) {
    const item = menu.find(record => record.id === button.dataset.edit);
    const form = $('#menu-editor');
    for (const field of ['id', 'name', 'description', 'category', 'price']) form.elements[field].value = item[field];
    form.elements.available.checked = item.available;
    notice('menu-editor-notice', 'Editing ' + item.name + '.');
    form.elements.name.focus();
    return;
  }

  button.disabled = true;
  const isOrder = Boolean(button.dataset.order);
  try {
    if (isOrder) {
      await api('/staff/orders/' + button.dataset.order, 'PATCH', { status: button.dataset.status });
    } else {
      await api('/staff/lost-found/' + button.dataset.resolve, 'PATCH', {});
    }
    notice('dashboard-notice', isOrder ? 'Order status updated.' : 'Report resolved.');
    await loadDashboard(true);
  } catch (error) {
    notice('dashboard-notice', error.message, true);
    if (error.status === 409 || error.status === 401) await loadDashboard(true);
  } finally {
    button.disabled = false;
  }
});

$('#dashboard-content').addEventListener('submit', async event => {
  if (!event.target.matches('#menu-editor')) return;
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('button[type="submit"], button:not([type])');
  const data = Object.fromEntries(new FormData(form));
  const id = data.id;
  delete data.id;
  data.price = Number(data.price);
  data.available = form.elements.available.checked;
  button.disabled = true;
  try {
    await api('/admin/menu' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', data);
    await loadDashboard(true);
    notice('menu-editor-notice', 'Menu item saved.');
  } catch (error) {
    notice('menu-editor-notice', error.message, true);
    if (error.status === 401) await loadDashboard(true);
  } finally {
    button.disabled = false;
  }
});

const lastCode = localStorage.getItem('cafeconnect_tracking');
if (lastCode) selectTracking(lastCode);
renderCart();
window.addEventListener('hashchange', navigate);
setInterval(() => {
  if (document.hidden) return;
  if (page === 'track') loadTracking();
  if (page === 'workspace' && role === 'staff') loadDashboard();
}, 5000);
navigate();
