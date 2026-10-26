# `@openvertice/bot-sdk`

Escreva um bot para o Vértice: ele entra num canal de texto, responde a
comandos e — quando você quiser — entra na sala de voz como mais um par da
malha, publicando áudio de verdade.

O contrato do servidor (versão `2026-10`) vive em `server/bots/README.md`, no
repositório do Vértice. Este pacote é um cliente desse contrato, não uma segunda
verdade: se os dois discordarem, o servidor está certo.

## Instalar

```bash
npm i @openvertice/bot-sdk                  # texto
npm i @openvertice/bot-sdk @roamhq/wrtc     # texto + voz
```

Node **22 ou mais novo**. Para texto, o SDK não tem dependência nenhuma: usa o
`WebSocket` e o `fetch` do próprio Node. `@roamhq/wrtc` é opcional e só é
carregado quando alguém usa voz (no Node 24 ele vem com binário pronto —
verificado: ABI 137, sem compilar nada).

## Criar o bot

1. Abra o painel administrativo (`VERTICE_ADMIN_PORT` + `VERTICE_ADMIN_SENHA`).
2. Aba **Bots** → dê um nome, marque os canais de texto (com `escutar`/`falar`)
   e os de voz.
3. Copie o token `vtb_…` **na hora**: ele aparece uma única vez.
4. Guarde no `.env` da raiz do pacote (`cp .env.example .env`) — os exemplos
   leem de lá. Rodar `npm run eco` com o token só no arquivo funciona.

Se você não quer manter um processo rodando, o painel também gera um **webhook**
(`POST /api/bots/webhook/<segredo>?canal=CODE`, corpo = texto): serve para
publicar em nome do bot a partir de outro sistema. É credencial separada do
token.

## Texto

```ts
import { Bot } from "@openvertice/bot-sdk";

const bot = new Bot({
  token: process.env.VERTICE_BOT_TOKEN!,
  baseUrl: "http://localhost:8080",
  intents: ["MESSAGES"],
});

bot.on("message.created", (m) => {
  if (m.autorBot) return; // sem isso o bot conversa consigo mesmo
  console.log(`${m.autor}: ${m.texto}`);
});

bot.command("ping", { descricao: "responde pong" }, async ({ responder }) => {
  await responder("pong");
});

await bot.start();
```

- `bot.on(evento, fn)` — `ready`, `message.created`, `message.deleted`,
  `mention`, `voice.joined`, `voice.left`, `voice.signal`,
  `voice.peer.joined`, `voice.peer.left`, `error`.
- `bot.command(nome, fn)` / `bot.command(nome, { descricao, canais }, fn)` — o
  prefixo (`!`) é do canal, não do comando. O bot **não** executa os próprios
  comandos.
- Os comandos registrados são anunciados no `identify`: o cliente completa
  `!to` → `!tocar` no compositor, com a descrição ao lado. Registrar depois de
  `start()` também aparece — sem reconectar (`bot.comandos` é a lista viva).
- `await bot.enviar("MURAL", "oi")` — devolve o item criado (id, horário).
- `await bot.enviarVoz("MURAL", wav)` — manda áudio como **mensagem de voz**;
  `enviarArquivo(canal, bytes, { nome, mime })` faz o mesmo como anexo comum.
- `await bot.historico("MURAL", antesDe?)` e `bot.apagar("MURAL", id)`.
- `bot.agir(tipo, dados)` — ação crua no gateway (a voz usa por baixo).

O SDK cuida do que ninguém quer escrever duas vezes: troca o token por sessão,
renova antes de vencer, manda batimento, retoma com `resume` e reconecta com
espera crescente. Falhas transitórias — servidor fora, rede caindo, sessão que
não pôde ser renovada — são tentadas **indefinidamente** (espera de 1 s até
30 s); desistir só acontece nos casos definitivos abaixo. Token girado, bot
desativado ou outra conexão assumindo o mesmo bot **não** reconectam:
`bot.estado` vira `recusado` e o erro fica em `bot.ultimoErro`.

## Mensagem de voz (áudio no chat)

```ts
import { Bot, wavDeTom } from "@openvertice/bot-sdk";

const wav = wavDeTom({ segundos: 1, frequencia: 440 }); // Uint8Array PCM 16 bits
const mensagem = await bot.enviarVoz("MURAL", wav, { nome: "recado.wav" });
mensagem.tipo;            // "voz"
mensagem.arquivo?.url;    // /chat/arquivos/<id>?exp=…&sig=… (pronta para <audio>)
```

