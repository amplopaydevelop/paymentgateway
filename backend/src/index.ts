import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { createWebhookDispatcher } from "./modules/webhooks/dispatcher.js";

function resolvePort(raw: string | undefined, fallback: number): number {
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
        console.error(`[gateway] PORT inválida: "${raw}"`);
        process.exit(1);
    }
    return value;
}

const port = resolvePort(process.env.PORT, 3000);

// Motor dos webhooks: tick periódico envia o que estiver vencido no banco.
const dispatcher = createWebhookDispatcher(prisma, {
    onError: (error) => console.error("[gateway] falha no tick de webhook:", error),
});
dispatcher.start();

const app = createApp(prisma);

app.listen(port, () => {
    console.log(`[gateway] ouvindo em http://localhost:${port}`);
});
