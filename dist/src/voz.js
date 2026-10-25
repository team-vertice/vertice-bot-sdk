const ESPERA_DA_ENTRADA_MS = 15_000;
export class Voz {
    #bot;
    #opcoes;
    #conexoes = new Map();
    #log;
    #eu = null;
    #canal = null;
    #track = null;
    #fonte = null;
    #pendente = null;
    constructor(bot, opcoes) {
        this.#bot = bot;
        this.#opcoes = opcoes;
        this.#log = opcoes.log ?? (() => { });
        this.#track = opcoes.track ?? null;
        bot.on("voice.joined", (entrada) => {
            this.#eu = entrada.eu;
            this.#canal = entrada.code;
            this.#log(`voz: em ${entrada.code} com ${entrada.peers.length} par(es)`);
            this.#concluirEntrada(entrada);
            for (const peer of entrada.peers)
                void this.#oferecer(peer.id);
        });
        bot.on("voice.left", ({ code, motivo }) => {
            this.#log(`voz: saiu de ${code} (${motivo})`);
            this.#canal = null;
            this.#fecharTodas();
        });
        bot.on("voice.peer.joined", ({ id, nome }) => {
            this.#log(`voz: ${nome} entrou`);
            void this.#oferecer(id);
        });
        bot.on("voice.peer.left", ({ id }) => {
            this.#conexoes.get(id)?.close();
            this.#conexoes.delete(id);
        });
        bot.on("voice.signal", ({ de, signal }) => {
            void this.#aoSinal(de, signal);
        });
        bot.on("error", ({ codigo, mensagem }) => {
            if (codigo === "canal" || codigo === "voz")
                this.#falharEntrada(mensagem);
        });
        // Reconectar abre outra vaga no servidor: a sala anterior é liberada no
        // `aoFechar` do gateway e o `voice.left` não chega mais (o socket morreu).
        // Sem soltar a sala aqui, o bot passaria a achar que está num lugar onde
        // não está, e `entrar` responderia "já estou em …" para sempre.
        bot.aoMudarEstado((estado) => {
            if (estado !== "reconectando" && estado !== "encerrado" && estado !== "recusado")
                return;
            this.#canal = null;
            this.#fecharTodas();
            this.#falharEntrada("A conexão com o gateway caiu: a voz foi encerrada.");
        });
    }
    /** Canal em que o bot está (null = fora da voz). */
    get canal() {
        return this.#canal;
    }
    /** A track publicada; criada sob demanda quando não veio nas opções. */
    get track() {
        if (!this.#track) {
            this.#fonte ??= this.#opcoes.transporte.criarFonteDeAudio();
            this.#track = this.#fonte.createTrack();
        }
        return this.#track;
    }
    /** Entra no canal e oferece para quem já está lá. */
    async entrar(code) {
        const promessa = new Promise((resolver, rejeitar) => {
            const prazo = setTimeout(() => {
                this.#pendente = null;
                rejeitar(new Error("O servidor não confirmou a entrada na voz."));
            }, ESPERA_DA_ENTRADA_MS);
            prazo.unref?.();
            this.#pendente = { resolver, rejeitar, prazo };
        });
        try {
            this.#bot.agir("voz.entrar", { code: code.toUpperCase() });
        }
        catch (erro) {
            // Sem gateway conectado não há o que esperar: recusa agora, em vez de
            // deixar quem chamou pendurado no prazo.
            this.#falharEntrada(erro instanceof Error ? erro.message : String(erro));
        }
        return promessa;
    }
    sair() {
        if (this.#canal)
            this.#bot.agir("voz.sair");
    }
    #concluirEntrada(entrada) {
        const pendente = this.#pendente;
        if (!pendente)
            return;
        this.#pendente = null;
        clearTimeout(pendente.prazo);
        pendente.resolver(entrada);
    }
    #falharEntrada(mensagem) {
        const pendente = this.#pendente;
        if (!pendente)
            return;
        this.#pendente = null;
        clearTimeout(pendente.prazo);
        pendente.rejeitar(new Error(mensagem));
    }
    #conexao(peerId, { ofertante }) {
        const existente = this.#conexoes.get(peerId);
        if (existente)
            return existente;
        const conexao = this.#opcoes.transporte.criarConexao({
            iceServers: this.#bot.iceServers,
        });
        // Quem oferta cria as três m-lines; quem responde aproveita as do SDP.
        if (ofertante)
            for (const tipo of ["audio", "audio", "video"])
                conexao.addTransceiver(tipo, { direction: "sendrecv" });
        conexao.onicecandidate = (evento) => {
            if (evento.candidate)
                this.#enviar(peerId, { type: "candidate", candidate: evento.candidate });
        };
        conexao.ontrack = (evento) => this.#opcoes.aoReceberTrack?.(peerId, evento.track);
        this.#conexoes.set(peerId, conexao);
        return conexao;
    }
    async #oferecer(peerId) {
        try {
            const conexao = this.#conexao(peerId, { ofertante: true });
            const primeiro = conexao.getTransceivers()[0];
            if (primeiro && !primeiro.sender.track)
                await primeiro.sender.replaceTrack(this.track);
            const oferta = await conexao.createOffer();
            await conexao.setLocalDescription(oferta);
            this.#enviarSdp(peerId, "offer", oferta.sdp);
        }
        catch (erro) {
            this.#log(`voz: oferta para ${peerId} falhou: ${mensagemDe(erro)}`);
        }
    }
    async #aoSinal(peerId, sinal) {
        try {
            if (sinal.type === "offer")
                return await this.#responder(peerId, sdpDe(sinal));
            if (sinal.type === "answer") {
                const sdp = sdpDe(sinal);
                if (!sdp)
                    return this.#log(`voz: resposta de ${peerId} veio sem SDP`);
                const conexao = this.#conexao(peerId, { ofertante: false });
                await conexao.setRemoteDescription({ type: "answer", sdp });
                return;
            }
            if (sinal.type === "candidate" && sinal.candidate) {
                const conexao = this.#conexao(peerId, { ofertante: false });
                await conexao.addIceCandidate(sinal.candidate);
            }
        }
        catch (erro) {
            this.#log(`voz: sinal de ${peerId} falhou: ${mensagemDe(erro)}`);
        }
    }
    /**
     * Responde uma oferta. Em disputa (nós também ofertamos), quem tem o id maior
     * ignora a oferta do outro — a regra vale dos dois lados, então ninguém fica
     * com duas negociações abertas.
     */
    async #responder(peerId, sdp) {
        if (!sdp)
            return this.#log(`voz: oferta de ${peerId} veio sem SDP`);
        const conexao = this.#conexao(peerId, { ofertante: false });
        const emDisputa = conexao.signalingState === "have-local-offer" &&
            conexao.localDescription?.type === "offer";
        if (emDisputa) {
            if (this.#eu && this.#eu > peerId)
                return;
            await conexao.setLocalDescription({ type: "rollback" });
        }
        await conexao.setRemoteDescription({ type: "offer", sdp });
        // O SDP traz as três m-lines; forçar `sendrecv` é o que deixa o bot falar
        // mesmo quando a oferta veio com `recvonly`.
        for (const transceiver of conexao.getTransceivers())
            transceiver.direction = "sendrecv";
        const primeiro = conexao.getTransceivers()[0];
        if (primeiro && !primeiro.sender.track)
            await primeiro.sender.replaceTrack(this.track);
        const resposta = await conexao.createAnswer();
        await conexao.setLocalDescription(resposta);
        this.#enviarSdp(peerId, "answer", resposta.sdp);
    }
    /**
     * Oferta/resposta com o SDP nos **dois** nomes que o protocolo conhece:
     * `sdp` (o do contrato do bot) e `description` (o que o cliente do navegador
     * lê). Mandar só um deles deixava a malha muda de um lado — e o sintoma era
     * um `setRemoteDescription(undefined) engolido pelo cliente, sem erro no bot.
     */
    #enviarSdp(peerId, tipo, sdp) {
        this.#enviar(peerId, { type: tipo, sdp, description: { type: tipo, sdp } });
    }
    #enviar(peerId, signal) {
        this.#bot.agir("voice.signal", { para: peerId, signal });
    }
    #fecharTodas() {
        for (const conexao of this.#conexoes.values())
            conexao.close();
        this.#conexoes.clear();
    }
}
/** SDP de um sinal, aceitando o nome do bot e o do cliente do navegador. */
const sdpDe = (sinal) => {
    if (typeof sinal.sdp === "string" && sinal.sdp)
        return sinal.sdp;
    const descricao = sinal.description;
    return typeof descricao?.sdp === "string" ? descricao.sdp : "";
};
const mensagemDe = (erro) => erro instanceof Error ? erro.message : String(erro);
//# sourceMappingURL=voz.js.map