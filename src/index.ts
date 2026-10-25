// SDK do bot do Vértice (`@vertice/bot-sdk`). O contrato é do servidor:
// server/bots/README.md. Aqui só o que um bot precisa para existir.
export { Bot, ErroDaApi } from "./cliente.js";
export type { ContextoDoComando, OpcoesDoBot } from "./cliente.js";
export type { EstadoDoGateway, OpcoesGateway } from "./gateway.js";
export type {
  AnexoDaMensagem,
  CanalDeTexto,
  CanalDeVoz,
  Descoberta,
  Eventos,
  Intencao,
  Limites,
  Mensagem,
  PeerDaVoz,
  PreviaDeLink,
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
  OpcoesDeVoz,
  TransporteDeVoz,
} from "./voz.js";
export { criarTransporteWrtc } from "./voz-wrtc.js";
export { tocarTom } from "./audio.js";
export type { OpcoesDoTom } from "./audio.js";
export { wavDeTom } from "./wav.js";
export type { OpcoesDoWav } from "./wav.js";
