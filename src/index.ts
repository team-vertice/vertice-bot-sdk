// Vértice bot SDK entry point (`@openvertice/bot-sdk`). The contract belongs to
// the server (server/bots/README.md); this module exports only what a bot needs
// in order to exist.
/**
 * Public surface of `@openvertice/bot-sdk`.
 *
 * Everything a bot needs lives behind this module: the {@link Bot} client, the
 * {@link Voice} mesh client, the contract types and the audio helpers.
 */
export { Bot, ApiError } from "./client.js";
export type { CommandContext, BotOptions } from "./client.js";
export type { GatewayState, GatewayOptions } from "./gateway.js";
export type {
  ButtonAction,
  MessageAttachment,
  BotButton,
  IconButton,
  TextButton,
  ButtonStyles,
  TextChannel,
  VoiceChannel,
  Discovery,
  Events,
  Intent,
  Limits,
  Message,
  VoicePeer,
  LinkPreview,
  VoiceRoom,
  IceServer,
  Session,
  VoiceSignal,
} from "./types.js";
export { CONTRACT } from "./types.js";
export { Voice } from "./voice.js";
export type {
  VoiceConnection,
  VoiceEntry,
  AudioSource,
  VideoSource,
  VoiceOptions,
  VoiceTransport,
} from "./voice.js";
export { createWeriftTransport } from "./voice-werift.js";
export { playTone } from "./audio.js";
export type { ToneOptions } from "./audio.js";
export { toneWav } from "./wav.js";
export type { WavOptions } from "./wav.js";
