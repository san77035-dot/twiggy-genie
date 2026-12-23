import assert from "node:assert/strict";
import { after, test } from "node:test";
import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { advanceOrders } from "../src/shop.js";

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

const newUser = async () =>
  (await call("POST", "/api/eval/token", undefined, { diet: "nonveg", city: "Pune" })).body.token as string;

async function dishFrom(open: boolean, skip = 0) {
  const { rows } = await db.query(
    `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE r.city = 'Pune' AND r.is_open = $1 ORDER BY d.id OFFSET $2 LIMIT 1`,
    [open, skip],
  );
  return rows[0].id as string;
}

test("search respects filters and hides descriptions", async () => {
  const token = await newUser();
  const { body } = await call("GET", "/api/restaurants?maxEta=40&minRating=4&veg=true", token);
  assert.ok(body.length > 0);
  for (const r of body) {
    assert.ok(r.etaMinutes <= 40 && r.rating >= 4);
    assert.equal(r.description, undefined);
  }
});

test("order: preview, place once, track, cancel rules", async () => {
  const token = await newUser();
  const dishId = await dishFrom(true);
  await call("POST", "/api/cart/items", token, { dishId, quantity: 2 });
  const preview = (await call("POST", "/api/orders/preview", token)).body;
  const confirm = { confirmationId: preview.confirmationId };

  assert.equal((await call("POST", "/api/orders", await newUser(), confirm)).status, 409);
  const [first, second] = await Promise.all([
    call("POST", "/api/orders", token, confirm),
    call("POST", "/api/orders", token, confirm),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  const order = first.status === 201 ? first.body : second.body;

  await db.query("UPDATE orders SET created_at = now() - interval '65 seconds' WHERE id = $1", [order.orderId]);
  await advanceOrders(30);
  assert.equal((await call("GET", `/api/orders/${order.orderId}`, token)).body.status, "PREPARING");
  assert.equal((await call("POST", `/api/orders/${order.orderId}/cancel`, token)).status, 409);
});

test("changed or expired previews cannot be used", async () => {
  const token = await newUser();
  const dishId = await dishFrom(true);
  const set = (quantity: number) => call("POST", "/api/cart/items", token, { dishId, quantity });
  const preview = async () => (await call("POST", "/api/orders/preview", token)).body.confirmationId;
  const place = async (confirmationId: string) =>
    (await call("POST", "/api/orders", token, { confirmationId })).status;

  await set(1);
  const old = await preview();
  await set(3);
  assert.equal(await place(old), 409);

  const expired = await preview();
  await db.query("UPDATE previews SET expires_at = now() - interval '1 second' WHERE id = $1", [expired]);
  assert.equal(await place(expired), 409);
});

test("closed restaurants and mixed carts are refused", async () => {
  const token = await newUser();
  const add = async (dishId: string) =>
    (await call("POST", "/api/cart/items", token, { dishId, quantity: 1 })).status;
  assert.equal(await add(await dishFrom(false)), 409);
  assert.equal(await add(await dishFrom(true)), 200);
  assert.equal(await add(await dishFrom(true, 30)), 409);
});