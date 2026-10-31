// The bot's voice: it is one more peer in the mesh, not a privileged listener.
//
// The layout contract is the same the clients use
// (client/src/lib/webrtc/pares.ts):
//   audio[0] = microphone · audio[1] = broadcast sound · video[0] = screen
// The offerer creates all three transceivers; the answerer reuses the ones from
// the received SDP and forces `sendrecv`. In a crossed offer, the larger id
// ignores the smaller one's offer.
import type { Bot } from "./client.js";
import type { IceServer, VoiceSignal } from "./types.js";

/**
 * The minimum voice needs from WebRTC — swappable in tests.
 *
 * `createWeriftTransport()` provides the Node implementation.
 */
export interface VoiceTransport {
  /** Opens one peer connection, configured with the given ICE servers. */
  createConnection(options: { iceServers: IceServer[] }): VoiceConnection;
  /** Creates the PCM source that feeds the published track. */
  createAudioSource(): AudioSource;
  /**
   * Creates the frame source for the published video track. Optional: a
   * transport that only does audio keeps working, and {@link Voice.publish}
   * with an explicit track needs nothing from it.
   */
  createVideoSource?(): VideoSource;
  /** Closes every connection this transport opened. */
  close(): void;
}

/** The slice of `RTCPeerConnection` the mesh actually uses. */
export interface VoiceConnection {
  /** Standard `signalingState` (`stable`, `have-local-offer`, …). */
  signalingState: string;
  /** Local session description, once one has been set. */
  localDescription: { type: string; sdp?: string } | null;
  /** Remote session description, once one has been applied. */
  remoteDescription: { type: string; sdp?: string } | null;
  /** Adds an `audio` or `video` m-line and returns the transceiver. */
  addTransceiver(
    kind: "audio" | "video",
    options?: { direction?: string },
  ): unknown;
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
  setLocalDescription(description: {
    type: string;
    sdp?: string;
  }): Promise<void>;
  /** Applies the remote session description. */
  setRemoteDescription(description: {
    type: string;
    sdp?: string;
  }): Promise<void>;
  /** Adds a remote ICE candidate. */
  addIceCandidate(candidate: unknown): Promise<void>;
  /** Closes the connection and releases its resources. */
  close(): void;
  /** Emits local ICE candidates as they are gathered. */
  onicecandidate: ((event: { candidate: unknown }) => void) | null;
  /** Emits remote tracks as they arrive. */
  ontrack: ((event: { track: unknown }) => void) | null;
}

/** Audio source: where the track the bot publishes comes from. */
export interface AudioSource {
  /** Creates the track fed by this source. */
  createTrack(): unknown;
}

/** Video source: where the frames of the published video track come from. */
export interface VideoSource {
  /** Creates the track fed by this source. */
  createTrack(): unknown;
  /** Pushes one I420 frame (the same shape as this transport's
   *   {@link VideoSource.onFrame}). */
  onFrame?(frame: {
    /** Frame width in pixels. */
    width: number;
    /** Frame height in pixels. */
    height: number;
    /** I420 planes: `width * height * 1.5` bytes. */
    data: Uint8ClampedArray;
  }): void;
}

/** What {@link Voice} needs to run. */
export interface VoiceOptions {
  /** Runtime that creates peer connections and audio sources. */
  transport: VoiceTransport;
  /**
   * The track the bot publishes. Without it, voice creates one from
   * `transport.createAudioSource()` — and you feed that source (see audio.ts).
   */
  track?: unknown;
  /**
   * Video track the bot publishes from the first offer (screen or generated
   * frames). Without it the video m-line stays open and silent.
   */
  videoTrack?: unknown;
  /**
   * Kept for API compatibility. By contract a bot does not receive media
   * (people's microphone, screen audio or screen), so this is never called:
   * the bot publishes (`audio[0]`, `video[0]`) and listens to nothing.
   */
  onTrackReceived?: (peerId: string, track: unknown) => void;
  /** Diagnostic sink. */
  log?: (message: string) => void;
}

/** Result of a successful {@link Voice.join}. */
export interface VoiceEntry {
  /** Channel code the bot joined. */
  code: string;
  /** Channel name. */
  nome: string;
  /** The bot's id in the room (it settles the crossed offer). */
  eu: string;
  /** Peers that were already in the room. */
  peers: { id: string; nome: string; bot?: boolean }[];
}

/** How long {@link Voice.join} waits for the server's `voice.joined`. */
const JOIN_TIMEOUT_MS = 15_000;