O corpo vai cru, com o tipo no cabeçalho — não há multipart. Para um arquivo
que não seja voz, use `enviarArquivo` (sem `X-Vertice-Tipo`). O limite é o do
chat (`VERTICE_CHAT_MAX_MB`) e a rajada de 30 mensagens por minuto vale igual.

## Ser chamado com `@`

```ts
bot.on("mention", async (m) => {
  if (m.autorBot) return;
  await bot.enviar(m.sala!, `oi, ${m.autor}!`);
});
```

`mention` chega quando alguém escreve `@login` ou `@nome de exibição` (sem
caixa nem acento) e o bot tem o canal com `escutar`. Ele **atravessa o prefixo**
do canal — é o que deixa chamar o bot numa sala de comandos (`!`) sem que ele
leia a conversa toda. Em canal sem prefixo, `mention` vem junto com
`message.created` (mesmo `id`): trate como aviso, não como segunda mensagem.

## Onde o autor está na voz (`autorVoz`)

`message.created` e `mention` trazem **`autorVoz`**: a sala de voz em que quem
escreveu está naquele instante (`null` = fora da voz). É um retrato do evento — o
histórico não tem esse campo.

```ts
bot.command("tocar", async ({ mensagem, responder }) => {
  const sala = mensagem.autorVoz?.code ?? "PATIO"; // já sei onde a pessoa está
  await voz.entrar(sala);
  await responder(`no ar em ${sala}`);
});
```

Com isso o clássico `!tocar` escrito de dentro de uma chamada não precisa de
pergunta nem de código de sala: o bot entra direto na sala de quem pediu.

## Voz

```ts
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "@openvertice/bot-sdk";

const bot = new Bot({ token, intents: ["MESSAGES"] });
await bot.start();

const transporte = await criarTransporteWrtc();
// A track sai da fonte que você alimenta; sem `track` a `Voz` cria outra fonte
// e o bot publica silêncio.
const fonte = transporte.criarFonteDeAudio();
const voz = new Voz(bot, { transporte, track: fonte.createTrack() });
const parar = tocarTom({ fonte, frequencia: 440 });

await voz.entrar("PATIO");   // resolve no `voice.joined`
voz.sair();
parar();
```

O bot entra **só quando pede** — `start()` nunca entra na voz. O layout dos
transceivers é o mesmo dos clientes (`audio[0]` = microfone, `audio[1]` = som da
transmissão, `video[0]` = tela) e a oferta cruzada é resolvida pelo id, como nos
dois lados. **O bot não recebe mídia:** ele negocia `audio[0]` como `sendonly` e
as outras m-lines como `inactive`, então o áudio e a tela das pessoas não chegam
nele — `aoReceberTrack` existe por compatibilidade e não é chamado.

`@roamhq/wrtc` exige blocos de **480 amostras** em 48 kHz (10 ms) no
`RTCAudioSource` — é o que `tocarTom` faz; lendo arquivo, respeite o mesmo
tamanho.

**Sala privada não é problema seu.** O bot não é limitado pelas regras das salas
(`@all: negar`, exceção de conta, grupo herdado, senha): quem manda no que ele
alcança é o **token** — a lista de canais do painel. E ela vale na hora: se
`canaisVoz` mudar com o bot tocando, chega `voice.left` com `motivo: "acesso"`;
se um canal de texto sair da lista, param de chegar eventos dele. Com
`motivo: "pedido"` é a saída que você pediu em `voz.sair()`.

## Vídeo

O bot publica vídeo na `video[0]` — a mesma m-line que os clientes usam para a
tela. Não precisa de nada novo no servidor: a mídia é WebRTC de par a par.

```ts
const transporte = await criarTransporteWrtc();
const voz = new Voz(bot, { transporte });
await bot.start();
await voz.entrar("CINEMA");

const fonte = voz.fonteDeVideo;              // wrtc: RTCVideoSource
const track = fonte.createTrack();

// Quadro I420: Y (largura × altura) + U e V (um quarto cada) = 1,5 byte/pixel.
const largura = 320, altura = 180;
const quadro = new Uint8ClampedArray(largura * altura * 1.5);
quadro.fill(120);
fonte.onFrame?.({ width: largura, height: altura, data: quadro });

await voz.transmitir(track);   // entra no ar (anuncia a presença também)
await voz.transmitir(null);    // sai do ar; a m-line fica `recvonly`
```

O que você precisa saber:

