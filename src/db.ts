import pg from "pg";

// Reads settings such as DATABASE_URL from a .env file, if there is one.
try {
  process.loadEnvFile();
} catch {}

export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// Without this, a database restart would crash the whole app.
db.on("error", (error) => console.error("Database connection lost:", error.message));