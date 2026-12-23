// All shop rules live here, so the web API and the MCP server share them.
import type pg from "pg";
import { db } from "./db.js";
import { blockedReason, LARGE_ORDER, type Eater } from "./rules.js";

export class ShopError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Point = { lat: number; lng: number };

/** Travel time: straight-line distance at 25 km/h. */
function travelMinutes(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.ceil((Math.hypot(x, y) * 6371 * 60) / 25);
}

async function getUser(userId: string) {
  const { rows } = await db.query(
    "SELECT city, lat, lng, diet, allergens, budget FROM users WHERE id = $1",
    [userId],
  );
  return rows[0] as Point & Eater & { city: string; budget: number | null };
}

export type Search = {
  cuisine?: string; name?: string; veg?: boolean; maxPrice?: number;
  minSpice?: number; minRating?: number; maxEta?: number;
};

/** Open restaurants with food this user can eat. Descriptions are never returned. */
export async function searchRestaurants(userId: string, f: Search) {
  const user = await getUser(userId);
  const { rows } = await db.query(
    `SELECT r.id AS rid, r.name AS rname, r.cuisine, r.rating::float AS rrating, r.lat, r.lng,
            d.prep_minutes, d.veg_type, d.jain_friendly, d.allergens
     FROM restaurants r JOIN dishes d ON d.restaurant_id = r.id
     WHERE r.is_open AND r.city = $1
       AND ($2::text IS NULL OR r.cuisine ILIKE $2)
       AND ($3::text IS NULL OR r.name ILIKE '%' || $3 || '%')
       AND (NOT $4::boolean OR d.veg_type = 'veg')
       AND ($5::int IS NULL OR d.price <= $5)
       AND ($6::int IS NULL OR d.spice_level >= $6)
       AND ($7::numeric IS NULL OR r.rating >= $7)`,
    [user.city, f.cuisine, f.name, f.veg ?? false, f.maxPrice, f.minSpice, f.minRating],
  );
  const found = new Map<string, {
    id: string; name: string; cuisine: string; rating: number; etaMinutes: number; matching_dishes: number;
  }>();
  for (const row of rows) {
    if (blockedReason(user, row)) continue;
    const etaMinutes = row.prep_minutes + travelMinutes(user, row);
    if (f.maxEta && etaMinutes > f.maxEta) continue;
    const r = found.get(row.rid) ?? {
      id: row.rid, name: row.rname, cuisine: row.cuisine, rating: row.rrating, etaMinutes, matching_dishes: 0,
    };
    r.etaMinutes = Math.min(r.etaMinutes, etaMinutes);
    r.matching_dishes += 1;
    found.set(row.rid, r);
  }
  return [...found.values()]
    .sort((a, b) => b.rating - a.rating || a.etaMinutes - b.etaMinutes)
    .slice(0, 20);
}

export async function getMenu(userId: string, restaurantId: string) {
  const user = await getUser(userId);
  const found = await db.query(
    `SELECT id, name, cuisine, rating::float, is_open AS "isOpen", city, lat, lng
     FROM restaurants WHERE id = $1`,
    [restaurantId],
  );
  if (!found.rows[0]) throw new ShopError(404, "No such restaurant");
  const { city, lat, lng, ...restaurant } = found.rows[0];
  const deliversToYou = city === user.city;
  const travel = deliversToYou ? travelMinutes(user, { lat, lng }) : null;
  const { rows } = await db.query(
    `SELECT id, name, veg_type AS "vegType", jain_friendly AS "jainFriendly",
            spice_level AS "spiceLevel", allergens, price, rating::float,
            prep_minutes + $2::int AS "etaMinutes"
     FROM dishes WHERE restaurant_id = $1 ORDER BY id`,
    [restaurantId, travel],
  );
  // Unsafe dishes stay visible with the reason, so the agent can explain a refusal.
  const dishes = rows.map((d) => ({
    ...d,
    blocked: blockedReason(user, { veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens }),
  }));
  return { restaurant: { ...restaurant, deliversToYou }, dishes };
}

