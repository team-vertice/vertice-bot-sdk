import { ErroDaApi } from "./http.js";
import { type EstadoDoGateway } from "./gateway.js";
import type { CanalDeTexto, Descoberta, ServidorIce, Eventos, Intencao, Mensagem } from "./tipos.js";
export interface OpcoesDoBot {
    /** `vtb_…` copiado do painel (aba Bots). */
    token: string;
    /** Base do servidor. Padrão: `http://localhost:8080`. */
    baseUrl?: string;
    /** Intents que este processo quer; o servidor recusa o que o painel não deu. */
    intents?: Intencao[];
    /** Diagnóstico: uma linha por mudança de estado. */
    log?: (mensagem: string) => void;
}
export interface ContextoDoComando {
    mensagem: Mensagem;
    canal: CanalDeTexto;
    /** `!tocar a.mp3` → `["a.mp3"]` (já separado por espaço). */
    args: string[];
    /** Tudo o que vinha depois do comando. */
    resto: string;
    /** Responde no mesmo canal. */
    responder(texto: string): Promise<Mensagem>;
    /** Apaga a mensagem que disparou o comando (só se for do bot). */
    apagar(): Promise<void>;
}
type Ouvinte<K extends keyof Eventos> = (dados: Eventos[K]) => void | Promise<void>;
export declare class Bot {
    #private;
    constructor(opcoes: OpcoesDoBot);
    get bot(): Descoberta["bot"] | null;
    get canais(): Descoberta["canais"] | null;
    /** ICE que o servidor entregou na descoberta (a voz do bot usa o mesmo). */
    get iceServers(): ServidorIce[];
    get estado(): EstadoDoGateway | "parado";
    /**
     * Avisa a cada mudança do gateway. A voz usa isso para soltar a sala quando a
     * conexão cai: o `resume` devolve os eventos, mas não a vaga na voz.
     */
    aoMudarEstado(ouvinte: (estado: EstadoDoGateway) => void): this;
    /** Último erro de conexão, para quem quiser mostrar num `/status`. */
    get ultimoErro(): Error | null;
    /** Descobre o que o bot pode, abre sessão e conecta o gateway. */
    start(): Promise<this>;
    /** Ação crua no gateway (a voz usa: entrar/sair/sinalizar). */
    agir(tipo: string, dados?: Record<string, unknown>): void;
    stop(): Promise<void>;
    /** Escuta um evento do gateway (`message.created`, `voice.joined`…). */
    on<K extends keyof Eventos>(nome: K, ouvinte: Ouvinte<K>): this;
    off<K extends keyof Eventos>(nome: K, ouvinte: Ouvinte<K>): this;
    /**
     * Registra um comando. O prefixo do canal (`!`) é do servidor: aqui o nome é
     * só `tocar`. Sem `canais`, vale em todos os canais em que o bot pode falar.
     */
    command(nome: string, opcoesOuFn: {
        descricao?: string;
        canais?: string[];
    } | ((contexto: ContextoDoComando) => void | Promise<void>), talvezFn?: (contexto: ContextoDoComando) => void | Promise<void>): this;
    /** Nomes registrados (útil num comando `!ajuda`). */
    get comandos(): {
        nome: string;
        descricao?: string;
    }[];
    /**
     * Manda uma mensagem. Vai pelo HTTP de propósito: a resposta traz o item
     * criado (id, horário), e o gateway já entrega o `message.created` a todos.
     */
    enviar(canal: string, texto: string): Promise<Mensagem>;
    /**
     * Manda áudio como **mensagem de voz** (o item que o cliente mostra como
     * "mensagem de voz" e toca no chat).
     */
    enviarVoz(canal: string, audio: Uint8Array, opcoes?: {
        nome?: string;
        mime?: string;
    }): Promise<Mensagem>;
    /** Qualquer outro arquivo (imagem, PDF, áudio como anexo comum). */
    enviarArquivo(canal: string, conteudo: Uint8Array, opcoes?: {
        nome?: string;
        mime?: string;
    }): Promise<Mensagem>;
    /** Página do histórico (100 itens; `antesDe` para trás). */
    historico(canal: string, antesDe?: number): Promise<{
        sala: string;
        mensagens: Mensagem[];
        temMais: boolean;
    }>;
    apagar(canal: string, id: string): Promise<void>;
    /** Reabre só a descoberta (depois de mudar canais no painel). */
    recarregar(): Promise<Descoberta>;
}
export { ErroDaApi };
//# sourceMappingURL=cliente.d.ts.map