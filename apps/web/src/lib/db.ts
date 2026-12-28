// One shared Postgres pool. Works with Neon (use its pooled connection string) and local Postgres.
import { Pool } from "pg";

declare global {
  // Reuse the pool across hot reloads in dev
  var __watchroomPool: Pool | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__watchroomPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set (see .env.example)");
    globalThis.__watchroomPool = new Pool({ connectionString, max: 5 });
  }
  return globalThis.__watchroomPool;
}
