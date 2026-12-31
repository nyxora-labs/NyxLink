const fs = require('node:fs');
const path = require('node:path');

// Exact affected npm versions from OSV; do not replace this with package-wide exclusions.
const advisories = Object.freeze({
  'chalk@5.6.1': 'MAL-2025-46969',
  'slice-ansi@7.1.1': 'MAL-2025-46979',
  'strip-ansi@7.1.1': 'MAL-2025-46980',
  'supports-hyperlinks@4.1.1': 'MAL-2025-46982',
  'wrap-ansi@9.0.1': 'MAL-2025-46983',
});

// A focused regression guard for pnpm's generated v9 lockfile, not a general YAML
// parser or a replacement for npm audit / Qodana.
function inspectLockfile(contents) {
  if (!/^lockfileVersion: ['"]9\.0['"]\s*$/m.test(contents)) {
    throw new Error('Unsupported pnpm lockfile version; review the dependency guard');
  }
  const matches = new Set();
  const sections = new Set();
  let section;
  for (const line of contents.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      section = /^(packages|snapshots):\s*$/.exec(line)?.[1];
      if (section) sections.add(section);
    }
    if (!section || !/^ {2}\S/.test(line)) continue;
    const key = /^ {2}(?:'([^']+)'|"([^"]+)"|([^\s:]+)):\s*(?:\{\})?\s*$/.exec(line);
    if (!key) throw new Error('Unsupported pnpm lockfile entry: ' + line);
    const id = (key[1] ?? key[2] ?? key[3]).split('(')[0];
    if (Object.hasOwn(advisories, id)) matches.add(id);
  }
  if (!sections.has('packages') || !sections.has('snapshots')) {
    throw new Error('Missing pnpm packages or snapshots section');
  }
  return [...matches].sort().map(id => ({ id, advisory: advisories[id] }));
}

if (require.main === module) {
  try {
    const contents = fs.readFileSync(path.join(__dirname, '..', 'pnpm-lock.yaml'), 'utf8');
    const matches = inspectLockfile(contents);
    if (matches.length) throw new Error(matches.map(({ id, advisory }) => id + ': https://osv.dev/vulnerability/' + advisory).join('\n'));
    console.log('Known-malicious-version guard passed (' + Object.keys(advisories).length + ' exact advisories; not a comprehensive audit).');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { advisories, inspectLockfile };
