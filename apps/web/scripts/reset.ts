// Runs the daily demo reset by hand: npm run demo:reset
import pg from "pg";
import { resetDemoData } from "../src/lib/reset.ts";

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  console.log(await resetDemoData(db));
} finally {
  await db.end();
}
