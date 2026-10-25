const ABERTO = 1;
const SEM_SINAL_MS = 90_000;
/** Códigos em que tentar de novo não adianta: o servidor recusou o bot. */
const DEFINITIVOS = new Set([4001, 4003, 4005]);
/** Outra conexão assumiu este bot: reconectar seria brigar por ele. */
const OUTRA_CONEXAO = 4000;
/** Sessão encerrada (token girado, bot desativado): não volta sozinho. */
const SESSAO_ENCERRADA = 4009;
/** Sessão vencida: renova o token e volta. */
const SESSAO_EXPIRADA = 4002;
export class Gateway {
    opcoes;
    #ws = null;
    #sessao = null;
    #seq = 0;
    #batida = null;
    #vigia = null;
    #recuo = null;
    #tentativa = 0;
    #encerrado = false;
    #estado = "conectando";
    constructor(opcoes) {
        this.opcoes = opcoes;
    }
    get estado() {
        return this.#estado;
    }
    get sessaoAtual() {
        return this.#sessao;
    }
    /** Abre e resolve quando o `ready` chega (identificado, de fato). */
    conectar() {
        this.#encerrado = false;
        return this.#abrir();
    }
    async #abrir() {
        this.#mudar("conectando");
        const sessao = await this.opcoes.sessao();
        this.#sessao = sessao;
        return new Promise((resolver, rejeitar) => {
            let concluido = false;
            const falhar = (erro) => {
                if (concluido)
                    return;
                concluido = true;
                rejeitar(erro);
            };
            let ws;
            try {
                ws = new WebSocket(this.opcoes.url);
            }
            catch (erro) {
                falhar(erro instanceof Error ? erro : new Error(String(erro)));
                return;
            }
            this.#ws = ws;
            ws.addEventListener("error", () => falhar(new Error("não consegui abrir o gateway")));
            ws.addEventListener("message", (evento) => {
                const envelope = this.#ler(evento);
                if (!envelope)
                    return;
                this.#armarVigia();
                // hello: agora sim dá para identificar (ou retomar, se já houve seq).
                if (envelope.op === 10) {
                    this.#identificar(ws, sessao);
                    return;
                }
                this.#receber(envelope, () => {
                    if (concluido)
                        return;
                    concluido = true;
                    resolver();
                });
            });
            ws.addEventListener("close", (evento) => {
                this.#aoFechar(evento.code, evento.reason);
                if (this.#encerrado)
                    falhar(new Error("gateway encerrado"));
            });
        });
    }
    #identificar(ws, sessao) {
        const comandos = this.opcoes.comandos ?? [];
        const envelope = this.#seq > 0
            ? { op: 6, d: { sessao: sessao.sessao, seq: this.#seq, comandos } }
            : {
                op: 2,
                d: { sessao: sessao.sessao, intents: this.opcoes.intents, comandos },
            };
        ws.send(JSON.stringify(envelope));
    }
    #ler(evento) {
        try {
            const bruto = typeof evento.data === "string" ? evento.data : String(evento.data);
            const envelope = JSON.parse(bruto);
            return typeof envelope?.op === "number" ? envelope : null;
        }
        catch {
            return null;
        }
    }
    /** op 0 = dispatch; 11 = batimento respondido. O resto não interessa aqui. */
    #receber(envelope, aoPronto) {
        if (envelope.op === 11)
            return;
        if (envelope.op !== 0 || !envelope.t)
            return;
        if (typeof envelope.s === "number")
            this.#seq = envelope.s;
        if (envelope.t === "ready") {
            this.#tentativa = 0;
            this.#mudar("pronto");
            this.#bater();
            aoPronto();
        }
        this.opcoes.aoEvento(envelope.t, envelope.d);
    }
    /** Manda uma ação (op 4). Sem conexão, é erro de quem chamou. */
    agir(tipo, dados = {}) {
        const ws = this.#ws;
        if (!ws || ws.readyState !== ABERTO)
            throw new Error("O gateway não está conectado.");
        ws.send(JSON.stringify({ op: 4, d: { tipo, ...dados } }));
    }
    /** Fecha de propósito: não reconecta. */
    fechar(codigo = 1000, motivo = "pedido do bot") {
        this.#encerrado = true;
        this.#limpar();
        try {
            this.#ws?.close(codigo, motivo);
        }
        catch {
            /* já estava fechando */
        }
        this.#ws = null;
        this.#mudar("encerrado");
    }
    #mudar(estado, detalhe) {
        this.#estado = estado;
        this.opcoes.aoEstado?.(estado, detalhe);
        if (detalhe)
            this.opcoes.log?.(`[${estado}] ${detalhe}`);
    }
    #bater() {
        if (this.#batida)
            clearInterval(this.#batida);
        this.#batida = setInterval(() => {
            const ws = this.#ws;
            if (!ws || ws.readyState !== ABERTO)
                return;
            ws.send(JSON.stringify({ op: 1, d: this.#seq }));
        }, this.opcoes.heartbeatMs);
        this.#batida.unref?.();
    }
    /**
     * Sem nada do servidor por mais de 90 s, a conexão morreu calada (proxy, NAT).
     * Derruba para reconectar: é o mesmo prazo que o servidor usa.
     */
    #armarVigia() {
        if (this.#vigia)
            clearTimeout(this.#vigia);
        this.#vigia = setTimeout(() => {
            if (this.#estado === "encerrado")
                return;
            this.opcoes.log?.("sem sinal do servidor; reconectando");
            try {
                this.#ws?.close(4000, "sem sinal");
            }
            catch {
                /* já caiu */
            }
        }, SEM_SINAL_MS);
        this.#vigia.unref?.();
    }
    /** O que fazer quando o socket fecha: decidir entre voltar e parar. */
    #aoFechar(codigo, motivo) {
        this.#limpar();
        this.#ws = null;
        if (this.#encerrado)
            return;
        if (DEFINITIVOS.has(codigo)) {
            this.#mudar("recusado", `${codigo}: ${motivo}`);
            this.#encerrado = true;
            return;
        }
        if (codigo === OUTRA_CONEXAO) {
            this.#mudar("recusado", "outra conexão assumiu este bot");
            this.#encerrado = true;
            return;
        }
        if (codigo === SESSAO_ENCERRADA) {
            this.#mudar("recusado", "a sessão foi encerrada (token girado ou bot desativado)");
            this.#encerrado = true;
            return;
        }
        // 4002 (sessão vencida) e queda de rede: renova a sessão e volta.
        this.#tentativa += 1;
        const espera = Math.min(30_000, 500 * 2 ** Math.min(this.#tentativa, 6));
        this.#mudar("reconectando", `${codigo || "sem código"}: volta em ${espera} ms (tentativa ${this.#tentativa})`);
        this.#recuo = setTimeout(() => {
            if (this.#encerrado)
                return;
            // Na sessão vencida o `sessao()` do cliente já pede outra ao servidor.
            this.#abrir().catch((erro) => this.#mudar("reconectando", `falhou: ${erro.message}`));
        }, espera);
        this.#recuo.unref?.();
    }
    #limpar() {
        if (this.#batida)
            clearInterval(this.#batida);
        if (this.#vigia)
            clearTimeout(this.#vigia);
        if (this.#recuo)
            clearTimeout(this.#recuo);
        this.#batida = null;
        this.#vigia = null;
        this.#recuo = null;
    }
}
//# sourceMappingURL=gateway.js.map