/**
 * Direction of the bot's m-lines — the contract's media policy:
 *
 * | m-line | bot sends | bot receives |
 * | --- | --- | --- |
 * | `audio[0]` microphone | yes (`sendonly`) | **never** |
 * | `audio[1]` screen sound | no (`inactive`) | **never** |
 * | `video[0]` screen | while publishing | **never** |
 *
 * The bot is deaf and blind by contract: what dictates that is the direction it
 * puts in the SDP (offer and answer), and the peer adjusts the other side.
 * Without `recvonly` on any m-line, the browser of whoever shares sends nothing
 * to it.
 */
const MIC_DIRECTION = "sendonly";
const SCREEN_AUDIO_DIRECTION = "inactive";
const VIDEO_DIRECTION = "inactive";

/** Video direction depending on whether the bot is publishing or not. */
const videoDirection = (publishing: boolean): "sendonly" | "inactive" =>
  publishing ? "sendonly" : VIDEO_DIRECTION;

/** Applies the policy to the three m-lines (in the fixed layout order). */
const applyPolicy = (
  connection: VoiceConnection,
  publishing: boolean,
): void => {
  const [mic, sound, video] = connection.getTransceivers();
  if (mic) mic.direction = MIC_DIRECTION;
  if (sound) sound.direction = SCREEN_AUDIO_DIRECTION;
  if (video) video.direction = videoDirection(publishing);
};

/**
 * Voice client for a {@link Bot}.
 *
 * The bot is one more peer in the mesh: it offers to peers that are already in
 * the room, answers offers, exchanges ICE candidates and publishes one audio
 * track — plus video on the same `video[0]` m-line the clients use for the
 * screen, when {@link publish} is called. Create it once, before
 * `bot.start()`, so the listeners are in place when `voice.joined` arrives.
 *
 * @example
 * ```ts
 * const transport = await createWeriftTransport();
 * const voice = new Voice(bot, { transport });
 * await bot.start();
 * await voice.join("PATIO");
 * ```
 */
