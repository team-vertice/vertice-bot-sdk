// The bot's voice: it is one more peer in the mesh, not a privileged listener.
//
// The layout contract is the same the clients use
// (client/src/lib/webrtc/pares.ts):
//   audio[0] = microphone · audio[1] = broadcast sound · video[0] = screen
// The offerer creates all three transceivers; the answerer reuses the ones from
// the received SDP and forces `sendrecv`. In a crossed offer, the larger id
// ignores the smaller one's offer.
import type { Bot } from "./cliente.js";
import type { ServidorIce, SinalDeVoz } from "./tipos.js";

/**
 * The minimum voice needs from WebRTC — swappable in tests.
 *
 * `criarTransporteWrtc()` provides the Node implementation.
 */
export interface TransporteDeVoz {
  /** Opens one peer connection, configured with the given ICE servers. */
  criarConexao(opcoes: { iceServers: ServidorIce[] }): ConexaoDeVoz;
  /** Creates the PCM source that feeds the published track. */
  criarFonteDeAudio(): FonteDeAudio;
  /**
   * Creates the frame source for the published video track. Optional: a
   * transport that only does audio keeps working, and {@link Voz.transmitir}
   * with an explicit track needs nothing from it.
   */
  criarFonteDeVideo?(): FonteDeVideo;
  /** Closes every connection this transport opened. */
  fechar(): void;
}

/** The slice of `RTCPeerConnection` the mesh actually uses. */
export interface ConexaoDeVoz {
  /** Standard `signalingState` (`stable`, `have-local-offer`, …). */
  signalingState: string;
  /** Local session description, once one has been set. */
  localDescription: { type: string; sdp?: string } | null;
  /** Remote session description, once one has been applied. */
  remoteDescription: { type: string; sdp?: string } | null;
  /** Adds an `audio` or `video` m-line and returns the transceiver. */
  addTransceiver(tipo: "audio" | "video", opcoes?: { direction?: string }): unknown;
  /** Current transceivers, in SDP order. */
  getTransceivers(): {
    direction: string;
    sender: { track: unknown; replaceTrack(track: unknown): Promise<void> };
  }[];
  /** Builds an offer from the current transceivers. */
  createOffer(): Promise<{ type: "offer"; sdp: string }>;
  /** Builds an answer to the current remote offer. */
  createAnswer(): Promise<{ type: "answer"; sdp: string }>;
  /** Applies a local session description. */
  setLocalDescription(descricao: { type: string; sdp?: string }): Promise<void>;
  /** Applies the remote session description. */
  setRemoteDescription(descricao: { type: string; sdp?: string }): Promise<void>;
  /** Adds a remote ICE candidate. */
  addIceCandidate(candidato: unknown): Promise<void>;
  /** Closes the connection and releases its resources. */
  close(): void;
  /** Emits local ICE candidates as they are gathered. */
  onicecandidate: ((evento: { candidate: unknown }) => void) | null;
  /** Emits remote tracks as they arrive. */
  ontrack: ((evento: { track: unknown }) => void) | null;
}

/** Audio source: where the track the bot publishes comes from. */
export interface FonteDeAudio {
  /** Creates the track fed by this source. */
  createTrack(): unknown;
}

/** Video source: where the frames of the published video track come from. */
export interface FonteDeVideo {
  /** Creates the track fed by this source. */
  createTrack(): unknown;
  /** Pushes one I420 frame (the same shape as wrtc's `RTCVideoSource.onFrame`). */
  onFrame?(quadro: {
    /** Frame width in pixels. */
    width: number;
    /** Frame height in pixels. */
    height: number;
    /** I420 planes: `width * height * 1.5` bytes. */
    data: Uint8ClampedArray;
  }): void;
}

/** What {@link Voz} needs to run. */
export interface OpcoesDeVoz {
  /** Runtime that creates peer connections and audio sources. */
  transporte: TransporteDeVoz;
  /**
   * The track the bot publishes. Without it, voice creates one from
   * `transporte.criarFonteDeAudio()` — and you feed that source (see audio.ts).
   */
  track?: unknown;
  /**
   * Video track the bot publishes from the first offer (screen or generated
   * frames). Without it the video m-line stays open and silent.
   */
  trackDeVideo?: unknown;
  /**
   * Kept for API compatibility. By contract a bot does not receive media
   * (people's microphone, screen audio or screen), so this is never called:
   * the bot publishes (`audio[0]`, `video[0]`) and listens to nothing.
   */
  aoReceberTrack?: (peerId: string, track: unknown) => void;
  /** Diagnostic sink. */
  log?: (mensagem: string) => void;
}

