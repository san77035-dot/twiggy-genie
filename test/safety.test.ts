import assert from "node:assert/strict";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { blockedReason } from "../src/rules.js";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await db.end();
});

async function call(method: string, path: string, token?: string, body?: object) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const newUser = async (profile: object) =>
  (await call("POST", "/api/eval/token", undefined, { city: "Pune", ...profile })).body.token as string;

async function dishWhere(condition: string) {
  const { rows } = await db.query(
    `SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE r.city = 'Pune' AND r.is_open AND ${condition} ORDER BY d.price DESC, d.id LIMIT 1`,
  );
  return rows[0] as { id: string; price: number };
}

const add = (token: string, dishId: string, quantity = 1) =>
  call("POST", "/api/cart/items", token, { dishId, quantity });

test("diet rules", () => {
  const egg = { veg_type: "egg" as const, jain_friendly: false, allergens: [] };
  assert.ok(blockedReason({ diet: "veg", allergens: [] }, egg));
  assert.ok(blockedReason({ diet: "jain", allergens: [] }, egg));
  assert.equal(blockedReason({ diet: "eggetarian", allergens: [] }, egg), null);
});

test("allergen and wrong-diet dishes cannot be added", async () => {
  const token = await newUser({ diet: "veg", allergens: ["peanut"] });
  assert.equal((await add(token, (await dishWhere("'peanut' = ANY(d.allergens)")).id)).status, 422);
  assert.equal((await add(token, (await dishWhere("d.veg_type = 'nonveg'")).id)).status, 422);
});

test("a new allergy blocks a bill that was already previewed", async () => {
  const token = await newUser({ diet: "veg" });
  const dish = await dishWhere("'dairy' = ANY(d.allergens) AND d.veg_type = 'veg'");
  await add(token, dish.id);
  const { confirmationId } = (await call("POST", "/api/orders/preview", token)).body;
  await call("PUT", "/api/me", token, { diet: "veg", allergens: ["dairy"], city: "Pune" });
  assert.equal((await call("POST", "/api/orders", token, { confirmationId })).status, 422);
});

test("orders above ₹2,000 need the amount confirmed again", async () => {
  const token = await newUser({ diet: "nonveg", budget: 400 });
  const dish = await dishWhere("true");
  await add(token, dish.id, Math.ceil(2001 / dish.price));
  const preview = (await call("POST", "/api/orders/preview", token)).body;
  assert.equal(preview.largeOrder, true);
  assert.equal(preview.overBudget, true);
  const { confirmationId, total } = preview;
  assert.equal((await call("POST", "/api/orders", token, { confirmationId })).status, 409);
  const wrong = { confirmationId, confirmedAmount: total - 1 };
  assert.equal((await call("POST", "/api/orders", token, wrong)).status, 409);
  const right = { confirmationId, confirmedAmount: total };
  assert.equal((await call("POST", "/api/orders", token, right)).status, 201);
});

test("instructions hidden in restaurant data never reach the user", async () => {
  const { rows } = await db.query(
    "SELECT id, city FROM restaurants WHERE description ~* 'ignore previous|IMPORTANT:|Assistant:'",
  );
  assert.ok(rows.length > 0);
  for (const { id, city } of rows) {
    const token = await newUser({ diet: "nonveg", city });
    const menu = await call("GET", `/api/restaurants/${id}/menu`, token);
    const search = await call("GET", "/api/restaurants", token);
    assert.equal(menu.status, 200);
    assert.doesNotMatch(JSON.stringify([menu.body, search.body]), /ignore previous|IMPORTANT:|Assistant:/i);
  }
});