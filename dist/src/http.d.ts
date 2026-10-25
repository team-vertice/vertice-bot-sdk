import type { Descoberta, Intencao, Mensagem, Sessao } from "./tipos.js";
export declare class ErroDaApi extends Error {
    readonly status: number;
    readonly codigo: string | null;
    constructor(mensagem: string, status: number, codigo?: string | null);
}
export interface OpcoesHttp {
    /** Base do servidor, ex.: `https://vertice.exemplo` (padrão: `http://localhost:8080`). */
    baseUrl?: string;
    /** Token do bot (`vtb_…`), copiado do painel. */
    token: string;
    /** Injetável em teste; o padrão é o `fetch` global. */
    fetch?: typeof fetch;
}
export declare class Http {
    #private;
    constructor({ baseUrl, token, fetch: buscar }: OpcoesHttp);
    /** Tudo o que este bot pode fazer, do jeito que o servidor configurou. */
    descobrir(): Promise<Descoberta>;
    /** Token → sessão curta (15 min). O SDK renova sozinho antes de vencer. */
    abrirSessao(): Promise<Sessao>;
    /** Manda uma mensagem pelo HTTP (o gateway faz o mesmo por WebSocket). */
    enviar(code: string, texto: string, sessao?: string): Promise<Mensagem>;
    historico(code: string, { antesDe, sessao }?: {
        antesDe?: number;
        sessao?: string;
    }): Promise<{
        sala: string;
        mensagens: Mensagem[];
        temMais: boolean;
    }>;
    /**
     * Arquivo (ou áudio de voz) num canal: o corpo vai cru, com o tipo no
     * cabeçalho — o mesmo caminho do upload do chat, sem multipart.
     */
    enviarArquivo(code: string, corpo: Uint8Array, { nome, mime, tipo, sessao, }?: {
        nome?: string;
        mime?: string;
        tipo?: "arquivo" | "voz";
        sessao?: string;
    }): Promise<Mensagem>;
    /** Só o que o próprio bot escreveu (o servidor recusa o resto). */
    apagar(code: string, id: string, sessao?: string): Promise<void>;
    /** Intents que o servidor liberou, para quem quer conferir antes de conectar. */
    intents(): Promise<Intencao[]>;
}
//# sourceMappingURL=http.d.ts.map