import { useState } from "react";

/**
 * Tela de suporte — a mais importante do desafio.
 *
 * Busca uma cobrança por ID e mostra a linha do tempo completa (eventos de
 * estado, tentativas de webhook, evidências) com o botão de reenvio de webhook
 * em fila morta. Fala com o gateway via proxy do Vite (`/api` → `:3000`).
 */

const API = "/api";

interface ChargeView {
    id: string;
    status: string;
    amount: number;
    method: string;
    buyer: { name: string; email: string };
    pixCode: string | null;
    providerRef: string | null;
    createdAt: string;
    expiresAt: string | null;
}

interface TimelineEvent {
    id: string;
    type: string;
    message: string;
    data: Record<string, unknown> | null;
    at: string;
}

interface AttemptLog {
    attempt: number;
    httpStatus: number | null;
    outcome: string;
    error: string | null;
    durationMs: number | null;
    at: string;
}

interface Delivery {
    id: string;
    eventId: string;
    type: string;
    status: string;
    attempts: number;
    cycleAttempts: number;
    nextAttemptAt: string | null;
    attemptLogs: AttemptLog[];
}

/** Paleta semântica: emerald ativo · amber pendente · red erro · gray inativo. */
const STATUS_BADGE: Record<string, string> = {
    PAGO: "border-emerald-200 bg-emerald-50 text-emerald-700",
    PENDENTE: "border-amber-200 bg-amber-50 text-amber-700",
    AGUARDANDO_RESPOSTA: "border-amber-200 bg-amber-50 text-amber-700",
    RECUSADO: "border-red-200 bg-red-50 text-red-700",
    FALHOU: "border-red-200 bg-red-50 text-red-700",
    EXPIRADO: "border-gray-200 bg-gray-50 text-gray-700",
};

const DELIVERY_BADGE: Record<string, string> = {
    ENTREGUE: "border-emerald-200 bg-emerald-50 text-emerald-700",
    PENDENTE: "border-amber-200 bg-amber-50 text-amber-700",
    FALHOU: "border-red-200 bg-red-50 text-red-700",
};

/** Dinheiro sempre em centavos no backend; exibe em BRL com locale. */
const brl = (cents: number) =>
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);

const when = (iso: string) =>
    new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" }).format(new Date(iso));