/** Result of a successful {@link Voz.entrar}. */
export interface EntradaNaVoz {
  /** Channel code the bot joined. */
  code: string;
  /** Channel name. */
  nome: string;
  /** The bot's id in the room (it settles the crossed offer). */
  eu: string;
  /** Peers that were already in the room. */
  peers: { id: string; nome: string; bot?: boolean }[];
}

/** How long {@link Voz.entrar} waits for the server's `voice.joined`. */
const ESPERA_DA_ENTRADA_MS = 15_000;

/**
 * Direção das m-lines do bot — a política de mídia do contrato:
 *
 * | m-line | bot envia | bot recebe |
 * | --- | --- | --- |
 * | `audio[0]` microfone | sim (`sendonly`) | **nunca** |
 * | `audio[1]` som da tela | não (`inactive`) | **nunca** |
 * | `video[0]` tela | quando transmite | **nunca** |
 *
 * O bot é surdo e cego por contrato: quem dita isso é a direção que ele põe no
 * SDP (oferta e resposta), e o par ajusta o outro lado. Sem `recvonly` em
 * nenhuma m-line, o navegador de quem compartilha não manda nada para ele.
 */
const DIRECAO_DO_MIC = "sendonly";
const DIRECAO_DO_SOM_DA_TELA = "inactive";
const DIRECAO_DO_VIDEO = "inactive";

/** Direção do vídeo conforme o bot esteja transmitindo ou não. */
const direcaoDoVideo = (transmitindo: boolean): "sendonly" | "inactive" =>
  transmitindo ? "sendonly" : DIRECAO_DO_VIDEO;

/** Aplica a política nas três m-lines (na ordem fixa do layout). */
const aplicarPolitica = (conexao: ConexaoDeVoz, transmitindo: boolean): void => {
  const [mic, som, video] = conexao.getTransceivers();
  if (mic) mic.direction = DIRECAO_DO_MIC;
  if (som) som.direction = DIRECAO_DO_SOM_DA_TELA;
  if (video) video.direction = direcaoDoVideo(transmitindo);
};


/**
 * Voice client for a {@link Bot}.
 *
 * The bot is one more peer in the mesh: it offers to peers that are already in
 * the room, answers offers, exchanges ICE candidates and publishes one audio
 * track — plus video on the same `video[0]` m-line the clients use for the
 * screen, when {@link transmitir} is called. Create it once, before
 * `bot.start()`, so the listeners are in place when `voice.joined` arrives.
 *
 * @example
 * ```ts
 * const transporte = await criarTransporteWrtc();
 * const voz = new Voz(bot, { transporte });
 * await bot.start();
 * await voz.entrar("PATIO");
 * ```
 */
