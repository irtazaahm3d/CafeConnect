type Item = {
  id: number;
  name: string;
  price: number;
  category: string;
  description: string;
  available: number;
};
type Line = Pick<Item, "id" | "name" | "price"> & { qty: number; note: string };
type State = {
  user: { id: number; name: string; role: string };
  menu: Item[];
  orders: {
    id: number;
    created: number;
    status: number;
    total: number;
    items: Line[];
  }[];
  posts: {
    id: number;
    created: number;
    kind: string;
    body: string;
    mine: number;
  }[];
  reports: { day: string; count: number; sales: number }[];
};
const main = document.querySelector("main")!,
  nav = document.querySelector("nav")!,
  message = document.querySelector("#message")!;
const esc = (x: unknown) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const btn = (text: string, action: string, cls = "") =>
  '<button type="button" class="' +
  cls +
  '" data-do="' +
  action +
  '">' +
  esc(text) +
  "</button>";
const field = (
  name: string,
  label: string,
  value: unknown = "",
  extra = "required",
) =>
  "<label>" +
  label +
  '<input name="' +
  name +
  '" value="' +
  esc(value) +
  '" ' +
  extra +
  "></label>";
const date = (n: number) => new Date(n).toLocaleString();
const stages = ["Received", "Preparing", "Ready", "Completed"];
let state: State | undefined,
  page = "",
  category = "All",
  edit = 0,
  busy = false,
  version = 0,
  cart: Line[] = [],
  request = crypto.randomUUID();
