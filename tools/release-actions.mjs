import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { root, affected } from './verify-plan.mjs';
import { loadWebAppRegistry } from './web-app-registry.mjs';
import { serviceProductionPaths, serviceProductionPreflight } from './service-production-preflight.mjs';

export const productionTargets = ['site', 'cloud', 'security', 'diary', 'billing', 'inventory', 'payments', 'household', 'calendar', 'portfolio', 'workout', 'study-log'];
export const workerName = target => {
  if (!productionTargets.includes(target)) throw new Error('Unknown production target');
  return `t-room-${target}`;
};
export function workoutLaunchRequiresOrderedRelease({ event, ref, base, head }) {
  return addsSecurityMigration({ event, ref, base, head }, '0035_workout_service.sql');
}
export function studyLogLaunchRequiresOrderedRelease(context) {
  return addsSecurityMigration(context, '0036_study_log_service.sql');
}
function addsSecurityMigration({ event, ref, base, head }, file) {
  if (event !== 'push' || ref !== 'refs/heads/main') return false;
  const migration = 'security-worker/migrations/' + file;
  const args = /^0+$/.test(base)
    ? ['ls-tree', '--name-only', head, '--', migration]
    : ['diff', '--name-only', '--diff-filter=A', base, head, '--', migration];
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim() === migration;
}
function registryOnlySelectsSiteVerification(base, head, cwd) {
  if (!base || !head || /^0+$/.test(base)) return false;
  const paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head, '--'], { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);
  const registryPath = 'web-apps.json';
  if (!paths.includes(registryPath) || affected(paths.filter(path => path !== registryPath)).includes('site')) return false;
  const siteRegistry = revision => {
    const { apps, ...sharedSettings } = JSON.parse(execFileSync('git', ['show', `${revision}:${registryPath}`], { cwd, encoding: 'utf8' }));
    return { sharedSettings, apps: apps.filter(app => app.deployTarget === 't-room-site') };
  };
  return isDeepStrictEqual(siteRegistry(base), siteRegistry(head));
}
export function productionPlan(selected, { event, ref, base, head, requested = 'none', enabled = false, workoutLaunch = false, studyLogLaunch = false }, cwd = root) {
  if (ref !== 'refs/heads/main' || !enabled) return [];
  if (event === 'workflow_dispatch') {
    if (requested === 'none') return [];
    workerName(requested);
    return [requested];
  }
  if (event !== 'push') return [];
  const excluded = new Set(workoutLaunch || studyLogLaunch ? ['site', 'security', 'diary', 'billing'] : []);
  if (workoutLaunch) excluded.add('workout');
  if (studyLogLaunch) excluded.add('study-log');
  if (selected.includes('site') && !excluded.has('site') && registryOnlySelectsSiteVerification(base, head, cwd)) excluded.add('site');
  return productionTargets.filter(target => selected.includes(target) && !excluded.has(target));
}
export function manualVerification(target) {
  workerName(target);
  return target === 'site' ? ['site'] : affected([`${target}-worker/src/index.js`]);
}
export function assertActionsRelease(env, head) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== 'tanaka-note/t-room-site'
      || env.GITHUB_REF !== 'refs/heads/main' || !['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
      || env.TROOM_CI_RESULT !== 'success' || !/^[a-f0-9]{40}$/.test(head)
      || env.GITHUB_SHA !== head || env.TROOM_VERIFIED_SHA !== head) {
    throw new Error('Production requires successful CI for this exact main commit in this repository.');
  }
}
export function uploadedVersion(output, name, type = 'version-upload') {
  const uploads = output.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).filter(x => x.type === type);
  if (uploads.length !== 1 || uploads[0].worker_name !== name || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uploads[0].version_id || '')) {
    throw new Error('Wrangler did not report exactly one version for the selected Worker.');
  }
  return uploads[0].version_id;
}
export function assertDeployedVersion(deployments, version) {
  const active = deployments?.deployments?.[0]?.versions;
  if (!Array.isArray(active) || active.length !== 1 || active[0].version_id !== version || active[0].percentage !== 100) {
    throw new Error('Production is not serving the uploaded version at 100%.');
  }
}
// Deployment metadata and public assets can briefly lag a successful promotion.
// Repeat only read-only verification; never repeat the upload or promotion here.
export async function waitForProductionVerification(verify, {
  attempts = 12, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await verify(); }
    catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(5000);
    }
  }
}
export function assertVersionSettings(before, after) {
  for (const key of ['routes', 'route', 'workers_dev', 'preview_urls', 'triggers', 'tail_consumers', 'migrations', 'containers']) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) throw new Error(`Non-versioned infrastructure change (${key}) requires the dedicated release procedure.`);
  }
  if (JSON.stringify(before.queues?.consumers) !== JSON.stringify(after.queues?.consumers)) throw new Error('Queue consumer changes require the dedicated release procedure.');
}
export function assertD1ExportReadiness(settings) {
  const bindings = settings?.bindings || [];
  if (!bindings.some(b => b.type === 'workflow' && b.name === 'D1_BACKUPS' && b.workflow_name === 't-room-d1-backup')
    || !bindings.some(b => b.type === 'secret_text' && b.name === 'D1_EXPORT_API_TOKEN')
    || !bindings.some(b => b.type === 'plain_text' && b.name === 'D1_EXPORT_ACCOUNT_ID' && /^[a-f0-9]{32}$/.test(b.text || ''))
    || !bindings.some(b => b.type === 'd1' && b.name === 'DIARY_DB' && (b.id || b.database_id) === 'e4677259-db4b-4562-ad82-fe542a1edb75')
    || !bindings.some(b => b.type === 'd1' && b.name === 'PORTFOLIO_DB' && (b.id || b.database_id) === '8fd0d41b-8ce2-42b8-a2e8-8c4461d08b32')
    || !bindings.some(b => b.type === 'r2_bucket' && b.name === 'DIARY_BACKUP' && b.bucket_name === 't-room-diary-backups')) {
    throw new Error('Prepare t-room-backup Workflow, D1 export Secret and Diary/Portfolio bindings before releasing Diary. See backup-worker/README.md.');
  }
}
export function assertDenied(status, body) {
  if (![401, 403].includes(status) || body?.success !== false) {
    const codes = (body?.errors || []).map(error => error.code).filter(Number.isFinite);
    throw new Error(`Token scope denial not established (HTTP ${status}; codes ${codes.join(',') || 'none'}).`);
  }
}
async function api(path) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(30000)
  });
  // Never print API response bodies, headers, or credentials on failures.
  if (!response.ok) throw new Error(`Cloudflare verification failed (HTTP ${response.status}).`);
  const body = await response.json();
  if (!body.success) throw new Error('Cloudflare verification failed.');
  return body.result;
}
export async function checkTokenScope({ env = process.env, read = api, request = fetch, log = console.log } = {}) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!/^[a-f0-9]{32}$/.test(account || '') || !env.CLOUDFLARE_API_TOKEN) throw new Error('Production credentials are missing.');
  // Wrangler reads the account subdomain after uploading a preview-capable version.
  // Establish this permission before any upload, not after creating an orphan version.
  await read(`/accounts/${account}/workers/subdomain`);
  log('[permissions] Workers account subdomain: readable');
  for (const target of productionTargets) {
    await read(`/accounts/${account}/workers/scripts/${workerName(target)}/settings`);
    log(`[permissions] ${workerName(target)}: readable`);
  }
  // Account Workers Scripts Read also permits other Worker metadata/source reads.
  // D1/R2 remain outside this token. Never probe write denial with a mutation.
  for (const path of [`/accounts/${account}/d1/database`, `/accounts/${account}/r2/buckets`]) {
    const response = await request(`https://api.cloudflare.com/client/v4${path}`, {
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(30000)
    });
    const body = await response.json().catch(() => null);
    assertDenied(response.status, body);
    log(`[permissions] unrelated resource: denied (${response.status})`);
  }
}
export async function releaseActions(target) {
  const name = workerName(target);
  const git = args => execFileSync('git', ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const head = git(['rev-parse', 'HEAD']);
  assertActionsRelease(process.env, head);
  if (git(['status', '--porcelain'])) throw new Error('Production requires a clean checkout.');
  if (git(['ls-remote', 'origin', 'refs/heads/main']).split(/\s/)[0] !== head) throw new Error('main advanced; release the latest verified commit.');
  const registry = await loadWebAppRegistry();
  const app = registry.apps.find(a => a.id === target);
  const directory = resolve(root, target === 'site' ? '.' : `${target}-worker`);
  const config = JSON.parse(readFileSync(resolve(directory, 'wrangler.jsonc'), 'utf8'));
  if (config.name !== name || config.containers?.length) throw new Error('Worker configuration does not match the allowed production target.');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const baseline = process.env.GITHUB_EVENT_NAME === 'push' ? event.before : `${head}^`;
  if (!baseline || /^0+$/.test(baseline)) throw new Error('Initial infrastructure must be provisioned before automatic code releases.');
  const configPath = target === 'site' ? 'wrangler.jsonc' : `${target}-worker/wrangler.jsonc`;
  const previousConfig = JSON.parse(git(['show', `${baseline}:${configPath}`]));
  assertVersionSettings(previousConfig, config);
  const run = (cwd, args, env = process.env) => {
    const result = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('Production command failed.');
  };
  if (app) run(root, ['tools/check-web-app-builds.mjs', '--target', app.deployTarget]);
  const settings=await api(`/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${name}/settings`);
  if(target==='diary' && config.workflows?.some(w=>w.binding==='D1_BACKUPS'))assertD1ExportReadiness(await api(`/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/t-room-backup/settings`));
  if (Object.hasOwn(serviceProductionPaths, target)) await serviceProductionPreflight(target, directory, config, settings);
  await api(`/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/workers/subdomain`);
  const outDir = resolve(root, 'tmp/production', target); mkdirSync(outDir, { recursive: true });
  const output = resolve(outDir, `upload-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}.ndjson`);
  if (existsSync(output)) throw new Error('Refusing to reuse a previous upload result.');
  const cli = resolve(directory, 'node_modules/wrangler/bin/wrangler.js');
  // Version commands leave routes, domains, schedules and Container rollouts untouched.
  const uploadArgs = ['versions', 'upload', '--message', `GitHub ${head}`, '--tag', head.slice(0, 12)];
  if(target==='calendar')uploadArgs.push('--var',`BUILD_ID:${head}`);
  run(directory, [cli, ...uploadArgs], { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output });
  const version = uploadedVersion(readFileSync(output, 'utf8'), name);
  if (git(['ls-remote', 'origin', 'refs/heads/main']).split(/\s/)[0] !== head) throw new Error('main advanced during upload; version was not promoted.');
  run(directory, [cli, 'versions', 'deploy', `${version}@100%`, '--yes']);
  await waitForProductionVerification(async () => {
    const deployments = await api(`/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/${name}/deployments`);
    assertDeployedVersion(deployments, version);
  });
  if (app) await waitForProductionVerification(
    () => run(root, ['tools/verify-web-app-builds.mjs', '--target', app.deployTarget]), { attempts: 6 });
  if(target==='calendar'){const response=await fetch('https://tanaka-note.com/calendar/api/version',{cache:'no-store',signal:AbortSignal.timeout(30000)});if(!response.ok||(await response.json()).build!==head)throw new Error('Calendar production build mismatch.');}
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Production verified\nWorker: ${name}\nCommit: ${head}\nVersion: ${version} (100%)\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === '--check-token') await checkTokenScope();
  else await releaseActions(process.argv[2]);
}
