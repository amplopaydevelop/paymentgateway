/** Violação de UNIQUE do Prisma (P2002) — usada para detectar corrida de idempotência. */
export function isUniqueViolation(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}
