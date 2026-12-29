import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
const dir = mkdtempSync(join(tmpdir(), "cafetest-")),
  origin = "http://127.0.0.1:39271",
  password = randomBytes(16).toString("hex");
const env = {
  ...process.env,
  KEY: password.repeat(2),
  DB: join(dir, "test.sqlite"),
  ACCOUNT_PASSWORD: password,
  PORT: "39271",
  ORIGIN: origin,
};
for (const role of ["staff", "admin"])
  execFileSync(process.execPath, ["server.mts", "account", role, role], {
    env,
  });
const child = spawn(process.execPath, ["server.mts"], {
  env,
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => {
      throw Error("Startup failed");
    }),
  ]);
  assert.equal((await fetch(origin)).status, 200);
  function client() {
    let cookie = "",
      uid = "";
    return async (action, body, expected = 200, source = origin) => {
      const r = await fetch(origin + "/api/" + action, {
        method: body ? "POST" : "GET",
        headers: {
          origin: source,
          cookie,
          "X-User": uid,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      assert.equal(r.status, expected, action + JSON.stringify(data.error));
      if (r.headers.has("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      if (data.user) uid = String(data.user.id);
      return data;
    };
  }
  const c = client(),
    s = client(),
    a = client(),
    other = client();
  await c("state", undefined, 401);
  for (const [fn, name] of [
    [c, "student"],
    [s, "staff"],
    [a, "admin"],
    [other, "second"],
  ]) {
    if (fn === c || fn === other)
      await fn("register", { name, password, role: "admin" });
    await fn("login", { name, password });
    await fn("state");
  }
  const m = (await c("state")).menu[0];
  await c("menu", {}, 400);
  await a("menu", { ...m, available: false });
  const order = {
    request: randomUUID(),
    items: [{ id: m.id, price: m.price, qty: 2, note: "no sauce" }],
  };
  await c("order", order, 400);
  await a("menu", { ...m, available: true });
  await c("order", { ...order, items: [] }, 400);
  await c("order", { ...order, items: [{ ...order.items[0], price: 1 }] }, 400);
  await c("order", order, 400, "https://invalid.example");
  const [x, y] = await Promise.all([c("order", order), c("order", order)]);
  assert.equal(x.id, y.id);
  assert.equal((await other("state")).orders.length, 0);
  assert.equal((await s("state")).orders.length, 1);
  await c("delete", { password }, 400);
  await c("advance", { id: x.id, status: 0 }, 400);
  const results = await Promise.allSettled(
    [0, 0].map((status) => s("advance", { id: x.id, status })),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  await s("advance", { id: x.id, status: 0 }, 400);
  for (const status of [1, 2]) await s("advance", { id: x.id, status });
  assert.equal((await a("state")).reports[0].sales, m.price * 2);
  await c("post", { kind: "Lost", body: "Blue book" });
  const post = (await other("state")).posts[0];
  assert.equal(post.body, "Blue book");
  await other("remove", { id: post.id }, 400);
  await c("remove", { id: post.id });
  assert.equal((await c("export", {})).orders[0].items[0].note, "no sauce");
  await c("delete", { password });
  await c("state", undefined, 401);
  await s("logout", {});
  await s("state", undefined, 401);
  console.log(
    "PASS: access, menu, concurrent orders, queue, cash sales, notices, export, deletion, logout",
  );
  if (process.env.BROWSER_TEST) {
    const { createRequire } = await import("node:module");
    const browser = await createRequire(import.meta.url)(
      "playwright",
    ).chromium.launch({ channel: "msedge", headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.locator("[name=name]").fill("mobile");
      await page.locator("[name=password]").fill(password);
      const click = async (name) =>
        page.getByRole("button", { name, exact: true }).first().click();
      await click("Create account");
      await page.locator(".product").first().waitFor();
      for (const width of [320, 390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        if (process.env.PREVIEW && [390, 1440].includes(width))
          await page.screenshot({
            path: join(tmpdir(), "cafe" + width + ".jpg"),
          });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator("#search").fill("paratha");
      assert.equal(await page.locator(".product:visible").count(), 1);
      await page.locator(".preview").first().click();
      await click("Add to basket");
      await page.locator(".basket").click();
      await click("Confirm order");
      await page.getByText(/#2 .*Received/).waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await click("Lost & found");
      await page.locator("[name=body]").fill("<img src=x> book");
      await click("Publish notice");
      await page.getByText("<img src=x> book").waitFor();
      assert.equal(await page.locator("img").count(), 0);
      assert.deepEqual(errors, []);
      console.log("PASS: mobile browser");
    } finally {
      await browser.close();
    }
  }
} finally {
  if (child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  rmSync(dir, { recursive: true, force: true });
}
