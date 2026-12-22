import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const services = ['cloud', 'security', 'diary', 'billing', 'downloader', 'downloader2', 'ai', 'inventory', 'health', 'payments', 'household', 'calendar', 'portfolio', 'workout', 'study-log'];
export const android = ['android-tcloud', 'android-tcloud-twa', 'android-diary-twa', 'android-ai-chat', 'android-calendar'];
export const targets = ['tooling', 'login-ui', 'site', ...services, 'backup', 'auth', 'container-unit', 'tcloud-windows', ...android];
const retiredTargets = new Set(['ai', 'android-ai-chat', 'container-unit', 'downloader', 'downloader2', 'health']);
const ciTargets = targets.filter(target => !retiredTargets.has(target));
const registry = JSON.parse(readFileSync(new URL('../web-apps.json', import.meta.url), 'utf8'));
const node = (cwd, ...args) => ({ cwd, args });
const files = (dir, pattern) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter(f => pattern.test(f)).sort();
const tests = (cwd, ...paths) => paths.map(path => node(cwd, path));

// Profiles reuse the existing tests. Remote HTTP suites and Container builds are
// deliberately separate: these commands never need a production credential.
export function commands(target) {
  if (!targets.includes(target)) throw new Error(`Unknown verify target: ${target}`);
  if (android.includes(target)) return [{ cwd: target, gradle: true, args: [':app:assembleDebug', ':app:testDebugUnitTest', '--no-daemon'] }];
  const checks = (services.includes(target) || target === 'backup') ? [{ cwd: `${target}-worker`, script: 'check' }] : [];
  // Downloader's existing check also compiles Python; no Docker or definition refresh.
  const suites = {
    tooling: [node('.', '--test', 'tools/test-development-flow.mjs', 'tools/test-release-actions.mjs', 'tools/test-operations-regression.mjs', 'tools/test-cloud-infrastructure.mjs', 'tools/test-secret-ignore.mjs', 'tools/test-web-app-build-freshness.mjs')],
    'login-ui': [],
    site: [
      { cwd: '.', script: 'asset-report:test' },
      { cwd: '.', script: 'brand:test' },
      node('.', '--test', 'tools/test-site-build.mjs'),
      node('.', 'tools/check-web-app-builds.mjs', '--target', 't-room-site'),
      node('.', 'tools/verify-web-contracts.mjs'),
      { cwd: '.', script: 'browser-policy:test' }
    ],
    cloud: tests('cloud-worker', ...[
      'windows-sync', 'windows-updates', 'web-transfer-runtime', 'trash-retention', 'trash-retention-runtime', 'folder-trash', 'subadmin-trash', 'retired-player', 'photo-navigation', 'photo-loading', 'photo-viewer-assets', 'search-input', 'folder-scroll-position', 'folder-listing-api', 'diary-backup-mount',
      'listing-model', 'listing-boundary', 'selection-state', 'selection-boundary', 'bulk-delete', 'bulk-delete-boundary', 'selection-move', 'selection-history', 'selection-toolbar-stability', 'search-delete-stability', 'transfer-progress', 'upload-view-boundary', 'folder-transfer', 'search-result-ranking', 'upload-live-progress', 'upload-differential', 'transfer-cancel', 'crypto-roundtrip', 'member-api-boundary', 'passkey-session-resume', 'passkey-rolling', 'vault-cache', 'session-refresh', 'permission-guards', 'password-session-lifetime',
      'manual-thumbnail-api', 'encrypted-thumbnail-policy', 'favorites-api', 'share-isolation',
      'media-format', 'media-remux-race', 'media-range', 'media-prefetch', 'media-long-range', 'offline-storage', 'file-safety', 'display-cache', 'startup-view', 'preview-sorting', 'player-stability', 'desktop-seek', 'sort-preferences-preview-cleanup', 'passkey-performance'
    ].map(n => `tests/${n}.mjs`)),
    backup: [{ cwd: 'backup-worker', script: 'test' }],
    calendar: [{ cwd: 'calendar-worker', script: 'test' }],
    security: [node('.', 'tools/check-web-app-builds.mjs', '--target', 't-room-security'),
      node('security-worker', '--test', ...files('security-worker/test', /\.test\.js$/).map(f => `test/${f}`))],
    diary: [node('.', 'tools/check-web-app-builds.mjs', '--target', 't-room-diary'),
      node('.', 'tools/verify-web-contracts.mjs'),
      node('diary-worker', '--test', 'tests/photo-backup-retirement.mjs'),
      node('diary-worker', '--test', ...files('diary-worker/tests/e2ee', /\.test\.mjs$/).map(f => `tests/e2ee/${f}`)),
      ...tests('diary-worker', ...['entry-domain', 'photo-viewer', 'photo-deletion', 'album-photo-deletion', 'photo-order', 'photo-save', 'startup-state', 'month-range', 'rich-text-ui', 'tags-ui', 'dialog-assets', 'request-safety', 'session-read-reuse', 'backup', 'last-published-migration', 'search-text', 'favorites-ui', 'drafts-ui', 'entry-time-ui', 'entry-time.e2e', 'history-ui', 'navigation-return-ui', 'pwa-ui', 'startup-view', 'bootstrap', 'static-cache', 'passkey-login-ui'].map(n => `tests/${n}.mjs`), 'tests/permissions.e2e.mjs')],
    billing: [{ cwd: 'billing-worker', script: 'test' }],
    downloader: [node('downloader-worker', '--test', ...files('downloader-worker/test', /\.test\.js$/).map(f => `test/${f}`))],
    downloader2: [
      { cwd: 'downloader2-extension', script: 'check' },
      { cwd: 'downloader2-fixtures', script: 'check' },
      { cwd: 'downloader2-worker', script: 'test' }
    ],
    ai: [{ cwd: 'ai-worker', script: 'test' }],
    household: [{ cwd: 'household-worker', script: 'test' }],
    portfolio: [{ cwd: 'portfolio-worker', script: 'test' }],
    'study-log': [node('.', 'tools/check-web-app-builds.mjs', '--target', 't-room-study-log'), { cwd: 'study-log-worker', script: 'test' }],
    workout: [node('.', 'tools/check-web-app-builds.mjs', '--target', 't-room-workout'), { cwd: 'workout-worker', script: 'test' }],
    payments: [{ cwd: 'payments-worker', script: 'test' }],
    inventory: [{ cwd: 'inventory-worker', script: 'test' }],
    health: [{ cwd: 'health-worker', script: 'test' }],
    'container-unit': [node('downloader-worker', 'test/run-python.mjs', '-m', 'unittest', 'discover', '-s', 'container/tests', '-p', 'test_*.py')],
    'tcloud-windows': [node('.', 'tools/verify-tcloud-windows.mjs')],
    auth: [node('.', '--test', 'tools/test-session-secret.mjs', 'tools/test-password-auth.mjs', 'tools/test-passkey-rolling.mjs'),
      node('security-worker', '--test', 'test/service-passkey-session.test.js', 'test/security-contract.test.js', 'test/primary-admin-setup.test.js'),
      ...tests('cloud-worker', 'tests/passkey-session-resume.mjs', 'tests/password-session-lifetime.mjs', 'tests/permission-guards.mjs'),
      node('diary-worker', 'tests/permissions.e2e.mjs'), { cwd: 'billing-worker', script: 'test' }]
  };
  return [...checks, ...suites[target]];
}

