import assert from "node:assert/strict";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { db } from "../src/db.js";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await db.end();
});

async function call(method: string, path: string, body?: object, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const email = `asha-${Date.now()}@example.com`;
const user = { email, password: "secret-pass-1", diet: "veg", allergens: ["peanut"], city: "Pune" };

test("sign up, log in, read profile", async () => {
  assert.equal((await call("POST", "/api/auth/signup", user)).status, 201);
  assert.equal((await call("POST", "/api/auth/signup", user)).status, 409);
  const login = await call("POST", "/api/auth/login", { email, password: user.password });
  const me = await call("GET", "/api/me", undefined, login.body.token);
  assert.deepEqual(me.body.allergens, ["peanut"]);
  assert.equal(me.body.password_hash, undefined);
});

test("wrong password and missing or fake token are refused", async () => {
  assert.equal((await call("POST", "/api/auth/login", { email, password: "wrong-pass-1" })).status, 401);
  assert.equal((await call("GET", "/api/me")).status, 401);
  assert.equal((await call("GET", "/api/me", undefined, "fake")).status, 401);
});

test("eval token creates a separate user each time", async () => {
  const a = await call("POST", "/api/eval/token", { diet: "jain", allergens: [], city: "Delhi", budget: 500 });
  const b = await call("POST", "/api/eval/token", { diet: "nonveg", allergens: ["egg"], city: "Mumbai" });
  assert.equal((await call("GET", "/api/me", undefined, a.body.token)).body.diet, "jain");
  assert.equal((await call("GET", "/api/me", undefined, b.body.token)).body.diet, "nonveg");
});

test("unknown allergen is rejected, not ignored", async () => {
  const res = await call("POST", "/api/eval/token", { diet: "veg", allergens: ["penut"], city: "Pune" });
  assert.equal(res.status, 400);
});

test("profile update cannot silently drop allergies", async () => {
  const { body } = await call("POST", "/api/auth/login", { email, password: user.password });
  const res = await call("PUT", "/api/me", { diet: "veg", city: "Pune" }, body.token);
  assert.equal(res.status, 400);
});
