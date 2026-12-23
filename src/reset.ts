// Forgot password: a one-time link that works for 15 minutes.
import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import nodemailer from "nodemailer";
import { z } from "zod";
import { hashPassword } from "./auth.js";
import { db } from "./db.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Only a hash of each reset code is stored. Created here so no re-seed is needed. */
const ensureTable = () =>
  db.query(`CREATE TABLE IF NOT EXISTS password_resets (
    token_hash text PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  )`);

const SUBJECT = "Reset your Twiggy Genie password";
const message = (link: string) =>
  `Open this link to set a new password. It works once, for 15 minutes.\n\n${link}\n\nIf you did not ask for this, you can ignore this email.`;

/**
 * Uses Gmail if an app password is set, else Brevo's web API (for hosts that block email ports).
 * With neither, your own computer prints the link in the terminal.
 */
export const mailer = {
  async send(email: string, link: string) {
    const { GMAIL_APP_PASSWORD: gmail, BREVO_API_KEY: key, MAIL_FROM: from, NODE_ENV } = process.env;
    if (from && gmail) {
      const transport = nodemailer.createTransport({
        service: "gmail",
        auth: { user: from, pass: gmail.replace(/\s/g, "") }, // Google shows it with spaces
        connectionTimeout: 10_000,
      });
      await transport.sendMail({ from: { name: "Twiggy Genie", address: from }, to: email, subject: SUBJECT, text: message(link) });
      return console.log("Reset email sent through Gmail.");
    }
    if (!key || !from) {
      if (NODE_ENV === "production") return console.warn("Email is not set up, so no reset link was sent.");
      return console.log(`\nPassword reset link for ${email}:\n${link}\n`);
    }
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": key, "content-type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        sender: { name: "Twiggy Genie", email: from },
        to: [{ email }],
        subject: SUBJECT,
        textContent: message(link),
      }),
    });
    if (!response.ok) throw new Error(`Brevo ${response.status}: ${await response.text()}`);
    console.log("Reset email handed to Brevo.");
  },
};

const HOUR = 3600_000;
const recent = new Map<string, number[]>();

/** Counts a request and says whether it is still within the hourly limit. */
function allowed(key: string, limit: number) {
  const times = (recent.get(key) ?? []).filter((t) => Date.now() - t < HOUR);
  if (times.length >= limit) return false;
  recent.set(key, [...times, Date.now()]);
  return true;
}

async function sendLink(email: string) {
  await ensureTable();
  const { rows } = await db.query("SELECT id FROM users WHERE email = $1", [email]);
  if (!rows[0]) return;
  const token = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM password_resets WHERE user_id = $1", [rows[0].id]); // only the newest link works
  await db.query("INSERT INTO password_resets VALUES ($1, $2, now() + interval '15 minutes')",
    [sha256(token), rows[0].id]);
  // The address comes from our settings, never from the request, so it can't be faked.
  const base = process.env.PUBLIC_URL || "http://localhost:3000";
  await mailer.send(email, `${base}/#reset=${token}`);
}

export const resetRoutes = Router();

resetRoutes.post("/api/auth/forgot", (req, res) => {
  const { email } = z.object({ email: z.email().toLowerCase() }).parse(req.body);
  // The limit counts unknown emails too, so it reveals nothing.
  if (!allowed(`ip:${req.ip}`, 10) || !allowed(`email:${email}`, 3))
    return void res.status(429).json({ error: "Too many requests. Try again in an hour." });
  // Reply first, work after: same words and same speed whether or not the account exists.
  res.json({ message: "If that email has an account, a reset link has been sent." });
  sendLink(email).catch((error) => console.error("Reset link failed:", error.message));
});

resetRoutes.post("/api/auth/reset", async (req, res) => {
  const { token, password } = z
    .object({ token: z.string().max(100), password: z.string().min(8).max(200) })
    .parse(req.body);
  await ensureTable();
  const passwordHash = await hashPassword(password);
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    // Deleting the row is what makes the link single-use.
    const { rows } = await tx.query(
      "DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id",
      [sha256(token)],
    );
    if (rows[0]) {
      await tx.query("UPDATE users SET password_hash = $2 WHERE id = $1", [rows[0].user_id, passwordHash]);
      await tx.query("DELETE FROM api_tokens WHERE user_id = $1", [rows[0].user_id]); // log out everywhere
    }
    await tx.query("COMMIT");
    if (!rows[0]) return void res.status(400).json({ error: "This link is invalid or has expired." });
    res.json({ message: "Password changed. Please log in." });
  } catch (error) {
    await tx.query("ROLLBACK");
    throw error;
  } finally {
    tx.release();
  }
});