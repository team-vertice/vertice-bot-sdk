// Vértice bot SDK entry point (`@openvertice/bot-sdk`). The contract belongs to
// the server (server/bots/README.md); this module exports only what a bot needs
// in order to exist.
/**
 * Public surface of `@openvertice/bot-sdk`.
 *
 * Everything a bot needs lives behind this module: the {@link Bot} client, the
 * {@link Voz} mesh client, the contract types and the audio helpers.
 */
export { Bot, ErroDaApi } from "./cliente.js";
export type { ContextoDoComando, OpcoesDoBot } from "./cliente.js";
export type { EstadoDoGateway, OpcoesGateway } from "./gateway.js";
export type {
  AcaoDeBotao,
  AnexoDaMensagem,
  BotaoDeBot,
  BotaoDeIcone,
  BotaoDeTexto,
  EstilosDeBotao,
  CanalDeTexto,
  CanalDeVoz,
  Descoberta,
  Eventos,
  Intencao,
  Limites,
  Mensagem,
  PeerDaVoz,
  PreviaDeLink,
  SalaDeVoz,
  ServidorIce,
  Sessao,
  SinalDeVoz,
} from "./tipos.js";
export { CONTRATO } from "./tipos.js";
export { Voz } from "./voz.js";
export type {
  ConexaoDeVoz,
  EntradaNaVoz,
  FonteDeAudio,
  FonteDeVideo,
  OpcoesDeVoz,
  TransporteDeVoz,
} from "./voz.js";
export { criarTransporteWrtc } from "./voz-wrtc.js";
export { tocarTom } from "./audio.js";
export type { OpcoesDoTom } from "./audio.js";
export { wavDeTom } from "./wav.js";
export type { OpcoesDoWav } from "./wav.js";