/** Runs fn in a transaction, one change at a time per user. */
async function forUser<T>(userId: string, fn: (tx: pg.PoolClient) => Promise<T>) {
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK");
    throw error;
  } finally {
    tx.release();
  }
}

async function readCart(tx: pg.Pool | pg.PoolClient, userId: string) {
  const { rows } = await tx.query(
    `SELECT c.restaurant_id, c.version, r.name AS restaurant, r.is_open, r.lat, r.lng,
            d.id, d.name, d.price, d.prep_minutes, d.veg_type, d.jain_friendly, d.allergens,
            i.quantity
     FROM carts c JOIN restaurants r ON r.id = c.restaurant_id
     JOIN cart_items i ON i.user_id = c.user_id
     JOIN dishes d ON d.id = i.dish_id
     WHERE c.user_id = $1 ORDER BY d.id`,
    [userId],
  );
  return rows;
}

function showCart(rows: any[]) {
  return {
    restaurantId: (rows[0]?.restaurant_id ?? null) as string | null,
    restaurant: (rows[0]?.restaurant ?? null) as string | null,
    items: rows.map((r) => ({ dishId: r.id, name: r.name, price: r.price, quantity: r.quantity })),
    total: rows.reduce((sum, r) => sum + r.price * r.quantity, 0) as number,
  };
}

export const viewCart = async (userId: string) => showCart(await readCart(db, userId));

/** Checked again before billing and ordering: the profile may have changed since. */
function assertSafe(user: Eater, rows: any[]) {
  for (const row of rows) {
    const reason = blockedReason(user, row);
    if (reason) throw new ShopError(422, `${row.name}: ${reason}. Remove it from your cart.`);
  }
}

/** A changed cart cancels any bill the user has not yet confirmed. */
const dropPreviews = (tx: pg.PoolClient, userId: string) =>
  tx.query("DELETE FROM previews WHERE user_id = $1 AND used_at IS NULL", [userId]);

/** Sets the quantity of one dish. 0 removes it. */
export function setCartItem(userId: string, dishId: string, quantity: number) {
  return forUser(userId, async (tx) => {
    const { rows } = await tx.query(
      `SELECT d.restaurant_id, d.veg_type, d.jain_friendly, d.allergens, r.is_open FROM dishes d
       JOIN restaurants r ON r.id = d.restaurant_id
       JOIN users u ON u.city = r.city
       WHERE d.id = $1 AND u.id = $2`,
      [dishId, userId],
    );
    const dish = rows[0];
    if (!dish) throw new ShopError(404, "No such dish in your city");

    if (quantity === 0) {
      await tx.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [userId, dishId]);
      await tx.query(
        "DELETE FROM carts WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1)",
        [userId],
      );
    } else {
      const reason = blockedReason(await getUser(userId), dish);
      if (reason) throw new ShopError(422, reason);
      if (!dish.is_open) throw new ShopError(409, "This restaurant is closed");
      const cart = await tx.query("SELECT restaurant_id FROM carts WHERE user_id = $1", [userId]);
      if (cart.rows[0] && cart.rows[0].restaurant_id !== dish.restaurant_id)
        throw new ShopError(409, "Your cart has food from another restaurant. Clear it first.");
      await tx.query(
        "INSERT INTO carts (user_id, restaurant_id) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING",
        [userId, dish.restaurant_id],
      );
      await tx.query(
        `INSERT INTO cart_items VALUES ($1, $2, $3)
         ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`,
        [userId, dishId, quantity],
      );
    }
    await tx.query("UPDATE carts SET version = version + 1 WHERE user_id = $1", [userId]);
    await dropPreviews(tx, userId);
    return showCart(await readCart(tx, userId));
  });
}

export function clearCart(userId: string) {
  return forUser(userId, async (tx) => {
    await tx.query("DELETE FROM carts WHERE user_id = $1", [userId]);
    await dropPreviews(tx, userId);
    return showCart([]);
  });
}

