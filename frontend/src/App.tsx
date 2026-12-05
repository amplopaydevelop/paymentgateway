import { SupportScreen } from "./screens/SupportScreen.tsx";

/**
 * Home do simulador + roteamento mínimo por `window.location.pathname`.
 *
 * Sem dependência de router: são 3 telas e o desafio pede simplicidade.
 * Trocar de rota = clicar no link (navegação completa), voltar = botão do browser.
 */
const screens = [
    {
        href: "/checkout",
        title: "Checkout",
        description: "Onde o comprador vê e paga a cobrança.",
    },
    {
        href: "/painel",
        title: "Painel do produtor",
        description: "Vendas, saldo e pedido de saque.",
    },
    {
        href: "/suporte",
        title: "Tela de suporte",
        description: "Busca por ID e linha do tempo de cobranças e saques.",
    },
];

function Home() {
    return (
        <>
            <header className="space-y-2">
                <p className="text-sm font-semibold tracking-wide text-emerald-700 uppercase">AmploPay · simulador</p>
                <h1 className="text-3xl font-bold tracking-tight text-gray-900">Gateway de pagamentos (fictício)</h1>
                <p className="text-gray-600">Simulador local do caminho do dinheiro: cobrança → pagamento → aviso.</p>
            </header>

            <ul className="grid gap-4 sm:grid-cols-3">
                {screens.map((screen) => (
                    <li key={screen.href}>
                        <a
                            href={screen.href}
                            className="block h-full rounded-lg border border-gray-200 bg-white p-4 shadow-sm transition motion-safe:hover:border-emerald-300 motion-safe:hover:shadow"
                        >
                            <span className="block font-semibold text-gray-900">{screen.title}</span>
                            <span className="mt-1 block text-sm text-gray-600">{screen.description}</span>
                        </a>
                    </li>
                ))}
            </ul>
        </>
    );
}

function App() {
    const path = window.location.pathname.replace(/\/+$/, "") || "/";

    return (
        <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-8 px-6 py-12">
            {path === "/suporte" ? (
                <>
                    <a href="/" className="text-sm font-medium text-emerald-700 hover:underline">
                        ← Início
                    </a>
                    <SupportScreen />
                </>
            ) : (
                <Home />
            )}

            <footer className="mt-auto text-sm text-gray-500">
                Backend em <code className="font-mono">localhost:3000</code> · provedor em{" "}
                <code className="font-mono">localhost:4001</code> · receptor em{" "}
                <code className="font-mono">localhost:4002</code>
            </footer>
        </main>
    );
}

export default App;
