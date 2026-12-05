import type { Prisma, PrismaClient } from "@prisma/client";
import { originsFor, type ChargeStatus } from "../../domain/charge-states.js";
import { creditSale } from "../withdrawals/ledger.js";
import { enqueueChargeWebhook } from "../webhooks/events.js";

export interface TransitionOptions {
    /** Motivo exibido na linha do tempo (ex.: "callback do provedor"). */
    reason: string;
    /** Dados extras gravados como JSON no evento. */
    data?: Record<string, unknown>;
}

type Tx = Prisma.TransactionClient | PrismaClient;

/**
 * Aplica uma transição de status da cobrança com evento na linha do tempo.
 * Devolve false quando a transição é proibida pelo grafo (E1Q2) — o chamador
 * decide se isso é no-op (aviso repetido) ou erro.
 *
 * O UPDATE usa guard de status (CAS): só efetiva se a cobrança ainda está
 * numa origem permitida — fecha a janela entre ler o status fora e escrever
 * aqui (dois avisos simultâneos não aplicam duas vezes, DECISOES 36).
 */
export async function applyChargeTransition(
    tx: Tx,
    charge: { id: string; status: string },
    to: ChargeStatus,
    options: TransitionOptions
): Promise<boolean> {
    const origins = originsFor(to);
    if (!origins.includes(charge.status as ChargeStatus)) {
        return false;
    }
    // Relê dentro da transação: a leitura do chamador pode ser antiga (no
    // `check` ela vem antes da ida ao provedor) — o `from` da linha do tempo
    // precisa ser o status real imediatamente anterior à troca.
    const current = await tx.charge.findUnique({ where: { id: charge.id } });
    if (!current || !origins.includes(current.status as ChargeStatus)) {
        return false;
    }
    const from = current.status;
    const now = new Date();
    const updated = await tx.charge.updateMany({
        where: { id: charge.id, status: { in: [...origins] } },
        data: {
            status: to,
            ...(to === "PAGO" ? { paidAt: now, failureReason: null } : {}),
            ...(to === "RECUSADO" ? { failureReason: options.reason, paidAt: null } : {}),
        },
    });
    if (updated.count === 0) {
        // Outro escritor aplicou primeiro — no-op (na corrida o `from` da
        // mensagem pode ter ficado para trás; o estado final está correto).
        return false;
    }
    if (to === "PAGO") {
        // Crédito do líquido na MESMA transação da virada para PAGO (Etapa 4):
        // ou a cobrança fica PAGO com o lançamento, ou nada acontece. O guard
        // CAS garante uma única virada → um único crédito por cobrança.
        await creditSale(tx, { id: current.id, producerId: current.producerId, amount: current.amountCents }, now);
    }
    await tx.timelineEvent.create({
        data: {
            entityType: "charge",
            entityId: charge.id,
            type: "charge.status_changed",
            message: `${from} → ${to}: ${options.reason}`,
            data: JSON.stringify({ from, to, ...options.data }),
        },
    });
    // Webhook na MESMA transação do estado (Etapa 3): ou nasce os dois, ou
    // nenhum — o envio em si é depois, pelo dispatcher.
    await enqueueChargeWebhook(tx, current, to, now);
    return true;
}

/** Evento de linha do tempo que não muda status (ex.: consulta sem desfecho). */
export async function recordTimelineEvent(
    tx: Tx,
    event: { entityId: string; type: string; message: string; data?: Record<string, unknown> }
): Promise<void> {
    await tx.timelineEvent.create({
        data: {
            entityType: "charge",
            entityId: event.entityId,
            type: event.type,
            message: event.message,
            data: event.data ? JSON.stringify(event.data) : null,
        },
    });
}

/**
 * Expira a cobrança Pix se o prazo venceu (varredura sob demanda: chamada no
 * GET e na consulta ao provedor — sem timer em background, DECISOES 34).
 * Devolve true quando aplicou a transição PENDENTE → EXPIRADO.
 */
export async function expireChargeIfDue(
    tx: Tx,
    charge: { id: string; status: string; expiresAt: Date | null }
): Promise<boolean> {
    if (charge.status !== "PENDENTE" || charge.expiresAt === null || charge.expiresAt.getTime() > Date.now()) {
        return false;
    }
    return applyChargeTransition(tx, charge, "EXPIRADO", {
        reason: "prazo do Pix encerrado",
        data: { expiresAt: charge.expiresAt.toISOString() },
    });
}
