const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const workflow = name => fs.readFileSync(path.join(root, '.github', 'workflows', name), 'utf8');
const release = workflow('release-tag-gate.yml');
const extended = workflow('stabilization-endurance.yml');
const manual = workflow('npm-publish.yml');

test('both release tag types trigger an immutable package gate', () => {
  assert.ok(release.includes("'v[0-9]*.[0-9]*.[0-9]*-rc.[0-9]*'"));
  assert.ok(release.includes("'v[0-9]*.[0-9]*.[0-9]*'"));
  assert.ok(release.includes("'!v*-dev.*'"));
  assert.match(release, /release:check-tag/);
  assert.match(release, /check-npm-registry\.cjs --report-only/);
  assert.match(release, /pnpm run test:package/);
  assert.match(release, /pnpm run pack:check/);
  assert.match(release, /pnpm run test:coverage/);
  assert.match(release, /pnpm audit --prod --audit-level=high/);
});

test('immutable tags also run extended, not merely smoke, backend endurance', () => {
  assert.ok(extended.includes("'v[0-9]*.[0-9]*.[0-9]*-rc.[0-9]*'"));
  assert.ok(extended.includes("'v[0-9]*.[0-9]*.[0-9]*'"));
  assert.ok(extended.includes("'!v*-dev.*'"));
  assert.match(extended, /uses: \.\/\.github\/workflows\/endurance\.yml/);
  assert.match(extended, /seconds: '600'/);
});

test('tag release and endurance validation remain read-only and cannot publish packages', () => {
  for (const data of [release, extended]) {
    assert.match(data, /permissions:\s*\n\s*contents: read/);
    assert.doesNotMatch(data, /^\s*(?:run:|-)\s*(?:npm|pnpm|npx)\s+publish\b/m);
    assert.doesNotMatch(data, /NODE_AUTH_TOKEN|NPM_TOKEN|id-token:\s*write/);
  }
  assert.match(manual, /workflow_dispatch:/);
  assert.match(manual, /release:check-registry/);
});

test('the published npm version and channel are validated by a separate preflight', () => {
  const registry = fs.readFileSync(path.join(root, 'scripts', 'check-npm-registry.cjs'), 'utf8');
  assert.match(registry, /validateReleaseManifest/);
  assert.match(registry, /versionAlreadyPublished/);
  assert.match(registry, /npmPublishPermissionVerified: false/);
  assert.match(registry, /publicationPerformed: false/);
});

