// Assinatura de webhook (ESPECIFICACAO Etapa 3 Q1): HMAC-SHA256 do corpo
// bruto com o segredo compartilhado. O gateway só EMITE assinatura — a
// verificação (janela de 5 min no X-Timestamp, comparação em tempo constante)
// é do lado do produtor e vive no webhook-receiver/src/verify.ts, com
// implementação independente (decisão 40).

import { createHmac } from "node:crypto";

export const SIGNATURE_HEADER = "X-Signature";
export const TIMESTAMP_HEADER = "X-Timestamp";

export function signWebhookBody(rawBody: string, secret: string): string {
    return createHmac("sha256", secret).update(rawBody).digest("hex");
}