export class Voz {
  readonly #bot: Bot;
  readonly #opcoes: OpcoesDeVoz;
  readonly #conexoes = new Map<string, ConexaoDeVoz>();
  /** ICE candidates that arrived before the remote description (per peer). */
  readonly #candidatos = new Map<string, unknown[]>();
  readonly #log: (mensagem: string) => void;
  #eu: string | null = null;
  #canal: string | null = null;
  #track: unknown = null;
  #fonte: FonteDeAudio | null = null;
  #video: unknown = null;
  #fonteDeVideo: FonteDeVideo | null = null;
  #pendente: {
    resolver: (entrada: EntradaNaVoz) => void;
    rejeitar: (erro: Error) => void;
    prazo: ReturnType<typeof setTimeout>;
  } | null = null;

  /**
   * Wires the voice client to a bot.
   *
   * It subscribes to the voice events right away, so the instance must exist
   * before the bot starts.
   *
   * @param bot Bot whose gateway carries the signaling.
   * @param opcoes Transport, optional track and logging.
   */
  constructor(bot: Bot, opcoes: OpcoesDeVoz) {
    this.#bot = bot;
    this.#opcoes = opcoes;
    this.#log = opcoes.log ?? (() => {});
    this.#track = opcoes.track ?? null;
    this.#video = opcoes.trackDeVideo ?? null;

    bot.on("voice.joined", (entrada) => {
      this.#eu = entrada.eu;
      this.#canal = entrada.code;
      this.#log(`voz: em ${entrada.code} com ${entrada.peers.length} par(es)`);
      this.#concluirEntrada(entrada);
      // O servidor zera a presença ao entrar: se o vídeo já estava publicado,
      // anuncia de novo — sem isso o cliente recebe a track e não abre o painel.
      if (this.#video) this.#anunciarTransmissao(true);
      for (const peer of entrada.peers) void this.#oferecer(peer.id);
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
      this.#candidatos.delete(id);
    });
    bot.on("voice.signal", ({ de, signal }) => {
      void this.#aoSinal(de, signal);
    });
    bot.on("error", ({ codigo, mensagem }) => {
      if (codigo === "canal" || codigo === "voz") this.#falharEntrada(mensagem);
    });
    // Reconnecting takes a new seat on the server: the previous room is released
    // in the gateway's `aoFechar` and `voice.left` never arrives (the socket
    // died). Without releasing the room here, the bot would believe it is
    // somewhere it is not, and `entrar` would answer "already in …" forever.
    bot.aoMudarEstado((estado) => {
      if (estado !== "reconectando" && estado !== "encerrado" && estado !== "recusado")
        return;
      this.#canal = null;
      this.#fecharTodas();
      this.#falharEntrada("A conexão com o gateway caiu: a voz foi encerrada.");
    });
  }

  /** Channel the bot is in (`null` = not in voice). */
  get canal(): string | null {
    return this.#canal;
  }

  /** The published track; created on demand when it was not passed in the options. */
  get track(): unknown {
    if (!this.#track) {
      this.#fonte ??= this.#opcoes.transporte.criarFonteDeAudio();
      this.#track = this.#fonte.createTrack();
    }
    return this.#track;
  }

  /** The published video track (`null` = not transmitting). */
  get video(): unknown {
    return this.#video;
  }

  /**
   * The frame source of the published video track, created on first use.
   *
   * @throws {Error} When the transport has no video support.
   */
  get fonteDeVideo(): FonteDeVideo {
    if (this.#fonteDeVideo) return this.#fonteDeVideo;
    const fonte = this.#opcoes.transporte.criarFonteDeVideo?.();
    if (!fonte)
      throw new Error(
        "Este transporte não faz vídeo: use `criarTransporteWrtc()` ou passe `trackDeVideo`.",
      );
    this.#fonteDeVideo = fonte;
    return fonte;
  }

  /**
   * Joins a voice channel and offers to everyone already there.
   *
   * A new call supersedes one still waiting for `voice.joined`: the previous
   * promise is rejected instead of being abandoned — its timer would otherwise
   * clear the new attempt and leave the second caller hanging.
   *
   * @param code Channel code (case-insensitive).
   * @returns The room information, once the server confirms the join.
   * @throws {Error} When the server rejects the join, does not confirm it within
   * {@link ESPERA_DA_ENTRADA_MS}, or a newer `entrar()` was called first.
   */
  async entrar(code: string): Promise<EntradaNaVoz> {
    this.#falharEntrada("Outra entrada na voz foi pedida antes desta.");
    const promessa = new Promise<EntradaNaVoz>((resolver, rejeitar) => {
      const prazo = setTimeout(() => {
        this.#pendente = null;
        rejeitar(new Error("O servidor não confirmou a entrada na voz."));
      }, ESPERA_DA_ENTRADA_MS);
      prazo.unref?.();
      this.#pendente = { resolver, rejeitar, prazo };
    });
    try {
      this.#bot.agir("voz.entrar", { code: code.toUpperCase() });
    } catch (erro) {
      // With no gateway connected there is nothing to wait for: fail now
      // instead of leaving the caller hanging until the timeout.
      this.#falharEntrada(erro instanceof Error ? erro.message : String(erro));
    }
    return promessa;
  }

  /** Leaves the voice room, if the bot is in one. */
  sair(): void {
    if (this.#canal) this.#bot.agir("voz.sair");
  }

  /**
   * Publishes video, or stops publishing it with `null`.
   *
   * The video m-line already exists in the mesh: this swaps the track on it and
   * renegotiates with every peer. The presence announcement goes with it — the
   * client only opens the video panel when the presença says so (a track alone
   * is not enough), which is why the server needs `voz.presenca`.
   *
   * @param track Video track to publish, or `null` to stop.
   */
  async transmitir(track: unknown | null): Promise<void> {
    this.#video = track ?? null;
    if (this.#canal) this.#anunciarTransmissao(Boolean(this.#video));
    for (const [peerId, conexao] of this.#conexoes)
      await this.#aplicarVideo(peerId, conexao);
  }

  /** Tells the server the bot is (or is not) transmitting, so clients show it. */
  #anunciarTransmissao(transmitindo: boolean): void {
    try {
      this.#bot.agir("voz.presenca", { transmitindo });
    } catch (erro) {
      this.#log(`voz: presença de transmissão falhou: ${mensagemDe(erro)}`);
    }
  }

  /**
   * Swaps the video track of one connection and renegotiates when it changed.
   *
   * @param peerId Peer the connection belongs to.
   * @param conexao The peer connection.
   */
  async #aplicarVideo(peerId: string, conexao: ConexaoDeVoz): Promise<void> {
    try {
      if (!(await this.#trocarVideo(conexao))) return;
      await this.#renegociar(peerId, conexao);
    } catch (erro) {
      this.#log(`voz: vídeo para ${peerId} falhou: ${mensagemDe(erro)}`);
    }
  }

  /**
   * Puts the current video track on the video transceiver (index 2 by layout).
   *
   * @param conexao The peer connection.
   * @returns `true` when the track changed (so the SDP needs a new round).
   */
  async #trocarVideo(conexao: ConexaoDeVoz): Promise<boolean> {
    const transceiver = conexao.getTransceivers()[2];
    if (!transceiver) return false;
    // `sendonly` quando transmite, `inactive` quando não: o wrtc mantém o msid
    // depois de um `replaceTrack(null)` e seguiria mandando o último quadro, e
    // `inactive` cala de vez. O bot nunca põe `recvonly` — ele não assiste.
    const desejada = direcaoDoVideo(Boolean(this.#video));
    const mesma = mesmaTrack(transceiver.sender.track, this.#video);
    const mesmaDirecao = desejada === null || transceiver.direction === desejada;
    if (mesma && mesmaDirecao) return false;
    if (!mesma) await transceiver.sender.replaceTrack(this.#video);
    if (!mesmaDirecao) transceiver.direction = desejada;
    return true;
  }

  /**
   * Applies the ICE candidates that arrived before the remote description.
   *
   * @param peerId Peer the candidates came from.
   * @param conexao The peer connection, already carrying a remote description.
   */
  async #despejarCandidatos(peerId: string, conexao: ConexaoDeVoz): Promise<void> {
    const fila = this.#candidatos.get(peerId);
    if (!fila?.length) return;
    this.#candidatos.delete(peerId);
    for (const candidato of fila) {
      try {
        await conexao.addIceCandidate(candidato);
      } catch (erro) {
        this.#log(`voz: candidato de ${peerId} recusado: ${mensagemDe(erro)}`);
      }
    }
  }

  /**
   * Re-offers to one peer. Outside `stable` a negotiation is already running:
   * the answer hooks call this again, so the change is not lost — and never
   * stomps the offer in flight.
   *
   * @param peerId Peer to offer to.
   * @param conexao The peer connection.
   */
  async #renegociar(peerId: string, conexao: ConexaoDeVoz): Promise<void> {
    if (conexao.signalingState !== "stable") return;
    const oferta = await conexao.createOffer();
    await conexao.setLocalDescription(oferta);
    this.#enviarSdp(peerId, "offer", oferta.sdp);
  }

  /**
   * Resolves a pending {@link entrar} call with the room information.
   *
   * @param entrada Data from the `voice.joined` event.
   */
  #concluirEntrada(entrada: EntradaNaVoz): void {
    const pendente = this.#pendente;
    if (!pendente) return;
    this.#pendente = null;
    clearTimeout(pendente.prazo);
    pendente.resolver(entrada);
  }

  /**
   * Rejects a pending {@link entrar} call (server refusal, timeout, dropped gateway).
   *
   * @param mensagem Reason shown to the caller.
   */
  #falharEntrada(mensagem: string): void {
    const pendente = this.#pendente;
    if (!pendente) return;
    this.#pendente = null;
    clearTimeout(pendente.prazo);
    pendente.rejeitar(new Error(mensagem));
  }

  /**
   * Returns the peer connection for `peerId`, creating it on first use.
   *
   * The offerer adds the three m-lines up front; the answerer reuses the ones
   * from the received SDP. ICE candidates and remote tracks are wired here.
   *
   * @param peerId Peer id inside the room.
   * @param options Whether this side is the offerer.
   * @returns The existing or newly created connection.
   */
  #conexao(peerId: string, { ofertante }: { ofertante: boolean }): ConexaoDeVoz {
    const existente = this.#conexoes.get(peerId);
    if (existente) return existente;
    const conexao = this.#opcoes.transporte.criarConexao({
      iceServers: this.#bot.iceServers,
    });
    // The offerer creates the three m-lines; the answerer reuses the ones from the SDP.
    // Both sides get the media policy (the bot never receives), so a peer that
    // insists on `sendrecv` still ends up sending nothing.
    if (ofertante)
      for (const tipo of ["audio", "audio", "video"] as const)
        conexao.addTransceiver(tipo, { direction: "inactive" });
    aplicarPolitica(conexao, Boolean(this.#video));
    conexao.onicecandidate = (evento) => {
      if (evento.candidate)
        this.#enviar(peerId, { type: "candidate", candidate: evento.candidate } as SinalDeVoz);
    };
    // Política: o bot não ouve nem assiste ninguém. O `ontrack` dispara mesmo
    // em m-lines que a gente não usa (o navegador cria o receiver antes de ler
    // a direção), então nem repassamos: `aoReceberTrack` continua na API, mas
    // não deve ser chamado — mídia de participantes não chega aqui.
    this.#conexoes.set(peerId, conexao);
    return conexao;
  }

  /**
   * Sends an offer to one peer, publishing the bot's track on the first m-line.
   *
   * @param peerId Peer to negotiate with.
   */
  async #oferecer(peerId: string): Promise<void> {
    try {
      const conexao = this.#conexao(peerId, { ofertante: true });
      const primeiro = conexao.getTransceivers()[0];
      if (primeiro && !primeiro.sender.track)
        await primeiro.sender.replaceTrack(this.track);
      // A primeira oferta já leva o vídeo: o par não precisa de renegociação.
      await this.#trocarVideo(conexao);
      const oferta = await conexao.createOffer();
      await conexao.setLocalDescription(oferta);
      this.#enviarSdp(peerId, "offer", oferta.sdp);
    } catch (erro) {
      this.#log(`voz: oferta para ${peerId} falhou: ${mensagemDe(erro)}`);
    }
  }

  /**
   * Applies an incoming signal: offer, answer or ICE candidate.
   *
   * @param peerId Peer that sent the signal.
   * @param sinal Raw WebRTC signal.
   */
  async #aoSinal(peerId: string, sinal: SinalDeVoz): Promise<void> {
    try {
      if (sinal.type === "offer") return await this.#responder(peerId, sdpDe(sinal));
      if (sinal.type === "answer") {
        const sdp = sdpDe(sinal);
        if (!sdp) return this.#log(`voz: resposta de ${peerId} veio sem SDP`);
        const conexao = this.#conexao(peerId, { ofertante: false });
        await conexao.setRemoteDescription({ type: "answer", sdp });
        await this.#despejarCandidatos(peerId, conexao);
        // A negociação acabou: se o vídeo mudou no meio dela, negocia agora.
        await this.#aplicarVideo(peerId, conexao);
        return;
      }
      if (sinal.type === "candidate" && sinal.candidate) {
        const conexao = this.#conexao(peerId, { ofertante: false });
        // Sem descrição remota o wrtc recusa o candidato: guardar e despejar
        // depois de aplicar a oferta/resposta é o que fecha a malha (o browser
        // do cliente já faz isso sozinho; o wrtc, não).
        if (!conexao.remoteDescription) {
          const fila = this.#candidatos.get(peerId) ?? [];
          fila.push(sinal.candidate);
          this.#candidatos.set(peerId, fila);
          return;
        }
        await conexao.addIceCandidate(sinal.candidate);
      }
    } catch (erro) {
      this.#log(`voz: sinal de ${peerId} falhou: ${mensagemDe(erro)}`);
    }
  }

  /**
   * Answers an offer.
   *
   * In a glare (both sides offered), the larger id ignores the other one's
   * offer — the rule holds on both sides, so nobody ends up with two open
   * negotiations.
   *
   * @param peerId Peer that sent the offer.
   * @param sdp The offer's session description.
   */
  async #responder(peerId: string, sdp: string): Promise<void> {
    if (!sdp) return this.#log(`voz: oferta de ${peerId} veio sem SDP`);
    const conexao = this.#conexao(peerId, { ofertante: false });
    const emDisputa =
      conexao.signalingState === "have-local-offer" &&
      conexao.localDescription?.type === "offer";
    if (emDisputa) {
      if (this.#eu && this.#eu > peerId) return;
      await conexao.setLocalDescription({ type: "rollback" });
    }
    await conexao.setRemoteDescription({ type: "offer", sdp });
    await this.#despejarCandidatos(peerId, conexao);
    // The SDP carries the three m-lines: a política manda nelas (o bot fala e
    // não ouve), e é ela que impede o navegador de mandar áudio para o bot.
    aplicarPolitica(conexao, Boolean(this.#video));
    const primeiro = conexao.getTransceivers()[0];
    if (primeiro && !primeiro.sender.track)
      await primeiro.sender.replaceTrack(this.track);
    await this.#trocarVideo(conexao);
    const resposta = await conexao.createAnswer();
    await conexao.setLocalDescription(resposta);
    this.#enviarSdp(peerId, "answer", resposta.sdp);
  }

  /**
   * Sends an offer/answer with the SDP under **both** names the protocol knows:
   * `sdp` (the bot contract's) and `description` (what the browser client
   * reads). Sending only one left the mesh mute on one side — the symptom was a
   * `setRemoteDescription(undefined)` swallowed by the client, with no error on
   * the bot.
   *
   * @param peerId Destination peer.
   * @param tipo `"offer"` or `"answer"`.
   * @param sdp Session description to send.
   */
  #enviarSdp(peerId: string, tipo: "offer" | "answer", sdp: string): void {
    this.#enviar(peerId, { type: tipo, sdp, description: { type: tipo, sdp } });
  }

  /**
   * Sends a raw signal to a peer through the gateway.
   *
   * @param peerId Destination peer.
   * @param signal Signal payload.
   */
  #enviar(peerId: string, signal: SinalDeVoz): void {
    this.#bot.agir("voice.signal", { para: peerId, signal });
  }

  /** Closes every peer connection the bot currently has open. */
  #fecharTodas(): void {
    for (const conexao of this.#conexoes.values()) conexao.close();
    this.#conexoes.clear();
    this.#candidatos.clear();
  }
}

