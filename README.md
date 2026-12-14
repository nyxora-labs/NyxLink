<p align="center"><img src="assets/readme-hero.svg" width="100%" alt="NyxLink routes a Discord bot to Lavalink or NodeLink"></p>

<div align="center">

<h1>✦ NYXLINK</h1>

<sub>◈ ʀᴏᴜᴛᴇ　/　ʀᴇᴄᴏᴠᴇʀ　/　ʀᴇᴘʟᴀʏ ◈</sub>

<h3>One player API. Two audio engines.</h3>

<p><img src="assets/readme/nyx-ready.svg" width="96" alt="NyxLink mascot ready to play"></p>

<p><img alt="Connect a node. Search a track. Keep playing." src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=18&pause=1000&color=64C7C1&center=true&vCenter=true&width=530&height=42&lines=Connect+a+node.;Search+a+track.;Keep+playing."></p>

<p><a href="https://www.npmjs.com/package/nyxlink"><img alt="npm version" src="https://img.shields.io/npm/v/nyxlink?style=for-the-badge&label=npm&color=6c64be"></a> <img alt="monthly npm downloads" src="https://img.shields.io/npm/dm/nyxlink?style=for-the-badge&label=downloads%2Fmonth&color=347d83"> <img alt="OSL-3.0 license" src="https://img.shields.io/badge/license-OSL--3.0-6c64be?style=for-the-badge"></p>

<a href="#install">INSTALL ↓</a>　·　<a href="#play">PLAY A TRACK ↓</a>　·　<a href="#backends">BACKENDS ↓</a>　·　<a href="docs/api-reference.md">API ↗</a>　·　<a href="https://github.com/nyxora-labs/NyxLink/blob/dev/docs/readme-es.md">ESPAÑOL ↗</a>

<sub><a href="https://github.com/nyxora-labs">Part of Nyxora Labs</a></sub>

</div>

## 00 — From a command to sound

A Discord music bot sends a search. NyxLink chooses a node, manages the queue and player, and forwards playback to Lavalink v4 or NodeLink. The audio server does the decoding and voice delivery.

| `01 / QUERY` | `02 / ROUTE` | `03 / PLAY` |
| :-- | :-- | :-- |
| Your bot asks for a song. | NyxLink finds a connected audio node. | The server delivers audio to the voice channel. |

