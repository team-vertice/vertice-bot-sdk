import type { ComandoAnunciado, Eventos, Sessao } from "./tipos.js";
export type EstadoDoGateway = "conectando" | "pronto" | "reconectando" | "encerrado" | "recusado";
export interface OpcoesGateway {
    url: string;
    /** Devolve uma sessão válida; é chamada de novo quando ela vence. */
    sessao: () => Promise<Sessao>;
    intents: string[];
    /** Comandos para o autocompletar do cliente; são reenviados a cada conexão. */
    comandos?: ComandoAnunciado[];
    heartbeatMs: number;
    aoEvento: <K extends keyof Eventos>(t: K, d: Eventos[K]) => void;
    aoEstado?: (estado: EstadoDoGateway, detalhe?: string) => void;
    log?: (mensagem: string) => void;
}
export declare class Gateway {
    #private;
    private readonly opcoes;
    constructor(opcoes: OpcoesGateway);
    get estado(): EstadoDoGateway;
    get sessaoAtual(): Sessao | null;
    /** Abre e resolve quando o `ready` chega (identificado, de fato). */
    conectar(): Promise<void>;
    /** Manda uma ação (op 4). Sem conexão, é erro de quem chamou. */
    agir(tipo: string, dados?: Record<string, unknown>): void;
    /** Fecha de propósito: não reconecta. */
    fechar(codigo?: number, motivo?: string): void;
}
//# sourceMappingURL=gateway.d.ts.map