function badge(status: string, map: Record<string, string>) {
    const style = map[status] ?? "border-gray-200 bg-gray-50 text-gray-700";
    return <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${style}`}>{status}</span>;
}

function Skeleton() {
    return (
        <div className="animate-pulse space-y-3" aria-busy="true" aria-label="Carregando">
            <div className="h-20 rounded-lg bg-gray-100" />
            <div className="h-40 rounded-lg bg-gray-100" />
            <div className="h-24 rounded-lg bg-gray-100" />
        </div>
    );
}

export function SupportScreen() {
    const [chargeId, setChargeId] = useState("");
    const [slug, setSlug] = useState("loja-ana");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [charge, setCharge] = useState<ChargeView | null>(null);
    const [timeline, setTimeline] = useState<TimelineEvent[]>([]);
    const [deliveries, setDeliveries] = useState<Delivery[]>([]);
    const [resent, setResent] = useState<string | null>(null);
    const [sendingId, setSendingId] = useState<string | null>(null);

    /** Busca cobrança + linha do tempo + webhooks em paralelo (mesmo produtor). */
    async function search(event: React.FormEvent) {
        event.preventDefault();
        setLoading(true);
        setError(null);
        setResent(null);
        try {
            const headers = { "X-Producer-Slug": slug };
            const [chargeRes, timelineRes, webhooksRes] = await Promise.all([
                fetch(`${API}/charges/${encodeURIComponent(chargeId.trim())}`, { headers }),
                fetch(`${API}/charges/${encodeURIComponent(chargeId.trim())}/timeline`, { headers }),
                fetch(`${API}/charges/${encodeURIComponent(chargeId.trim())}/webhooks`, { headers }),
            ]);
            if (chargeRes.status === 404 || timelineRes.status === 404 || webhooksRes.status === 404) {
                throw new Error("Cobrança não encontrada para este produtor (confira o ID e o slug).");
            }
            // Qualquer 5xx nas outras duas leituras derrubaria o render
            // (body sem a chave esperada) — trate junto do chargeRes.
            if (!chargeRes.ok) {
                throw new Error(`Erro ${chargeRes.status} ao consultar o gateway.`);
            }
            if (!timelineRes.ok) {
                throw new Error(`Erro ${timelineRes.status} ao carregar a linha do tempo.`);
            }
            if (!webhooksRes.ok) {
                throw new Error(`Erro ${webhooksRes.status} ao carregar os avisos de webhook.`);
            }
            const chargeBody = (await chargeRes.json()) as { charge: ChargeView };
            const timelineBody = (await timelineRes.json()) as { timeline: TimelineEvent[] };
            const webhooksBody = (await webhooksRes.json()) as { deliveries: Delivery[] };
            setCharge(chargeBody.charge);
            setTimeline(timelineBody.timeline);
            setDeliveries(webhooksBody.deliveries);
        } catch (err) {
            setCharge(null);
            setTimeline([]);
            setDeliveries([]);
            setError(err instanceof Error ? err.message : "Falha ao consultar o gateway.");
        } finally {
            setLoading(false);
        }
    }

    /** Reenvio de webhook em fila morta — reinicia o ciclo (T0, +30 s, +150 s). */
    async function resend(deliveryId: string) {
        if (sendingId) {
            return;
        }
        setSendingId(deliveryId);
        setResent(null);
        try {
            const res = await fetch(`${API}/webhooks/${encodeURIComponent(deliveryId)}/resend`, {
                method: "POST",
                headers: { "X-Producer-Slug": slug },
            });
            if (!res.ok) {
                const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
                throw new Error(body?.error?.message ?? `Erro ${res.status} ao reenviar.`);
            }
            setResent(deliveryId);
            if (charge) {
                const webhooksRes = await fetch(`${API}/charges/${encodeURIComponent(charge.id)}/webhooks`, {
                    headers: { "X-Producer-Slug": slug },
                });
                if (!webhooksRes.ok) {
                    throw new Error(`Erro ${webhooksRes.status} ao atualizar os avisos.`);
                }
                const body = (await webhooksRes.json()) as { deliveries: Delivery[] };
                setDeliveries(body.deliveries);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : "Falha ao reenviar.");
        } finally {
            setSendingId(null);
        }
    }

    return (
        <section className="space-y-6">
            <header className="space-y-1">
                <h1 className="text-2xl font-bold tracking-tight text-gray-900">Suporte</h1>
                <p className="text-sm text-gray-600">
                    Busque uma cobrança pelo ID e veja a linha do tempo: eventos, tentativas de webhook e reenvio.
                </p>
            </header>

            <form
                onSubmit={search}
                className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
            >
                <label className="flex-1 space-y-1">
                    <span className="text-xs font-semibold tracking-wide text-gray-500 uppercase">ID da cobrança</span>
                    <input
                        value={chargeId}
                        onChange={(e) => setChargeId(e.target.value)}
                        placeholder="ch_..."
                        required
                        className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 focus:outline-none"
                    />
                </label>
                <label className="w-44 space-y-1">
                    <span className="text-xs font-semibold tracking-wide text-gray-500 uppercase">Produtor</span>
                    <input
                        value={slug}
                        onChange={(e) => setSlug(e.target.value)}
                        placeholder="loja-ana"
                        required
                        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 focus:outline-none"
                    />
                </label>
                <button
                    type="submit"
                    disabled={loading}
                    className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:outline-none disabled:opacity-60"
                >
                    {loading ? "Buscando…" : "Buscar"}
                </button>
            </form>

            {error && (
                <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    {error}
                </p>
            )}

            {loading && <Skeleton />}

            {!loading && charge && (
                <div className="space-y-6">
                    <article className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <code className="font-mono text-sm text-gray-700">{charge.id}</code>
                            {badge(charge.status, STATUS_BADGE)}
                        </div>
                        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                            <div>
                                <dt className="text-gray-500">Valor</dt>
                                <dd className="font-semibold tabular-nums text-gray-900">{brl(charge.amount)}</dd>
                            </div>
                            <div>
                                <dt className="text-gray-500">Método</dt>
                                <dd className="font-semibold text-gray-900">{charge.method}</dd>
                            </div>
                            <div>
                                <dt className="text-gray-500">Comprador</dt>
                                <dd className="text-gray-900">{charge.buyer.name}</dd>
                            </div>
                            <div>
                                <dt className="text-gray-500">Criada em</dt>
                                <dd className="text-gray-900">{when(charge.createdAt)}</dd>
                            </div>
                        </dl>
                        {charge.pixCode && (
                            <p className="mt-3 rounded-md bg-gray-50 px-3 py-2 font-mono text-xs break-all text-gray-600">
                                {charge.pixCode}
                            </p>
                        )}
                    </article>

                    <article className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                        <h2 className="font-semibold text-gray-900">Linha do tempo</h2>
                        {timeline.length === 0 ? (
                            <p className="mt-2 text-sm text-gray-500">Nenhum evento registrado.</p>
                        ) : (
                            <ol className="mt-3 space-y-3 border-l-2 border-gray-100 pl-4">
                                {timeline.map((event) => (
                                    <li key={event.id} className="relative">
                                        <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-emerald-500" />
                                        <p className="text-sm font-medium text-gray-900">{event.message}</p>
                                        <p className="text-xs text-gray-500">
                                            <code className="font-mono">{event.type}</code> · {when(event.at)}
                                        </p>
                                    </li>
                                ))}
                            </ol>
                        )}
                    </article>

                    <article className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                        <h2 className="font-semibold text-gray-900">Avisos ao produtor (webhook)</h2>
                        {deliveries.length === 0 ? (
                            <p className="mt-2 text-sm text-gray-500">
                                Nenhum aviso — eventos só nascem para PAGO, RECUSADO ou FALHOU.
                            </p>
                        ) : (
                            <ul className="mt-3 space-y-4">
                                {deliveries.map((delivery) => (
                                    <li
                                        key={delivery.id}
                                        className="rounded-md border border-gray-100 bg-gray-50/60 p-3"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <code className="font-mono text-xs text-gray-600">
                                                    {delivery.eventId}
                                                </code>
                                                <span className="text-xs text-gray-500">{delivery.type}</span>
                                                {badge(delivery.status, DELIVERY_BADGE)}
                                            </div>
                                            {delivery.status === "FALHOU" && (
                                                <button
                                                    onClick={() => void resend(delivery.id)}
                                                    disabled={sendingId === delivery.id}
                                                    className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-50 focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:outline-none disabled:opacity-60"
                                                >
                                                    {sendingId === delivery.id ? "Enviando…" : "Reenviar"}
                                                </button>
                                            )}
                                        </div>
                                        {resent === delivery.id && (
                                            <p role="status" className="mt-2 text-xs text-emerald-700">
                                                Reenvio agendado — o ciclo recomeça em T0.
                                            </p>
                                        )}
                                        <ol className="mt-2 space-y-1 text-xs text-gray-600">
                                            {delivery.attemptLogs.map((log) => (
                                                <li key={log.attempt} className="flex flex-wrap gap-x-2 tabular-nums">
                                                    <span className="font-semibold">tentativa {log.attempt}</span>
                                                    <span>
                                                        {log.httpStatus !== null
                                                            ? `HTTP ${log.httpStatus}`
                                                            : log.outcome}
                                                        {log.durationMs !== null ? ` · ${log.durationMs} ms` : ""}
                                                    </span>
                                                    <span className="text-gray-500">{when(log.at)}</span>
                                                    {log.error && <span className="text-red-600">{log.error}</span>}
                                                </li>
                                            ))}
                                        </ol>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </article>
                </div>
            )}
        </section>
    );
}
