import { readFileSync } from "node:fs";
import pg from "pg";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });

await db.connect();
await db.query("BEGIN");
// Wipes and reloads everything, so it is safe to run again.
await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
await db.query(read("../db/schema.sql"));
for (const table of ["restaurants", "dishes"]) {
  await db.query(
    `INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1)`,
    [read(`../data/${table}.json`)],
  );
  const { rows } = await db.query(`SELECT count(*) FROM ${table}`);
  console.log(`${table}: ${rows[0].count}`);
}
await db.query("COMMIT");
await db.end();
