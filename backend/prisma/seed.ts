import { prisma } from "../src/db.js";

/**
 * Seed idempotente: produtores fictícios com webhook e taxa.
 * Nada aqui é real — nomes, URLs e segredos são de demonstração.
 */
const producers = [
    {
        slug: "loja-ana",
        name: "Loja Ana",
        // Aponta para o receptor local (DECISOES 41): o simulador entrega de
        // verdade — o produtor "real" seria uma URL qualquer.
        webhookUrl: "http://localhost:4002/webhook",
        webhookSecret: "whsec_lojaana_ficticio_nada_real",
        feePercentBps: 479,
        feeFixedCents: 39,
        releaseDays: 2,
    },
    {
        slug: "rafa-cursos",
        name: "Rafa Cursos",
        webhookUrl: "http://localhost:4002/webhook",
        webhookSecret: "whsec_rafa_ficticio_nada_real",
        feePercentBps: 499,
        feeFixedCents: 39,
        releaseDays: 2,
    },
    {
        slug: "duda-infoprodutos",
        name: "Duda Infoprodutos",
        webhookUrl: "http://localhost:4002/webhook",
        webhookSecret: "whsec_duda_ficticio_nada_real",
        feePercentBps: 479,
        feeFixedCents: 0,
        releaseDays: 2,
    },
] as const;

async function main() {
    for (const producer of producers) {
        await prisma.producer.upsert({
            where: { slug: producer.slug },
            // update com webhookUrl: bancos já populados migram para o receptor local.
            update: { webhookUrl: producer.webhookUrl },
            create: producer,
        });
    }
    const count = await prisma.producer.count();
    console.log(`[seed] produtores prontos: ${count}`);
}

main()
    .catch((error) => {
        console.error("[seed] falhou:", error);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
