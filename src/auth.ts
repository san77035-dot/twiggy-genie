import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { RequestHandler } from "express";
import { db } from "./db.js";

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await derive(password, salt, 64)).toString("hex")}`;
}

export async function checkPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":").map((part) => Buffer.from(part, "hex"));
  return timingSafeEqual(await derive(password, salt, 64), hash);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export async function issueToken(userId: string) {
  const token = randomBytes(32).toString("base64url");
  await db.query(
    "INSERT INTO api_tokens VALUES ($1, $2, now() + interval '30 days')",
    [sha256(token), userId],
  );
  return token;
}

export async function userIdFor(token: string): Promise<string | undefined> {
  const { rows } = await db.query(
    "SELECT user_id FROM api_tokens WHERE token_hash = $1 AND expires_at > now()",
    [sha256(token)],
  );
  return rows[0]?.user_id;
}

/** The user id always comes from the token, never from the request body. */
export const requireUser: RequestHandler = async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  const userId = token && (await userIdFor(token));
  if (!userId) return void res.status(401).json({ error: "Login required" });
  res.locals.userId = userId;
  next();
};
