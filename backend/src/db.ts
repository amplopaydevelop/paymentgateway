import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Converte DATABASE_URL ("file:./dev.db") em caminho absoluto do arquivo. */
export function resolveSqliteFile(raw: string): string {
    const file = raw.startsWith("file:") ? raw.slice("file:".length) : raw;
    return path.isAbsolute(file) ? file : path.resolve(backendRoot, file);
}

export function createPrisma(databaseUrl: string = process.env.DATABASE_URL ?? "file:./dev.db"): PrismaClient {
    // Fail-fast no boot (regra 19): SQLite só aceita caminho de arquivo — sem segredo no erro.
    const isFileLike = databaseUrl.startsWith("file:") || databaseUrl.startsWith("/") || databaseUrl.startsWith(".");
    if (!isFileLike) {
        throw new Error(`DATABASE_URL inválida: esperado "file:./dev.db", recebido "${databaseUrl}"`);
    }
    const adapter = new PrismaBetterSqlite3({ url: resolveSqliteFile(databaseUrl) });
    return new PrismaClient({ adapter });
}

export const prisma = createPrisma();
