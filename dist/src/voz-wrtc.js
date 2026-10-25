let carregado = null;
async function carregarWrtc() {
    if (carregado)
        return carregado;
    try {
        const modulo = (await import("@roamhq/wrtc"));
        carregado = "RTCPeerConnection" in modulo ? modulo : modulo.default;
        return carregado;
    }
    catch (erro) {
        throw new Error("A voz do bot precisa de `@roamhq/wrtc`. Instale com `npm i @roamhq/wrtc` " +
            `no projeto do bot (o texto funciona sem ele). Detalhe: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
}
/** O mesmo formato de `RTCPeerConnection` que o navegador usa. */
export async function criarTransporteWrtc() {
    const wrtc = await carregarWrtc();
    const abertas = new Set();
    return {
        criarConexao({ iceServers }) {
            const conexao = new wrtc.RTCPeerConnection({
                iceServers: iceServers.map((servidor) => ({
                    urls: servidor.urls,
                    ...(servidor.username ? { username: servidor.username } : {}),
                    ...(servidor.credential ? { credential: servidor.credential } : {}),
                })),
            });
            abertas.add(conexao);
            return conexao;
        },
        criarFonteDeAudio: () => new wrtc.nonstandard.RTCAudioSource(),
        fechar() {
            for (const conexao of abertas)
                conexao.close();
            abertas.clear();
        },
    };
}
//# sourceMappingURL=voz-wrtc.js.map