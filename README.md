# `@openvertice/bot-sdk` 

[![Socket Badge](https://badge.socket.dev/npm/package/@openvertice/bot-sdk/1.0.0)](https://badge.socket.dev/npm/package/@openvertice/bot-sdk/1.0.0)

Write a bot for Vértice: it joins a text channel, answers commands and — when
you want it to — joins the voice room as one more peer in the mesh, publishing
real audio.

The server contract (version `2026-11`) lives in `server/bots/README.md`, in the
Vértice repository. This package is a client of that contract, not a second
source of truth: if the two disagree, the server is right.

> Field names that come from the server JSON (`room`, `text`, `author`,
> `authorIsBot`, `authorVoice`, `channels`, `commands`, …) are part of the wire
> contract. Everything else (this SDK's API, types, options and helpers) is in
> English.

## Install

```bash
npm i @openvertice/bot-sdk
```

Node **22 or newer**. Text uses only Node's own `WebSocket` and `fetch`. Voice
adds three pure-JavaScript packages, installed automatically: `werift` (peer
connection, RTP/RTCP), `opusscript` (Opus encoder) and `@stacksjs/ts-webp`
(VP8 frames for video). Nothing native is compiled or downloaded, and a
text-only bot never loads the WebRTC stack: `werift` is imported only when
`createWeriftTransport()` runs.

## Create the bot

1. Open the admin panel (`VERTICE_ADMIN_PORT` + `VERTICE_ADMIN_SENHA`).
2. **Bots** tab → give it a name, tick the text channels (with `listen`/`speak`)
   and the voice ones.
3. Copy the `vtb_…` token **right away**: it is shown only once.
4. Keep it in the `.env` at the package root (`cp .env.example .env`) — the
   examples read from there. Running `npm run echo` with the token only in the
   file works.

If you do not want to keep a process running, the panel also generates a
**webhook** (`POST /api/bots/webhook/<secret>?canal=CODE`, body = text): it is
meant to post on the bot's behalf from another system. It is a credential
separate from the token.

## Text

```ts
import { Bot } from "@openvertice/bot-sdk";

const bot = new Bot({
  token: process.env.VERTICE_BOT_TOKEN!,
  baseUrl: "http://localhost:8080",
  intents: ["MESSAGES"],
});

bot.on("message.created", (m) => {
  if (m.authorIsBot) return; // without this the bot talks to itself
  console.log(`${m.author}: ${m.text}`);
});

bot.command("ping", { description: "answers pong" }, async ({ reply }) => {
  await reply("pong");
});

await bot.start();
```

- `bot.on(event, fn)` — `ready`, `message.created`, `message.deleted`,
  `mention`, `voice.joined`, `voice.left`, `voice.signal`,
  `voice.peer.joined`, `voice.peer.left`, `interaction.created`, `error`.
- `bot.command(name, fn)` / `bot.command(name, { description, channels }, fn)` — the
  prefix (`!`) belongs to the channel, not to the command. The bot **does not**
  run its own commands. `description` is the key the server expects when the
  command is announced; the legacy `descricao` alias is still accepted.
- Registered commands are announced on `identify`: the client autocompletes
  `!to` → `!tocar` in the composer, with the description next to it. Registering
  after `start()` shows up too — without reconnecting (`bot.commands` is the live
  list).
- `await bot.send("MURAL", "hi")` — returns the created item (id, timestamp).
- `await bot.sendVoice("MURAL", wav)` — posts audio as a **voice message**;
  `sendFile(channel, bytes, { name, mime })` does the same as a regular
  attachment.
- `await bot.history("MURAL", before?)` and `bot.delete("MURAL", id)`.
- `bot.act(type, data)` — raw gateway action (voice uses it underneath).

The SDK takes care of what nobody wants to write twice: it exchanges the token
for a session, renews it before it expires, sends heartbeats, resumes with
`resume` and reconnects with growing backoff. Transient failures — server down,
network dropping, a session that could not be renewed — are retried
**indefinitely** (waiting from 1 s up to 30 s); giving up only happens in the
definitive cases below. A rotated token, a disabled bot or another connection
taking over the same bot **do not** reconnect: `bot.state` becomes `refused` and
the error is kept in `bot.lastError`.

## Voice message (audio in the chat)

```ts
import { Bot, toneWav } from "@openvertice/bot-sdk";

const wav = toneWav({ seconds: 1, frequency: 440 }); // Uint8Array, 16-bit PCM
const message = await bot.sendVoice("MURAL", wav, { name: "note.wav" });
message.kind; // "voice"
message.attachment?.url; // /chat/arquivos/<id>?exp=…&sig=… (ready for <audio>)
```

The body goes raw, with the type in the header — there is no multipart. For a
file that is not voice, use `sendFile` (without the voice kind). The limit is
the chat's (`VERTICE_CHAT_MAX_MB`) and the burst of 30 messages per minute
applies just the same.

## Being called with `@`

```ts
bot.on("mention", async (m) => {
  if (m.authorIsBot) return;
  await bot.send(m.room!, `hi, ${m.author}!`);
});
```

`mention` arrives when someone writes `@login` or `@display name` (case- and
accent-insensitive) and the bot has the channel with `listen`. It **crosses the
channel prefix** — that is what lets you call the bot in a command room (`!`)
without it reading the whole conversation. In a channel without a prefix,
`mention` comes together with `message.created` (same `id`): treat it as a
notice, not as a second message.

## Where the author is in voice (`authorVoice`)

`message.created` and `mention` carry **`authorVoice`**: the voice room the writer
is in at that instant (`null` = not in voice). It is a snapshot of the event —
the history has no such field.

```ts
bot.command("tocar", async ({ message, reply }) => {
  const room = message.authorVoice?.code ?? "PATIO"; // I already know where the person is
  await voice.join(room);
  await reply(`on air in ${room}`);
});
```

With that, the classic `!tocar` typed from inside a call needs neither a question
nor a room code: the bot joins the room of whoever asked.

## Voice

```ts
import {
  Bot,
  Voice,
  createWeriftTransport,
  playTone,
} from "@openvertice/bot-sdk";

const bot = new Bot({ token, intents: ["MESSAGES"] });
const transport = await createWeriftTransport();
// The track comes from the source you feed; without `track` the `Voice` creates
// another source and the bot publishes silence.
const source = transport.createAudioSource();
const voice = new Voice(bot, { transport, track: source.createTrack() });
const stop = playTone({ source, frequency: 440 });

await bot.start();
await voice.join("PATIO"); // resolves on `voice.joined`
voice.leave();
stop();
```

The bot joins **only when asked** — `start()` never joins voice. The transceiver
layout is the same as the clients' (`audio[0]` = microphone, `audio[1]` =
broadcast sound, `video[0]` = screen) and a crossed offer is settled by the id,
as on both sides. **The bot receives no media:** it negotiates `audio[0]` as
`sendonly` and the other m-lines as `inactive`, so people's audio and screen
never reach it — `onTrackReceived` exists for compatibility and is not called.

The voice transport takes blocks of **480 samples** at 48 kHz (10 ms) — that is
what `playTone` feeds; when reading a file, respect the same size.

**A private room is not your problem.** The bot is not bound by the room rules
(`@all: deny`, account exception, inherited group, password): what governs what
it reaches is the **token** — the channel list in the panel. And it applies
immediately: if the voice channel list changes while the bot is playing,
`voice.left` arrives with `reason: "access"`; if a text channel leaves the list,
its events stop arriving. With `reason: "requested"` it is the exit you asked
for in `voice.leave()`.

## Video

The bot publishes video on `video[0]` — the same m-line the clients use for the
screen. Nothing new is needed on the server: the media is peer-to-peer WebRTC.

```ts
const transport = await createWeriftTransport();
const voice = new Voice(bot, { transport });
await bot.start();
await voice.join("CINEMA");

const source = voice.videoSource; // transport: VideoSource
const track = source.createTrack();

// I420 frame: Y (width × height) + U and V (a quarter each) = 1.5 bytes/pixel.
const width = 320,
  height = 180;
const frame = new Uint8ClampedArray(width * height * 1.5);
frame.fill(120);
source.onFrame?.({ width, height, data: frame });

await voice.publish(track); // goes on air (announces presence too)
await voice.publish(null); // goes off air; the m-line becomes `inactive`
```

What you need to know:

- `publish(track)` swaps the video m-line track and **renegotiates** with every
  peer; with `null`, the m-line becomes `inactive` and stops sending picture.
  Coming back is just calling it again — that is the `tests/video.mjs` test
  (frames arriving, stopping and coming back).
- **Presence** goes with it: `publish` sends `voice.presence { streaming }`.
  It is mandatory, not decoration: the client only builds the video panel when
  presence says the person is broadcasting (the track alone is not enough).
- `voice.video` tells what is published (`null` = off air) and `videoTrack` in
  the options publishes from the very first offer, with no renegotiation.
- `voice.videoSource` is a `VideoSource` on the `Voice` instance; it throws an
  explanatory error when the transport has no video support (`createWeriftTransport`
  includes video).
- `werift` has no video encoder, so the transport converts the I420 frame to
  RGBA and compresses a lossy WebP keyframe with `@stacksjs/ts-webp`; the
  `VP8 ` chunk inside it is a complete VP8 keyframe and goes out as VP8 RTP. It
  is pure TypeScript — no ffmpeg or native codec is involved.
- The bot does **not** receive anyone's screen: `video[0]` is
  `sendonly`/`inactive`, and the client refuses to send media to a bot. To see
  what it broadcasts, the other side is a person (`tests/video.mjs` uses a
  browser-like peer).
- **Audio together:** `Voice` publishes the `track` on `audio[0]` and the video
  on `video[0]`; just feed the audio source (48 kHz PCM in blocks of 480
  samples) and call `publish`. The `tv` example does both: colour bars on screen
  and a 120 ms beep per second on audio — if the beep stops, audio stopped.

Cost: the mesh sends the video **once per peer** (no SFU, no simulcast). For a
full room, prefer low resolution and few frames per second.

The `examples/tv.ts` example (`npm run tv`) already is a test-pattern generator:
it joins `VERTICE_CHANNEL` on startup (where the card with the buttons shows up)
and publishes, through `!tv [ROOM]` or the **Transmitir** button, the colour
bars with a white bar crossing the frame **and a 120 ms beep per second** on the
audio. On the card, `Transmitir`/`Parar` (`tv.ligar`/`tv.parar`) control picture
and sound and `Sair` (`tv.sair`) leaves voice; the list changes by itself as the
state changes. The same commands work in text: `!parar` takes picture and sound
off the air without leaving the room, `!sair` ends voice and `!quadros` shows how
many frames were generated. Size and rate come from `VERTICE_VIDEO_WIDTH`,
`VERTICE_VIDEO_HEIGHT` and `VERTICE_VIDEO_FPS` (default 320×180 at 10 fps); the
beep frequency comes from `VERTICE_VOICE_TONE` (default 1000 Hz).

## Buttons on the bot card

The bot can put buttons under its own name, on the voice stage. They are
announced on `identify` and may be swapped at any time:

```ts
const bot = new Bot({
  token,
  buttons: [
    {
      action: "play",
      icon: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
      actionText: "Play",
    },
    {
      text: "[a1] example text that goes inside [a2] a popup [a3]",
      actions: {
        a1: { action: "ask", icon: "<svg…>", actionText: "Ask" },
        a2: { action: "close", actionText: "Close" },
        a3: { action: "open", icon: "<svg…>" },
      },
    },
  ],
});

bot.on("interaction.created", ({ action, author, room, text, authorVoice }) => {
  console.log(`${author} clicked ${action} in room ${room}`, text, authorVoice);
});

// Later, without reconnecting (the room gets `peer-updated` right away):
bot.buttons([{ action: "next", icon: "<svg…>", actionText: "Next" }]);
```

Two formats, in the same array:

- **icon** (`{ action, icon, actionText?, styles? }`): shows up as a round button
  on the bottom row of the card; the click fires the `action` directly.
- **text** (`{ text, actions }`): the card shows the text with every `[key]`
  identified by the label; the click opens a **popup** with the same text, now
  with every `[key]` swapped for the button of that key — and that is where the
  action fires. Each key has its own action.

The text item also accepts `icon` and `label`: they replace **what appears on
the card** (icon only, label only, or both) — the popup keeps being the full
`text` with the buttons. With neither, the card shows the text itself.

A marker key matches **case-insensitively, accent-insensitively and with no
leftover spaces** (`[Open Music]` = key `open music`), and two keys may point
to the same `action`.

Rules (enforced by the server, `limparBotoes`): up to 6 buttons, `action` unique
across the whole bot (`[a-z0-9_.-]`, 32) — including across the keys of
`actions`, because the `action` is what identifies the button on click — `text`
up to **5000** characters (line breaks preserved) with at most 3 valid keys,
`actions` up to 6 entries, and each action must display something (icon or
`actionText`). `styles` accepts an object (`{ background: "#111" }`) or a string
(`"background:#111;color:#fff;border-radius:999px"`) and goes through an
allowlist (colours, border, radius, font, padding, gap, opacity); the SVG is
sanitised on the client before becoming DOM, so `<script>`, `on*=` and external
`href` do not pass.

The `examples/tv.ts` example uses the feature: the card carries `tv.ligar`,
`tv.parar` and `tv.sair`, and `bot.buttons()` is called on every state change
(on air, off air, out of the room) so the list follows along. Because the card
only exists on the voice stage, the tv joins `VERTICE_CHANNEL` on startup.

## Examples

```bash
npm run build
cp .env.example .env        # and edit VERTICE_BOT_TOKEN
npm run echo                # repeats and answers !ping
npm run radio               # !entrar plays a tone in voice
npm run message             # !recado posts audio in the chat
npm run tv                  # !tv publishes a video pattern + audio beep in voice
```

The examples load the `.env` from the package root on startup (with Node's
native reader — no `dotenv`). An environment variable wins over the file, so
`VERTICE_BOT_TOKEN=vtb_… npm run echo` also works — and that is what counts if
you run `node dist/examples/echo.js` from another directory.

## Tests

The gateway reconnection has its own test, **without a server** (it uses a fake
`WebSocket` and the compiled `dist/`):

```bash
npm run build && node tests/gateway-reconexao.mjs   # backoff, refusal, drop and close()
```

The smoke tests bring up the real server (they need the Vértice repository next
to this one):

```bash
node tests/smoke.mjs          # two bots: command, history, delete, voice in the chat, mention
node tests/joker.mjs          # wildcard `*`: command in a text room created after start()
node tests/voice.mjs          # two bots in voice: mesh closed and `authorVoice` on the event
node tests/voice-cliente.mjs  # bot ↔ browser client: SDP under both names and audio
node tests/video.mjs          # video: frames arriving at the peer, stopping and coming back
node tests/buttons.mjs        # card buttons: card in the room, click becomes interaction.created
# (smoke.mjs also sends a voice note and downloads the audio back)
```

The tests find the server in the sibling checkout (`../discord2`); in another
layout, export `VERTICE_SERVIDOR=/path/to/vertice` before running them.

## Wildcard: every channel of a kind

If the panel grants **every text channel** (or voice channel), discovery brings
an item with `code: "*"`, and the SDK uses that item for the channels that were
not in the list (rooms created later). In commands, the channel `code` handed to
the handler is already the real room's — never `*`.

## Limits (from the server, not from the SDK)

- 30 messages per minute per bot; 1 session per minute (the SDK only asks for
  another when the current one is about to expire).
- The bot only sees the channels ticked in the panel and, with a prefix, only
  what starts with it.
- A bot is not an account: it does not show up in member management, does not
  receive roles and does not delete anyone else's message.

## Publishing to npm

The package goes to the `@openvertice` scope as **public**
(`publishConfig.access`):

```bash
npm login                 # account with access to the @openvertice org
npm run build             # `prepack` also builds during publish
npm pack --dry-run        # check exactly what goes into the tarball
npm publish               # @openvertice/bot-sdk@<version>
```

The tarball carries `dist/src` (JS + `.d.ts`), `src` (for the source maps) and
this README. Tests, examples, `.env` and `node_modules` stay out. To publish a
new version: `npm version patch|minor|major` and `npm publish`.
