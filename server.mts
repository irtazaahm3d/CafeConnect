import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { DatabaseSync } from "node:sqlite";
import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { readFileSync } from "node:fs";
const env = process.env,
  key = Buffer.from(
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(env.KEY),
    "hex",
  );
const origin = z.url().parse(env.ORIGIN),
  secure = origin.startsWith("https:");
if (!secure && !origin.startsWith("http://127.0.0.1:"))
  throw Error("Use HTTPS");
const db = new DatabaseSync(env.DB || "cafe.sqlite");
db.exec(readFileSync("schema.sql", "utf8"));
type V = string | number | null;
const run = (q: string, ...v: V[]) => db.prepare(q).run(...v);
const rows = (q: string, ...v: V[]) => db.prepare(q).all(...v);
const one = (q: string, ...v: V[]) => db.prepare(q).get(...v);
function transaction<T>(fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
if (!one("SELECT id FROM menu"))
  transaction(() => {
    for (const row of [
      [
        "Chicken paratha",
        "Flaky flatbread, spiced chicken and chutney",
        "Meals",
        240,
      ],
      ["Club sandwich", "Grilled chicken, egg and crisp lettuce", "Meals", 320],
      ["Masala fries", "Potato fries with house seasoning", "Snacks", 150],
      ["Aloo samosa", "Crispy pastry with potato filling", "Snacks", 60],
      ["Doodh patti", "Strong tea brewed in milk", "Drinks", 80],
      ["Mint lemonade", "Fresh lime, mint and ice", "Drinks", 130],
    ])
      run(
        "INSERT INTO menu(name,description,category,price) VALUES(?,?,?,?)",
        ...row,
      );
  });
function seal(value: unknown) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([
    iv,
    c.update(JSON.stringify(value)),
    c.final(),
    c.getAuthTag(),
  ]).toString("base64");
}
function open(s: unknown): unknown {
  const b = Buffer.from(String(s), "base64"),
    d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return JSON.parse(
    Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString(),
  );
}
const hex = () => randomBytes(32).toString("hex"),
  digest = (s: string) => createHash("sha256").update(s).digest("hex");
const derive = (p: string, s: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(p, s, 64, { N: 32768, maxmem: 67108864 }, (e, b) =>
      e ? reject(e) : resolve(b),
    ),
  );
const credentials = z.object({
  name: z
    .string()
    .regex(/^[a-zA-Z0-9_]{3,24}$/)
    .toLowerCase(),
  password: z.string().min(12).max(128),
});
class Problem extends Error {}
function requireThat(ok: unknown, message = "Access denied"): asserts ok {
  if (!ok) throw new Problem(message);
}
async function create(data: unknown, role: string) {
  const { name, password } = credentials.parse(data),
    salt = hex(),
    hash = salt + ":" + (await derive(password, salt)).toString("hex");
  requireThat(
    run(
      "INSERT OR IGNORE INTO users(name,hash,role) VALUES(?,?,?)",
      name,
      hash,
      role,
    ).changes,
    "Username taken",
  );
}
if (process.argv[2] === "account") {
  if (!env.ACCOUNT_PASSWORD) {
    console.error("Set ACCOUNT_PASSWORD before provisioning");
    process.exit(1);
  }
  await create(
    { name: process.argv[4], password: env.ACCOUNT_PASSWORD },
    z.enum(["staff", "admin"]).parse(process.argv[3]),
  );
  console.log("Account created");
  process.exit();
}
const api = express();
api.use(
  helmet({
    strictTransportSecurity: secure,
    contentSecurityPolicy: {
      directives: { "upgrade-insecure-requests": secure ? [] : null },
    },
  }),
);
api.use(express.static("public", { maxAge: 0 }));
api.use(
  "/api",
  rateLimit({ limit: 6000, windowMs: 60000 }),
  express.json({ limit: "32kb" }),
);
api.use(
  ["/api/login", "/api/register"],
  rateLimit({ limit: 25, windowMs: 60000 }),
);
const id = z.number().int().positive(),
  line = z.object({
    id,
    price: id,
    qty: id.max(20),
    note: z.string().trim().max(100),
  });