export class Voice {
  readonly #bot: Bot;
  readonly #options: VoiceOptions;
  readonly #connections = new Map<string, VoiceConnection>();
  /** ICE candidates that arrived before the remote description (per peer). */
  readonly #candidates = new Map<string, unknown[]>();
  readonly #log: (message: string) => void;
  #selfId: string | null = null;
  #channel: string | null = null;
  #track: unknown = null;
  #source: AudioSource | null = null;
  #video: unknown = null;
  #videoSource: VideoSource | null = null;
  #pendingJoin: {
    resolve: (entry: VoiceEntry) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  /**
   * Wires the voice client to a bot.
   *
   * It subscribes to the voice events right away, so the instance must exist
   * before the bot starts.
   *
   * @param bot Bot whose gateway carries the signaling.
   * @param options Transport, optional track and logging.
   */
  constructor(bot: Bot, options: VoiceOptions) {
    this.#bot = bot;
    this.#options = options;
    this.#log = options.log ?? (() => {});
    this.#track = options.track ?? null;
    this.#video = options.videoTrack ?? null;

    bot.on("voice.joined", (entry) => {
      this.#selfId = entry.eu;
      this.#channel = entry.code;
      this.#log(`voice: in ${entry.code} with ${entry.peers.length} peer(s)`);
      this.#resolveJoin(entry);
      // The server resets presence on join: if the video was already published,
      // announce it again — otherwise the client gets the track and never opens
      // the panel.
      if (this.#video) this.#announceBroadcast(true);
      for (const peer of entry.peers) void this.#offer(peer.id);
    });
    bot.on("voice.left", ({ code, motivo }) => {
      this.#log(`voice: left ${code} (${motivo})`);
      this.#channel = null;
      this.#closeAll();
    });
    bot.on("voice.peer.joined", ({ id, nome }) => {
      this.#log(`voice: ${nome} joined`);
      void this.#offer(id);
    });
    bot.on("voice.peer.left", ({ id }) => {
      this.#connections.get(id)?.close();
      this.#connections.delete(id);
      this.#candidates.delete(id);
    });
    bot.on("voice.signal", ({ de, signal }) => {
      void this.#onSignal(de, signal);
    });
    bot.on("error", ({ codigo, mensagem }) => {
      if (codigo === "canal" || codigo === "voz") this.#failJoin(mensagem);
    });
    // Reconnecting takes a new seat on the server: the previous room is released
    // in the gateway's close handler and `voice.left` never arrives (the socket
    // died). Without releasing the room here, the bot would believe it is
    // somewhere it is not, and `join` would answer "already in …" forever.
    bot.onStateChange((state) => {
      if (state !== "reconnecting" && state !== "closed" && state !== "refused")
        return;
      this.#channel = null;
      this.#closeAll();
      this.#failJoin("The gateway connection dropped: voice was closed.");
    });
  }

  /** Channel the bot is in (`null` = not in voice). */
  get channel(): string | null {
    return this.#channel;
  }

  /** The published track; created on demand when it was not passed in the options. */
  get track(): unknown {
    if (!this.#track) {
      this.#source ??= this.#options.transport.createAudioSource();
      this.#track = this.#source.createTrack();
    }
    return this.#track;
  }

  /** The published video track (`null` = not publishing). */
  get video(): unknown {
    return this.#video;
  }

  /**
   * The frame source of the published video track, created on first use.
   *
   * @throws {Error} When the transport has no video support.
   */
  get videoSource(): VideoSource {
    if (this.#videoSource) return this.#videoSource;
    const source = this.#options.transport.createVideoSource?.();
    if (!source)
      throw new Error(
        "This transport does not do video: use `createWeriftTransport()` or pass `videoTrack`.",
      );
    this.#videoSource = source;
    return source;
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
   * {@link JOIN_TIMEOUT_MS}, or a newer `join()` was called first.
   */
  async join(code: string): Promise<VoiceEntry> {
    this.#failJoin("Another voice join was requested before this one.");
    const promise = new Promise<VoiceEntry>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingJoin = null;
        reject(new Error("The server did not confirm the voice join."));
      }, JOIN_TIMEOUT_MS);
      timer.unref?.();
      this.#pendingJoin = { resolve, reject, timer };
    });
    try {
      // `channel` is the English contract name; `code` keeps compatibility
      // with servers from before the rename.
      const channel = code.toUpperCase();
      this.#bot.act("voice.join", { channel, code: channel });
    } catch (error) {
      // With no gateway connected there is nothing to wait for: fail now
      // instead of leaving the caller hanging until the timeout.
      this.#failJoin(error instanceof Error ? error.message : String(error));
    }
    return promise;
  }

  /** Leaves the voice room, if the bot is in one. */
  leave(): void {
    if (this.#channel) this.#bot.act("voice.leave");
  }

  /**
   * Publishes video, or stops publishing it with `null`.
   *
   * The video m-line already exists in the mesh: this swaps the track on it and
   * renegotiates with every peer. The presence announcement goes with it — the
   * client only opens the video panel when presence says so (a track alone is
   * not enough), which is why the server needs `voz.presenca`.
   *
   * @param track Video track to publish, or `null` to stop.
   */
  async publish(track: unknown | null): Promise<void> {
    this.#video = track ?? null;
    if (this.#channel) this.#announceBroadcast(Boolean(this.#video));
    for (const [peerId, connection] of this.#connections)
      await this.#applyVideo(peerId, connection);
  }

  /** Tells the server the bot is (or is not) publishing, so clients show it. */
  #announceBroadcast(publishing: boolean): void {
    try {
      this.#bot.act("voice.presence", { streaming: publishing });
    } catch (error) {
      this.#log(`voice: broadcast presence failed: ${messageOf(error)}`);
    }
  }

  /**
   * Swaps the video track of one connection and renegotiates when it changed.
   *
   * @param peerId Peer the connection belongs to.
   * @param connection The peer connection.
   */
  async #applyVideo(
    peerId: string,
    connection: VoiceConnection,
  ): Promise<void> {
    try {
      if (!(await this.#swapVideo(connection))) return;
      await this.#renegotiate(peerId, connection);
    } catch (error) {
      this.#log(`voice: video to ${peerId} failed: ${messageOf(error)}`);
    }
  }

  /**
   * Puts the current video track on the video transceiver (index 2 by layout).
   *
   * @param connection The peer connection.
   * @returns `true` when the track changed (so the SDP needs a new round).
   */
  async #swapVideo(connection: VoiceConnection): Promise<boolean> {
    const transceiver = connection.getTransceivers()[2];
    if (!transceiver) return false;
    // `sendonly` while publishing, `inactive` while not: werift drops the
    // track after a `replaceTrack(null)` and would keep sending the last
    // frame, and `inactive` silences it for good. The bot never sets
    // `recvonly` — it does not watch.
    const wanted = videoDirection(Boolean(this.#video));
    const sameTrackNow = sameTrack(transceiver.sender.track, this.#video);
    const sameDirection = transceiver.direction === wanted;
    if (sameTrackNow && sameDirection) return false;
    if (!sameTrackNow) await transceiver.sender.replaceTrack(this.#video);
    if (!sameDirection) transceiver.direction = wanted;
    return true;
  }

  /**
   * Applies the ICE candidates that arrived before the remote description.
   *
   * @param peerId Peer the candidates came from.
   * @param connection The peer connection, already carrying a remote description.
   */
  async #flushCandidates(
    peerId: string,
    connection: VoiceConnection,
  ): Promise<void> {
    const queue = this.#candidates.get(peerId);
    if (!queue?.length) return;
    this.#candidates.delete(peerId);
    for (const candidate of queue) {
      try {
        await connection.addIceCandidate(candidate);
      } catch (error) {
        this.#log(
          `voice: candidate from ${peerId} refused: ${messageOf(error)}`,
        );
      }
    }
  }

  /**
   * Re-offers to one peer. Outside `stable` a negotiation is already running:
   * the answer hooks call this again, so the change is not lost — and never
   * stomps the offer in flight.
   *
   * @param peerId Peer to offer to.
   * @param connection The peer connection.
   */
  async #renegotiate(
    peerId: string,
    connection: VoiceConnection,
  ): Promise<void> {
    if (connection.signalingState !== "stable") return;
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    this.#sendSdp(peerId, "offer", offer.sdp);
  }

  /**
   * Resolves a pending {@link join} call with the room information.
   *
   * @param entry Data from the `voice.joined` event.
   */
  #resolveJoin(entry: VoiceEntry): void {
    const pending = this.#pendingJoin;
    if (!pending) return;
    this.#pendingJoin = null;
    clearTimeout(pending.timer);
    pending.resolve(entry);
  }

  /**
   * Rejects a pending {@link join} call (server refusal, timeout, dropped gateway).
   *
   * @param message Reason shown to the caller.
   */
  #failJoin(message: string): void {
    const pending = this.#pendingJoin;
    if (!pending) return;
    this.#pendingJoin = null;
    clearTimeout(pending.timer);
    pending.reject(new Error(message));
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
  #connection(
    peerId: string,
    { offerer }: { offerer: boolean },
  ): VoiceConnection {
    const existing = this.#connections.get(peerId);
    if (existing) return existing;
    const connection = this.#options.transport.createConnection({
      iceServers: this.#bot.iceServers,
    });
    // The offerer creates the three m-lines; the answerer reuses the ones from the SDP.
    // Both sides get the media policy (the bot never receives), so a peer that
    // insists on `sendrecv` still ends up sending nothing.
    if (offerer)
      for (const kind of ["audio", "audio", "video"] as const)
        connection.addTransceiver(kind, { direction: "inactive" });
    applyPolicy(connection, Boolean(this.#video));
    connection.onicecandidate = (event) => {
      if (event.candidate)
        this.#send(peerId, {
          type: "candidate",
          candidate: event.candidate,
        } as VoiceSignal);
    };
    // Policy: the bot neither hears nor watches anyone. `ontrack` still fires
    // on m-lines we do not use (the browser creates the receiver before reading
    // the direction), so we do not even forward it: `onTrackReceived` stays in
    // the API but must not be called — participant media never reaches here.
    this.#connections.set(peerId, connection);
    return connection;
  }

  /**
   * Sends an offer to one peer, publishing the bot's track on the first m-line.
   *
   * @param peerId Peer to negotiate with.
   */
  async #offer(peerId: string): Promise<void> {
    try {
      const connection = this.#connection(peerId, { offerer: true });
      const first = connection.getTransceivers()[0];
      if (first && !first.sender.track)
        await first.sender.replaceTrack(this.track);
      // The first offer already carries the video: the peer needs no renegotiation.
      await this.#swapVideo(connection);
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      this.#sendSdp(peerId, "offer", offer.sdp);
    } catch (error) {
      this.#log(`voice: offer to ${peerId} failed: ${messageOf(error)}`);
    }
  }

  /**
   * Applies an incoming signal: offer, answer or ICE candidate.
   *
   * @param peerId Peer that sent the signal.
   * @param signal Raw WebRTC signal.
   */
  async #onSignal(peerId: string, signal: VoiceSignal): Promise<void> {
    try {
      if (signal.type === "offer")
        return await this.#answer(peerId, sdpFrom(signal));
      if (signal.type === "answer") {
        const sdp = sdpFrom(signal);
        if (!sdp)
          return this.#log(`voice: answer from ${peerId} came without SDP`);
        const connection = this.#connection(peerId, { offerer: false });
        await connection.setRemoteDescription({ type: "answer", sdp });
        await this.#flushCandidates(peerId, connection);
        // The negotiation is over: if the video changed mid-way, negotiate now.
        await this.#applyVideo(peerId, connection);
        return;
      }
      if (signal.type === "candidate" && signal.candidate) {
        const connection = this.#connection(peerId, { offerer: false });
        // Before the remote description the transport accepts the candidate:
        // keep it in the queue and flush it as soon as the description is
        // applied.
        if (!connection.remoteDescription) {
          const queue = this.#candidates.get(peerId) ?? [];
          queue.push(signal.candidate);
          this.#candidates.set(peerId, queue);
          return;
        }
        await connection.addIceCandidate(signal.candidate);
      }
    } catch (error) {
      this.#log(`voice: signal from ${peerId} failed: ${messageOf(error)}`);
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
  async #answer(peerId: string, sdp: string): Promise<void> {
    if (!sdp) return this.#log(`voice: offer from ${peerId} came without SDP`);
    const connection = this.#connection(peerId, { offerer: false });
    const inGlare =
      connection.signalingState === "have-local-offer" &&
      connection.localDescription?.type === "offer";
    if (inGlare) {
      if (this.#selfId && this.#selfId > peerId) return;
      await connection.setLocalDescription({ type: "rollback" });
    }
    await connection.setRemoteDescription({ type: "offer", sdp });
    await this.#flushCandidates(peerId, connection);
    // The SDP carries the three m-lines: the policy rules them (the bot speaks
    // and does not listen), and it is what stops the browser from sending audio
    // to the bot.
    applyPolicy(connection, Boolean(this.#video));
    const first = connection.getTransceivers()[0];
    if (first && !first.sender.track)
      await first.sender.replaceTrack(this.track);
    await this.#swapVideo(connection);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    this.#sendSdp(peerId, "answer", answer.sdp);
  }

  /**
   * Sends an offer/answer with the SDP under **both** names the protocol knows:
   * `sdp` (the bot contract's) and `description` (what the browser client
   * reads). Sending only one left the mesh mute on one side — the symptom was a
   * `setRemoteDescription(undefined)` swallowed by the client, with no error on
   * the bot.
   *
   * @param peerId Destination peer.
   * @param type `"offer"` or `"answer"`.
   * @param sdp Session description to send.
   */
  #sendSdp(peerId: string, type: "offer" | "answer", sdp: string): void {
    this.#send(peerId, { type, sdp, description: { type, sdp } });
  }

  /**
   * Sends a raw signal to a peer through the gateway.
   *
   * The payload keys (`para`, `signal`) are the server contract's.
   *
   * @param peerId Destination peer.
   * @param signal Signal payload.
   */
  #send(peerId: string, signal: VoiceSignal): void {
    this.#bot.act("voice.signal", { para: peerId, signal });
  }

  /** Closes every peer connection the bot currently has open. */
  #closeAll(): void {
    for (const connection of this.#connections.values()) connection.close();
    this.#connections.clear();
    this.#candidates.clear();
  }
}

/**
 * Extracts the SDP from a signal, accepting both the bot's name and the browser
 * client's.
 *
 * @param signal Incoming signal.
 * @returns The SDP, or `""` when the signal carries none.
 */
const sdpFrom = (signal: VoiceSignal): string => {
  if (typeof signal.sdp === "string" && signal.sdp) return signal.sdp;
  const description = signal.description;
  return typeof description?.sdp === "string" ? description.sdp : "";
};

/**
 * Turns any thrown value into a printable message.
 *
 * @param error Value thrown or rejected.
 * @returns `error.message` for `Error`s, `String(error)` otherwise.
 */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Are these the same track? `null`/`undefined` only match each other; two tracks
 * match by reference or by id (a transport may hand back a fresh wrapper).
 *
 * @param current Track currently on the sender.
 * @param wanted Track the bot wants to publish.
 */
const sameTrack = (current: unknown, wanted: unknown): boolean => {
  const a = current as { id?: string } | null | undefined;
  const b = wanted as { id?: string } | null | undefined;
  if (!a || !b) return !a && !b;
  return a === b || (Boolean(a.id) && a.id === b.id);
};
