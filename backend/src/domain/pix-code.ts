// Gerador de código Pix fictício no formato EMV (mesmo layout do Pix real,
// com chave e CRC16 de verdade) — nenhum dado real, é o "forma de pagar"
// devolvido pela Etapa 1.

/** CRC16-CCITT-FALSE (poly 0x1021, init 0xFFFF) — checksum exigido pelo EMV. */
export function crc16(payload: string): string {
    let crc = 0xffff;
    for (const byte of Buffer.from(payload, "latin1")) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }
    return crc.toString(16).toUpperCase().padStart(4, "0");
}

function tlv(tag: string, value: string): string {
    return `${tag}${value.length.toString().padStart(2, "0")}${value}`;
}

function amountToDecimalString(amountCents: number): string {
    return (amountCents / 100).toFixed(2);
}

/** Monta o código Pix de uma cobrança (determinístico para o mesmo par id/valor). */
export function buildPixCode(chargeId: string, amountCents: number): string {
    const body =
        tlv("00", "01") + // payload format indicator
        tlv("26", tlv("00", "BR.GOV.BCB.PIX") + tlv("01", chargeId)) + // chave fictícia = id
        tlv("52", "0000") + // merchant category
        tlv("53", "986") + // BRL
        tlv("54", amountToDecimalString(amountCents)) +
        tlv("58", "BR") +
        tlv("59", "AMPLOPAY SIM") +
        tlv("60", "SAO PAULO");
    // No EMV o CRC cobre o payload inclusive da tag 63, menos o próprio CRC.
    const head = `${body}6304`;
    return head + crc16(head);
}
