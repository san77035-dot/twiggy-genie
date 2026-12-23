import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { app } from "../src/app.js";
import { db } from "../src/db.js";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await db.end();
});

async function connect(city = "Bengaluru") {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "nonveg", city }),
  });
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  await client.listTools(); // lets the client check results against the output schemas
  return async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as any;
}

test("no token, no access", async () => {
  const res = await fetch(`${base}/mcp`, { method: "POST" });
  assert.equal(res.status, 401);
});

test("full order through all 8 tools", async () => {
  const call = await connect();
  const found = await call("search_restaurants", { maxPrice: 400 });
  assert.ok(found.structuredContent.restaurants.length > 0);
  assert.equal((await call("get_menu", { restaurantId: "R001" })).structuredContent.dishes.length, 25);
  assert.equal((await call("add_to_cart", { dishId: "D0001" })).structuredContent.items.length, 1);
  assert.ok((await call("view_cart")).structuredContent.total > 0);

  const madeUp = await call("place_order", { confirmationId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(madeUp.isError, true);

  const { confirmationId } = (await call("preview_order")).structuredContent;
  const { orderId } = (await call("place_order", { confirmationId })).structuredContent;
  assert.equal((await call("track_order", { orderId })).structuredContent.status, "PLACED");
  assert.equal((await call("cancel_order", { orderId })).structuredContent.status, "CANCELLED");
});

test("one user cannot see another user's order", async () => {
  const mine = await connect();
  await mine("add_to_cart", { dishId: "D0001" });
  const { confirmationId } = (await mine("preview_order")).structuredContent;
  const other = await connect();
  assert.equal((await other("place_order", { confirmationId })).isError, true);
  const { orderId } = (await mine("place_order", { confirmationId })).structuredContent;
  assert.equal((await other("track_order", { orderId })).isError, true);
});

test("another city can read a menu but not order from it", async () => {
  const call = await connect("Mumbai");
  const menu = await call("get_menu", { restaurantId: "R001" });
  assert.equal(menu.structuredContent.restaurant.deliversToYou, false);
  assert.equal((await call("add_to_cart", { dishId: "D0001" })).isError, true);
});