const clean = (n: number) => z.string().trim().min(1).max(n);
api.all("/api/:action", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const action = req.params.action,
    b = req.body,
    now = Date.now(),
    token = digest(
      req.headers.cookie?.match(/(?:^|; )cc=([a-f0-9]+)/)?.[1] || "",
    );
  const cookie = (value: string, maxAge: number) =>
    res.cookie("cc", value, {
      httpOnly: true,
      sameSite: "strict",
      secure,
      maxAge,
    });
  if (action === "state") requireThat(req.method === "GET");
  else
    requireThat(
      req.method === "POST" &&
        req.get("origin") === origin &&
        req.is("application/json"),
    );
  if (action === "register") {
    await create(b, "customer");
    return res.json({ ok: true });
  }
  if (action === "login") {
    const { name, password } = credentials.parse(b),
      u = one("SELECT * FROM users WHERE name=?", name);
    const [salt, hash] = String(u?.hash ?? hex() + ":" + "00".repeat(64)).split(
      ":",
    );
    const result = await derive(password, salt);
    requireThat(
      u && timingSafeEqual(result, Buffer.from(hash, "hex")),
      "Invalid credentials",
    );
    const raw = hex(),
      life = 8 * 3600000;
    run("DELETE FROM sessions WHERE expires<=? OR token=?", now, token);
    run(
      "INSERT INTO sessions VALUES(?,?,?)",
      digest(raw),
      Number(u.id),
      now + life,
    );
    cookie(raw, life);
    return res.json({ ok: true });
  }
  const u = one(
    "SELECT id,name,role FROM users JOIN sessions ON uid=id WHERE token=? AND expires>?",
    token,
    now,
  );
  if (!u) return res.status(401).json({ error: "Please sign in" });
  if (action !== "state")
    requireThat(
      req.get("x-user") === String(u.id),
      "Account changed. Refresh first.",
    );
  const uid = Number(u.id),
    admin = u.role === "admin",
    staff = u.role === "staff";
  const audit = (s: string) =>
    run("INSERT INTO audit(uid,event,created) VALUES(?,?,?)", uid, s, now);
  const orders = (own: boolean) =>
    rows(
      "SELECT id,items,total,status,created FROM orders WHERE " +
        (own ? "uid=?" : "status<3 OR created>?") +
        " ORDER BY id DESC",
      own ? uid : now - 86400000,
    ).map((o) => ({ ...o, items: open(o.items) }));
  const posts = () =>
    rows(
      "SELECT id,kind,body,created,uid=? AS mine FROM posts ORDER BY id DESC",
      uid,
    ).map((p) => ({ ...p, mine: p.mine, body: open(p.body) }));
  if (action === "state")
    return res.json({
      user: u,
      menu: rows("SELECT * FROM menu ORDER BY id"),
      orders: admin ? [] : orders(!staff),
      posts: posts(),
      reports: admin
        ? rows(
            "SELECT date(created/1000,'unixepoch','+5 hours') AS day,count(*) AS count,sum(CASE WHEN status=3 THEN total ELSE 0 END) AS sales FROM orders GROUP BY day ORDER BY day DESC",
          )
        : [],
    });
  if (action === "export")
    return res.json({
      user: u,
      orders: orders(true),
      posts: posts().filter((p) => p.mine),
      audit: rows("SELECT event,created FROM audit WHERE uid=?", uid),
    });
  if (action === "logout") {
    run("DELETE FROM sessions WHERE token=?", token);
    cookie("", 0);
    return res.json({ ok: true });
  }
  if (action === "delete") {
    const hash = String(one("SELECT hash FROM users WHERE id=?", uid)?.hash),
      [salt, h] = hash.split(":");
    requireThat(
      timingSafeEqual(
        await derive(cleanPassword(b.password), salt),
        Buffer.from(h, "hex"),
      ),
      "Invalid password",
    );
    transaction(() => {
      requireThat(
        !one("SELECT id FROM orders WHERE uid=? AND status<3", uid),
        "Collect active orders first",
      );
      for (const o of rows("SELECT id,items FROM orders WHERE uid=?", uid)) {
        const items = z
          .array(z.object({ name: z.string(), price: id, qty: id }))
          .parse(open(o.items));
        run(
          "UPDATE orders SET items=?, request=NULL WHERE id=?",
          seal(items),
          Number(o.id),
        );
      }
      run("DELETE FROM users WHERE id=?", uid);
    });
    cookie("", 0);
    return res.json({ ok: true });
  }
  const result = transaction(() => {
    switch (action) {
      case "order": {
        requireThat(u.role === "customer");
        const request = z.uuid().parse(b.request),
          items = z.array(line).min(1).max(40).parse(b.items);
        const old = one(
          "SELECT id FROM orders WHERE uid=? AND request=?",
          uid,
          request,
        );
        if (old) return old;
        let total = 0;
        const snapshot = items.map((i) => {
          const m = one("SELECT * FROM menu WHERE id=?", i.id);
          requireThat(
            m?.available && m.price === i.price,
            "Menu changed. Remove affected items and review prices.",
          );
          total += i.price * i.qty;
          return { ...i, name: m.name };
        });
        const order = Number(
          run(
            "INSERT INTO orders(uid,request,items,total,created) VALUES(?,?,?,?,?)",
            uid,
            request,
            seal(snapshot),
            total,
            now,
          ).lastInsertRowid,
        );
        audit("Placed #" + order);
        return { id: order };
      }
      case "advance": {
        requireThat(staff);
        const status = z.number().int().min(0).max(2).parse(b.status);
        requireThat(
          run(
            "UPDATE orders SET status=status+1 WHERE id=? AND status=?",
            id.parse(b.id),
            status,
          ).changes,
          "Order already changed. Refresh the queue.",
        );
        audit("Order #" + b.id + " stage " + (status + 1));
        break;
      }
      case "menu": {
        requireThat(admin);
        const m = z
          .object({
            id: id.optional(),
            name: clean(60),
            description: clean(160),
            category: z.enum(["Meals", "Snacks", "Drinks"]),
            price: id.max(100000),
            available: z.boolean(),
          })
          .parse(b);
        const v = [m.name, m.description, m.category, m.price, +m.available];
        requireThat(
          (m.id
            ? run(
                "UPDATE OR IGNORE menu SET name=?,description=?,category=?,price=?,available=? WHERE id=?",
                ...v,
                m.id,
              )
            : run(
                "INSERT OR IGNORE INTO menu(name,description,category,price,available) VALUES(?,?,?,?,?)",
                ...v,
              )
          ).changes,
          "Duplicate name or missing item",
        );
        audit("Menu edited");
        break;
      }
      case "post":
        run(
          "INSERT INTO posts(uid,kind,body,created) VALUES(?,?,?,?)",
          uid,
          z.enum(["Lost", "Found"]).parse(b.kind),
          seal(clean(300).parse(b.body)),
          now,
        );
        audit("Posted notice");
        break;
      case "remove":
        requireThat(
          run(
            "DELETE FROM posts WHERE id=? AND (uid=? OR ?=1)",
            id.parse(b.id),
            uid,
            +admin,
          ).changes,
        );
        audit("Closed notice");
        break;
      default:
        throw new Problem("Unknown operation");
    }
    return { ok: true };
  });
  res.json(result);
});
function cleanPassword(p: unknown) {
  return z.string().min(12).max(128).parse(p);
}
api.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const bad =
      err instanceof Problem ||
      err instanceof z.ZodError ||
      err instanceof SyntaxError;
    if (!bad)
      console.error(
        "Request failed",
        err instanceof Error ? err.name : "unknown",
      );
    res
      .status(bad ? 400 : 500)
      .json({
        error:
          err instanceof Problem
            ? err.message
            : bad
              ? "Check the submitted fields"
              : "Service error. Please retry.",
      });
  },
);
api.listen(Number(env.PORT), "127.0.0.1", () => console.log(origin));
