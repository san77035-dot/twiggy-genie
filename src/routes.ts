import { Router, type ErrorRequestHandler } from "express";
import { z } from "zod";
import { requireUser } from "./auth.js";
import * as shop from "./shop.js";

const number = z.coerce.number().positive().optional();
const search = z.object({
  cuisine: z.string().optional(),
  name: z.string().optional(),
  veg: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  maxPrice: z.coerce.number().int().positive().optional(),
  minSpice: z.coerce.number().int().min(0).max(5).optional(),
  minRating: number,
  maxEta: number,
});
const item = z.object({ dishId: z.string(), quantity: z.int().min(0).max(20) });
const id = z.uuid();

export const routes = Router();
routes.use(["/api/restaurants", "/api/cart", "/api/orders"], requireUser);

routes.get("/api/restaurants", async (req, res) => {
  res.json(await shop.searchRestaurants(res.locals.userId, search.parse(req.query)));
});
routes.get("/api/restaurants/:id/menu", async (req, res) => {
  res.json(await shop.getMenu(res.locals.userId, req.params.id));
});
routes.get("/api/cart", async (_req, res) => {
  res.json(await shop.viewCart(res.locals.userId));
});
routes.post("/api/cart/items", async (req, res) => {
  const { dishId, quantity } = item.parse(req.body);
  res.json(await shop.setCartItem(res.locals.userId, dishId, quantity));
});
routes.delete("/api/cart", async (_req, res) => {
  res.json(await shop.clearCart(res.locals.userId));
});
routes.post("/api/orders/preview", async (_req, res) => {
  res.json(await shop.previewOrder(res.locals.userId));
});
routes.post("/api/orders", async (req, res) => {
  const { confirmationId, confirmedAmount } = z
    .object({ confirmationId: id, confirmedAmount: z.int().positive().optional() })
    .parse(req.body);
  res.status(201).json(await shop.placeOrder(res.locals.userId, confirmationId, confirmedAmount));
});
routes.get("/api/orders/:id", async (req, res) => {
  res.json(await shop.trackOrder(res.locals.userId, id.parse(req.params.id)));
});
routes.post("/api/orders/:id/cancel", async (req, res) => {
  res.json(await shop.cancelOrder(res.locals.userId, id.parse(req.params.id)));
});

const onShopError: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof shop.ShopError) return void res.status(err.status).json({ error: err.message });
  next(err);
};
routes.use(onShopError);