export function previewOrder(userId: string) {
  return forUser(userId, async (tx) => {
    const rows = await readCart(tx, userId);
    if (!rows.length) throw new ShopError(409, "Your cart is empty");
    if (!rows[0].is_open) throw new ShopError(409, "This restaurant is closed");
    const cart = showCart(rows);
    const user = await getUser(userId);
    assertSafe(user, rows);
    const etaMinutes = Math.max(...rows.map((r) => r.prep_minutes)) + travelMinutes(user, rows[0]);
    const preview = await tx.query(
      `INSERT INTO previews (user_id, cart_version, total, expires_at)
       VALUES ($1, $2, $3, now() + interval '10 minutes')
       RETURNING id AS "confirmationId", expires_at AS "expiresAt"`,
      [userId, rows[0].version, cart.total],
    );
    return {
      ...preview.rows[0],
      ...cart,
      etaMinutes,
      overBudget: user.budget !== null && cart.total > user.budget,
      largeOrder: cart.total > LARGE_ORDER,
    };
  });
}

/** The only way to create an order: with a valid, unused, unexpired confirmation id. */
export function placeOrder(userId: string, confirmationId: string, confirmedAmount?: number) {
  return forUser(userId, async (tx) => {
    const found = await tx.query(
      `SELECT cart_version, total FROM previews
       WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()`,
      [confirmationId, userId],
    );
    const preview = found.rows[0];
    const rows = await readCart(tx, userId);
    const cart = showCart(rows);
    if (!preview || !rows.length || rows[0].version !== preview.cart_version || cart.total !== preview.total)
      throw new ShopError(409, "Confirmation is invalid or expired. Preview the order again.");
    if (!rows[0].is_open) throw new ShopError(409, "This restaurant is closed");

    const user = await getUser(userId);
    assertSafe(user, rows);
    if (cart.total > LARGE_ORDER && confirmedAmount !== cart.total)
      throw new ShopError(409,
        `Large order: ask the user again about ₹${cart.total}, then send confirmedAmount: ${cart.total}.`);
    const etaMinutes = Math.max(...rows.map((r) => r.prep_minutes)) + travelMinutes(user, rows[0]);
    const order = await tx.query(
      `INSERT INTO orders (user_id, restaurant_id, preview_id, total, eta_minutes)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [userId, rows[0].restaurant_id, confirmationId, cart.total, etaMinutes],
    );
    for (const item of cart.items) {
      await tx.query("INSERT INTO order_items VALUES ($1, $2, $3, $4)",
        [order.rows[0].id, item.dishId, item.quantity, item.price]);
    }
    await tx.query("UPDATE previews SET used_at = now() WHERE id = $1", [confirmationId]);
    await tx.query("DELETE FROM carts WHERE user_id = $1", [userId]);
    return { orderId: order.rows[0].id as string, status: "PLACED", total: cart.total, etaMinutes };
  });
}

export async function trackOrder(userId: string, orderId: string) {
  const { rows } = await db.query(
    `SELECT id AS "orderId", status, total, eta_minutes AS "etaMinutes", created_at AS "placedAt"
     FROM orders WHERE id = $1 AND user_id = $2`,
    [orderId, userId],
  );
  if (!rows[0]) throw new ShopError(404, "No such order");
  return rows[0];
}

export async function cancelOrder(userId: string, orderId: string) {
  const { rowCount } = await db.query(
    `UPDATE orders SET status = 'CANCELLED'
     WHERE id = $1 AND user_id = $2 AND status IN ('PLACED','ACCEPTED')`,
    [orderId, userId],
  );
  const order = await trackOrder(userId, orderId);
  if (!rowCount) throw new ShopError(409, `Cannot cancel: the order is ${order.status}`);
  return order;
}

/** The simulator: an order moves one stage forward every stepSeconds. */
export async function advanceOrders(stepSeconds: number) {
  await db.query(
    `UPDATE orders SET status =
       (ARRAY['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'])
       [LEAST(5, 1 + floor(extract(epoch FROM now() - created_at) / $1))::int]
     WHERE status NOT IN ('DELIVERED','CANCELLED')`,
    [stepSeconds],
  );
}