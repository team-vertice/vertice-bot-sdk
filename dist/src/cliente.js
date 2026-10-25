// O bot, do ponto de vista de quem escreve um: `start`, `on`, `command`,
// `enviar`. O resto (token, sessão, batimento, reconexão) fica por baixo.
import { ErroDaApi, Http } from "./http.js";
import { Gateway } from "./gateway.js";
/** Renova a sessão um pouco antes de vencer, para não cair no meio do evento. */
const RENOVAR_ANTES_MS = 120_000;
export class Bot {
    #http;
    #intents;
    #log;
    #ouvintes = new Map();
    #comandos = [];
    #ouvintesDeEstado = new Set();
    #descoberta = null;
    #sessao = null;
    #gateway = null;
    #ultimoErro = null;
    constructor(opcoes) {
        this.#http = new Http({ baseUrl: opcoes.baseUrl, token: opcoes.token });
        this.#intents = opcoes.intents ?? ["MESSAGES"];
        this.#log = opcoes.log ?? (() => { });
    }
    get bot() {
        return this.#descoberta?.bot ?? null;
    }
    get canais() {
        return this.#descoberta?.canais ?? null;
    }
    /** ICE que o servidor entregou na descoberta (a voz do bot usa o mesmo). */
    get iceServers() {
        return this.#descoberta?.iceServers ?? [];
    }
    get estado() {
        return this.#gateway?.estado ?? "parado";
    }
    /**
     * Avisa a cada mudança do gateway. A voz usa isso para soltar a sala quando a
     * conexão cai: o `resume` devolve os eventos, mas não a vaga na voz.
     */
    aoMudarEstado(ouvinte) {
        this.#ouvintesDeEstado.add(ouvinte);
        return this;
    }
    /** Último erro de conexão, para quem quiser mostrar num `/status`. */
    get ultimoErro() {
        return this.#ultimoErro;
    }
    /** Descobre o que o bot pode, abre sessão e conecta o gateway. */
    async start() {
        this.#descoberta = await this.#http.descobrir();
        this.#log(`conectando como @${this.#descoberta.bot.usuario} (${this.#descoberta.canais.texto.length} canal(is) de texto)`);
        this.#sessao = await this.#http.abrirSessao();
        this.#gateway = new Gateway({
            url: this.#descoberta.gateway.url,
            heartbeatMs: this.#descoberta.gateway.heartbeatMs,
            intents: this.#intents,
            comandos: this.#anunciarComandos(),
            sessao: () => this.#sessaoValida(),
            aoEvento: (t, d) => this.#despachar(t, d),
            aoEstado: (estado, detalhe) => {
                if (estado === "recusado")
                    this.#ultimoErro = new Error(detalhe ?? estado);
                this.#log(`gateway: ${estado}${detalhe ? ` (${detalhe})` : ""}`);
                for (const ouvinte of this.#ouvintesDeEstado) {
                    try {
                        ouvinte(estado);
                    }
                    catch (erro) {
                        this.#log(`ouvinte de estado falhou: ${erro}`);
                    }
                }
            },
            log: this.#log,
        });
        await this.#gateway.conectar();
        return this;
    }
    /**
     * No reconectar, pede sessão nova quando a atual está perto de vencer. Girar
     * o token ou desativar o bot derruba a conexão de vez (4009) — aí `start`
     * falha de propósito, em vez de ficar tentando com uma credencial morta.
     */
    async #sessaoValida() {
        const atual = this.#sessao;
        if (atual && atual.expiraEm - RENOVAR_ANTES_MS > Date.now())
            return atual;
        this.#sessao = await this.#http.abrirSessao();
        return this.#sessao;
    }
    /** Ação crua no gateway (a voz usa: entrar/sair/sinalizar). */
    agir(tipo, dados = {}) {
        if (!this.#gateway)
            throw new Error("Chame `start()` antes de agir no gateway.");
        this.#gateway.agir(tipo, dados);
    }
    async stop() {
        this.#gateway?.fechar();
        this.#gateway = null;
        this.#sessao = null;
    }
    /** Escuta um evento do gateway (`message.created`, `voice.joined`…). */
    on(nome, ouvinte) {
        if (!this.#ouvintes.has(nome))
            this.#ouvintes.set(nome, new Set());
        this.#ouvintes.get(nome).add(ouvinte);
        return this;
    }
    off(nome, ouvinte) {
        this.#ouvintes.get(nome)?.delete(ouvinte);
        return this;
    }
    #despachar(nome, dados) {
        if (nome === "message.created")
            this.#talvezComando(dados);
        for (const ouvinte of this.#ouvintes.get(nome) ?? []) {
            try {
                const resultado = ouvinte(dados);
                if (resultado instanceof Promise)
                    resultado.catch((erro) => this.#log(`ouvinte falhou: ${erro}`));
            }
            catch (erro) {
                this.#log(`ouvinte falhou: ${erro}`);
            }
        }
    }
    // ---- comandos (o `!tocar` de todo dia)
    /**
     * Registra um comando. O prefixo do canal (`!`) é do servidor: aqui o nome é
     * só `tocar`. Sem `canais`, vale em todos os canais em que o bot pode falar.
     */
    command(nome, opcoesOuFn, talvezFn) {
        const opcoes = typeof opcoesOuFn === "function" ? {} : opcoesOuFn;
        const executar = typeof opcoesOuFn === "function" ? opcoesOuFn : talvezFn;
        if (!executar)
            throw new Error(`O comando ${nome} não tem o que executar.`);
        this.#comandos.push({
            nome: nome.replace(/^[!\/]/, "").toLowerCase(),
            ...(opcoes.descricao ? { descricao: opcoes.descricao } : {}),
            canais: (opcoes.canais ?? []).map((c) => c.toUpperCase()),
            executar,
        });
        // Anunciar aqui e não só no `start()`: registrar comando depois de
        // conectar também precisa aparecer no autocompletar.
        this.#anunciarComandos();
        return this;
    }
    /** O que vai no `identify`: nome e descrição, sem as funções. */
    #anunciarComandos() {
        const anunciados = this.#comandos.map(({ nome, descricao }) => descricao ? { nome, descricao } : { nome });
        // Já conectado: manda a lista nova sem reconectar (o autocompletar do
        // cliente se atualiza na hora).
        if (this.#gateway?.estado === "pronto")
            this.#gateway.agir("comandos", { comandos: anunciados });
        return anunciados;
    }
    /** Nomes registrados (útil num comando `!ajuda`). */
    get comandos() {
        return this.#comandos.map(({ nome, descricao }) => descricao ? { nome, descricao } : { nome });
    }
    #talvezComando(mensagem) {
        if (!mensagem.texto || !mensagem.sala)
            return;
        // O bot não executa os próprios comandos: senão `!eco !eco …` vira laço.
        if (mensagem.autorBot && mensagem.autorId === this.#descoberta?.bot.id)
            return;
        const canal = this.#descoberta?.canais.texto.find((c) => c.code === mensagem.sala);
        if (!canal)
            return;
        const texto = mensagem.texto.trim();
        const prefixo = canal.prefixo;
        // Sem prefixo no canal, o comando é o primeiro token ("tocar x").
        const semPrefixo = prefixo && texto.startsWith(prefixo) ? texto.slice(prefixo.length) : texto;
        if (prefixo && !texto.startsWith(prefixo))
            return;
        const [bruto = "", ...args] = semPrefixo.split(/\s+/);
        const nome = bruto.toLowerCase();
        const comando = this.#comandos.find((c) => c.nome === nome && (c.canais.length === 0 || c.canais.includes(canal.code)));
        if (!comando)
            return;
        const contexto = {
            mensagem,
            canal,
            args,
            resto: semPrefixo.slice(bruto.length).trim(),
            responder: (resposta) => this.enviar(canal.code, resposta),
            apagar: () => this.#http.apagar(canal.code, mensagem.id, this.#sessao?.sessao),
        };
        Promise.resolve(comando.executar(contexto)).catch((erro) => this.#log(`comando ${comando.nome} falhou: ${erro.message}`));
    }
    // ---- mensagens
    /**
     * Manda uma mensagem. Vai pelo HTTP de propósito: a resposta traz o item
     * criado (id, horário), e o gateway já entrega o `message.created` a todos.
     */
    enviar(canal, texto) {
        return this.#http.enviar(canal.toUpperCase(), texto, this.#sessao?.sessao);
    }
    /**
     * Manda áudio como **mensagem de voz** (o item que o cliente mostra como
     * "mensagem de voz" e toca no chat).
     */
    enviarVoz(canal, audio, opcoes = {}) {
        return this.#http.enviarArquivo(canal.toUpperCase(), audio, {
            nome: opcoes.nome ?? "recado.wav",
            mime: opcoes.mime ?? "audio/wav",
            tipo: "voz",
            sessao: this.#sessao?.sessao,
        });
    }
    /** Qualquer outro arquivo (imagem, PDF, áudio como anexo comum). */
    enviarArquivo(canal, conteudo, opcoes = {}) {
        return this.#http.enviarArquivo(canal.toUpperCase(), conteudo, {
            nome: opcoes.nome ?? "arquivo",
            mime: opcoes.mime ?? "application/octet-stream",
            tipo: "arquivo",
            sessao: this.#sessao?.sessao,
        });
    }
    /** Página do histórico (100 itens; `antesDe` para trás). */
    historico(canal, antesDe) {
        return this.#http.historico(canal.toUpperCase(), {
            ...(antesDe ? { antesDe } : {}),
            sessao: this.#sessao?.sessao,
        });
    }
    apagar(canal, id) {
        return this.#http.apagar(canal.toUpperCase(), id, this.#sessao?.sessao);
    }
    /** Reabre só a descoberta (depois de mudar canais no painel). */
    async recarregar() {
        this.#descoberta = await this.#http.descobrir();
        return this.#descoberta;
    }
}
export { ErroDaApi };
//# sourceMappingURL=cliente.js.map