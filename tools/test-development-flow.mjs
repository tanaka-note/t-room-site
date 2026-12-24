import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, affected, changedFiles, ciPlan, commands, targets, installDirectories, browserTests } from './verify-plan.mjs';
import { dependencyInstallPlan, installArgs } from './install-verify-dependencies.mjs';
import { localConfig } from './local-dev.mjs';
import { assertPreviewSafe, prepareReleaseDependencies, releaseProfile } from './release.mjs';
import { safeEvent } from './worker-logs.mjs';
import { normalizeTextForHash } from './web-app-registry.mjs';
import { productionPlan } from './release-actions.mjs';

test('Diary sealed trust and backup protocol changes also verify their Backup Worker consumer',()=>{
  for(const path of ['diary-worker/e2ee/trust.mjs','diary-worker/e2ee/backup.mjs'])assert.ok(affected([path]).includes('backup'),path);
});
test('shared backup schema changes verify every generated browser restore consumer',()=>{
  for(const path of ['backup-worker/src/registry.js','backup-worker/src/schema-guard.js'])
    for(const consumer of ['backup','security','diary','billing'])assert.ok(affected([path]).includes(consumer),`${path}: ${consumer}`);
  assert.ok(affected(['security-worker/tools/build-billing-restore.mjs']).includes('billing'));
});
test('Ubuntu browser setup normalizes regional mirrors while preserving suites, signatures and other repositories',()=>{
  const workflow=readFileSync(resolve(root,'.github/workflows/verify.yml'),'utf8');
  const command=workflow.match(/sudo sed -i -E 's#([^#]+)#([^#]+)#g'/);
  assert.ok(command,'the configured APT source transformation must be tested');
  const transform=text=>text.replace(new RegExp(command[1],'g'),command[2]);
  const sources=workflow.match(/for source in ([^;\n]+); do/)[1].trim().split(/\s+/);
  assert.ok(sources.includes('/etc/apt/apt-mirrors.txt'),'indirect mirror+file sources must normalize their actual mirror list');
  const mirrorList='http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\n';
  const normalizedMirrors='https://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\n';
  assert.equal(transform(mirrorList),normalizedMirrors);
  const indirect='Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates noble-backports\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n';
  assert.equal(transform(indirect),indirect,'keep the configured indirect source and its trust settings');
  if(process.platform!=='win32')assert.equal(execFileSync('sed',['-E',`s#${command[1]}#${command[2]}#g`],{input:mirrorList,encoding:'utf8'}),normalizedMirrors);
  for(const host of ['azure.archive.ubuntu.com','us-east-2.ec2.archive.ubuntu.com','eu-west-1.ec2.archive.ubuntu.com','us.archive.ubuntu.com','archive.ubuntu.com']) {
    const source=`deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://${host}/ubuntu noble main restricted\n`;
    assert.equal(transform(source),'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble main restricted\n');
  }
  const deb822='Types: deb\nURIs: http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\nSuites: noble noble-updates\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n';
  assert.equal(transform(deb822),deb822.replace('http://us-east-2.ec2.archive.ubuntu.com','https://archive.ubuntu.com'));
  const other='deb http://security.ubuntu.com/ubuntu noble-security main\ndeb https://packages.microsoft.com/ubuntu/24.04/prod noble main\ndeb https://archive.ubuntu.com.example.test/ubuntu stable main\n';
  assert.equal(transform(other),other);
  assert.equal(transform(transform(deb822)),transform(deb822));
});

test('the retired Health Worker has a route and no data or shared-service bindings', () => {
  const config = JSON.parse(readFileSync(resolve(root, 'health-worker/wrangler.jsonc'), 'utf8'));
  assert.equal(config.name, 't-room-health');
  assert.deepEqual(config.routes.map(route => route.pattern), ['tanaka-note.com/health*']);
  for (const key of ['assets', 'vars', 'd1_databases', 'services', 'queues']) {
    assert.equal(Object.hasOwn(config, key), false, key);
  }
});

test('asset report data, rendering, update tools and tests always select the standard site regression', () => {
  for (const path of ['asset-report-k7m4q9x2/report.js', 'asset-report-k7m4q9x2/data/portfolio-data.mjs',
    'asset-report-k7m4q9x2/portfolio-model.mjs', 'tools/test-asset-report-data.mjs',
    'tools/test-asset-report-history.mjs', 'tools/test-asset-report-retirement.browser.mjs', 'tools/fixtures/asset-report.mjs']) {
    assert.deepEqual(affected([path]), ['site'], path);
  }
  assert.ok(commands('site').some(command => command.script === 'asset-report:test'));
  assert.ok(browserTests('site').includes('tools/test-asset-report-retirement.browser.mjs'));
});