export function browserTests(target) {
  if (target === 'login-ui') return ['tools/test-login-layout.browser.mjs'];
  if (target === 'study-log') return ['study-log-worker/test/study-log.browser.mjs'];
  if (target === 'workout') return ['workout-worker/test/workout.browser.mjs'];
  if (target === 'portfolio') return ['portfolio-worker/test/portfolio.browser.mjs'];
  if (target === 'household') return ['household-worker/test/household.browser.mjs', 'household-worker/test/encryption.browser.mjs', 'diary-worker/tests/browser/passkey-account-dialog.mjs'];
  if (target === 'payments') return ['payments-worker/test/payments.browser.mjs'];
  if (target === 'health') return ['health-worker/test/health.browser.mjs'];
  const existing = ({ tooling: ['tools/test-browser-trace.mjs'], site: ['tools/test-public-site-visual.mjs', 'tools/test-asset-report-retirement.browser.mjs'], cloud: ['cloud-worker/tests/photo-fullscreen.browser.mjs', 'cloud-worker/tests/photo-viewer.browser.mjs', 'cloud-worker/tests/photo-download.browser.mjs', 'cloud-worker/tests/photo-lifecycle.browser.mjs', 'cloud-worker/tests/folder-scroll-position.browser.mjs', 'cloud-worker/tests/listing-boundary.browser.mjs', 'cloud-worker/tests/selection-boundary.browser.mjs', 'cloud-worker/tests/selection-scroll.browser.mjs', 'cloud-worker/tests/bulk-delete.browser.mjs', 'cloud-worker/tests/upload-message.browser.mjs', 'cloud-worker/tests/local-search.browser.mjs', 'cloud-worker/tests/search-controls.browser.mjs', 'cloud-worker/tests/preview-close.browser.mjs', 'cloud-worker/tests/passkey-folder-scopes.browser.mjs', 'cloud-worker/tests/passkey-tab-isolation.browser.mjs', 'cloud-worker/tests/favorites-navigation.browser.mjs', 'cloud-worker/tests/manual-video-thumbnail.browser.mjs', 'cloud-worker/tests/preview-player-parity.browser.mjs', 'cloud-worker/tests/media-format-fallback.browser.mjs', 'cloud-worker/tests/media-long-range.browser.mjs', 'cloud-worker/tests/media-seek.browser.mjs'],
    security: ['security-worker/test/household-automatic.browser.mjs', 'security-worker/test/overview.browser.mjs', 'security-worker/test/audit-history.browser.mjs', 'security-worker/test/invite-completion.browser.mjs', 'security-worker/test/password-login-client.browser.mjs'],
    diary: ['diary-worker/tests/e2ee/recovery.browser.mjs', 'diary-worker/tests/e2ee/browser.mjs', 'diary-worker/tests/browser/photo-save.mjs', 'diary-worker/tests/browser/photo-deletion.mjs', 'diary-worker/tests/browser/session-clearing.mjs', 'diary-worker/tests/browser/album-photo-order.mjs', 'diary-worker/tests/browser/navigation-return.mjs', 'diary-worker/tests/browser/startup-performance.mjs', 'diary-worker/tests/browser/passkey-login.mjs', 'diary-worker/tests/browser/dialog-navigation.mjs', 'diary-worker/tests/browser/favorites-flow.mjs', 'diary-worker/tests/browser/entry-time.mjs', 'diary-worker/tests/browser/photo-marker-atomicity.mjs', 'diary-worker/tests/browser/draft-deletion.mjs', 'diary-worker/tests/browser/search.mjs'],
    billing: ['billing-worker/test/dialog-navigation.browser.mjs'],
    inventory: ['inventory-worker/test/inventory.browser.mjs'] })[target] || [];
  if (target === 'cloud') existing.unshift('cloud-worker/tests/trash-retention.browser.mjs', 'cloud-worker/tests/move-partial.browser.mjs', 'cloud-worker/tests/web-transfer.browser.mjs', 'cloud-worker/tests/web-large-transfer.browser.mjs', 'cloud-worker/tests/scoped-moves.browser.mjs', 'cloud-worker/tests/folder-history-loading.browser.mjs', 'cloud-worker/tests/backup-status.browser.mjs', 'cloud-worker/tests/diary-backup-mount.browser.mjs', 'cloud-worker/tests/photo-preview-loading.browser.mjs');
  if (target === 'diary') existing.push('diary-worker/tests/browser/archive-navigation.mjs','diary-worker/tests/e2ee/progressive.browser.mjs','diary-worker/tests/browser/photo-selection-snapshot.mjs','diary-worker/tests/e2ee/photo-selection.browser.mjs','diary-worker/tests/e2ee/photo-editing.browser.mjs','diary-worker/tests/e2ee/photo-mixed.browser.mjs','diary-worker/tests/e2ee/integrity.browser.mjs','diary-worker/tests/e2ee/online-photo-migration.browser.mjs');
  const searchClear = ['site', 'cloud', 'diary', 'inventory'].includes(target) ? ['tools/test-search-clear.browser.mjs'] : [];
  return ['cloud', 'security', 'diary', 'billing'].includes(target)
    ? [...existing, ...searchClear, 'diary-worker/tests/browser/passkey-account-dialog.mjs'] : [...existing, ...searchClear];
}

