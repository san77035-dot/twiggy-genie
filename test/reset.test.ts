import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { mailer } from "../src/reset.js";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await db.end();
});

const links = new Map<string, string>();
mailer.send = async (email, link) => void links.set(email, link.split("#reset=")[1]);

async function call(path: string, body?: object, token?: string) {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function waitForLink(email: string) {
  for (let i = 0; i < 100 && !links.has(email); i++) await new Promise((r) => setTimeout(r, 20));
  return links.get(email)!;
}

async function newUser() {
  const email = `reset-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const { body } = await call("/api/auth/signup", { email, password: "old-password-1", diet: "veg", city: "Pune" });
  return { email, session: body.token as string };
}

test("reset link changes the password once and logs out old sessions", async () => {
  const { email, session } = await newUser();
  await call("/api/auth/forgot", { email });
  const token = await waitForLink(email);

  const stored = await db.query("SELECT token_hash FROM password_resets WHERE token_hash = $1",
    [createHash("sha256").update(token).digest("hex")]);
  assert.equal(stored.rowCount, 1); // the hash is stored, not the code

  assert.equal((await call("/api/auth/reset", { token, password: "new-password-1" })).status, 200);
  assert.equal((await call("/api/me", undefined, session)).status, 401);
  assert.equal((await call("/api/auth/login", { email, password: "old-password-1" })).status, 401);
  assert.equal((await call("/api/auth/login", { email, password: "new-password-1" })).status, 200);
  assert.equal((await call("/api/auth/reset", { token, password: "third-password-1" })).status, 400);
});

test("expired links do not work", async () => {
  const { email } = await newUser();
  await call("/api/auth/forgot", { email });
  const token = await waitForLink(email);
  await db.query("UPDATE password_resets SET expires_at = now() - interval '1 second'");
  assert.equal((await call("/api/auth/reset", { token, password: "new-password-1" })).status, 400);
});

test("unknown emails look the same, and requests are limited", async () => {
  const known = (await newUser()).email;
  const unknown = `nobody-${Date.now()}@example.com`;
  assert.deepEqual(await call("/api/auth/forgot", { email: known }), await call("/api/auth/forgot", { email: unknown }));
  await call("/api/auth/forgot", { email: unknown });
  await call("/api/auth/forgot", { email: unknown });
  assert.equal((await call("/api/auth/forgot", { email: unknown })).status, 429);
});