test('diary JavaScript changes select read-only build freshness verification before regressions', () => {
  assert.deepEqual(affected(['diary-worker/public/diary.js']), ['diary']);
  const profile = commands('diary');
  const freshness = profile.findIndex(command => command.args?.join(' ') === 'tools/check-web-app-builds.mjs --target t-room-diary');
  assert.ok(freshness >= 0);
  assert.equal(profile[freshness].cwd, '.');
  assert.ok(freshness < profile.findIndex(command => command.args?.includes('tests/entry-time.e2e.mjs')));
});

test('Cloud edits do not select Android, Downloader or unrelated services', () => {
  assert.deepEqual(affected(['cloud-worker/public/cloud.js']), ['cloud']);
  assert.deepEqual(affected(['cloud-worker/tests/manual-thumbnail-api.mjs']), ['cloud']);
});
test('shared authentication, PRF and SW changes include consumers', () => {
  assert.deepEqual(affected(['assets/session-secret.mjs']), ['cloud', 'security', 'diary', 'billing', 'downloader', 'downloader2', 'ai', 'inventory', 'health', 'payments', 'household', 'calendar', 'portfolio', 'workout', 'study-log', 'auth']);
  const auth = affected(['assets/session-policy.mjs']);
  for (const t of ['cloud', 'diary', 'billing', 'workout', 'auth']) assert.ok(auth.includes(t), t);
  assert.ok(affected(['security-worker/src/index.js']).includes('auth'));
  assert.ok(affected(['security-worker/src/index.js']).includes('workout'));
  assert.ok(affected(['cloud-worker/public/crypto-vault.js']).includes('security'));
  assert.deepEqual(affected(['diary-worker/public/service-worker.js']), ['diary']);
  assert.deepEqual(affected(['diary-worker/public/manifest.webmanifest']), ['diary']);
  assert.ok(commands('diary').some(command => command.args?.includes('tools/verify-web-contracts.mjs')));
  assert.deepEqual(affected(['android-ai-chat/app/build.gradle.kts']), ['android-ai-chat']);
  assert.deepEqual(affected(['android-calendar/app/build.gradle.kts']), ['android-calendar']);
  assert.deepEqual(affected(['calendar-worker/src/api.js']), ['calendar']);
  assert.deepEqual(affected(['AGENTS.md', 'docs/development.md']), []);
});
test('Downloader 2 components select only Downloader 2 while unknown files remain site-safe', () => {
  for (const path of [
    'downloader2-worker/src/index.js',
    'downloader2-extension/service-worker.js',
    'downloader2-native/src/Tlain.Downloader2.Host/Program.cs',
    'downloader2-fixtures/server.mjs'
  ]) assert.deepEqual(affected([path]), ['downloader2'], path);
  assert.deepEqual(affected(['unknown-runtime/index.js']), ['site']);
  assert.deepEqual(affected(['docs/downloader2.md']), []);
});

