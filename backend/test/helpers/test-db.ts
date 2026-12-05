import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createPrisma } from "../../src/db.js";

const backendRoot = path.resolve(import.meta.dirname, "../..");

export interface TestDb {
    prisma: PrismaClient;
    dispose: () => void;
}

/** Banco SQLite temporário em arquivo, com o schema do schema.prisma aplicado. */
export function createTestDb(): TestDb {
    const dbFile = path.join(os.tmpdir(), `amplopaysim-test-${process.pid}-${randomUUID()}.db`);
    const dbUrl = `file:${dbFile}`;
    execSync(`npx prisma db push --url "${dbUrl}"`, {
        cwd: backendRoot,
        stdio: "pipe",
    });
    const prisma = createPrisma(dbUrl);
    return {
        prisma,
        dispose: () => {
            void prisma.$disconnect();
            fs.rmSync(dbFile, { force: true });
        },
    };
}

/** Produtor fictício padrão dos testes (mesmo do seed). */
export async function seedTestProducer(prisma: PrismaClient, slug = "loja-ana") {
    return prisma.producer.create({
        data: {
            slug,
            name: "Loja Ana",
            webhookUrl: "https://lojaana.example/hook",
            webhookSecret: "whsec_lojaana_ficticio_nada_real",
            feePercentBps: 479,
            feeFixedCents: 39,
        },
    });
}