/**
 * Extracts the SDP from a signal, accepting both the bot's name and the browser
 * client's.
 *
 * @param sinal Incoming signal.
 * @returns The SDP, or `""` when the signal carries none.
 */
const sdpDe = (sinal: SinalDeVoz): string => {
  if (typeof sinal.sdp === "string" && sinal.sdp) return sinal.sdp;
  const descricao = sinal.description;
  return typeof descricao?.sdp === "string" ? descricao.sdp : "";
};

/**
 * Turns any thrown value into a printable message.
 *
 * @param erro Value thrown or rejected.
 * @returns `erro.message` for `Error`s, `String(erro)` otherwise.
 */
const mensagemDe = (erro: unknown): string =>
  erro instanceof Error ? erro.message : String(erro);

/**
 * Are these the same track? `null`/`undefined` only match each other; two tracks
 * match by reference or by id (a transport may hand back a fresh wrapper).
 *
 * @param atual Track currently on the sender.
 * @param desejada Track the bot wants to publish.
 */
const mesmaTrack = (atual: unknown, desejada: unknown): boolean => {
  const a = atual as { id?: string } | null | undefined;
  const b = desejada as { id?: string } | null | undefined;
  if (!a || !b) return !a && !b;
  return a === b || (Boolean(a.id) && a.id === b.id);
};