test('T-Cloud Windows is verified on Windows without selecting a production Worker', () => {
  assert.deepEqual(affected(['tcloud-windows/src/TCloud.Sync.Core/SyncPlanner.cs']), ['tcloud-windows']);
  assert.deepEqual(affected(['tools/verify-tcloud-windows.mjs']), ['tooling', 'tcloud-windows']);
  assert.deepEqual(affected(['tools/build-tcloud-shell-probe.mjs']), ['tooling', 'tcloud-windows']);
  assert.deepEqual(affected(['tools/build-tcloud-windows.mjs']), ['tooling','tcloud-windows']);
  assert.ok(affected(['cloud-worker/public/crypto-vault.js']).includes('tcloud-windows'));
  assert.deepEqual(affected(['tcloud-windows/README.md']), []);
  assert.deepEqual(commands('tcloud-windows'), [{cwd:'.',args:['tools/verify-tcloud-windows.mjs']}]);
  const workflow = readFileSync(resolve(root, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /tcloud-windows:\r?\n\s+needs: plan\r?\n\s+if: needs\.plan\.outputs\.tcloud_windows == 'true'\r?\n\s+runs-on: windows-latest/);
  assert.match(workflow, /TCLOUD_WINDOWS: \$\{\{ needs\.tcloud-windows\.result \}\}/);
});

test('Inventory changes have an isolated verify and deployment profile', () => {
  assert.deepEqual(affected(['inventory-worker/src/index.js']), ['inventory']);
  assert.deepEqual(affected(['inventory-worker/README.md']), []);
  assert.ok(commands('inventory').some(c => c.script === 'test'));
  assert.deepEqual(installDirectories(['inventory']), ['.', 'inventory-worker']);
});

test('Inventory WebKit installation and execution are isolated to the Inventory target', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/verify.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('  inventory-webkit-macos:'),workflow.indexOf('  cloud-webkit-macos:'));
  assert.match(job, /if: contains\(fromJSON\(needs\.plan\.outputs\.node\), 'inventory'\)/);
  assert.match(job, /runs-on: macos-15/);
  assert.match(job, /pnpm --dir inventory-worker exec playwright install webkit/);
  assert.match(job, /TROOM_BROWSER: webkit[\s\S]*inventory-worker\/test\/inventory\.browser\.mjs/);
  assert.doesNotMatch(job, /continue-on-error/);
  const gate = workflow.slice(workflow.indexOf('\n  verify:'));
  assert.match(gate, /needs: \[plan, node, inventory-webkit-macos,/);
  assert.match(gate, /\[\[ "\$INVENTORY_MACOS" =~ \^\(success\|skipped\)\$ \]\]/);
  assert.match(workflow, /Install Inventory Chromium\r?\n\s+if: matrix\.target == 'inventory'\r?\n\s+run: pnpm --dir inventory-worker exec playwright install --with-deps chromium/);
});
test('affected mapping is order independent and unknown runtime files are not silently skipped', () => {
  const paths = ['assets/session-policy.mjs', 'assets/pwa-auto-update.js'];
  assert.deepEqual(affected(paths), affected([...paths].reverse()));
  assert.deepEqual(affected(['new-app/index.html']), ['site']);
  assert.deepEqual(affected(['.github/workflows/verify.yml']), ['tooling']);
  assert.deepEqual(affected(['tools/install-verify-dependencies.mjs']), ['tooling']);
  for (const path of ['tools/web-app-registry.mjs', 'tools/test-web-app-build-freshness.mjs']) {
    assert.deepEqual(affected([path]), ['tooling', 'site']);
    assert.ok(commands('tooling').some(command => command.args?.includes('tools/test-web-app-build-freshness.mjs')));
  }
});
test('Cloud media release gate isolates platform-specific WebKit diagnostics', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/verify.yml'), 'utf8');
  const nodeJob = workflow.slice(workflow.indexOf('  node:'), workflow.indexOf('\n  cloud-webkit-macos:'));
  assert.match(nodeJob, /Cloud Linux WebKit TS remux regression[\s\S]*TROOM_SEEK_CASE: ts/);
  assert.doesNotMatch(nodeJob, /Cloud WebKit minimal native control|Cloud WebKit headed native comparison|Cloud current WebKit native comparison/);
  const macJob = workflow.slice(workflow.indexOf('  cloud-webkit-macos:'), workflow.indexOf('\n  android:'));
  assert.match(workflow, /cloud_macos_runner:[\s\S]*options: \[macos-26, macos-26-intel\]/);
  assert.match(macJob, /runs-on: \$\{\{ inputs\.cloud_macos_runner \|\| 'macos-26' \}\}/);
  const intelTools = macJob.slice(macJob.indexOf('      - name: Install prebuilt Intel macOS test tools'), macJob.indexOf('      - name: Install Cloud verification dependencies'));
  assert.match(intelTools, /Install prebuilt Intel macOS test tools\r?\n\s+if: runner\.arch == 'X64'/);
  assert.match(intelTools, /coreutils = \{ version = "==9\.12", build = "had63097_0" \}/);
  assert.match(intelTools, /expose gtimeout timeout/);
  assert.match(intelTools, /switchaudio-osx\/1\.2\.2\/SwitchAudioSource/);
  assert.doesNotMatch(intelTools, /brew install/);
  assert.match(macJob, /Calibrate actual audio output independently of WebKit\r?\n\s+env:/);
  assert.match(macJob, /Cloud macOS WebKit full media regression\r?\n\s+if: \$\{\{ !cancelled\(\) \}\}\r?\n\s+env:/);
  assert.match(macJob, /Install isolated current macOS WebKit comparison\r?\n\s+if: github\.event_name == 'workflow_dispatch'\r?\n\s+continue-on-error: true/);
  assert.match(macJob, /Cloud current macOS WebKit full media comparison\r?\n\s+if: github\.event_name == 'workflow_dispatch'\r?\n\s+continue-on-error: true/);
});
test('content build hashes ignore checkout line endings', () => {
  const app = { id: 'fixture', publicUrls: ['/fixture/'] };
  const contract = { buildMeta: 'troom-app-build', autoUpdateMeta: 'troom-auto-update', autoUpdateValue: 'enabled' };
  const source = '<!doctype html>\n<html>\n<head></head>\n<body></body>\n</html>\n';
  assert.equal(normalizeTextForHash(source, app, contract), normalizeTextForHash(source.replaceAll('\n', '\r\n'), app, contract));
});
test('diff handles staged/unstaged/untracked files, deletion and rename without losing old owner', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 't-lain-diff-'));
  const git = args => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  try {
    git(['init']); git(['config', 'user.email', 'fixture@example.test']); git(['config', 'user.name', 'fixture']);
    writeFileSync(resolve(dir, 'before.js'), 'one'); git(['add', '.']); git(['commit', '-m', 'fixture']);
    git(['mv', 'before.js', 'after.js']); writeFileSync(resolve(dir, 'untracked.js'), 'two');
    assert.deepEqual(changedFiles(undefined, undefined, dir).sort(), ['after.js', 'before.js', 'untracked.js']);
    assert.throws(() => changedFiles('missing-ref', 'HEAD', dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('CI plans keep cumulative branch changes and main reversions without selecting unrelated services', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 't-lain-ci-plan-'));
  const git = args => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (path, content) => {
    mkdirSync(resolve(dir, path, '..'), { recursive: true });
    writeFileSync(resolve(dir, path), content);
    git(['add', '.']); git(['commit', '-m', path]);
    return git(['rev-parse', 'HEAD']);
  };
  try {
    git(['init', '-b', 'main']); git(['config', 'user.email', 'fixture@example.test']); git(['config', 'user.name', 'fixture']);
    const base = commit('docs/base.md', 'base');
    git(['checkout', '-b', 'codex/fixture']);
    const cloud = commit('cloud-worker/public/cloud.js', 'cloud');
    const head = commit('docs/follow-up.md', 'docs after unverified cloud push');
    const branch = { event: 'push', ref: 'refs/heads/codex/fixture', head, defaultBranch: 'main' };
    assert.deepEqual(ciPlan({ ...branch, base: '0'.repeat(40) }, dir), ['cloud']);
    assert.deepEqual(ciPlan({ ...branch, base: cloud }, dir), ['cloud']);
    assert.deepEqual(ciPlan({ event: 'pull_request', base, head }, dir), ['cloud']);
    const main = { event: 'push', ref: 'refs/heads/main' };
    assert.deepEqual(ciPlan({ ...main, base, head: cloud }, dir), ['cloud']);
    assert.deepEqual(ciPlan({ ...main, base: cloud, head: base }, dir), ['cloud']);
    assert.deepEqual(ciPlan({ ...main, base: cloud, head }, dir), []);
    for (const path of ['downloader2-native/src/fixture.cs', 'downloader-worker/container/fixture.py',
      'ai-worker/src/fixture.js', 'android-ai-chat/app/fixture.kt', 'health-worker/src/fixture.js']) {
      const retired = commit(path, 'retired fixture');
      assert.deepEqual(ciPlan({ ...branch, head: retired }, dir), ['cloud'], path);
      assert.deepEqual(ciPlan({ ...main, base: retired + '^', head: retired }, dir), [], path);
    }
    const closure = commit('site-worker/retired-services.mjs', 'retired route response');
    assert.deepEqual(ciPlan({ ...main, base: closure + '^', head: closure }, dir), ['site']);
    const siteApp = { id: 'site', deployTarget: 't-room-site' };
    const diaryApp = { id: 'diary', deployTarget: 't-room-diary' };
    const registry = (apps, schemaVersion = 1) => JSON.stringify({ schemaVersion, apps });
    const releaseBase = commit('web-apps.json', registry([siteApp, diaryApp]));
    commit('cloud-worker/public/cloud.js', 'cloud photo sharing');
    commit('diary-worker/public/diary.js', 'diary photo sharing');
    const diaryAsset = { ...diaryApp, assetCopies: [{ source: 'cloud-worker/public/photo.js', copy: 'diary-worker/public/photo.js' }] };
    const releaseHead = commit('web-apps.json', registry([siteApp, diaryAsset]));
    const release = (before, after) => {
      const context = { ...main, base: before, head: after, enabled: true };
      return productionPlan(ciPlan(context, dir), context, dir);
    };
    assert.deepEqual(ciPlan({ ...main, base: releaseBase, head: releaseHead }, dir), ['site', 'cloud', 'diary']);
    assert.deepEqual(release(releaseBase, releaseHead), ['cloud', 'diary']);
    const siteContent = commit('index.html', 'changed site');
    assert.deepEqual(release(releaseBase, siteContent), ['site', 'cloud', 'diary']);
    const siteRegistry = commit('web-apps.json', registry([{ ...siteApp, cachePrefix: 'new-' }, diaryAsset]));
    assert.deepEqual(release(siteContent, siteRegistry), ['site']);
    const sharedRegistry = commit('web-apps.json', registry([{ ...siteApp, cachePrefix: 'new-' }, diaryAsset], 2));
    assert.deepEqual(release(siteRegistry, sharedRegistry), ['site']);
    const retiredTargets = ['ai', 'android-ai-chat', 'container-unit', 'downloader', 'downloader2', 'health'];
    assert.deepEqual(ciPlan({ event: 'workflow_dispatch' }, dir), targets.filter(target => !retiredTargets.includes(target)));
    assert.throws(() => ciPlan({ ...branch, defaultBranch: 'missing-ref' }, dir));
    assert.throws(() => ciPlan({ ...main, base: 'missing-ref', head }, dir));
    assert.throws(() => ciPlan({ event: 'pull_request', head }, dir));
    assert.throws(() => ciPlan({ event: 'unsupported', head }, dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('CI automatically checks development pushes and never supersedes main push validation', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/verify.yml'), 'utf8');
  assert.match(workflow, /pull_request:\r?\n\s+push:\r?\n\s+branches: \[main, 'codex\/\*\*'\]/);
  assert.match(workflow, /group: verify-\$\{\{ github\.ref == 'refs\/heads\/main' && github\.run_id \|\|/);
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/main' \}\}/);
  assert.match(workflow, /const context=\{event:process\.env\.VERIFY_EVENT,ref:process\.env\.VERIFY_REF,base:process\.env\.BASE_SHA,head:process\.env\.HEAD_SHA\}/);
  assert.match(workflow, /ciPlan\(context\)/);
  assert.match(workflow, /const workoutLaunch=workoutLaunchRequiresOrderedRelease\(context\)/);
  assert.match(workflow, /productionPlan\(selected,\{[^\n]+workoutLaunch,studyLogLaunch\}\)/);
});
test('profiles only reference existing scripts/tests and no production mutations', () => {
  for (const target of targets) for (const c of commands(target)) {
    if (c.gradle) continue;
    if (c.script) assert.ok(JSON.parse(readFileSync(resolve(root, c.cwd, 'package.json'), 'utf8')).scripts[c.script]);
    else for (const p of c.args.filter(p => /\.(?:js|mjs|cjs)$/.test(p))) assert.ok(existsSync(resolve(root, c.cwd, p)), `${target}: ${p}`);
    assert.doesNotMatch(JSON.stringify(c), /--remote|refresh-definitions|r2:lifecycle|versions.*upload/);
  }
  assert.ok(installDirectories(['auth']).includes('security-worker'));
  assert.deepEqual(installDirectories(['downloader2']), ['.', 'downloader2-worker']);
  assert.ok(commands('downloader2').some((command) => command.cwd === 'downloader2-extension' && command.script === 'check'));
  assert.ok(commands('downloader2').some((command) => command.cwd === 'downloader2-fixtures' && command.script === 'check'));
  assert(commands('site').some((command) => command.args?.join(' ') === 'tools/check-web-app-builds.mjs --target t-room-site'));
});
test('site release installs every clean-worktree dependency through the shared verify plan', () => {
  const directories = installDirectories(['site']);
  assert.deepEqual(directories, ['.', 'security-worker', 'diary-worker']);
  const securityPackage = JSON.parse(readFileSync(resolve(root, 'security-worker/package.json'), 'utf8'));
  assert.equal(securityPackage.dependencies['@simplewebauthn/server'], '13.3.2');
  assert.match(readFileSync(resolve(root, 'security-worker/src/index.js'), 'utf8'), /from ["']@simplewebauthn\/server["']/);
  const diaryPackage = JSON.parse(readFileSync(resolve(root, 'diary-worker/package.json'), 'utf8'));
  assert.equal(diaryPackage.devDependencies.playwright, '1.56.1');
  const plan = dependencyInstallPlan(['site']);
  assert.deepEqual(plan.map(step => step.directory), directories);
  for (const step of plan) assert.deepEqual(step.args, installArgs);
  const calls = [];
  const app = { deployCwd: '.' };
  assert.equal(releaseProfile(app), 'site');
  assert.equal(prepareReleaseDependencies(app, selected => calls.push(selected)), 'site');
  assert.deepEqual(calls, [['site']]);
});
test('local config strips every production resource, service, variable and trigger', () => {
  const source = JSON.parse(readFileSync(resolve(root, 'cloud-worker/wrangler.jsonc'), 'utf8'));
  const config = localConfig('cloud', { ...source, services: [{ service: 'production' }], vars: { SECRET: 'not-copyable' } });
  assert.equal(config.services, undefined); assert.equal(config.vars, undefined); assert.equal(config.queues, undefined);
  assert.equal(config.triggers, undefined); assert.equal(config.routes, undefined);
  assert.equal(config.d1_databases[0].database_id, '00000000-0000-0000-0000-000000000000');
  assert.doesNotMatch(JSON.stringify(config), /not-copyable|t-room-cloud-private|d536bdb7/);
  assert.throws(() => localConfig('downloader', {}));
});
test('Preview fails closed for backend, secret, queue or unknown configuration', () => {
  const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8'));
  assert.throws(() => assertPreviewSafe({ ...config, preview_urls: false }), /version URLs are disabled/);
  const enabled = { ...config, preview_urls: true };
  assertPreviewSafe(enabled);
  for (const key of ['d1_databases', 'services', 'queues', 'vars', 'r2_buckets', 'env']) assert.throws(() => assertPreviewSafe({ ...enabled, [key]: [] }));
});
test('log projection never forwards personal information or secret-bearing text', () => {
  const event = safeEvent('cloud', { outcome: 'exception', eventTimestamp: 1, scriptVersion: { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
    event: { request: { url: 'https://example.test/?password=secret', headers: { Cookie: 'secret' } } }, logs: [{ message: ['secret'] }], exceptions: [{ message: 'secret' }] });
  assert.doesNotMatch(JSON.stringify(event), /secret|Cookie|password|requestId/);
  assert.equal(event.result, 'exception'); assert.equal(event.operation, 'request');
});

test('shared browser fixtures use only Inventory dependencies when tracing its profile', () => {
  const scratch = mkdtempSync(resolve(tmpdir(), 'troom-browser-dependencies-'));
  try {
    const tools = resolve(scratch, 'tools'), inventory = resolve(scratch, 'inventory-worker');
    mkdirSync(tools); mkdirSync(resolve(inventory, 'node_modules/playwright'), { recursive: true });
    writeFileSync(resolve(inventory, 'package.json'), '{}');
    writeFileSync(resolve(inventory, 'node_modules/playwright/index.js'),
      'module.exports = Object.fromEntries(["chromium","firefox","webkit"].map(name => [name, { launch: async () => {} }]));');
    writeFileSync(resolve(tools, 'browser-trace.cjs'), readFileSync(resolve(root, 'tools/browser-trace.cjs')));
    writeFileSync(resolve(tools, 'shared-fixture.cjs'),
      'require("node:assert/strict").ok(require.cache[require.resolve("../inventory-worker/node_modules/playwright")]);');
    assert.equal(existsSync(resolve(scratch, 'diary-worker')), false, 'Diary dependencies are deliberately absent');
    execFileSync(process.execPath, ['--require', resolve(tools, 'browser-trace.cjs'), resolve(tools, 'shared-fixture.cjs')], {
      env: { ...process.env, VERIFY_TARGET: 'inventory', TROOM_TRACE_DIR: resolve(scratch, 'trace') }, stdio: 'pipe'
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
