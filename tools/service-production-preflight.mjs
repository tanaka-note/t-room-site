import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

export const serviceProductionPaths = {
  household: 'household',
  calendar: 'calendar',
  portfolio: 'asset-report',
  workout: 'workout',
  'study-log': 'study-log'
};

export function assertServiceProductionReady(target, config, settings, migrations, expected) {
  if (!Object.hasOwn(serviceProductionPaths, target)) throw new Error('Unsupported preflight target');
  const bindings = settings?.bindings || [];
  const db = config.d1_databases?.find(binding => binding.binding === 'DB');
  if (Object.hasOwn(config.vars || {}, 'SESSION_SECRET')
    || !config.services?.some(binding => binding.binding === 'SECURITY' && binding.service === 't-room-security')
    || !config.queues?.producers?.some(binding => binding.binding === 'SECURITY_AUDIT' && binding.queue === 't-room-security-audit')) {
    throw new Error('Production authentication/audit configuration is not ready.');
  }
  if (!db || !bindings.some(binding => binding.name === 'DB' && binding.type === 'd1' && binding.id === db.database_id)
    || !bindings.some(binding => binding.name === 'SESSION_SECRET' && binding.type === 'secret_text')
    || !bindings.some(binding => binding.name === 'SECURITY' && binding.type === 'service' && binding.service === 't-room-security')
    || !bindings.some(binding => binding.name === 'SECURITY_AUDIT' && binding.type === 'queue')) {
    throw new Error('Required production bindings/Secret names are not ready.');
  }
  for (const bucket of config.r2_buckets || []) {
    if (!bindings.some(binding => binding.name === bucket.binding && binding.type === 'r2_bucket' && binding.bucket_name === bucket.bucket_name)) {
      throw new Error('Required production R2 binding is not ready.');
    }
  }
  if (target === 'calendar') {
    if (!bindings.some(binding => binding.name === 'PASSKEY_ENABLED' && binding.type === 'secret_text')) {
      throw new Error('Calendar passkey Secret is missing.');
    }
  } else if (config.vars?.PASSKEY_ENABLED !== 'true') {
    throw new Error('Production passkey configuration is not ready.');
  }
  if (!Array.isArray(migrations) || JSON.stringify([...migrations].sort()) !== JSON.stringify([...expected].sort())) {
    throw new Error('Production D1 migrations differ from the verified checkout. Apply reviewed migrations with the dedicated procedure first.');
  }
}

export async function serviceProductionPreflight(target, directory, config, settings, request = fetch) {
  if (!Object.hasOwn(serviceProductionPaths, target)) throw new Error('Unsupported preflight target');
  const response = await request(`https://tanaka-note.com/${serviceProductionPaths[target]}/api/deployment-status`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error('Production schema preflight unavailable. Initial bootstrap requires the documented dedicated release procedure.');
  const status = await response.json();
  const expected = readdirSync(resolve(directory, 'migrations')).filter(name => name.endsWith('.sql'));
  assertServiceProductionReady(target, config, settings, status.migrations, expected);
}
