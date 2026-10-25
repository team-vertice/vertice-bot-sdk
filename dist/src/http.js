export class ErroDaApi extends Error {
    status;
    codigo;
    constructor(mensagem, status, codigo = null) {
        super(mensagem);
        this.status = status;
        this.codigo = codigo;
        this.name = "ErroDaApi";
    }
}
const SEM_BARRA = /\/+$/;
export class Http {
    #base;
    #token;
    #fetch;
    constructor({ baseUrl = "http://localhost:8080", token, fetch: buscar }) {
        if (!token)
            throw new Error("Falta o token do bot (o `vtb_…` do painel).");
        this.#base = baseUrl.replace(SEM_BARRA, "");
        this.#token = token;
        this.#fetch = buscar ?? globalThis.fetch;
    }
    async #pedir(caminho, { metodo = "GET", sessao, corpo, } = {}) {
        const cabecalhos = {
            Accept: "application/json",
            // O token vale sempre; a sessão só quando já se tem uma em mãos.
            Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
        };
        let envio;
        if (corpo !== undefined) {
            cabecalhos["Content-Type"] = "application/json";
            envio = JSON.stringify(corpo);
        }
        const resposta = await this.#fetch(this.#base + caminho, {
            method: metodo,
            headers: cabecalhos,
            body: envio,
        });
        const texto = await resposta.text();
        let dados = null;
        try {
            dados = texto ? JSON.parse(texto) : null;
        }
        catch {
            dados = null;
        }
        if (!resposta.ok) {
            const erro = (dados ?? {});
            throw new ErroDaApi(erro.erro ?? `O servidor respondeu ${resposta.status}.`, resposta.status, erro.codigo ?? null);
        }
        return dados;
    }
    /** Tudo o que este bot pode fazer, do jeito que o servidor configurou. */
    descobrir() {
        return this.#pedir("/api/bots/gateway");
    }
    /** Token → sessão curta (15 min). O SDK renova sozinho antes de vencer. */
    abrirSessao() {
        return this.#pedir("/api/bots/session", { metodo: "POST" });
    }
    /** Manda uma mensagem pelo HTTP (o gateway faz o mesmo por WebSocket). */
    async enviar(code, texto, sessao) {
        const resposta = await this.#pedir(`/api/bots/channels/${encodeURIComponent(code)}/messages`, { metodo: "POST", sessao, corpo: { content: texto } });
        return resposta.mensagem;
    }
    historico(code, { antesDe, sessao } = {}) {
        const consulta = antesDe ? `?antesDe=${antesDe}` : "";
        return this.#pedir(`/api/bots/channels/${encodeURIComponent(code)}/messages${consulta}`, { sessao });
    }
    /**
     * Arquivo (ou áudio de voz) num canal: o corpo vai cru, com o tipo no
     * cabeçalho — o mesmo caminho do upload do chat, sem multipart.
     */
    async enviarArquivo(code, corpo, { nome = "arquivo", mime = "application/octet-stream", tipo = "arquivo", sessao, } = {}) {
        const resposta = await this.#fetch(`${this.#base}/api/bots/channels/${encodeURIComponent(code)}/messages`, {
            method: "POST",
            headers: {
                Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
                "Content-Type": mime,
                // O servidor desfaz o percentual: nome com acento passa inteiro.
                "X-Vertice-Nome": encodeURIComponent(nome),
                "X-Vertice-Tipo": tipo,
            },
            body: corpo,
        });
        const texto = await resposta.text();
        const dados = (() => {
            try {
                return JSON.parse(texto);
            }
            catch {
                return {};
            }
        })();
        if (!resposta.ok || !dados.mensagem)
            throw new ErroDaApi(dados.erro ?? `O servidor respondeu ${resposta.status}.`, resposta.status, dados.codigo ?? null);
        return dados.mensagem;
    }
    /** Só o que o próprio bot escreveu (o servidor recusa o resto). */
    async apagar(code, id, sessao) {
        await this.#pedir(`/api/bots/messages/${encodeURIComponent(id)}?canal=${encodeURIComponent(code)}`, { metodo: "DELETE", sessao });
    }
    /** Intents que o servidor liberou, para quem quer conferir antes de conectar. */
    async intents() {
        return (await this.descobrir()).intents;
    }
}
//# sourceMappingURL=http.js.map