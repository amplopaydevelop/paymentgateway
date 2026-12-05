import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SupportScreen } from "./SupportScreen.tsx";

function jsonResponse(status: number, body: unknown) {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const chargeBody = {
    charge: {
        id: "ch_1",
        status: "FALHOU",
        amount: 19700,
        method: "pix",
        buyer: { name: "Ana Ficticia", email: "ana@example.com" },
        pixCode: null,
        providerRef: null,
        createdAt: "2026-12-04T10:00:00.000Z",
        expiresAt: null,
    },
};

const timelineBody = {
    timeline: [
        {
            id: "ev1",
            type: "charge.created",
            message: "Cobrança criada: pix de 19700 centavos",
            data: null,
            at: "2026-12-04T10:00:00.000Z",
        },
    ],
};

const webhooksBody = {
    deliveries: [
        {
            id: "wh1",
            eventId: "EV-1",
            type: "payment.approved",
            status: "FALHOU",
            attempts: 3,
            cycleAttempts: 3,
            nextAttemptAt: null,
            attemptLogs: [
                {
                    attempt: 1,
                    httpStatus: 500,
                    outcome: "http_error",
                    error: "erro 500",
                    durationMs: 12,
                    at: "2026-12-04T10:00:01.000Z",
                },
            ],
        },
    ],
};

type FetchMock = ReturnType<typeof vi.fn>;

/** `init.method === "POST"` vira a rota de reenvio; o resto é leitura. */
function routeByMethod(
    read: (url: string) => Response,
    post?: (url: string) => Response | Promise<Response> | null
): FetchMock {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") {
            const res = post?.(url) ?? null;
            if (!res) {
                throw new Error(`POST não roteado: ${url}`);
            }
            return res;
        }
        return read(url);
    });
}

async function searchCharge() {
    render(<SupportScreen />);
    fireEvent.change(screen.getByLabelText("ID da cobrança"), { target: { value: "ch_1" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
}

afterEach(() => {
    // Sem vitest globals o RTL não registra o cleanup automático.
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("SupportScreen", () => {
    it("shows a clear message when the charge is not found", async () => {
        vi.stubGlobal(
            "fetch",
            routeByMethod(() => jsonResponse(404, { error: { code: "charge_not_found" } }))
        );

        await searchCharge();

        expect((await screen.findByRole("alert")).textContent).toContain("Cobrança não encontrada");
        expect(screen.queryByText("Linha do tempo")).toBeNull();
    });

    it("survives a 5xx on the secondary reads instead of crashing", async () => {
        // Regressão: timeline/webhooks com 5xx não podem derrubar o render
        // (body sem a chave esperada viraria TypeError na renderização).
        vi.stubGlobal(
            "fetch",
            routeByMethod((url) => {
                if (url.endsWith("/timeline")) {
                    return jsonResponse(500, { error: { code: "internal_error" } });
                }
                if (url.endsWith("/webhooks")) {
                    return jsonResponse(200, webhooksBody);
                }
                return jsonResponse(200, chargeBody);
            })
        );

        await searchCharge();

        expect((await screen.findByRole("alert")).textContent).toContain("Erro 500 ao carregar a linha do tempo");
        expect(screen.queryByText("Linha do tempo")).toBeNull();
    });

    it("resends a dead-letter delivery and confirms with a status message", async () => {
        vi.stubGlobal(
            "fetch",
            routeByMethod(
                (url) => {
                    if (url.endsWith("/timeline")) {
                        return jsonResponse(200, timelineBody);
                    }
                    if (url.endsWith("/webhooks")) {
                        return jsonResponse(200, webhooksBody);
                    }
                    return jsonResponse(200, chargeBody);
                },
                () => jsonResponse(200, { ok: true })
            )
        );

        await searchCharge();

        fireEvent.click(await screen.findByRole("button", { name: "Reenviar" }));
        expect((await screen.findByRole("status")).textContent).toContain("Reenvio agendado");
    });

    it("blocks a second click while the resend is in flight", async () => {
        let resolveResend: (value: Response) => void = () => {};
        const pending = new Promise<Response>((resolve) => (resolveResend = resolve));
        const fetchMock = routeByMethod(
            (url) => {
                if (url.endsWith("/timeline")) {
                    return jsonResponse(200, timelineBody);
                }
                if (url.endsWith("/webhooks")) {
                    return jsonResponse(200, webhooksBody);
                }
                return jsonResponse(200, chargeBody);
            },
            () => pending
        );
        vi.stubGlobal("fetch", fetchMock);

        await searchCharge();

        fireEvent.click(await screen.findByRole("button", { name: "Reenviar" }));
        const sending = (await screen.findByRole("button", { name: "Enviando…" })) as HTMLButtonElement;
        expect(sending.disabled).toBe(true);

        // Um clique durante o envio não dispara um segundo POST.
        fireEvent.click(screen.getByRole("button", { name: "Enviando…" }));
        expect(
            fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
        ).toHaveLength(1);

        resolveResend(jsonResponse(200, { ok: true }));
        expect((await screen.findByRole("status")).textContent).toContain("Reenvio agendado");
    });
});
