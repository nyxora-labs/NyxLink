const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { advisories, inspectLockfile } = require('../scripts/check-known-malicious-dependencies.cjs');

const root = path.resolve(__dirname, '..');
const lock = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8');
const fixture = (packages, snapshots) => "lockfileVersion: '9.0'\npackages:\n" + packages + '\nsnapshots:\n' + snapshots + '\n';

test('the committed lockfile excludes all five exact compromised npm versions', () => {
  assert.equal(Object.keys(advisories).length, 5);
  assert.deepEqual(inspectLockfile(lock), []);
});

for (const [id, advisory] of Object.entries(advisories)) {
  test('rejects ' + id + ' in packages or snapshots, including peer suffixes', () => {
    const expected = [{ id, advisory }];
    assert.deepEqual(inspectLockfile(fixture('  ' + id + ':', '  safe@1.0.0: {}')), expected);
    assert.deepEqual(inspectLockfile(fixture('  safe@1.0.0:', "  '" + id + "(peer@1.0.0)': {}")), expected);
    assert.deepEqual(inspectLockfile(fixture('  "' + id + '":', '  ' + id + ': {}')), expected);
  });
}

test('does not reject neighboring or similarly named package versions', () => {
  assert.deepEqual(inspectLockfile(fixture('  chalk@5.6.2:\n  chalk@5.6.10:\n  other-chalk@5.6.1:', '  chalk@5.6.2: {}')), []);
});

test('fails closed for unsupported lockfile format or missing sections', () => {
  assert.throws(() => inspectLockfile("lockfileVersion: '10.0'"), /Unsupported/);
  assert.throws(() => inspectLockfile("lockfileVersion: '9.0'\npackages:\n"), /Missing/);
  assert.throws(() => inspectLockfile(fixture('  malformed entry', '  safe@1.0.0: {}')), /Unsupported/);
});

test('validation and release workflows check the lockfile before each frozen install', () => {
  for (const name of ['pr.yml', 'release-tag-gate.yml', 'npm-publish.yml']) {
    const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');
    const installs = workflow.match(/^      - run: pnpm install --frozen-lockfile$/gm) ?? [];
    const guarded = workflow.match(/^      - run: node scripts\/check-known-malicious-dependencies\.cjs\r?\n      - run: pnpm install --frozen-lockfile$/gm) ?? [];
    assert.ok(installs.length > 0, name);
    assert.equal(guarded.length, installs.length, name);
  }
});
