import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';

export const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2uoAAAAASUVORK5CYII=', 'base64');

export async function imageFixture() {
  const load = createRequire(realpathSync(new URL('../node_modules/wrangler/package.json', import.meta.url)));
  const { Miniflare, convertV4MiniflareOptions } = load('miniflare');
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: 'export default {fetch(){return new Response("fixture")}}',
    compatibilityDate: '2026-08-11', r2Buckets: ['STUDY_IMAGES', 'STUDY_IMAGE_BACKUP', 'ISOLATED']
  }));
  try {
    // The Node-to-workerd fixture proxy does not preserve a stream's known length.
    async function bridge(name) {
      const bucket = await runtime.getR2Bucket(name);
      return {
        head: key => bucket.head(key),
        get: (key, options) => bucket.get(key, options),
        put: async (key, body, options) => {
          const bytes = body instanceof ReadableStream ? await new Response(body).arrayBuffer() : body;
          return bucket.put(key, bytes, options);
        }
      };
    }
    const bindings = { STUDY_IMAGES: await bridge('STUDY_IMAGES'), STUDY_IMAGE_BACKUP: await bridge('STUDY_IMAGE_BACKUP') };
    return { bindings, destination: await bridge('ISOLATED'), close: () => runtime.dispose() };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
