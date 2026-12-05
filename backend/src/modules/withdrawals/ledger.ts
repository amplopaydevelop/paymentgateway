import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Lançamentos de saldo (Etapa 4) — saldo é soma, nunca um campo atualizado.
 *
 * Semântica dos tipos (sinal dado pelo tipo, valor sempre positivo):
 * - `CREDIT`   → +total, +disponível quando a janela "a liberar" fecha;
 * - `DEBIT`    → −total, −disponível (saque concluído);
 * - `RESERVE`  → −disponível, total intacto (pedido de saque);
 * - `REVERSAL` → +disponível (estorno da reserva: recusa ou liquidação).
 *
 * Com isso: sucesso do saque = REVERSAL + DEBIT (a reserva "vira débito",
 * ESPECIFICACAO E5Q1); recusa = só REVERSAL; desfecho desconhecido = nada.
 */

/** Taxa do simulador (E4Q2): 4,79 % + R$ 0,39. */
const FEE_BPS = 479;
const FEE_FIXED_CENTS = 39;
const MS_PER_DAY = 86_400_000;

type Tx = Prisma.TransactionClient | PrismaClient;

/** Taxa de uma venda em centavos (arredondada — dinheiro é inteiro). */
export function saleFee(amountCents: number): number {
    return Math.round((amountCents * FEE_BPS) / 10_000) + FEE_FIXED_CENTS;
}

/** Valor líquido creditado ao produtor (amount − taxa). */
export function saleNet(amountCents: number): number {
    return amountCents - saleFee(amountCents);
}

/**
 * Crédito do líquido de uma venda aprovada — na MESMA transação da mudança
 * de status (junto do webhook): ou a cobrança vira PAGO com o crédito, ou nada.
 * `createdAt` aceita data antiga para o seed demonstrar a janela de liberação.
 */
export function creditSaleData(charge: { id: string; producerId: string; amount: number }, now: Date = new Date()) {
    return {
        producerId: charge.producerId,
        chargeId: charge.id,
        type: "CREDIT",
        amountCents: saleNet(charge.amount),
        description: `venda aprovada (líquido de ${saleFee(charge.amount)} ct de taxa)`,
        createdAt: now,
    };
}

export async function creditSale(
    tx: Tx,
    charge: { id: string; producerId: string; amount: number },
    now: Date = new Date()
): Promise<number> {
    await tx.ledgerEntry.create({ data: creditSaleData(charge, now) });
    return saleNet(charge.amount);
}

export interface ProducerBalance {
    totalCents: number;
    availableCents: number;
    reservedCents: number;
    releaseDays: number;
}

/**
 * Saldo derivado dos lançamentos: total = CREDIT − DEBIT; disponível =
 * CREDIT liberado − DEBIT − RESERVE + REVERSAL; reservado = RESERVE −
 * REVERSAL. Um único passo sobre as linhas do produtor (sem N+1).
 */
export async function computeBalance(
    prisma: PrismaClient,
    producerId: string,
    now: Date = new Date()
): Promise<ProducerBalance> {
    const [producer, entries] = await Promise.all([
        prisma.producer.findUnique({ where: { id: producerId }, select: { releaseDays: true } }),
        prisma.ledgerEntry.findMany({ where: { producerId } }),
    ]);
    const releaseDays = producer?.releaseDays ?? 2;
    const releasedBefore = new Date(now.getTime() - releaseDays * MS_PER_DAY);

    let totalCents = 0;
    let availableCents = 0;
    let reservedCents = 0;
    for (const entry of entries) {
        const amount = entry.amountCents;
        switch (entry.type) {
            case "CREDIT":
                totalCents += amount;
                if (entry.createdAt <= releasedBefore) {
                    availableCents += amount;
                }
                break;
            case "DEBIT":
                totalCents -= amount;
                availableCents -= amount;
                break;
            case "RESERVE":
                reservedCents += amount;
                availableCents -= amount;
                break;
            case "REVERSAL":
                reservedCents -= amount;
                availableCents += amount;
                break;
        }
    }
    return {
        totalCents,
        availableCents,
        // Reserva nunca fica negativa (REVERSAL sem RESERVE não existe).
        reservedCents: Math.max(reservedCents, 0),
        releaseDays,
    };
}

/** Reserva o valor do saque: tira do disponível, total intacto. */
export async function reserveForWithdrawal(
    tx: Tx,
    input: { withdrawalId: string; producerId: string; amountCents: number; description: string }
): Promise<void> {
    await tx.ledgerEntry.create({
        data: {
            producerId: input.producerId,
            withdrawalId: input.withdrawalId,
            type: "RESERVE",
            amountCents: input.amountCents,
            description: input.description,
        },
    });
}

/** Estorna a reserva (recusa, falha ou liquidação anterior à cobrança). */
export async function reverseWithdrawalReserve(
    tx: Tx,
    input: { withdrawalId: string; producerId: string; amountCents: number; description: string }
): Promise<void> {
    await tx.ledgerEntry.create({
        data: {
            producerId: input.producerId,
            withdrawalId: input.withdrawalId,
            type: "REVERSAL",
            amountCents: input.amountCents,
            description: input.description,
        },
    });
}

/** Desconta o saque concluído (total e disponíveis caem). */
export async function debitWithdrawal(
    tx: Tx,
    input: { withdrawalId: string; producerId: string; amountCents: number; description: string }
): Promise<void> {
    await tx.ledgerEntry.create({
        data: {
            producerId: input.producerId,
            withdrawalId: input.withdrawalId,
            type: "DEBIT",
            amountCents: input.amountCents,
            description: input.description,
        },
    });
}
