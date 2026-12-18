import "../../public/dialog-navigation.js";
import "../../public/troom-date-picker.js";
import { readSnapshotPages } from "../../e2ee/snapshot.mjs";
import { EncryptedDiaryClient } from "../../e2ee/client.mjs";
import { startDiary } from "../../public/diary.js";
import { createPrivateNavigation } from "../../public/crypto/e2ee/privacy.mjs";
import { uiFixtureApi } from "./ui-fixture.mjs";

// Synthetic PRF and trust anchor arrive through Playwright's isolated fixture
// injection, never a network API. This is deliberately not a login mechanism.
const fixture = window.syntheticEncryptionFixture;
const nativeFetch = window.fetch.bind(window);
const request = async (path, body) => {
  const response = await nativeFetch(
    "/__encrypted/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(result.error), { status: response.status });
  return result;
};
const transport = {
  valid: async () => {
    try {
      return (await request("valid")).valid;
    } catch {
      return false;
    }
  },
  timestamp: async () => (await request("time")).timestamp,
  snapshot: (h, since) =>
    readSnapshotPages(
      (options) => {
        const query = new URLSearchParams(
          Object.entries(options).filter(([, v]) => v !== null),
        );
        return request(`snapshot?${query}`);
      },
      h,
      since,
    ),
  mutation: (proposal, operation) =>
    request("mutation", { proposal, operation }),
  remove: (proposal) => request("remove", proposal),
};
const client = new EncryptedDiaryClient({
  transport,
  profile: fixture.profile,
  anchor: fixture.anchor,
});
await client.unlock(new Uint8Array(fixture.prf));
delete window.syntheticEncryptionFixture;
const api = uiFixtureApi(client, fixture.session);
const navigation = await createPrivateNavigation(client);
let heldDetail;
window.holdDiaryDetail = path => {
  const started = Promise.withResolvers(), hold = Promise.withResolvers(), finished = Promise.withResolvers();
  // Deliberately deliver the result even when the UI aborts this read.
  heldDetail = { path, started: started.resolve, hold: hold.promise, finished: finished.resolve };
  return { started: started.promise, release: hold.resolve, finished: finished.promise };
};
window.encryptedClient = client;
await startDiary(fixture.session, null, undefined, {}, {
  ...navigation,
  lock: () => { navigation.close(); client.lock(); },
  api: async (path, init) => {
    const detail = heldDetail?.path === path && init.method === "GET" ? heldDetail : null;
    if (detail) {
      heldDetail = null;
      detail.started();
      await detail.hold;
    }
    try {
      const result = await api(new URL("/diary/api" + path, location.href), init);
      if (path === "/meta" || path.startsWith("/bootstrap?")) await navigation.prepareTags();
      return Response.json(result);
    } catch (error) {
      return Response.json({ error: error.message }, { status: error.status || 500 });
    } finally {
      detail?.finished();
    }
  },
});
window.encryptionFixtureReady = true;
