<p align="center"><img src="assets/readme-hero.svg" alt="Audio routing for the next play" width="100%"></p>

<div align="center">

<a href="https://github.com/nyxora-labs"><img src="https://img.shields.io/badge/PART%20OF-NYXORA%20LABS-34285c?style=for-the-badge&logo=github&logoColor=c7b9ff" alt="Part of Nyxora Labs"></a>

# NyxLink

**A TypeScript client for Lavalink v4 and NodeLink.** One player API for everyday playback, with backend-aware features and recovery.

<a href="https://www.npmjs.com/package/nyxlink"><img alt="npm release" src="https://img.shields.io/npm/v/nyxlink?style=flat-square&logo=npm&label=release&color=8b5cf6"></a>
<a href="https://github.com/nyxora-labs/NyxLink/actions/workflows/pr.yml"><img alt="Development CI" src="https://github.com/nyxora-labs/NyxLink/actions/workflows/pr.yml/badge.svg?branch=dev"></a>
<a href="https://nodejs.org"><img alt="Node.js 22.12+" src="https://img.shields.io/badge/node-%E2%89%A522.12-43853d?style=flat-square&logo=node.js&logoColor=white"></a>
<a href="LICENSE"><img alt="OSL-3.0" src="https://img.shields.io/badge/license-OSL--3.0-9b87d4?style=flat-square"></a>

[Quick start](#quick-start) · [API reference](docs/api-reference.md) · [Compatibility](docs/backend-compatibility.md) · [Español](https://github.com/nyxora-labs/NyxLink/blob/dev/docs/readme-es.md)

</div>

---

## What it does

NyxLink connects your Discord application to an audio server. It manages nodes, players, track search, queues, playback state and recovery while exposing the capabilities supported by each backend.

- 🎧 **Playback:** queues, pause, resume, skip, seek, volume, repeat and autoplay.
- 🔀 **Node routing:** select eligible nodes and recover players after connection failures.
- 🎚️ **Backend features:** common controls plus NodeLink extensions and Lavalink plugins.
- 💾 **State:** in-memory, local or Redis-backed storage.
- 🌌 **Aurora:** optional structured logs and observability integrations.

NyxLink does **not** decode audio or replace Lavalink/NodeLink. Those servers handle audio processing and delivery. NyxLink began with Moonlink.js and is independently maintained; see [NOTICE](NOTICE.md) for lineage and attribution.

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

## Backends

Lavalink and NodeLink share a protocol foundation, but their plugins and native extensions differ. NyxLink checks capabilities instead of assuming every operation exists on every server.

| | Lavalink | NodeLink |
| --- | --- | --- |
| Core playback | ✓ | ✓ |
| Search | LavaSearch + provider plugins | Native search modifiers |
| Track metadata | LavaSrc plugin | Holo Tracks and native pluginInfo |
| Lyrics | LavaLyrics plugin | Native lyrics and subscriptions |
| Extended audio | Plugins, depending on configuration | Native extensions when available |
| Routing and recovery | NyxLink | NyxLink |

See [the compatibility record](docs/backend-compatibility.md) for tested versions and exact feature limits.

## Documentation

- [API reference](docs/api-reference.md)
- [Lavalink support](docs/lavalink.md) · [NodeLink support](docs/nodelink.md)
- [Node selection and failover](docs/node-selection.md)
- [Redis storage](docs/redis-storage.md)
- [Audio mixer](docs/mixer.md) · [Extensions](docs/extensions.md)
- [Aurora logging](docs/aurora-installation.md) · [Observability](docs/aurora-observability.md)
- [Migration from Moonlink.js](docs/migrating-from-moonlink.md)
- [Changelog](CHANGELOG.md)

## License

NyxLink is distributed under the [Open Software License 3.0](LICENSE). Upstream attribution and modifications are recorded in [NOTICE](NOTICE.md).
