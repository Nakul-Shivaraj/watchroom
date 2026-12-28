import { defineConfig } from "vitest/config";
import { existsSync } from "node:fs";
import path from "node:path";

// Use .env.local (if there) so the database tests can find DATABASE_URL
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["tests/**/*.test.ts"], fileParallelism: false },
});