test('only validated archives are uploaded for manual and tag release preparation', () => {
  for (const data of [release, manual, workflow('pr.yml')]) {
    assert.match(data, /pnpm run test:package/);
    assert.match(data, /path: \.runtime\/validated-distribution\//);
    assert.match(data, /if-no-files-found: error/);
    assert.ok(data.indexOf('pnpm run test:package') < data.indexOf('path: .runtime/validated-distribution/'));
  }
});

test('release tags rerun Redis, backend protocols, expanded plugins and proposal contracts',()=>{
 for(const name of ['backend-integration.yml','redis-storage.yml','lavalink-plugin-matrix.yml','nodelink-proposals.yml']){
  const data=workflow(name);
  assert.ok(data.includes("'v[0-9]*.[0-9]*.[0-9]*-rc.[0-9]*'"),name);
  assert.ok(data.includes("'v[0-9]*.[0-9]*.[0-9]*'"),name);
  assert.ok(data.includes("'!v*-dev.*'"),name);
  assert.doesNotMatch(data,/continue-on-error:\s*true/,name);
 }
 assert.match(release,/node: \[22, 24\]/);
 assert.match(release,/generate-api-reference\.cjs --check/);
 assert.match(release,/validated-release-distribution-node-/);
});

test('continuous soak is manually armed on a dedicated runner, never a PR or push job',()=>{
 const data=workflow('long-protocol-soak.yml');
 assert.match(data,/workflow_dispatch:/);
 assert.doesNotMatch(data,/^  (push|pull_request|schedule):/m);
 assert.match(data,/runs-on: \[self-hosted, linux, x64, nyxlink-soak\]/);
 assert.match(data,/cancel-in-progress: false/);
 assert.match(data,/timeout-minutes: 4440/);
 assert.match(data,/test-soak\.cjs --hours "\$SOAK_HOURS" --armed/);
 assert.match(data,/check-endurance-evidence\.cjs --release-profile --soak/);
 assert.match(data,/path: \.runtime\/soak-verification\/result\.json/);
 assert.doesNotMatch(data,/NODE_AUTH_TOKEN|NPM_TOKEN|id-token:\s*write/);
});

test('dedicated soak verifies only the report from the current CI run attempt',()=>{
 const data=workflow('long-protocol-soak.yml');
 assert.match(data,/NYXLINK_SOAK_RUN_KEY: ci-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
 assert.ok(data.includes('reports=(.runtime/soak/"$NYXLINK_SOAK_RUN_KEY"/*.json)'));
 assert.doesNotMatch(data,/reports=\(\.runtime\/soak\/\*\.json\)/);
});

test('npm OIDC staging is explicit, development-only and isolated from validation',()=>{
 assert.match(manual,/workflow_dispatch:/);
 assert.doesNotMatch(manual,/^  (push|pull_request|schedule):/m);
 assert.match(manual,/default: false/);
 assert.match(manual,/if: inputs\.stage == true/);
 assert.match(manual,/needs: validate/);
 assert.match(manual,/id-token: write/);
 assert.equal((manual.match(/id-token: write/g)||[]).length,2);
 assert.doesNotMatch(manual.split('\n  stage:\n')[0],/id-token: write/);
 assert.doesNotMatch(manual.split('\n  publish_direct:\n')[0],/\bnpm publish\b|\bnpm dist-tag (?:add|rm)\b/);
 assert.doesNotMatch(manual.split('\n  stage_token:\n')[0],/NODE_AUTH_TOKEN|NPM_TOKEN/);
 assert.match(manual,/npm stage publish "\.\/\$archive" --tag dev/);
 assert.match(manual,/sha256sum -c -/);
 assert.match(manual,/verify-stage-artifact\.cjs/);
});

test('short and extended endurance cover independent legacy and pinned release profiles',()=>{
 const data=workflow('endurance.yml');
 assert.match(data,/profile: \[baseline, release\]/);
 assert.match(data,/fail-fast: false/);
 assert.match(data,/NYXLINK_NODELINK_PROFILE: \$\{\{ matrix\.profile \}\}/);
 assert.match(data,/check-endurance-evidence\.cjs --release-profile/);
 assert.match(data,/stability-evidence-release/);
});

test('long release soak keeps dedicated runner and immutable trusted repository bounds after transfer',()=>{
 const data=workflow('long-protocol-soak.yml');
 assert.match(data,/github\.repository == 'nyxora-labs\/NyxLink' && github\.repository_id == '1442377085'/);
 assert.match(data,/github\.event_name == 'workflow_dispatch'/);
 assert.match(data,/github\.ref == 'refs\/heads\/dev'/);
 assert.match(data,/startsWith\(github\.ref, 'refs\/tags\/v'\)/);
 assert.match(data,/NYXLINK_NODELINK_PROFILE: release/);
 assert.match(data,/check-endurance-evidence\.cjs --release-profile --soak/);
 // Validation and all release routes must bind the new canonical repository and immutable ID.
 const trustedDev = /github\.repository == 'nyxora-labs\/NyxLink' && github\.repository_id == '1442377085' && github\.ref == 'refs\/heads\/dev'/g;
 assert.equal((manual.match(trustedDev)||[]).length,4);
 assert.doesNotMatch(manual,/github\.repository == 'SebasLoadJs\/NyxLink'/);
});

test('expanded and primary plugin checks isolate historical and released server profiles without suppressing failure',()=>{
 const expanded=workflow('lavalink-plugin-matrix.yml'), primary=workflow('backend-integration.yml');
 assert.match(expanded,/server: \[baseline, release\]/);
 assert.match(expanded,/pull_request:/);
 assert.match(expanded,/persist-credentials: false/);
 assert.match(expanded,/test-lavalink-plugin-matrix\.cjs "\$PLUGIN_PROFILE" "\$SERVER_PROFILE"/);
 assert.match(expanded,/xm-mod-http, xm-mod-local, xm-native/);
 assert.match(expanded,/matrix\.server == 'release'/);
 assert.match(primary,/server: \[baseline, release\]/);
 assert.match(primary,/test-lavalink-plugins\.cjs "\$SERVER_PROFILE"/);
 assert.match(primary,/lavalink-real-plugin-evidence-release/);
 for(const data of [expanded,primary]){
  assert.match(data,/contents: read/);
  assert.match(data,/fail-fast: false/);
  assert.doesNotMatch(data,/pull_request_target|self-hosted|id-token:\s*write|continue-on-error:\s*true/);
 }
});

test('plugin matrix evidence is independently aggregated for both servers without masking failed jobs',()=>{
 const data=workflow('lavalink-plugin-matrix.yml');
 assert.match(data,/needs: plugin/);
 assert.match(data,/always\(\) && !cancelled\(\)/);
 assert.match(data,/uses: actions\/download-artifact@v4/);
 assert.match(data,/pattern: plugin-matrix-\*/);
 assert.match(data,/check-plugin-matrix-evidence\.cjs "\$SERVER_PROFILE"/);
 assert.match(data,/verified-lavalink-plugin-matrix-\$\{\{ matrix\.server \}\}/);
 assert.doesNotMatch(data,/continue-on-error:\s*true/);
});

test('temporary token staging is explicit, isolated and cannot publish directly',()=>{
 const [withoutToken, token] = manual.split('\n  publish_direct:\n')[0].split('\n  stage_token:\n');
 assert.match(withoutToken,/authentication:\s*\n[\s\S]*?default: oidc/);
 assert.match(withoutToken,/inputs\.stage == true && inputs\.publish_direct == false && inputs\.authentication == 'oidc'/);
 assert.doesNotMatch(withoutToken,/NODE_AUTH_TOKEN|NYXLINK_NPM_TOKEN/);
 assert.match(token,/inputs\.stage == true && inputs\.publish_direct == false && inputs\.authentication == 'token'/);
 assert.match(token,/needs: validate/);
 assert.match(token,/permissions:\s*\n\s*contents: read/);
 assert.doesNotMatch(token,/id-token: write|actions\/checkout|pnpm install|npm stage approve|continue-on-error/);
 assert.equal((token.match(/\$\{\{ secrets\.NYXLINK_NPM_TOKEN \}\}/g)||[]).length,1);
 assert.match(token,/NODE_AUTH_TOKEN: \$\{\{ secrets\.NYXLINK_NPM_TOKEN \}\}/);
 assert.ok(token.indexOf('sha256sum -c -') < token.indexOf('NODE_AUTH_TOKEN:'));
 assert.ok(token.indexOf('p.publishConfig?.tag!=="dev"') < token.indexOf('NODE_AUTH_TOKEN:'));
 assert.match(token,/npm stage publish "\.\/\$archive" --tag dev --access public --ignore-scripts --registry=https:\/\/registry\.npmjs\.org\//);
 assert.doesNotMatch(token,/\bnpm publish\b|\bnpm dist-tag\b/);
});

test('OIDC direct publish is opt-in, mutually exclusive, exact-archive and development-only',()=>{
 const [beforeDirect, direct] = manual.split('\n  publish_direct:\n');
 assert.match(beforeDirect,/publish_direct:\s*\n[\s\S]*?default: false/);
 assert.match(beforeDirect,/STAGE_REQUESTED: \$\{\{ inputs\.stage \|\| inputs\.publish_direct \}\}/);
 assert.match(beforeDirect,/\[\[ "\$STAGE_REQUESTED" == false && "\$AUTHENTICATION" == oidc \]\]/);
 assert.match(direct,/inputs\.publish_direct == true && inputs\.stage == false && inputs\.authentication == 'oidc'/);
 assert.match(direct,/needs: validate/);
 assert.match(direct,/id-token: write/);
 assert.doesNotMatch(direct,/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN|actions\/checkout|npm stage approve|continue-on-error: true/);
 assert.match(direct,/test "\$VERSION" = "\$CONFIRM_VERSION"/);
 assert.match(direct,/p\.publishConfig\?\.tag!=="dev"/);
 assert.ok(direct.indexOf('sha256sum -c -') < direct.indexOf('npm publish "./$archive"'));
 assert.equal((direct.match(/\bnpm publish\b/g)||[]).length,1);
 assert.match(direct,/npm publish "\.\/\$archive" --tag dev --access public --ignore-scripts --registry=https:\/\/registry\.npmjs\.org\//);
 assert.doesNotMatch(manual,/\bnpm dist-tag (?:add|rm)\b/);
});
