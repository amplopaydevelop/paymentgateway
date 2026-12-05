import { existsSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Garante .env local, aplica migrações e popula o seed (idempotente).
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(backendRoot, ".env");

if (!existsSync(envPath)) {
    writeFileSync(envPath, 'DATABASE_URL="file:./dev.db"\n');
    console.log("[db:init] .env criado com DATABASE_URL local");
}

const run = (command) => {
    execSync(command, { cwd: backendRoot, stdio: "inherit", env: process.env });
};

run("npx prisma generate");
run("npx prisma migrate deploy");
run("npx tsx prisma/seed.ts");
console.log("[db:init] banco pronto");
