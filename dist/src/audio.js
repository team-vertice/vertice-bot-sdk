/**
 * Começa a tocar e devolve a função que para. Deixe rodando enquanto o bot
 * estiver na sala: parar no meio deixa o par com silêncio, não com erro.
 */
export function tocarTom({ fonte, frequencia = 440, amplitude = 0.2, sampleRate = 48_000, }) {
    const comDados = fonte;
    // 10 ms por bloco: é o tamanho de quadro do RTCAudioSource do wrtc.
    const quadros = Math.round(sampleRate / 100);
    const passo = (2 * Math.PI * frequencia) / sampleRate;
    const limite = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
    let fase = 0;
    const timer = setInterval(() => {
        const amostras = new Int16Array(quadros);
        for (let i = 0; i < quadros; i += 1) {
            amostras[i] = Math.round(Math.sin(fase) * limite);
            fase += passo;
            if (fase > 2 * Math.PI)
                fase -= 2 * Math.PI;
        }
        comDados.onData({
            samples: amostras,
            sampleRate,
            bitsPerSample: 16,
            channelCount: 1,
            numberOfFrames: quadros,
        });
    }, 10);
    // Sem `unref` o processo não morre enquanto o tom toca — e o bot deve poder
    // sair da sala e ainda encerrar limpo.
    timer.unref?.();
    return () => clearInterval(timer);
}
//# sourceMappingURL=audio.js.map