export function affected(paths) {
  const selected = new Set();
  const add = (...values) => values.forEach(v => selected.add(v));
  for (const raw of paths) {
    const path = raw.replaceAll('\\', '/');
    if (/^(docs\/|README\.md$|AGENTS\.md$)/.test(path) || /\.md$/.test(path)) continue;
    if (/^tools\/(?:login-card|login-contract|test-login-layout\.browser|sync-web-app-builds|check-web-app-builds)\.mjs$/.test(path)) {
      add('tooling', 'login-ui');
      continue;
    }
    if (registry.apps.some(app => app.entrypoints.includes(path)) || /^tools\/shared\/tlain-login\.(css|js)$/.test(path)) add('login-ui');
    if (path === 'tools/fixtures/selection-wheel-browser.mjs') { add('workout', 'study-log'); continue; }
    if (/^tools\/shared\/selection-wheel\.(mjs|css)$/.test(path)) {
      for (const app of registry.apps) if (app.buildFiles?.includes(path)) add(app.id);
      continue;
    }
    if (path.startsWith('tcloud-windows/')) { add('tcloud-windows'); continue; }
    if (['tools/verify-tcloud-windows.mjs', 'tools/build-tcloud-shell-probe.mjs','tools/build-tcloud-windows.mjs'].includes(path)) { add('tooling', 'tcloud-windows'); continue; }
    if (path === 'site-worker/retired-services.mjs') { add('site', 'health'); continue; }
    if (path === 'tools/service-production-preflight.mjs') { add('tooling'); continue; }
    if (['tools/web-app-registry.mjs', 'tools/test-web-app-build-freshness.mjs'].includes(path)) { add('tooling', 'site'); continue; }
    if (/^(tools\/(verify|install-verify|check-cloud-infrastructure|test-cloud-infrastructure|test-development|test-release|test-browser|browser-|local-dev|release|worker-logs)|\.github\/|\.node-version$)/.test(path)) { add('tooling'); continue; }
    if (path === '.gitignore' || path === 'tools/test-secret-ignore.mjs') { add('tooling'); continue; }
    if (['tools/test-session-secret.mjs', 'tools/test-password-auth.mjs', 'tools/test-passkey-rolling.mjs', 'tools/fixtures/passkey-rolling-binding.mjs'].includes(path)) { add('auth'); continue; }
    if (path === 'assets/session-secret.mjs') add(...services, 'auth');
    if (/^(package\.json$|pnpm-)/.test(path)) { add('tooling', 'site'); continue; }
    const mobile = android.find(d => path.startsWith(`${d}/`));
    if (path === 'tools/update-calendar-holidays.mjs') { add('android-calendar'); continue; }
    if (mobile) { add(mobile); continue; }
    const service = [...services, 'backup'].find(s => path.startsWith(`${s}-worker/`));
    if (service) add(service);
    if (/^backup-worker\/src\/(backup|monitor)\.js$/.test(path)) add('diary', 'security', 'backup');
    if (/^diary-worker\/e2ee\/(backup|crypto|trust|record|policy|codec)\.mjs$/.test(path)) add('backup');
    if (/^downloader2-(?:extension|native|fixtures)\//.test(path)) { add('downloader2'); continue; }
    if (/^downloader-worker\/container\//.test(path)) add('container-unit');
    // The server is monolithic: any Security runtime edit can affect handoff.
    if (/^security-worker\/(src\/|public\/passkey-client\.js)/.test(path)
      || /^assets\/(passkey|password-auth|session-policy|session-secret|security-audit|account-display)/.test(path)
      || /^tools\/password-auth/.test(path)) add('auth');
    if (/^cloud-worker\/public\/(crypto-vault|vendor\/argon2)/.test(path)) add('security', 'auth');
    if (['security-worker/src/index.js', 'security-worker/src/rolling-sessions.js', 'security-worker/src/security-domain.js', 'security-worker/migrations/0035_workout_service.sql'].includes(path)) add('workout');
    if (['security-worker/src/index.js', 'security-worker/src/rolling-sessions.js', 'security-worker/src/security-domain.js', 'security-worker/migrations/0036_study_log_service.sql'].includes(path)) add('study-log');
    if (path === 'cloud-worker/public/crypto-vault.js') add('tcloud-windows');
    if (['cloud-worker/src/windows-sync.js', 'cloud-worker/src/windows-catalog.js', 'cloud-worker/src/windows-updates.js', 'security-worker/src/windows-device-context.js'].includes(path)) add('tcloud-windows');
    // Registry build dependencies are the authoritative cross-service asset map.
    for (const app of registry.apps) {
      if ((app.buildFiles || []).includes(path) || (app.buildRoots || []).some(d => path.startsWith(`${d}/`))) {
        const consumer = services.find(s => app.deployCwd === `${s}-worker`);
        if (consumer) add(consumer);
      }
    }
    if (/^assets\//.test(path) && !/^assets\/(passkey|password-auth|session-policy|session-secret|security-audit|account-display)/.test(path)) add('site', 'cloud', 'security', 'diary', 'billing');
    if (!service && !/^assets\//.test(path) && path !== 'tools/verify-plan.mjs') add('site');
    // Diary owns its shell/SW and runs the web contracts in its own profile.
    // Selecting site here would also redeploy the unrelated public Worker.
    if (/service-worker|webmanifest|web-apps\.json|pwa-auto-update/.test(path) && service !== 'diary') add('site');
  }
  return targets.filter(t => selected.has(t));
}

export function changedFiles(base, head, cwd = root) {
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (base) {
    // Include both sides of renames/deletions; invalid/missing refs fail, never skip CI.
    if (/^0+$/.test(base)) return git(['ls-tree', '-rz', '--name-only', head || 'HEAD']);
    const comparison = head ? `${base}...${head}` : base;
    return git(['diff', '--no-renames', '--name-only', '-z', comparison, '--']);
  }
  return [...new Set([...git(['diff', '--no-renames', '--name-only', '-z', 'HEAD', '--']), ...git(['ls-files', '--others', '--exclude-standard', '-z'])])];
}

export function ciPlan({ event, ref, base, head, defaultBranch = 'origin/main' }, cwd = root) {
  if (event === 'workflow_dispatch') return ciTargets;
  if (!head) throw new Error('CI requires a head commit');
  let changed;
  if (event === 'push' && ref === 'refs/heads/main') {
    if (!base) throw new Error('Main push requires its previous commit');
    // Main runs are never superseded. Compare snapshots, including force-push reversions.
    changed = /^0+$/.test(base) ? changedFiles(base, head, cwd)
      : execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head, '--'], { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);
  } else if (event === 'push') {
    if (!ref?.startsWith('refs/heads/')) throw new Error('Push requires a branch ref');
    // Include every outstanding branch change, even on first push or after cancellation.
    changed = changedFiles(defaultBranch, head, cwd);
  } else if (event === 'pull_request') {
    if (!base || /^0+$/.test(base)) throw new Error('Pull request requires a base commit');
    changed = changedFiles(base, head, cwd);
  } else throw new Error(`Unsupported CI event: ${event}`);
  return affected(changed).filter(target => !retiredTargets.has(target));
}

export function installDirectories(selected) {
  const dirs = new Set(['.']);
  for (const target of selected) {
    if (['site', 'diary', 'calendar', 'workout'].includes(target)) dirs.add('security-worker');
    if (services.includes(target) || target === 'backup') dirs.add(`${target}-worker`);
    if (['tooling', 'login-ui', 'site', 'cloud', 'security', 'diary', 'billing', 'health', 'payments', 'household', 'portfolio', 'workout', 'study-log', 'auth'].includes(target)) dirs.add('diary-worker');
    if (target === 'auth') for (const s of ['security', 'cloud', 'billing']) dirs.add(`${s}-worker`);
  }
  return [...dirs];
}
