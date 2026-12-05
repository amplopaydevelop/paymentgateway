// Verificação HMAC no receptor — implementação INDEPENDENTE do gateway, como
// um produtor real faria na integração: HMAC-SHA256 do corpo bruto +
// janela de 5 min no X-Timestamp, comparação em tempo constante.

import { createHmac, timingSafeEqual } from "node:crypto";

export const TIMESTAMP_TOLERANCE_SEC = 300;

const HEX64 = /^[0-9a-f]{64}$/i;

/** Assina o corpo (usado pelo teste do receptor para montar requisições válidas). */
export function signBody(rawBody: string, secret: string): string {
    return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function isValidTimestamp(raw: string | undefined, nowSec = Math.floor(Date.now() / 1000)): boolean {
    if (raw === undefined || raw.trim() === "") {
        return false;
    }
    const ts = Number(raw);
    if (!Number.isSafeInteger(ts)) {
        return false;
    }
    return Math.abs(nowSec - ts) <= TIMESTAMP_TOLERANCE_SEC;
}

export function verifyAgainstAnySecret(
    rawBody: string,
    secrets: readonly string[],
    signature: string | undefined
): boolean {
    if (signature === undefined || !HEX64.test(signature)) {
        return false;
    }
    const received = Buffer.from(signature, "hex");
    let valid = false;
    for (const secret of secrets) {
        const expected = Buffer.from(signBody(rawBody, secret), "hex");
        if (expected.length === received.length && timingSafeEqual(expected, received)) {
            valid = true;
        }
    }
    return valid;
}
