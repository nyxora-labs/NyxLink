<p align="center"><img src="assets/readme-hero.svg" alt="NyxLink — audio routing" width="100%"></p>
<div align="center">
<a href="https://github.com/nyxora-labs"><img src="https://img.shields.io/badge/Part%20of-Nyxora%20Labs-33255d?style=flat-square&logo=github&logoColor=white" alt="Part of Nyxora Labs"></a>

# ✦ NyxLink

**One player interface. Two audio backends.**

TypeScript client for Lavalink v4 and NodeLink, built for Discord music applications.

<a href="https://www.npmjs.com/package/nyxlink"><img alt="npm release" src="https://img.shields.io/npm/v/nyxlink?style=flat-square&logo=npm&label=release&color=8b5cf6"></a> <a href="https://github.com/nyxora-labs/NyxLink/actions/workflows/pr.yml"><img alt="Development CI" src="https://github.com/nyxora-labs/NyxLink/actions/workflows/pr.yml/badge.svg?branch=dev"></a>

[Get started](#quick-start)　·　[API](docs/api-reference.md)　·　[Compatibility](docs/backend-compatibility.md)　·　[Español](https://github.com/nyxora-labs/NyxLink/blob/dev/docs/readme-es.md)
</div>

---

## ✦ From a node to a music experience

NyxLink connects your Discord application to an audio server and handles players, queues, playback state and node recovery. Your server processes the audio; NyxLink gives your bot a consistent way to control it.

| Playback | Routing | Extensions |
| :--- | :--- | :--- |
| Search, queue, seek, volume, repeat and autoplay. | Select eligible nodes and recover after failures. | Use supported NodeLink features and Lavalink plugins. |

Choose in-memory, local or Redis-backed state. Aurora adds optional structured logging and observability. NyxLink is independently maintained from Moonlink.js; [lineage and attribution](NOTICE.md).


## Quick start

You'll need Node.js 22.12+, a Discord application and an accessible Lavalink v4 or NodeLink server.

```bash
npm install nyxlink discord.js@14
```

Create a Discord client and configure the node connection with your server's host, port and password:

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

Register the connector before logging in, and wait for `nodeReady` before sending playback commands. See the [working Discord.js example](examples/discordjs.cjs) for a complete setup and [the TypeScript example](examples/discordjs.ts) if you use TypeScript.

## ◈ Choose your backend

**Lavalink v4** offers core playback and optional plugins. **NodeLink** adds native capabilities. NyxLink checks what the connected server supports; see the [compatibility record](docs/backend-compatibility.md) for exact limits.

## ↗ Explore

[API reference](docs/api-reference.md) · [Lavalink](docs/lavalink.md) · [NodeLink](docs/nodelink.md) · [Routing](docs/node-selection.md) · [Redis](docs/redis-storage.md) · [Extensions](docs/extensions.md) · [Changelog](CHANGELOG.md)

<sub>Distributed under <a href="LICENSE">OSL-3.0</a>. See <a href="NOTICE.md">NOTICE</a> for upstream attribution.</sub>