const flash = (s = "") => (message.textContent = s);
const key = () => "cart-" + state?.user.id;
function save() {
  request = crypto.randomUUID();
  sessionStorage.setItem(key(), JSON.stringify({ request, cart }));
}
async function call(action: string, body?: unknown) {
  const r = await fetch("/api/" + action, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-User": String(state?.user.id),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) {
    if (state) sessionStorage.removeItem(key());
    state = undefined;
    page = "";
    draw();
    return;
  }
  if (r.status === 429)
    throw Error("Too many requests. Try again in a minute.");
  const result = await r.json();
  if (!r.ok) throw Error(result.error || "Request failed");
  return result;
}
async function refresh(force = false) {
  const v = ++version;
  const next: State | undefined = await call("state");
  if (v !== version || !next) return;
  const changed = state?.user.id !== next.user.id;
  if (changed) {
    if (state) sessionStorage.removeItem(key());
    page = "";
    edit = 0;
    cart = [];
    request = crypto.randomUUID();
  }
  if (message.textContent?.startsWith("Connection interrupted")) flash();
  const prev = JSON.stringify(state);
  state = next;
  if (changed) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(key()) || "null");
      if (stored && Array.isArray(stored.cart)) {
        cart = stored.cart;
        request = stored.request;
      }
    } catch {
      cart = [];
    }
  }
  if (force || changed || prev !== JSON.stringify(next)) {
    if (!force && !changed && main.querySelector("form")) {
      const box = document.querySelector("#feed");
      if (box) box.innerHTML = feed(next);
      return;
    }
    draw();
  }
}
function feed(s: State) {
  return (
    s.posts
      .map(
        (p) =>
          "<article><small>" +
          esc(p.kind) +
          " · " +
          date(p.created) +
          "</small><h3>" +
          esc(p.body) +
          "</h3>" +
          (p.mine || s.user.role === "admin"
            ? btn("Close notice", "remove:" + p.id)
            : "") +
          "</article>",
      )
      .join("") || "No open notices."
  );
}
let query = "";
function art(x: Item) {
  const index = [
    "Chicken paratha",
    "Club sandwich",
    "Masala fries",
    "Aloo samosa",
    "Doodh patti",
    "Mint lemonade",
  ].indexOf(x.name);
  return index < 0
    ? '<div class="unknown">' + esc(x.name.slice(0, 1)) + "</div>"
    : '<div class="art pic' + index + '"></div>';
}
function searchMenu() {
  let count = 0;
  document.querySelectorAll<HTMLElement>(".product").forEach((el) => {
    el.hidden = !el.textContent
      ?.toLowerCase()
      .includes(query.trim().toLowerCase());
    if (!el.hidden) count++;
  });
  const empty = document.querySelector<HTMLElement>("#empty");
  if (empty) empty.hidden = !!count;
}
document.addEventListener("input", (e) => {
  if (e.target instanceof HTMLInputElement && e.target.id === "search") {
    query = e.target.value;
    searchMenu();
  }
});
function draw() {
  document.body.classList.toggle("guest", !state);
  const s = state;
  if (!s) {
    document.querySelector("dialog")?.close();
    nav.innerHTML = "";
    main.innerHTML =
      '<div class="hero"><div class="poster"><span>Campus cafeteria</span><h1><em>Your break</em>your way</h1><div class="art pic4"></div><b>✦</b></div><form id="login"><h2>Welcome</h2><p>Customers, admins and kitchen staff sign in here. New accounts are for customers only.</p>' +
      field(
        "name",
        "Username · 3–24 letters, digits or underscores",
        "",
        'required pattern="[a-zA-Z0-9_]{3,24}" autocomplete="username"',
      ) +
      field(
        "password",
        "Password · 12–128 characters",
        "",
        'required type="password" minlength="12" maxlength="128"',
      ) +
      '<button>Sign in</button><button class="light" value="register">Create account</button></form></div>';
    return;
  }
  const { role, name } = s.user,
    admin = role === "admin",
    staff = role === "staff";
  const tabs = [
    ...(admin ? ["Menu", "Reports"] : staff ? ["Queue"] : ["Menu", "Orders"]),
    "Lost & found",
    "Account",
  ];
  page = page || tabs[0];
  nav.innerHTML = tabs
    .map((t) => btn(t, "tab:" + t, t === page ? "active" : ""))
    .join("");
  let html =
    '<span class="tag">' +
    esc(role) +
    " / " +
    esc(name) +
    "</span><h1>" +
    esc(page === "Menu" && !admin ? "Today’s menu" : page) +
    "</h1>";
  if (page === "Menu") {
    const m = s.menu.find((x) => x.id === edit);
    const total = cart.reduce((n, x) => n + x.qty * x.price, 0);
    html +=
      '<div class="grid"><div class="catalog"><input type="search" id="search" placeholder="Search meals, snacks, drinks…" aria-label="Search menu" value="' +
      esc(query) +
      '"><div class="banner"><h2>Skip the line.<br>Enjoy your break.</h2>' +
      btn("View drinks", "filter:Drinks") +
      '<div class="art pic5"></div></div><div class="filters">' +
      ["All", "Meals", "Snacks", "Drinks"]
        .map((c) => btn(c, "filter:" + c, c === category ? "active" : "light"))
        .join("") +
      '</div><div id="empty" hidden>No matching items</div><div class="tiles products">' +
      s.menu
        .filter((x) => category === "All" || x.category === category)
        .map(
          (x) =>
            '<article class="product"><button class="preview" type="button" data-do="detail:' +
            x.id +
            '"><span class="tag">' +
            esc(x.category) +
            "</span><span class=title>" +
            esc(x.name) +
            "</span>" +
            art(x) +
            "<span class=desc>" +
            esc(x.description) +
            '</span></button><div class="row"><b>Rs ' +
            x.price +
            "</b>" +
            (admin
              ? btn(x.available ? "Edit" : "Edit · Sold out", "edit:" + x.id)
              : x.available
                ? btn("+ Add", "add:" + x.id)
                : "Sold out") +
            "</div></article>",
        )
        .join("") +
      "</div></div>";
    html += admin
      ? '<form id="menu"><h2>' +
        (m ? "Edit item" : "New item") +
        "</h2>" +
        field("name", "Name", m?.name, 'required maxlength="60"').replace(
          'value="undefined"',
          'value=""',
        ) +
        field(
          "description",
          "Description",
          m?.description ?? "",
          'required maxlength="160"',
        ) +
        '<select name="category" aria-label="Category">' +
        ["Meals", "Snacks", "Drinks"]
          .map(
            (c) =>
              "<option " +
              (m?.category === c ? "selected" : "") +
              ">" +
              c +
              "</option>",
          )
          .join("") +
        "</select>" +
        field(
          "price",
          "Price in rupees",
          m?.price ?? "",
          'required type="number" min="1" max="100000"',
        ) +
        '<select aria-label="Availability" name="available"><option>Available</option><option ' +
        (m && !m.available ? "selected" : "") +
        ">Sold out</option></select><button>Save item</button>" +
        btn("New", "edit:0", "light") +
        "</form>"
      : "<aside><h2>Your order</h2>" +
        (cart
          .map(
            (x, i) =>
              "<section><b>" +
              esc(x.name) +
              "</b> · Rs " +
              x.price * x.qty +
              "<p>" +
              esc(x.note) +
              "</p>" +
              btn("−", "minus:" + i, "light") +
              " " +
              x.qty +
              " " +
              btn("+", "plus:" + i, "light") +
              btn("Customize", "note:" + i, "light") +
              (!s.menu.some(
                (m) => m.id === x.id && m.available && m.price === x.price,
              )
                ? "<p>Menu changed. Remove this line.</p>"
                : "") +
              "</section>",
          )
          .join("") || "<p>Add something from the menu.</p>") +
        "<h3>Total · Rs " +
        total +
        "</h3><p>Cash at pickup</p>" +
        (cart.length ? btn("Confirm order", "order") : "") +
        "</aside>";
    html +=
      "</div>" +
      (!admin && cart.length
        ? btn("Basket · Rs " + total, "basket", "basket")
        : "");
  } else if (page === "Orders" || (staff && page === "Queue")) {
    const orders = staff
      ? s.orders.filter((o) => o.status < 3).reverse()
      : s.orders;
    html +=
      '<p>Updates every 4 seconds · Cash at pickup</p><div class="tiles">' +
      (orders
        .map(
          (o) =>
            "<article><small>" +
            date(o.created) +
            "</small><h2>#" +
            o.id +
            " · " +
            stages[o.status] +
            '</h2><progress value="' +
            (o.status + 1) +
            '" max="4"></progress><section>' +
            o.items
              .map(
                (x) =>
                  "<div>" +
                  x.qty +
                  " × " +
                  esc(x.name) +
                  " · Rs " +
                  x.price * x.qty +
                  "</div><small>" +
                  esc(x.note ?? "") +
                  "</small>",
              )
              .join("") +
            "</section><h3>Rs " +
            o.total +
            "</h3>" +
            (staff
              ? btn(
                  ["Start preparing", "Mark ready", "Cash received · Complete"][
                    o.status
                  ],
                  "advance:" + o.id + ":" + o.status,
                )
              : "") +
            "</article>",
        )
        .join("") || "No orders here yet.") +
      "</div>";
  } else if (page === "Lost & found")
    html +=
      '<p>Cafeteria only. Leave items at the counter. All signed-in users can see these notices.</p><form id="post"><select name="kind" aria-label="Notice type"><option>Lost</option><option>Found</option></select>' +
      field(
        "body",
        "Item and location · omit personal details",
        "",
        'required maxlength="300"',
      ) +
      '<button>Publish notice</button></form><div class="tiles" id="feed">' +
      feed(s) +
      "</div>";
  else if (page === "Reports")
    html +=
      "<p>Pakistan time · Orders placed and completed sales by order date</p>" +
      (s.reports
        .map(
          (r) =>
            '<section class="row"><b>' +
            esc(r.day) +
            "</b><span>" +
            r.count +
            " orders</span><b>Rs " +
            r.sales +
            "</b></section>",
        )
        .join("") || "No orders yet.");
  else
    html +=
      "<p>Only you and kitchen staff can view your order details. Notices are shared without your username.</p>" +
      btn("Export my data", "export") +
      btn("Sign out", "logout", "light") +
      '<form id="delete"><h3>Delete my account</h3><p>Removes your notices and sign-ins. Completed sales remain anonymous.</p>' +
      field("password", "Confirm password", "", 'type="password" required') +
      '<button class="danger">Delete permanently</button></form>';
  main.innerHTML = html;
  searchMenu();
}
async function perform(fn: () => Promise<void>) {
  if (busy) return;
  busy = true;
  version++;
  flash();
  try {
    await fn();
  } catch (e) {
    flash(e instanceof Error ? e.message : "Please retry");
  } finally {
    busy = false;
  }
}
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement,
    d = Object.fromEntries(new FormData(f));
  void perform(async () => {
    if (f.id === "login") {
      if ((e.submitter as HTMLButtonElement)?.value === "register")
        await call("register", d);
      await call("login", d);
    } else if (f.id === "menu") {
      await call("menu", {
        ...d,
        id: edit || undefined,
        price: Number(d.price),
        available: d.available === "Available",
      });
      edit = 0;
      flash("Menu saved");
    } else {
      if (f.id === "delete" && !confirm("Permanently delete this account?"))
        return;
      await call(f.id, d);
      if (f.id === "delete") sessionStorage.removeItem(key());
    }
    await refresh(true);
  });
});
document.addEventListener("click", (e) => {
  const cmd = (e.target as HTMLElement).closest("button")?.dataset.do;
  if (!cmd || !state) return;
  const [a, arg, status] = cmd.split(":"),
    i = Number(arg),
    s = state;
  void perform(async () => {
    if (a === "basket") {
      document.querySelector("aside")?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    if (a === "detail") {
      const x = s.menu.find((m) => m.id === i)!;
      const dialog = document.createElement("dialog");
      dialog.innerHTML =
        '<div class="detail">' +
        btn("← Back", "close") +
        art(x) +
        '</div><div class="info"><strong>Rs ' +
        x.price +
        "</strong><h2>" +
        esc(x.name) +
        "</h2><p>" +
        esc(x.description) +
        "</p>" +
        (s.user.role === "admin"
          ? btn("Edit item", "edit:" + i)
          : x.available
            ? btn("Add to basket", "add:" + i)
            : "Sold out") +
        "</div>";
      document.body.append(dialog);
      dialog.onclose = () => dialog.remove();
      dialog.showModal();
      return;
    }
    document.querySelector("dialog")?.close();
    if (a === "close") return;
    if (a === "tab") {
      window.scrollTo(0, 0);
      query = "";
      page = arg;
      edit = 0;
    } else if (a === "filter") {
      category = arg;
      query = "";
    } else if (a === "edit") edit = i;
    else if (a === "add") {
      if (cart.length >= 40) throw Error("Maximum 40 lines");
      const { id, name, price } = s.menu.find((m) => m.id === i)!;
      cart.push({ id, name, price, qty: 1, note: "" });
      flash(name + " added to basket");
      save();
    } else if (["minus", "plus", "note"].includes(a)) {
      const x = cart[i];
      if (a === "note")
        x.note = (
          prompt("Preparation request (100 characters)", x.note) ?? x.note
        ).slice(0, 100);
      else if (a === "plus") x.qty = Math.min(20, x.qty + 1);
      else if (--x.qty === 0) cart.splice(i, 1);
      save();
    } else if (a === "export") {
      const data = await call(a, {});
      if (!data) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      link.download = "CafeConnect.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1500);
      return;
    } else {
      const result = await call(
        a,
        a === "order"
          ? { items: cart, request }
          : { id: i, status: Number(status) },
      );
      if (!result) return;
      if (a === "order") {
        cart = [];
        save();
        page = "Orders";
        flash("Order #" + result.id + " received");
      }
      if (a === "logout") sessionStorage.removeItem(key());
      await refresh(true);
      return;
    }
    draw();
    if (a === "edit") document.querySelector("#menu")?.scrollIntoView();
  });
});
const poll = () => {
  if (!busy) refresh().catch(() => flash("Connection interrupted. Retrying…"));
};
poll();
setInterval(() => {
  if (state || !main.querySelector("form")) poll();
}, 4000);