**Try the path:** [install](#install) → [connect](#connect) → [search and play](#play). The runnable helpers live in [`examples/discordjs.cjs`](examples/discordjs.cjs).

## ✦ What you get

NyxLink is a TypeScript client between your Discord bot and an external audio server. Your server handles audio; NyxLink manages the player, queue, searches, playback state and connections. The same application can target Lavalink v4 or NodeLink.

| For playback | For operations | For integration |
| :--- | :--- | :--- |
| Queue, play, pause, skip, seek, volume, repeat and autoplay. | Eligible node selection, reconnection and state storage. | Discord.js connector and optional backend extensions. |

> [!NOTE]
> A connected node does not guarantee that a music provider or plugin is configured. [Check the backend matrix](docs/backend-compatibility.md) and your server configuration.

## ◈ Where it fits

<p align="center"><img src="assets/nyxlink-architecture.svg" alt="Discord bot → NyxLink → Lavalink or NodeLink audio server" width="100%"></p>

Your Discord application sends voice events through a connector. NyxLink owns the player and node connection; the backend resolves sources and sends audio. Redis or local storage is optional for state. You supply the node and configure any provider plugins on that server.

<a id="install"></a>
## 01 — Installation

Node.js 22.12+ and a running Lavalink v4 or NodeLink server are required. Install the Discord.js peer dependency for this example:

```bash
npm install nyxlink discord.js@14
```

<a id="connect"></a>
## 02 — Connect a Discord bot

Supply your bot token and audio node password through environment variables. Replace `localhost`, port and TLS setting with those of your server:

```js
const { Client, GatewayIntentBits } = require('discord.js');
const { Manager, Connectors } = require('nyxlink');

const token = process.env.BOT_TOKEN;
const password = process.env.AUDIO_NODE_PASSWORD;
if (!token || !password) throw new Error('Set BOT_TOKEN and AUDIO_NODE_PASSWORD.');

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const manager = new Manager({
  nodes: [{
    identifier: 'main',
    host: 'localhost', // Replace with your audio server host.
    port: 3000, // Replace with your audio server port.
    password,
    secure: false, // Set true when the server uses TLS.
  }],
  options: {
    database: { type: 'memory' },
    resume: false,
  },
});

manager.use(new Connectors.DiscordJs(), client);
manager.on('nodeReady', node => console.log(`Connected: ${node.identifier}`));
client.login(token);
```

Register the connector before `client.login()`. Wait for `nodeReady` before sending playback commands. The [full Discord.js example](examples/discordjs.cjs) exports `createMusicClient` and `queueTrack`; a [TypeScript example](examples/discordjs.ts) is also available.

<a id="play"></a>
## 03 — Search and play

After your bot has a guild ID and the voice channel ID of the requesting member, the helper in [`examples/discordjs.cjs`](examples/discordjs.cjs) does this:

```js
const result = await manager.search({
  query: "your song or URL",
  requester: userId,
  signal: AbortSignal.timeout(10000),
});
const track = result.tracks[0];
if (!track) return;
const player = manager.players.get(guildId) ?? manager.players.create({
  guildId, voiceChannelId, volume: 50,
});
player.queue.add(track);
if (!player.playing && !player.paused) await player.play();
```

Use the actual Discord interaction data for `userId`, `guildId` and `voiceChannelId`. See the helper for the voice-channel ownership check and error handling. Search sources depend on your node and its plugins.

## 04 — Connection and state

The `nodeReady` event tells you when a server is connected. Keep your credentials outside your source code, use `secure: true` for TLS nodes and inspect node errors when connection fails. The starter example uses memory storage and disables resume so the first setup is predictable.

For longer-lived state, see [Redis storage](docs/redis-storage.md). To tune selection or failover across multiple nodes, read [node routing](docs/node-selection.md). Aurora adds optional structured logs and telemetry; start with [its installation guide](docs/aurora-installation.md).

<a id="backends"></a>
## 05 — Backend support

| | Lavalink v4 | NodeLink |
| :--- | :--- | :--- |
| Core playback | Supported | Supported |
| Search, lyrics, metadata | Depends on installed plugins and providers | Depends on native extensions and providers |
| Node selection and recovery | NyxLink | NyxLink |

Read the [verified compatibility record](docs/backend-compatibility.md) for version-specific limits. Audio acceptance and provider availability are tracked separately from protocol checks.

## 06 — Troubleshooting

<details>
<summary><strong>The bot connects to Discord, but not the audio node</strong></summary>

Check host, port, password, `secure` and whether the Lavalink/NodeLink process is running. Watch the `nodeReady` event and node error logs. The audio node must be reachable from the bot host.

</details>

<details>
<summary><strong>A search returns no track</strong></summary>

Check the provider or plugin on the selected backend. Protocol connectivity and source availability are separate; consult the [compatibility record](docs/backend-compatibility.md).

</details>

<details>
<summary><strong>A track is queued but there is no sound</strong></summary>

Verify the bot joined the intended voice channel, the audio server is sending voice traffic and the selected track is playable. A successful REST response alone is not an audible playback check.

</details>

## 07 — Develop and contribute

Install dependencies with `pnpm install`, then run `pnpm typecheck` and `pnpm build`. The [examples](examples/) show integration patterns; the [API reference](docs/api-reference.md) records the public surface. Changes to node routing should state which backend was exercised and whether playback was actually audible. See [NOTICE](NOTICE.md) for upstream attribution.

## 08 — More guides

[API reference](docs/api-reference.md) · [Lavalink](docs/lavalink.md) · [NodeLink](docs/nodelink.md) · [Routing](docs/node-selection.md) · [Redis storage](docs/redis-storage.md) · [Extensions](docs/extensions.md) · [Migration from Moonlink.js](docs/migrating-from-moonlink.md)

NyxLink is distributed under [OSL-3.0](LICENSE). See [NOTICE](NOTICE.md) for upstream attribution and changes.