- `transmitir(track)` troca a track da m-line de vídeo e **renegocia** com cada
  par; com `null`, a m-line vira `recvonly` e para de mandar imagem. Voltar é só
  chamar de novo — é o teste `testes/video.mjs` (quadros chegando, parando e
  voltando).
- A **presença** vai junto: `transmitir` manda `voz.presenca { transmitindo }`.
  Ela é obrigatória, não é enfeite: o cliente só monta o painel de vídeo quando
  a presença diz que a pessoa está transmitindo (a track sozinha não basta).
- `voz.video` diz o que está publicado (`null` = fora do ar) e `trackDeVideo`
  nas opções publica desde a primeira oferta, sem precisar renegociar.
- `fonteDeVideo` exige um transporte com vídeo (`criarTransporteWrtc()`); com um
  transporte só de áudio, o getter lança um erro explicando.
- O bot **não** recebe a tela de ninguém: `video[0]` é `sendonly`/`inactive`, e o
  cliente recusa enviar mídia para bot. Para ver o que ele transmite, o outro
  lado é uma pessoa (o `testes/video.mjs` usa um peer tipo navegador).
- **Áudio junto:** a `Voz` publica a track de `track` em `audio[0]` e o vídeo em
  `video[0]`; é só alimentar a fonte de áudio (PCM de 48 kHz em blocos de 480
  amostras) e chamar `transmitir`. O exemplo `tv` faz os dois: barras coloridas
  na tela e um bipe de 120 ms por segundo no áudio — se o bipe para, o áudio
  parou.

Custo: a malha manda o vídeo **uma vez por par** (sem SFU nem simulcast). Para
uma sala cheia, prefira resolução baixa e poucos quadros por segundo.

O exemplo `exemplos/tv.ts` (`npm run tv`) já é um gerador de padrão de teste:
entra na sala de `VERTICE_CANAL` na partida (é onde o card com os botões
aparece) e publica, pelo `!tv [SALA]` ou pelo botão **Transmitir**, as barras
coloridas com uma barra branca atravessando o quadro **e um bipe de 120 ms por
segundo** no áudio. No card, `Transmitir`/`Parar` (`tv.ligar`/`tv.parar`)
controlam imagem e som e `Sair` (`tv.sair`) deixa a voz; a lista muda sozinha
conforme o estado. Os mesmos comandos valem no texto: `!parar` tira imagem e som
do ar sem deixar a sala, `!sair` encerra a voz e `!quadros` mostra quantos
quadros já foram gerados. Tamanho e taxa saem de `VERTICE_VIDEO_LARGURA`,
`VERTICE_VIDEO_ALTURA` e `VERTICE_VIDEO_FPS` (padrão 320×180 a 10 q/s); a
frequência do bipe vem de `VERTICE_TOM` (padrão 1000 Hz).

## Botões no card do bot

O bot pode pôr botões embaixo do próprio nome, no palco de voz. Eles são
anunciados no `identify` e podem ser trocados a qualquer momento:

```ts
const bot = new Bot({
  token,
  botoes: [
    { action: "tocar", Icone: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>', actionText: "Tocar" },
    {
      texto: "[a1] texto exemplo que vai dentro [a2] de um pop [a3]",
      actions: {
        a1: { action: "pedir", Icone: "<svg…>", actionText: "Pedir" },
        a2: { action: "fechar", actionText: "Fechar" },
        a3: { action: "abrir", Icone: "<svg…>" },
      },
    },
  ],
});

bot.on("interaction.created", ({ action, autor, sala, texto, autorVoz }) => {
  console.log(`${autor} clicou em ${action} na sala ${sala}`, texto, autorVoz);
});

// Depois, sem reconectar (a sala recebe `peer-updated` na hora):
bot.botoes([{ action: "pular", Icone: "<svg…>", actionText: "Pular" }]);
```

Dois formatos, no mesmo array:

- **ícone** (`{ action, Icone, actionText?, styles? }`): aparece redondo na linha
  da base do card; o clique dispara a `action` direto.
- **texto** (`{ texto, actions }`): o card mostra o texto com cada `[chave]`
  identificada pelo rótulo; o clique abre um **popup** com o mesmo texto, agora
  com cada `[chave]` trocada pelo botão daquela chave — e é ali que a ação é
  disparada. Cada chave tem a sua própria ação.

O item de texto também aceita `Icone` e `label`: eles trocam **o que aparece no
card** (só ícone, só rótulo, ou os dois) — o popup continua sendo o `texto`
completo com os botões. Sem nenhum dos dois, o card mostra o próprio texto.

