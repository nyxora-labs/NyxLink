<p align="center"><img src="assets/readme-hero.svg" alt="NyxLink — audio routing" width="100%"></p>
<div align="center">
<a href="https://github.com/nyxora-labs"><img alt="Part of Nyxora Labs" src="https://img.shields.io/badge/Part%20of-Nyxora%20Labs-33255d?style=flat-square&logo=github&logoColor=white"></a>

# ✦ NyxLink

◈ ʀᴏᴜᴛᴇ · ʀᴇᴄᴏᴠᴇʀ · ʀᴇᴘʟᴀʏ ◈

<img src="assets/readme/nyx-ready.svg" alt="NyxLink night spirit" width="105">

<p align="center"><img alt="One player API. Two backends. / Your next track starts here." src="https://readme-typing-svg.demolab.com/?font=Fira+Code&amp;size=19&amp;duration=2600&amp;pause=1000&amp;color=64c7c1&amp;center=true&amp;vCenter=true&amp;width=520&amp;height=42&amp;lines=One%20player%20API.%20Two%20backends.;Your%20next%20track%20starts%20here."></p>

Players · queues · node routing · recovery · backend capabilities

[Install](#-installation) · [Play a track](#-search-and-play) · [Backends](#-backend-support) · [API](docs/api-reference.md) · [Español](https://github.com/nyxora-labs/NyxLink/blob/dev/docs/readme-es.md)
<p align="center"><a href="https://www.npmjs.com/package/nyxlink"><img alt="NyxLink npm version" src="https://img.shields.io/npm/v/nyxlink?style=flat-square&logo=npm&label=version&color=6c64be"></a> <img alt="NyxLink monthly downloads" src="https://img.shields.io/npm/dm/nyxlink?style=flat-square&label=downloads%2Fmonth&color=347d83"> <img alt="Licencia OSL 3.0" src="https://img.shields.io/badge/license-OSL--3.0-6c64be?style=flat-square"></p>
</div>

## 🎧 One player API. Two audio backends.

A Discord music bot sends a search. NyxLink chooses a node, manages the queue and player, and forwards playback to Lavalink v4 or NodeLink. The audio server does the decoding and voice delivery.

**Try the path:** [install](#-installation) → [connect](#-connect-a-discord-bot) → [search and play](#-search-and-play). The runnable helpers live in [`examples/discordjs.cjs`](examples/discordjs.cjs).

## 🎧 What NyxLink does

NyxLink is a TypeScript client between your Discord bot and an external audio server. Your server handles audio; NyxLink manages the player, queue, searches, playback state and connections. The same application can target Lavalink v4 or NodeLink.

| For playback | For operations | For integration |
| :--- | :--- | :--- |
| Queue, play, pause, skip, seek, volume, repeat and autoplay. | Eligible node selection, reconnection and state storage. | Discord.js connector and optional backend extensions. |

> [!NOTE]
> A connected node does not guarantee that a music provider or plugin is configured. [Check the backend matrix](docs/backend-compatibility.md) and your server configuration.

## 🧭 Where it fits

<p align="center"><img src="assets/nyxlink-architecture.svg" alt="Discord bot → NyxLink → Lavalink or NodeLink audio server" width="100%"></p>

Your Discord application sends voice events through a connector. NyxLink owns the player and node connection; the backend resolves sources and sends audio. Redis or local storage is optional for state. You supply the node and configure any provider plugins on that server.

## 📦 Installation

Node.js 22.12+ and a running Lavalink v4 or NodeLink server are required. Install the Discord.js peer dependency for this example:

```bash
npm install nyxlink discord.js@14
```

## ⚡ Connect a Discord bot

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

## ▶ Search and play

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

## 🎛️ Connection and state

The `nodeReady` event tells you when a server is connected. Keep your credentials outside your source code, use `secure: true` for TLS nodes and inspect node errors when connection fails. The starter example uses memory storage and disables resume so the first setup is predictable.

For longer-lived state, see [Redis storage](docs/redis-storage.md). To tune selection or failover across multiple nodes, read [node routing](docs/node-selection.md). Aurora adds optional structured logs and telemetry; start with [its installation guide](docs/aurora-installation.md).

## ◈ Backend support

| | Lavalink v4 | NodeLink |
| :--- | :--- | :--- |
| Core playback | Supported | Supported |
| Search, lyrics, metadata | Depends on installed plugins and providers | Depends on native extensions and providers |
| Node selection and recovery | NyxLink | NyxLink |

Read the [verified compatibility record](docs/backend-compatibility.md) for version-specific limits. Audio acceptance and provider availability are tracked separately from protocol checks.

## 🧯 Troubleshooting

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

## 🧪 Develop and contribute

Install dependencies with `pnpm install`, then run `pnpm typecheck` and `pnpm build`. The [examples](examples/) show integration patterns; the [API reference](docs/api-reference.md) records the public surface. Changes to node routing should state which backend was exercised and whether playback was actually audible. See [NOTICE](NOTICE.md) for upstream attribution.

## 🧭 More guides

[API reference](docs/api-reference.md) · [Lavalink](docs/lavalink.md) · [NodeLink](docs/nodelink.md) · [Routing](docs/node-selection.md) · [Redis storage](docs/redis-storage.md) · [Extensions](docs/extensions.md) · [Migration from Moonlink.js](docs/migrating-from-moonlink.md)

NyxLink is distributed under [OSL-3.0](LICENSE). See [NOTICE](NOTICE.md) for upstream attribution and changes.
