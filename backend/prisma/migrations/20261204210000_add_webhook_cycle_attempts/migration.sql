-- Recria WebhookDelivery com cycleAttempts (ciclo de tentativas que zera no
-- reenvio — Etapa 3 Q2). SQLite não reposiciona coluna: recriação completa,
-- com a coluna de negócio antes das datas, na ordem da casa.
PRAGMA foreign_keys=OFF;
CREATE TABLE "WebhookDelivery_new" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "producerId" TEXT NOT NULL,
    "chargeId" TEXT,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "cycleAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME,
    "lastAttemptAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WebhookDelivery_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "Producer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WebhookDelivery_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "Charge" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "WebhookDelivery_new" ("id", "eventId", "producerId", "chargeId", "type", "payload", "status", "attempts", "cycleAttempts", "nextAttemptAt", "lastAttemptAt", "createdAt", "updatedAt")
SELECT "id", "eventId", "producerId", "chargeId", "type", "payload", "status", "attempts", 0, "nextAttemptAt", "lastAttemptAt", "createdAt", "updatedAt"
FROM "WebhookDelivery";
DROP TABLE "WebhookDelivery";
ALTER TABLE "WebhookDelivery_new" RENAME TO "WebhookDelivery";
PRAGMA foreign_keys=ON;
CREATE UNIQUE INDEX "WebhookDelivery_eventId_key" ON "WebhookDelivery"("eventId");
