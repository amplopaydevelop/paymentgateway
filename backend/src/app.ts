import express, { type NextFunction, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { prisma as defaultPrisma } from "./db.js";
import { chargesRouter } from "./modules/charges/charges.routes.js";
import { providerCallbacksRouter } from "./modules/charges/callbacks.routes.js";
import { httpProviderClient, type ProviderClient } from "./modules/provider/provider-client.js";
import { webhooksRouter } from "./modules/webhooks/webhooks.routes.js";
import { balanceRouter, withdrawalsRouter } from "./modules/withdrawals/withdrawals.routes.js";

export interface AppOptions {
    /** Cliente do provedor falso; os testes injetam um fake instantâneo. */
    provider?: ProviderClient;
}

export function createApp(prismaClient: PrismaClient = defaultPrisma, options: AppOptions = {}) {
    const app = express();
    const provider = options.provider ?? httpProviderClient();

    app.use(express.json());

    app.get("/health", (_req, res) => {
        res.json({
            status: "ok",
            service: "gateway",
            uptimeSec: Math.floor(process.uptime()),
        });
    });

    app.use("/charges", chargesRouter({ prisma: prismaClient, provider }));
    app.use("/provider-callbacks", providerCallbacksRouter({ prisma: prismaClient }));
    app.use("/webhooks", webhooksRouter({ prisma: prismaClient }));
    app.use("/withdrawals", withdrawalsRouter({ prisma: prismaClient, provider }));
    app.use("/balance", balanceRouter({ prisma: prismaClient }));

    app.use((_req, res) => {
        res.status(404).json({ error: { code: "not_found", message: "rota não encontrada" } });
    });

    // Última linha de defesa: loga no servidor, responde JSON genérico —
    // nunca vaza stack/SQL para quem chamou. Erros do body-parser (JSON
    // quebrado, body grande) têm status próprio e são repassados (DECISOES 27).
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (typeof err === "object" && err !== null) {
            const parserError = err as { type?: string; status?: number; statusCode?: number };
            if (parserError.type === "entity.parse.failed") {
                res.status(400).json({ error: { code: "invalid_json", message: "body JSON malformado" } });
                return;
            }
            const status = parserError.status ?? parserError.statusCode;
            if (typeof status === "number" && status >= 400 && status < 500) {
                const code = parserError.type === "entity.too.large" ? "payload_too_large" : "invalid_request";
                res.status(status).json({ error: { code, message: "corpo da requisição rejeitado" } });
                return;
            }
        }
        console.error("[gateway] erro não tratado:", err);
        res.status(500).json({ error: { code: "internal_error", message: "erro interno do gateway" } });
    });

    return app;
}
