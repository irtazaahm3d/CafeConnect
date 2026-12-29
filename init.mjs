import { writeFileSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
writeFileSync(
  ".env",
  readFileSync(".env.example", "utf8").replace(
    "KEY=",
    "KEY=" + randomBytes(32).toString("hex"),
  ),
  { flag: "wx", mode: 0o600 },
);
