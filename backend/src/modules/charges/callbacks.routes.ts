import { Router, type Request, type Response } from "express";
import type { PrismaClient } from "@prisma/client";
import { handleProviderCallback, type CallbackResult } from "./callbacks.service.js";
import type { FieldError } from "./charges.service.js";

interface CallbackDeps {
    prisma: PrismaClient;
}

function errorBody(code: string, message: string, details?: FieldError[]) {
    return details ? { error: { code, message, details } } : { error: { code, message } };
}

function mapCallbackResult(result: CallbackResult, res: Response): void {
    switch (result.kind) {
        case "applied":
            res.json({ applied: true, status: result.status });
            return;
        case "noop":
            // Transição proibida pelo grafo (ex.: segundo aviso de cobrança já
            // PAGO) — efeito nenhum, mas o event_id foi gravado (E2Q3).
            res.json({ applied: false, status: result.status });
            return;
        case "duplicate":
            res.json({ duplicate: true });
            return;
        case "invalid":
            res.status(400).json(errorBody("validation_error", "aviso do provedor inválido", result.details));
            return;
        case "unknown_charge":
            res.status(404).json(errorBody("charge_not_found", "cobrança não encontrada para o aviso"));
            return;
        case "amount_mismatch":
            res.status(409).json(errorBody("amount_mismatch", "valor do aviso divergente da cobrança"));
            return;
    }
}

/** Endpoint de callback do provedor falso (Etapa 2 Q3 — dedup por event_id). */
export function providerCallbacksRouter(deps: CallbackDeps): Router {
    const router = Router();

    router.post("/", async (req: Request, res: Response) => {
        const result = await handleProviderCallback(deps, req.body);
        mapCallbackResult(result, res);
    });

    return router;
}