A chave da marca casa **sem caixa, sem acento e sem espaço sobrando**
(`[Abrir Música]` = chave `abrir musica`), e duas chaves podem apontar para a
mesma `action`.

Regras (aplicadas pelo servidor, `limparBotoes`): até 6 botões, `action` única no
bot inteiro (`[a-z0-9_.-]`, 32) — inclusive entre as chaves de `actions`, porque
é a `action` que identifica o botão no clique — `texto` até **5000** caracteres
(quebras de linha preservadas) com no máximo 3 chaves válidas, `actions` até 6 entradas, e cada ação precisa mostrar algo
(ícone ou `actionText`). `styles` aceita objeto (`{ background: "#111" }`) ou
string (`"background:#111;color:#fff;border-radius:999px"`) e passa por uma
allowlist (cores, borda, raio, fonte, padding, gap, opacidade); o SVG é
sanitizado no cliente antes de virar DOM, então `<script>`, `on*=` e `href`
externo não passam.

O exemplo `exemplos/tv.ts` usa a feature: o card traz `tv.ligar`, `tv.parar` e
`tv.sair`, e `bot.botoes()` é chamado a cada mudança de estado (no ar, fora do
ar, fora da sala) para a lista acompanhar. Como o card só existe no palco de
voz, a tv entra em `VERTICE_CANAL` na partida.

## Exemplos

```bash
npm run build
cp .env.example .env        # e edite o VERTICE_BOT_TOKEN
npm run eco                 # repete e responde !ping
npm run radio               # !entrar toca um tom na voz
npm run recado              # !recado manda áudio no chat
npm run tv                  # !tv publica padrão de vídeo + bipe de áudio na voz
```

Os exemplos carregam o `.env` da raiz do pacote na partida (com o leitor nativo
do Node — nada de `dotenv`). Variável do ambiente ganha do arquivo, então
`VERTICE_BOT_TOKEN=vtb_… npm run eco` também funciona — e é o que vale se você
rodar `node dist/exemplos/eco.js` de outro diretório.

## Testes

A reconexão do gateway tem teste próprio, **sem servidor** (usa um `WebSocket`
falso e o `dist/` compilado):

```bash
npm run build && node testes/gateway-reconexao.mjs   # backoff, recusa, queda e fechar()
```

Os testes de fumaça sobem o servidor de verdade (precisa do repositório do
Vértice ao lado):

```bash
node testes/fumaca.mjs        # dois bots: comando, histórico, apagar, voz no chat, menção
node testes/curinga.mjs       # curinga `*`: comando em sala de texto criada depois do start()
node testes/voz.mjs           # dois bots na voz: mesh fechada e `autorVoz` no evento
node testes/voz-cliente.mjs   # bot ↔ cliente do navegador: SDP nos dois nomes e áudio
node testes/video.mjs         # vídeo: quadros chegando no par, parando e voltando
node testes/botoes.mjs        # botões no card: card na sala, clique vira interaction.created
# (o fumaca.mjs também manda um recado de voz e baixa o áudio de volta)
```

Os testes acham o servidor no checkout irmão (`../discord2`); noutro layout,
exporte `VERTICE_SERVIDOR=/caminho/do/vertice` antes de rodar.

## Curinga: todos os canais de um tipo

Se o painel liberar **todos os canais de texto** (ou de voz), a descoberta traz um
item com `code: "*"`, e o SDK usa esse item para os canais que não estavam na
lista (salas criadas depois). Nos comandos, o `code` do canal entregue ao handler
já é o da sala de verdade — nunca `*`.

## Limites (do servidor, não do SDK)

- 30 mensagens por minuto por bot; 1 sessão por minuto (o SDK só pede outra
  quando a atual está para vencer).
- O bot só vê os canais marcados no painel e, com prefixo, só o que começa por
  ele.
- Bot não é conta: não aparece na gestão de membros, não recebe cargo e não
  apaga mensagem de outra pessoa.

## Publicar no npm

O pacote vai para o escopo `@openvertice` como **público** (`publishConfig.access`):

```bash
npm login                 # conta com acesso à org @openvertice
npm run build             # o `prepack` também compila durante o publish
npm pack --dry-run        # confere exatamente o que entra no tarball
npm publish               # @openvertice/bot-sdk@<versão>
```

O tarball leva `dist/src` (JS + `.d.ts`), `src` (para os source maps) e este
README. Testes, exemplos, `.env` e `node_modules` ficam de fora. Para publicar
uma versão nova: `npm version patch|minor|major` e `npm publish`.
