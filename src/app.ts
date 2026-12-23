import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { checkPassword, hashPassword, issueToken, requireUser } from "./auth.js";
import { CITIES, cityCentre } from "./cities.js";
import { db } from "./db.js";
import { genieRoutes } from "./genie.js";
import { mcpRoutes } from "./mcp.js";
import { resetRoutes } from "./reset.js";
import { routes } from "./routes.js";

// An unknown diet, allergen or city is rejected, never silently dropped.
const profile = z.strictObject({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z
    .array(z.enum(["peanut", "tree_nut", "gluten", "dairy", "egg", "soy", "shellfish"]))
    .default([]),
  city: z.enum(CITIES),
  address: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  budget: z.int().positive().max(100000).optional(),
});
const credentials = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(8).max(200),
});

async function createUser(email: string, passwordHash: string, p: z.infer<typeof profile>) {
  const centre = cityCentre(p.city);
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, diet, allergens, city, address, lat, lng, budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, passwordHash, p.diet, p.allergens, p.city, p.address,
     p.lat ?? centre.lat, p.lng ?? centre.lng, p.budget],
  );
  return rows[0]?.id as string | undefined;
}

const PUBLIC_COLUMNS = "email, diet, allergens, city, address, lat, lng, budget";

export const app = express();
// Online hosts sit in front of the app: this reads the real visitor address.
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));
app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

app.post("/api/auth/signup", async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { email: _e, password: _p, ...rest } = req.body;
  const userId = await createUser(email, await hashPassword(password), profile.parse(rest));
  if (!userId) return void res.status(409).json({ error: "Email already registered" });
  res.status(201).json({ token: await issueToken(userId) });
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { rows } = await db.query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
  if (!rows[0] || !(await checkPassword(password, rows[0].password_hash)))
    return void res.status(401).json({ error: "Wrong email or password" });
  res.json({ token: await issueToken(rows[0].id) });
});

// Required by the brief for automated tests: a fresh user with the given profile.
app.post("/api/eval/token", async (req, res) => {
  const p = profile.parse(req.body);
  const unusable = await hashPassword(randomUUID()); // nobody can log in with this
  const userId = await createUser(`eval-${randomUUID()}@test.invalid`, unusable, p);
  res.status(201).json({ token: await issueToken(userId!) });
});

app.get("/api/me", requireUser, async (_req, res) => {
  const { rows } = await db.query(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = $1`, [res.locals.userId]);
  res.json(rows[0]);
});

app.put("/api/me", requireUser, async (req, res) => {
  const p = profile.parse(req.body); // the whole profile, so allergies can't vanish by omission
  if (req.body.allergens === undefined)
    return void res.status(400).json({ error: "Send allergens (use [] for none)" });
  const centre = cityCentre(p.city);
  const { rows } = await db.query(
    `UPDATE users SET diet=$2, allergens=$3, city=$4, address=$5, lat=$6, lng=$7, budget=$8
     WHERE id=$1 RETURNING ${PUBLIC_COLUMNS}`,
    [res.locals.userId, p.diet, p.allergens, p.city, p.address,
     p.lat ?? centre.lat, p.lng ?? centre.lng, p.budget],
  );
  res.json(rows[0]);
});

app.use(routes);
app.use(mcpRoutes);
app.use(genieRoutes);
app.use(resetRoutes);

const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof z.ZodError) return void res.status(400).json({ error: z.prettifyError(err) });
  if (err.status && err.status < 500) return void res.status(err.status).json({ error: "Bad request" });
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
};
app.use(onError);