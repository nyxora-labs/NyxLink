<p align="center"><img src="assets/readme-cover.webp" width="100%" alt="NyxLink — cliente de audio para bots de Discord"></p>
<div align="center">

<p><a href="https://www.npmjs.com/package/nyxlink"><img src="https://img.shields.io/npm/v/nyxlink?style=flat-square&color=6c64be" alt="npm version"></a> <img src="https://img.shields.io/npm/dm/nyxlink?style=flat-square&color=347d83" alt="monthly downloads"> <img src="https://img.shields.io/badge/Lavalink-v4-5a7eb6?style=flat-square" alt="Lavalink v4"> <img src="https://img.shields.io/badge/NodeLink-supported-3a9990?style=flat-square" alt="NodeLink supported"></p>
<p><a href="#install">Install</a> · <a href="#connect">Connect</a> · <a href="#play">Play a track</a> · <a href="#backends">Backends</a> · <a href="docs/api-reference.md">API reference</a> · <a href="https://github.com/nyxora-labs/NyxLink/blob/dev/docs/readme-es.md">Español</a></p>
<sub><a href="https://github.com/nyxora-labs">Part of Nyxora Labs</a></sub>
</div>

---

### ▶ 30 seconds to understand NyxLink

Your Discord bot asks for a song. NyxLink manages the player, queue and node connection. Lavalink or NodeLink resolves the track and delivers audio to Discord voice. **You provide the audio server.**

<p align="center"><img src="assets/nyxlink-architecture.svg" width="100%" alt="Discord bot, NyxLink, then Lavalink or NodeLink"></p>

```js
const result = await manager.search({ query: 'your song or URL', requester: userId });
const track = result.tracks[0];
if (track) player.queue.add(track);
```

<sub>This is the core interaction, not a standalone program. The working Discord.js setup is below and in <a href="examples/discordjs.cjs">examples/discordjs.cjs</a>.</sub>

### ◈ Pick your starting point

| I want to… | Go to |
| :-- | :-- |
| Add music to a Discord.js bot | [Install](#install) → [Connect](#connect) → [Play](#play) |
| Check backend capabilities | [Compatibility record](docs/backend-compatibility.md) |
| Migrate from Moonlink.js | [Migration guide](docs/migrating-from-moonlink.md) |
| Inspect the public API | [API reference](docs/api-reference.md) |

> [!NOTE]
> Search sources depend on the selected backend and its plugins. A connected node does not confirm that a provider can play a particular track.

<a id="install"></a>
## Installation

Node.js 22.12+ and a running Lavalink v4 or NodeLink server are required. Install the Discord.js peer dependency for this example:

```bash
npm install nyxlink discord.js@14
```

<a id="connect"></a>
## Connect a Discord bot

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
## Search and play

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

## Connection and state

The `nodeReady` event tells you when a server is connected. Keep your credentials outside your source code, use `secure: true` for TLS nodes and inspect node errors when connection fails. The starter example uses memory storage and disables resume so the first setup is predictable.

For longer-lived state, see [Redis storage](docs/redis-storage.md). To tune selection or failover across multiple nodes, read [node routing](docs/node-selection.md). Aurora adds optional structured logs and telemetry; start with [its installation guide](docs/aurora-installation.md).

<a id="backends"></a>
## Backend support

| | Lavalink v4 | NodeLink |
| :--- | :--- | :--- |
| Core playback | Supported | Supported |
| Search, lyrics, metadata | Depends on installed plugins and providers | Depends on native extensions and providers |
| Node selection and recovery | NyxLink | NyxLink |

Read the [verified compatibility record](docs/backend-compatibility.md) for version-specific limits. Audio acceptance and provider availability are tracked separately from protocol checks.

## Troubleshooting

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

## Develop and contribute

### Playback contract notes

- Await `player.destroy()` before recreating a player for the same guild. `manager.nodes.remove(identifier)` returns false while registered players remain attached; use `await manager.nodes.eject(identifier)` for evacuation.
- Public `queue.unshift()` respects queue admission policy; `queue.all` returns a shallow snapshot. The legacy `queue.tracks` array remains mutable for compatibility, but direct changes bypass validation and persistence.
- `player.setLoop('track', 2)` permits two additional plays. In queue mode, the count budgets individual reinsertions rather than full playlist cycles. Zero disables looping; omit count for unlimited repeats.
- Resume timeouts cancel queued, unsent commands. Once an update has been transmitted, the timeout bounds only the caller's wait. A seek acknowledgement is a backend state observation, not proof of audible seeking.

Install dependencies with `pnpm install`, then run `pnpm typecheck` and `pnpm build`. The stable regression workflow runs a pinned development test suite against the stable build and verifies the generated API reference without adding test tooling to this source-only branch. The [examples](examples/) show integration patterns; the [API reference](docs/api-reference.md) records the public surface. Changes to node routing should state which backend was exercised and whether playback was actually audible. See [NOTICE](NOTICE.md) for upstream attribution.

## More guides

[API reference](docs/api-reference.md) · [Lavalink](docs/lavalink.md) · [NodeLink](docs/nodelink.md) · [Routing](docs/node-selection.md) · [Redis storage](docs/redis-storage.md) · [Extensions](docs/extensions.md) · [Migration from Moonlink.js](docs/migrating-from-moonlink.md)

NyxLink is distributed under [OSL-3.0](LICENSE). See [NOTICE](NOTICE.md) for upstream attribution and changes.
