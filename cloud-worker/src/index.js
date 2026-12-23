import { isValidSessionSecret, requireSessionSecret } from "../../assets/session-secret.mjs";
import { lineBrowserResponse } from "../../assets/line-browser-worker.mjs";
import { accountDisplayName } from "../../assets/account-display.mjs";
import { WorkerEntrypoint } from "cloudflare:workers";
import { enqueueSecurityAudit, recordSecurityAudit, withPasswordLoginAudit, handlePasswordLoginClientAudit } from "../../assets/security-audit-worker.js";
import { sessionCookieValue, sessionPolicyForAuthMethod, cloudSessionPolicyForAuthMethod, passwordLifetimeClaims, validSessionLifetime, sessionExpiresAt } from "../../assets/session-policy.mjs";
import { handleYouTubeSearchRequest } from "./youtube-search.js";
import { handleWindowsSync, cleanupWindowsSync } from "./windows-sync.js";
import { handleWindowsUpdates, abortStaleWindowsUploads } from "./windows-updates.js";
import { fileContentVersion } from "./file-version.js";

const BASE_PATH = "/cloud";
const APP_BUILD_ID = "cloud-cf417eeb74bf";
const SESSION_COOKIE = "troom_cloud_session";
const SHARE_SESSION_COOKIE = "troom_cloud_share_session";
const SESSION_ALGORITHM = "HMAC";
const LOGIN_LIMIT = 5;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const encoder = new TextEncoder();
const authorizedSessions = new WeakMap();
const MIN_MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_MULTIPART_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_MULTIPART_PARTS = 10000;
const MAX_WEB_SINGLE_UPLOAD_BYTES = 32 * 1024 * 1024;
const WEB_MULTIPART_KEY_PREFIX = "originals/multipart-web-";
const WEB_UPLOAD_OPERATION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const WEB_SINGLE_UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WEB_MOVE_BATCH = 20;
const MAX_FILE_BYTES = MAX_MULTIPART_CHUNK_BYTES * MAX_MULTIPART_PARTS - MAX_MULTIPART_PARTS * 32;

const ACCOUNTS = [
  { role: "admin", label: "管理者", secretKey: "ADMIN_PASSWORD_HASH", proofSecretKey: "ADMIN_AUTH_PROOF_HASH", canUpload: true, canDelete: true, canTrashUnlockedFiles: true, canEditFiles: true, canEditFolders: true, canRenameUnlockedItems: true, canViewHistory: true, canRequestDelete: false, canReviewDeletion: false },
  { role: "subadmin", label: "副管理者", secretKey: "SUBADMIN_PASSWORD_HASH", proofSecretKey: "SUBADMIN_AUTH_PROOF_HASH", canUpload: true, canDelete: false, canTrashUnlockedFiles: true, canEditFiles: false, canEditFolders: false, canRenameUnlockedItems: true, canViewHistory: true, canRequestDelete: false, canReviewDeletion: false }
];

const PASSKEY_MEMBER_ACCOUNT = Object.freeze({
  role: "member", label: "一般ユーザー", canUpload: true, canDelete: false,
  canTrashUnlockedFiles: true, canEditFiles: true, canEditFolders: true,
  canRenameUnlockedItems: true, canViewHistory: false, canRequestDelete: false,
  canReviewDeletion: false
});

export class SecurityIntegration extends WorkerEntrypoint {
  async getSessionRuntimeState() {
    return { sessionVersion: String(this.env.SESSION_VERSION || "1"), passkeyEnabled: String(this.env.PASSKEY_ENABLED || "false") === "true" };
  }

  async verifyPrimaryAdmin(input) {
    const loginId = String(input?.loginId || "").trim().toLowerCase();
    const authProof = String(input?.authProof || "");
    if (!this.env.ADMIN_AUTH_PROOF_HASH || loginId !== configuredLoginId(this.env, "admin") || !authProof || authProof.length > 512) {
      return { verified: false };
    }
    return { verified: await verifyPassword(authProof, this.env.ADMIN_AUTH_PROOF_HASH), accountId: "admin", role: "admin" };
  }

  async describeAccount(input) {
    const accountId = String(input?.accountId || "");
    if (accountId === "admin" || accountId === "subadmin") {
      const account = ACCOUNTS.find((item) => item.role === accountId);
      return {
        valid: true,
        displayLabel: accountDisplayName({ service: "cloud", accountId, role: account.role }, `T-Cloud ${account.label}`),
        rootFolderId: null,
        role: account.role,
        roleLabel: account.label,
        scopeLabel: "T-Cloud全体"
      };
    }
    if (accountId !== "folder-member") return { valid: false };
    const rootFolderId = optionalId(input?.rootFolderId);
    if (!rootFolderId) return { valid: false };
    const target = (await listSecurityFolderTargets(this.env, { topLevelOnly: Boolean(input?.selectableOnly) }))
      .find((item) => item.rootFolderId === rootFolderId);
    return target ? { valid: true, ...target } : { valid: false };
  }

  async listLinkTargets() {
    return {
      service: "cloud",
      displayName: "T-Cloud",
      targets: await listSecurityFolderTargets(this.env, { topLevelOnly: true })
    };
  }

  async getFolderCryptoRecord(folderId) {
    const id = optionalId(folderId);
    if (!id) return null;
    const folder = await requireFolder(this.env, id);
    return {
      ...publicFolderRecord(folder),
      // This value is already RSA-wrapped for the existing administrator key.
      // It is returned only through the private Service Binding so Security
      // Center can delegate the folder key without exposing plaintext keys.
      adminWrappedKey: folder.adminWrappedKey
    };
  }

  async getPrimaryAdminCryptoConfig() {
    const row = await this.env.DB.prepare(`SELECT crypto_version AS cryptoVersion, public_key_jwk AS publicKeyJwk,
      admin_private_cipher AS adminPrivateCipher, admin_private_iv AS adminPrivateIv,
      recovery_private_cipher AS recoveryPrivateCipher, recovery_private_iv AS recoveryPrivateIv,
      created_at AS createdAt FROM cloud_crypto_config WHERE id = 1`).first();
    if (!row) return { initialized: false, cryptoVersion: 1 };
    return {
      initialized: true,
      cryptoVersion: Number(row.cryptoVersion || 1),
      publicKeyJwk: JSON.parse(row.publicKeyJwk),
      adminPrivateCipher: row.adminPrivateCipher,
      adminPrivateIv: row.adminPrivateIv,
      recoveryPrivateCipher: row.recoveryPrivateCipher,
      recoveryPrivateIv: row.recoveryPrivateIv,
      createdAt: row.createdAt
    };
  }
}

async function listSecurityFolderTargets(env, { topLevelOnly = false } = {}) {
  const result = await env.DB.prepare(topLevelOnly
    ? `SELECT id, parent_id AS parentId, name AS path FROM cloud_folders
       WHERE parent_id IS NULL AND deleted_at IS NULL ORDER BY name COLLATE NOCASE, id`
    : `WITH RECURSIVE folder_tree(id, parent_id, name, path) AS (
      SELECT id, parent_id, name, name FROM cloud_folders
      WHERE parent_id IS NULL AND deleted_at IS NULL
      UNION ALL
      SELECT child.id, child.parent_id, child.name, folder_tree.path || ' / ' || child.name
      FROM cloud_folders child JOIN folder_tree ON child.parent_id = folder_tree.id
      WHERE child.deleted_at IS NULL
    )
    SELECT id, parent_id AS parentId, path FROM folder_tree ORDER BY path COLLATE NOCASE, id`).all();
  return (result.results || []).map((folder) => ({
    accountId: "folder-member",
    rootFolderId: Number(folder.id),
    displayLabel: String(folder.path || "T-Cloudフォルダ"),
    scopeLabel: String(folder.path || "T-Cloudフォルダ"),
    role: "member",
    roleLabel: "フォルダ利用者",
    privileged: false,
    exclusive: false,
    shared: true
  }));
}

export default {
  async fetch(request, env, context) {
    const browserResponse = lineBrowserResponse(request);
    if (browserResponse) return browserResponse;
    try {
      const url = new URL(request.url);
      // The media Service Worker controls /cloud/, so /cloud must enter that scope.
      if (url.pathname === BASE_PATH && ["GET", "HEAD"].includes(request.method)) {
        url.pathname = `${BASE_PATH}/`;
        return secureResponse(Response.redirect(url.href, 308));
      }
      if (url.pathname === `${BASE_PATH}.html`) return Response.redirect(`${url.origin}${BASE_PATH}/`, 301);
      if (!url.pathname.startsWith(BASE_PATH)) return new Response("Not found", { status: 404 });
      const path = url.pathname.slice(BASE_PATH.length) || "/";
      if (path.startsWith("/api/")) {
        // Retire every distributed native Player version before session refresh,
        // audit, D1 or R2 access. This client identifier is not an auth boundary.
        if (/^T-Cloud-Android(?:\/|$)/i.test(request.headers.get("User-Agent") || "")) {
          return secureResponse(json({
            code: "tcloud_player_retired",
            error: "T-Cloud Playerは廃止しました。Web版 https://tanaka-note.com/cloud/ をご利用ください。"
          }, 410));
        }
        if (path.startsWith('/api/windows-sync/')) {
          requireSessionSecret(env.SESSION_SECRET, HttpError);
          return secureResponse(await handleWindowsSync(request, env, url, path, {
            readWebSession: value => readSession(value, env), assertWebContext: assertSessionContext,
            redeemMirrorHandoff: async token => {
              const { handoff, account, folderScopes } = await resolveCloudPasskeyHandoff(env, token);
              return { identityId: handoff.identityId, credentialId: handoff.credentialId,
                serviceLinkId: handoff.serviceLinkId, serviceAccountId: handoff.serviceAccountId,
                rootFolderId: handoff.cloudRootFolderId == null ? null : Number(handoff.cloudRootFolderId),
                sessionEpoch: handoff.sessionEpoch, sessionVersion: String(cloudSessionVersion(env)), role: account.role,
                ...(folderScopes ? { folderScopes } : {}) };
            },
            adminPublicKey: async () => {
              const row = await env.DB.prepare('SELECT public_key_jwk FROM cloud_crypto_config WHERE id=1').first();
              return row ? JSON.parse(row.public_key_jwk) : null;
            },
            audit: (eventType, binding, deviceId, outcome = 'success', details = {}) => recordSecurityAudit(env, request, {
              service: 'cloud', eventType, outcome, identityId: binding.identityId,
              credentialId: binding.credentialId, serviceLinkId: binding.serviceLinkId,
              serviceAccountId: binding.serviceAccountId, role: binding.role, authMethod: 'windows-device',
              sessionId: 'windows-' + deviceId, targetType: 'windows_device', targetId: deviceId, details
            }),
            dispatch: async (value, dataPath, binding, deviceId) => {
              const account = binding.role === 'member' ? PASSKEY_MEMBER_ACCOUNT : ACCOUNTS.find(item => item.role === binding.role);
              if (!account) throw new HttpError(403, '利用できるアカウントを確認できません。');
              const nativeSession = { ...account, ...binding, authMethod: 'windows-device', windowsDeviceId: deviceId,
                passkeySessionEpoch: binding.sessionEpoch, version: binding.sessionVersion,
                sessionId: 'windows-' + deviceId, canDelete: false, canTrashUnlockedFiles: false,
                canReviewDeletion: false, canRequestDelete: false, exp: Math.floor(Date.now()/1000)+900 };
              if(dataPath.startsWith('/api/windows-updates')||dataPath==='/api/windows-folders')return handleWindowsUpdates(value,env,dataPath,nativeSession,{
                readJson,normalizeEncryptedFile,normalizeFastDisplayMetadata,validCryptoText,validName,
                requireUpload,requireFileEdit,requireFolderAccess,requireTrashCutoverReady,requireMemberMoveScope,normalizeEncryptedFolder,normalizeParentWrappedFolder
              });
              return handleApi(value, env, url, dataPath, context, nativeSession);
            }
          }));
        }
        const response = await withPasswordLoginAudit(env, request, "cloud", () => handleApi(request, env, url, path, context));
        return secureResponse(await refreshAuthenticatedSession(request, response, env, url, path));
      }
      return secureResponse(await serveAsset(request, env, url, path));
    } catch (error) {
      const trashConflict = String(error?.message || "").includes("trash_");
      const status = error instanceof HttpError ? error.status : trashConflict ? 409 : 500;
      if (status === 500) console.error(new URL(request.url).pathname.endsWith("/api/login") ? "Cloud password login request failed" : error);
      return secureResponse(json({ error: status === 500 ? "処理中に問題が発生しました。" : trashConflict ? "完全削除が確定したか、ゴミ箱の状態が変わったため操作できません。再読み込みしてください。" : error.message }, status));
    }
  },

  async scheduled(_controller, env) {
    if (String(env.WINDOWS_SYNC_ENABLED || 'false') === 'true') await cleanupWindowsSync(env);
    const retention = await runTrashRetention(env);
    if (retention?.failed) return;
    await abortStaleUploads(env);
  }
};

async function handleApi(request, env, url, path, context, windowsSession = null) {
  requireSessionSecret(env.SESSION_SECRET, HttpError);
  if (path === "/api/password-login-audit" && request.method === "POST") return handlePasswordLoginClientAudit(env, request, "cloud");
  if (path === "/api/trash-transition-status" && request.method === "GET") {
    const schema = await trashSchemaReadiness(env);
    return json({ buildId: APP_BUILD_ID, mode: env.TRASH_CUTOVER_MODE || "maintenance",
      schemaReady: schema.schemaReady, cutoverReady: schema.cutoverReady,
      operationsAvailable: env.TRASH_CUTOVER_MODE === "ready" && schema.cutoverReady,
      reason: env.TRASH_CUTOVER_MODE !== "ready" ? "maintenance_mode" : schema.reason, retentionMode: env.TRASH_RETENTION_MODE || "disabled" });
  }
  if (path === "/api/app-version" && request.method === "GET") {
    return json({ buildId: APP_BUILD_ID });
  }

  if (path === "/api/session" && request.method === "GET") {
    const session = await readSession(request, env);
    assertSessionContext(request, session, false);
    if (!session) return json({ authenticated: false });
    await recordSecurityAudit(env, request, {
      service: "cloud", eventType: "session_resume", outcome: "success",
      identityId: session.identityId, serviceLinkId: session.serviceLinkId,
      serviceAccountId: session.serviceAccountId || session.role, role: session.role,
      authMethod: session.authMethod, sessionId: session.sessionId,
      credentialId: session.credentialId,
      expiresAt: session.exp,
      startedAt: session.startedAt,
      sessionVersion: cloudSessionVersion(env), passkeySessionEpoch: session.passkeySessionEpoch,
      details: { rootFolderId: session.rootFolderId, cloudScopeId: session.cloudScopeId || null }
    });
    return json({ authenticated: true, ...publicSession(session, env) });
  }

  if (path === "/api/auth-mode" && request.method === "GET") {
    return json({
      mode: env.ADMIN_AUTH_PROOF_HASH && env.SUBADMIN_AUTH_PROOF_HASH ? "proof" : "legacy",
      credentialSalt: await accountCredentialSalt(env)
    });
  }

  if (path === "/api/login" && request.method === "POST") {
    if (!sameOrigin(request, url)) throw new HttpError(403, "不正なリクエストです。");
    return login(request, env, url, context);
  }

  if (path === "/api/passkey/handoff" && request.method === "POST") {
    if (!sameOrigin(request, url)) throw new HttpError(403, "不正なリクエストです。");
    return completePasskeyHandoff(request, env, url, context);
  }

  if (path === "/api/logout" && request.method === "POST") {
    if (!sameOrigin(request, url)) throw new HttpError(403, "不正なリクエストです。");
    const session = await readSession(request, env);
    // A revoked credential may already fail authorization, but explicit logout
    // must still end its correctly signed session so later re-enabling cannot
    // restore a copied token. This path grants no read/decryption authority.
    const logoutSession = session || await readSignedSession(request, env);
    assertSessionContext(request, logoutSession);
    if (logoutSession?.authMethod === "passkey" && logoutSession.sessionId
      && !(await cloudPasskeySession(env, logoutSession, "end")).valid) throw new HttpError(503, "ログアウトを完了できません。もう一度お試しください。");
    if (session) await recordSecurityAudit(env, request, {
      service: "cloud", eventType: "logout", outcome: "success", identityId: session.identityId,
      serviceLinkId: session.serviceLinkId, serviceAccountId: session.serviceAccountId || session.role,
      role: session.role, authMethod: session.authMethod, sessionId: session.sessionId
    });
    const headers = new Headers({ "Set-Cookie": clearCookie(url.protocol === "https:") });
    return json({ ok: true }, 200, headers);
  }

  const publicShareMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})$/);
  if (publicShareMatch && request.method === "GET") return getPublicShareInfo(publicShareMatch[1], env);
  const publicShareUnlockMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/unlock$/);
  if (publicShareUnlockMatch && request.method === "POST") {
    if (!validMutationRequest(request, url)) throw new HttpError(403, "不正なリクエストです。");
    return unlockPublicShare(publicShareUnlockMatch[1], request, env, url);
  }
  const publicShareItemsMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/items$/);
  if (publicShareItemsMatch && request.method === "GET") return listPublicShareItems(publicShareItemsMatch[1], request, env, url);
  const publicShareThumbMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/files\/(\d+)\/thumbnail$/);
  if (publicShareThumbMatch && request.method === "GET") return getPublicShareThumbnail(publicShareThumbMatch[1], Number(publicShareThumbMatch[2]), request, env);
  const publicShareDisplayThumbMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/files\/(\d+)\/display-thumbnail$/);
  if (publicShareDisplayThumbMatch && request.method === "GET") return getPublicShareDisplayThumbnail(publicShareDisplayThumbMatch[1], Number(publicShareDisplayThumbMatch[2]), request, env);
  const publicShareContentMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/files\/(\d+)\/(view|download)$/);
  if (publicShareContentMatch && request.method === "GET") return getPublicShareContent(publicShareContentMatch[1], Number(publicShareContentMatch[2]), publicShareContentMatch[3], request, env);
  const publicShareEventsMatch = path.match(/^\/api\/public\/shares\/([A-Za-z0-9_-]{43})\/events$/);
  if (publicShareEventsMatch && request.method === "GET") return listPublicShareEvents(publicShareEventsMatch[1], request, env);
  if (publicShareEventsMatch && request.method === "POST") {
    if (!validMutationRequest(request, url)) throw new HttpError(403, "不正なリクエストです。");
    return recordPublicShareEvent(publicShareEventsMatch[1], request, env);
  }

  const session = windowsSession || await readSession(request, env);
  assertSessionContext(request, session);
  if (!session) throw new HttpError(401, "ログインが必要です。");
  if (request.method !== "GET" && !validMutationRequest(request, url)) throw new HttpError(403, "不正なリクエストです。");

  if (path === "/api/favorites" && request.method === "GET") {
    return searchItems(url, env, session, { folderId: null, query: "", kind: "", sort: "updated-desc", favoriteOwner: await favoriteReadOwnerIds(env, session) });
  }
  if ((path === "/api/favorites" || path === "/api/favorites/status") && ["POST", "DELETE"].includes(request.method)) {
    return updateFavorites(request, env, session, path.endsWith("/status"));
  }

  if (path === "/api/items" && request.method === "GET") {
    const folderId = optionalId(url.searchParams.get("folderId"));
    if (session.role === "admin") {
      enqueueSecurityAudit(env, context, request, { service: "cloud", eventType: "admin_access", outcome: "success", identityId: session.identityId, serviceLinkId: session.serviceLinkId, serviceAccountId: "admin", role: "admin", authMethod: session.authMethod, sessionId: session.sessionId, targetType: "folder", targetId: folderId || "root" });
    }
    return listItems(url, env, session);
  }
  if (path === "/api/player/media" && request.method === "GET") return listPlayerMedia(url, env, session);
  if (path === "/api/player/youtube/metadata" && request.method === "GET") return getYouTubeMetadata(url, env);
  if (path === "/api/player/youtube/search" && request.method === "GET") return handleYouTubeSearchRequest(url, env);
  if (path === "/api/move-destinations" && request.method === "GET") return listMoveDestinations(url, env, session);
  if (path === "/api/upload-conflict-candidates" && request.method === "POST") return listUploadConflictCandidates(request, env, session);
  if (path === "/api/conflicts" && request.method === "GET") return listStoredConflictCandidates(url, env, session);
  if (path === "/api/legacy-folders" && request.method === "GET") return listLegacyFolders(env, session);
  if (path === "/api/folders" && request.method === "POST") return createFolder(request, env, session);
  if (path === "/api/uploads" && request.method === "POST") return createUpload(request, env, session);
  const webUpload = path.match(/^\/api\/uploads\/web\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/);
  if (webUpload && ["GET", "PUT"].includes(request.method)) {
    if (windowsSession) throw new HttpError(403, "Web用の転送APIです。");
    if (request.method === "PUT" && env.WEB_TRANSFER_V2 !== "true") throw new HttpError(501, "新しい転送経路は停止中です。");
    return uploadWebObject(webUpload[1], request, env, session);
  }
  if (path === "/api/files/batch-move" && request.method === "POST") {
    if (windowsSession) throw new HttpError(403, "Web用の転送APIです。");
    if (env.WEB_TRANSFER_V2 !== "true") throw new HttpError(501, "新しい転送経路は停止中です。");
    return moveFilesBatch(request, env, session);
  }
  if (path === "/api/trash" && request.method === "GET") return listTrash(env, session);
  if (path === "/api/trash" && request.method === "DELETE") return emptyTrash(env, session);
  if (path === "/api/usage" && request.method === "GET") return getUsage(env, session);
  if (path === "/api/diary-backups" || path.startsWith("/api/diary-backups/")) {
    if (path !== "/api/diary-backups" || request.method !== "GET") throw new HttpError(405, "バックアップは読み取り専用です。");
    const backup = await readDiaryBackupMount(env, session, url.searchParams.get("refresh") === "1");
    return json(backup, backup.available ? 200 : 503);
  }
  if (path === "/api/usage-details" && request.method === "GET") return getUsageDetails(env, session);
  if (path === "/api/upload-history" && request.method === "GET") return listUploadHistory(env, session);
  if (path === "/api/download-events" && request.method === "POST") return recordDownloadEvent(request, env, session);
  if (path === "/api/deletion-requests" && request.method === "GET") return listDeletionRequests(env, session);
  if (path === "/api/crypto-config" && request.method === "GET") return getCryptoConfig(env, session);
  if (path === "/api/crypto-setup" && request.method === "POST") return setupCrypto(request, env, session);
  if (path === "/api/shares" && request.method === "GET") return listShares(env, session);
  if (path === "/api/shares" && request.method === "POST") return createShare(request, env, session);
  if (path === "/api/files/batch-metadata" && request.method === "POST") return updateFileMetadataBatch(request, env, session);

  const shareStopMatch = path.match(/^\/api\/shares\/(\d+)\/stop$/);
  if (shareStopMatch && request.method === "POST") return stopShare(Number(shareStopMatch[1]), env, session);
  const shareEventsMatch = path.match(/^\/api\/shares\/(\d+)\/events$/);
  if (shareEventsMatch && request.method === "GET") return listAdminShareEvents(Number(shareEventsMatch[1]), env, session);

  const folderMatch = path.match(/^\/api\/folders\/(\d+)$/);
  if (folderMatch && request.method === "PATCH") return updateFolder(Number(folderMatch[1]), request, env, session);
  if (folderMatch && request.method === "DELETE") return deleteFolder(Number(folderMatch[1]), env, session);
  const folderRestoreMatch = path.match(/^\/api\/folders\/(\d+)\/restore$/);
  if (folderRestoreMatch && request.method === "POST") return restoreFolder(Number(folderRestoreMatch[1]), env, session);
  const folderUnlockMatch = path.match(/^\/api\/folders\/(\d+)\/unlock$/);
  if (folderUnlockMatch && request.method === "POST") return unlockFolder(Number(folderUnlockMatch[1]), request, env, session);
  if (folderUnlockMatch && request.method === "DELETE") return lockFolder(Number(folderUnlockMatch[1]), env, session);

  const partMatch = path.match(/^\/api\/uploads\/(\d+)\/parts\/(\d+)$/);
  if (partMatch && request.method === "PUT") return uploadPart(Number(partMatch[1]), Number(partMatch[2]), request, env, session);
  const completeMatch = path.match(/^\/api\/uploads\/(\d+)\/complete$/);
  if (completeMatch && request.method === "POST") return completeUpload(Number(completeMatch[1]), request, env, session);
  const cancelMatch = path.match(/^\/api\/uploads\/(\d+)$/);
  if (cancelMatch && request.method === "DELETE") return cancelUpload(Number(cancelMatch[1]), env, session, request);

  const fileMatch = path.match(/^\/api\/files\/(\d+)$/);
  if (fileMatch && request.method === "GET") return getFile(Number(fileMatch[1]), env, session, request);
  if (fileMatch && request.method === "PATCH") return updateFile(Number(fileMatch[1]), request, env, session);
  if (fileMatch && request.method === "DELETE") return moveFileToTrash(Number(fileMatch[1]), env, session);
  const thumbMatch = path.match(/^\/api\/files\/(\d+)\/thumbnail$/);
  const manualThumbMatch = path.match(/^\/api\/files\/(\d+)\/thumbnail\/manual$/);
  if (manualThumbMatch && request.method === "PUT") return putManualThumbnail(Number(manualThumbMatch[1]), request, env, session);
  if (thumbMatch && request.method === "PUT") return putThumbnail(Number(thumbMatch[1]), request, env, session);
  if (thumbMatch && request.method === "GET") return getThumbnail(Number(thumbMatch[1]), env, session);
  const displayThumbMatch = path.match(/^\/api\/files\/(\d+)\/display-thumbnail$/);
  if (displayThumbMatch && request.method === "PUT") return putDisplayThumbnail(Number(displayThumbMatch[1]), request, env, session);
  if (displayThumbMatch && request.method === "GET") return getDisplayThumbnail(Number(displayThumbMatch[1]), env, session);
  const contentMatch = path.match(/^\/api\/files\/(\d+)\/(view|download)$/);
  if (contentMatch && request.method === "GET") return streamFile(Number(contentMatch[1]), contentMatch[2], request, env, session);
  const restoreMatch = path.match(/^\/api\/files\/(\d+)\/restore$/);
  if (restoreMatch && request.method === "POST") return restoreFile(Number(restoreMatch[1]), env, session);
  const permanentMatch = path.match(/^\/api\/files\/(\d+)\/permanent$/);
  if (permanentMatch && request.method === "DELETE") return permanentlyDeleteFile(Number(permanentMatch[1]), env, session);
  const deletionRequestMatch = path.match(/^\/api\/files\/(\d+)\/deletion-request$/);
  if (deletionRequestMatch && request.method === "POST") return requestFileDeletion(Number(deletionRequestMatch[1]), env, session);
  const deletionApprovalMatch = path.match(/^\/api\/deletion-requests\/(\d+)\/approve$/);
  if (deletionApprovalMatch && request.method === "POST") return approveDeletionRequest(Number(deletionApprovalMatch[1]), env, session);

  throw new HttpError(404, "Not found");
}

function assertSessionContext(request, session, required = true) {
  if (!session) return;
  // This is an equality constraint on the authenticated Cookie, never authority
  // supplied by the client. The session ID fixes account, link and root together.
  const header = request.headers.get("X-TCloud-Session");
  const query = new URL(request.url).searchParams.get("tcloudSession");
  const expected = header || query;
  if ((header && query && header !== query) || (expected && expected !== session?.sessionId)
    || (required && session?.authMethod === "passkey" && !expected)) {
    throw new HttpError(419, "別のタブでログイン状態が変わりました。利用するアカウントを選び直してください。");
  }
}

async function login(request, env) {
  // Retire only the public Cloud login. SecurityIntegration.verifyPrimaryAdmin
  // and the password-wrapped recovery keys remain available to Security Center.
  await recordSecurityAudit(env, request, { service: "cloud", eventType: "password_login_failure", outcome: "failure", authMethod: "password", details: { stage: "authentication", reason: "password_auth_disabled", counterUpdated: false } });
  throw new HttpError(401, "T-Cloudはパスキーでログインしてください。");
}

async function resolveCloudPasskeyHandoff(env, token) {
  if (String(env.PASSKEY_ENABLED || "true") !== "true" || !env.SECURITY) throw new HttpError(503, "パスキー機能は一時停止中です。管理者による復旧後に再度お試しください。");
  const handoff = await env.SECURITY.redeemHandoff(token, "cloud");
  if (!handoff) throw new HttpError(401, "パスキー認証の有効期限が切れています。もう一度お試しください。");
  let account;
  if (handoff.serviceAccountId === "admin" && handoff.cloudRootFolderId == null) {
    account = ACCOUNTS.find((item) => item.role === handoff.serviceAccountId);
  } else if (handoff.serviceAccountId === "folder-member" && optionalId(handoff.cloudRootFolderId)) {
    account = PASSKEY_MEMBER_ACCOUNT;
  }
  if (!account) throw new HttpError(403, "T-Cloudの連携先を確認できません。");
  if (handoff.cloudRootFolderId) await requireFolder(env, Number(handoff.cloudRootFolderId));
  const folderScopes = handoff.folderScopes == null ? null : normalizeMemberFolderScopes(handoff.folderScopes);
  if (handoff.folderScopes != null && (!folderScopes || account.role !== "member" || folderScopes[0].serviceLinkId !== handoff.serviceLinkId || folderScopes[0].rootFolderId !== Number(handoff.cloudRootFolderId))) throw new HttpError(403, "フォルダ連携を確認できません。");
  if (folderScopes) for (const scope of folderScopes) await requireFolder(env, scope.rootFolderId);
  return { handoff, account, folderScopes };
}

async function completePasskeyHandoff(request, env, url, context) {
  const body = await readJson(request, 4096);
  const { handoff, account, folderScopes } = await resolveCloudPasskeyHandoff(env, String(body.handoffToken || ""));
  const policy = cloudSessionPolicy(env, "passkey", account.role);
  const session = {
    role: account.role,
    canUpload: account.canUpload,
    canDelete: account.canDelete,
    canTrashUnlockedFiles: account.canTrashUnlockedFiles,
    canEditFiles: account.canEditFiles,
    canEditFolders: account.canEditFolders,
    canRenameUnlockedItems: account.canRenameUnlockedItems,
    canViewHistory: account.canViewHistory,
    canRequestDelete: account.canRequestDelete,
    canReviewDeletion: account.canReviewDeletion,
    label: handoff.displayLabel || account.label,
    loginId: `passkey:${handoff.identityId}`,
    credentialSalt: await accountCredentialSalt(env),
    sessionId: crypto.randomUUID(),
    identityId: handoff.identityId,
    credentialId: handoff.credentialId,
    serviceLinkId: handoff.serviceLinkId,
    serviceAccountId: handoff.serviceAccountId,
    passkeySessionEpoch: handoff.sessionEpoch,
    authMethod: "passkey",
    rootFolderId: handoff.cloudRootFolderId == null ? null : Number(handoff.cloudRootFolderId),
    ...(folderScopes ? { folderScopes, cloudScopeId: handoff.cloudScopeId } : {}),
    startedAt: new Date().toISOString()
  };
  session.exp = sessionExpiresAt(Math.floor(Date.parse(session.startedAt) / 1000), policy, session.exp);
  session.version = cloudSessionVersion(env);
  if (!(await cloudPasskeySession(env, session, "register")).valid) throw new HttpError(503, "セッションを開始できません。もう一度お試しください。");
  const token = await createSessionToken({ ...session, folderScopes: undefined }, policy.ttlSeconds, env);
  const headers = new Headers({ "Set-Cookie": sessionCookie(token, policy, url.protocol === "https:") });
  await audit(env, "passkey_login", session, null, null);
  await recordSecurityAudit(env, request, { service: "cloud", eventType: "passkey_login_success", outcome: "success", identityId: handoff.identityId, serviceLinkId: handoff.serviceLinkId, serviceAccountId: handoff.serviceAccountId, role: account.role, authMethod: "passkey", sessionId: session.sessionId, credentialId: handoff.credentialId, expiresAt: session.exp, startedAt: session.startedAt, sessionVersion: cloudSessionVersion(env), passkeySessionEpoch: handoff.sessionEpoch, details: { cloudScopeId: session.cloudScopeId || null } });
  return json({ authenticated: true, ...publicSession(session, env) }, 200, headers);
}

async function getCryptoConfig(env, session) {
  const row = await env.DB.prepare(`SELECT crypto_version AS cryptoVersion, public_key_jwk AS publicKeyJwk,
    admin_private_cipher AS adminPrivateCipher, admin_private_iv AS adminPrivateIv,
    recovery_private_cipher AS recoveryPrivateCipher, recovery_private_iv AS recoveryPrivateIv,
    created_at AS createdAt FROM cloud_crypto_config WHERE id = 1`).first();
  if (!row) return json({ initialized: false, cryptoVersion: 1 });
  const result = {
    initialized: true,
    cryptoVersion: Number(row.cryptoVersion || 1),
    publicKeyJwk: JSON.parse(row.publicKeyJwk),
    createdAt: row.createdAt
  };
  if (session.role === "admin") {
    result.adminPrivateCipher = row.adminPrivateCipher;
    result.adminPrivateIv = row.adminPrivateIv;
    result.recoveryPrivateCipher = row.recoveryPrivateCipher;
    result.recoveryPrivateIv = row.recoveryPrivateIv;
  }
  return json(result);
}

async function setupCrypto(request, env, session) {
  if (session.role !== "admin") throw new HttpError(403, "暗号化の初期設定は管理者のみ行えます。");
  const existing = await env.DB.prepare("SELECT 1 AS ok FROM cloud_crypto_config WHERE id = 1").first();
  if (existing) throw new HttpError(409, "暗号化の初期設定は完了しています。");
  const body = await readJson(request, 100000);
  const publicKeyJwk = validateRsaPublicJwk(body.publicKeyJwk);
  const adminPrivateCipher = validCryptoText(body.adminPrivateCipher, 16000, "管理者鍵");
  const adminPrivateIv = validCryptoText(body.adminPrivateIv, 64, "管理者鍵IV");
  const recoveryPrivateCipher = validCryptoText(body.recoveryPrivateCipher, 16000, "復旧鍵");
  const recoveryPrivateIv = validCryptoText(body.recoveryPrivateIv, 64, "復旧鍵IV");
  try {
    await env.DB.prepare(`INSERT INTO cloud_crypto_config
      (id, crypto_version, public_key_jwk, admin_private_cipher, admin_private_iv, recovery_private_cipher, recovery_private_iv)
      VALUES (1, 1, ?, ?, ?, ?, ?)`)
      .bind(JSON.stringify(publicKeyJwk), adminPrivateCipher, adminPrivateIv, recoveryPrivateCipher, recoveryPrivateIv).run();
  } catch (error) {
    if (String(error?.message || error).includes("UNIQUE")) throw new HttpError(409, "暗号化の初期設定は完了しています。");
    throw error;
  }
  await env.DB.prepare("INSERT INTO cloud_security_events (event_type, actor_role, details_json) VALUES ('crypto_initialized', ?, ?)")
    .bind(session.role, JSON.stringify({ version: 1 })).run();
  await audit(env, "crypto_initialized", session, "crypto", 1, { version: 1 });
  return json({ ok: true, initialized: true, cryptoVersion: 1 }, 201);
}

async function createShare(request, env, session) {
  requireShareCreation(session);
  const body = await readJson(request, 65536);
  const token = normalizeShareToken(body.token);
  const targetType = ["folder", "file", "selection", "folder-selection"].includes(body.targetType) ? body.targetType : "";
  const targetId = optionalId(body.targetId);
  if (!targetType || !targetId) throw new HttpError(400, "共有対象を確認してください。");
  const expiresAt = Number(body.expiresAt);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(expiresAt) || expiresAt < now + 5 * 60 || expiresAt > now + 10 * 365 * 24 * 60 * 60) {
    throw new HttpError(400, "共有期限は5分後から10年以内で設定してください。");
  }
  const storedTargetType = targetType === "selection" ? "file" : targetType === "folder-selection" ? "folder" : targetType;
  const target = storedTargetType === "folder"
    ? await env.DB.prepare("SELECT id, crypto_version AS cryptoVersion FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(targetId).first()
    : await env.DB.prepare("SELECT id, folder_id AS folderId, crypto_version AS cryptoVersion FROM cloud_files WHERE id = ? AND deleted_at IS NULL AND status = 'ready'").bind(targetId).first();
  if (!target) throw new HttpError(404, "共有対象が見つかりません。");
  if (Number(target.cryptoVersion) !== 1) throw new HttpError(400, "暗号化済みの対象だけ共有できます。");
  await requireShareFolderAccess(env, session, [storedTargetType === "folder" ? target.id : target.folderId]);
  let selectedFiles = [];
  let selectedFolders = [];
  if (targetType === "selection") {
    if (!Array.isArray(body.selectedFiles) || body.selectedFiles.length < 2 || body.selectedFiles.length > 100) {
      throw new HttpError(400, "共有するファイルは2件以上100件以内で選択してください。");
    }
    const ids = new Set();
    for (let index = 0; index < body.selectedFiles.length; index++) {
      const record = body.selectedFiles[index];
      const id = optionalId(record?.id);
      if (!id || ids.has(id)) throw new HttpError(400, "共有するファイルを確認してください。");
      ids.add(id);
      selectedFiles.push({
        id,
        position: index,
        shareWrappedFileKey: index === 0 ? null : validCryptoText(record.shareWrappedFileKey, 512, "共有ファイル鍵"),
        shareFileKeyIv: index === 0 ? null : validCryptoText(record.shareFileKeyIv, 64, "共有ファイル鍵IV")
      });
    }
    const placeholders = selectedFiles.map(() => "?").join(",");
    const available = await env.DB.prepare(`SELECT id, folder_id AS folderId FROM cloud_files WHERE id IN (${placeholders})
      AND crypto_version = 1 AND deleted_at IS NULL AND status = 'ready'`).bind(...selectedFiles.map((file) => file.id)).all();
    if ((available.results || []).length !== selectedFiles.length) throw new HttpError(404, "共有するファイルが見つかりません。");
    if (selectedFiles[0].id !== targetId) throw new HttpError(400, "共有の基準ファイルを確認してください。");
    await requireShareFolderAccess(env, session, (available.results || []).map((file) => file.folderId));
  }
  if (targetType === "folder-selection") {
    if (!Array.isArray(body.selectedFolders) || body.selectedFolders.length < 2 || body.selectedFolders.length > 100) {
      throw new HttpError(400, "共有するフォルダは2件以上100件以内で選択してください。");
    }
    const ids = new Set();
    for (let index = 0; index < body.selectedFolders.length; index++) {
      const record = body.selectedFolders[index];
      const id = optionalId(record?.id);
      if (!id || ids.has(id)) throw new HttpError(400, "共有するフォルダを確認してください。");
      ids.add(id);
      selectedFolders.push({
        id,
        position: index,
        shareWrappedFolderKey: index === 0 ? null : validCryptoText(record.shareWrappedFolderKey, 512, "共有フォルダ鍵"),
        shareFolderKeyIv: index === 0 ? null : validCryptoText(record.shareFolderKeyIv, 64, "共有フォルダ鍵IV")
      });
    }
    const placeholders = selectedFolders.map(() => "?").join(",");
    const available = await env.DB.prepare(`SELECT id FROM cloud_folders WHERE id IN (${placeholders})
      AND crypto_version = 1 AND deleted_at IS NULL`).bind(...selectedFolders.map((folder) => folder.id)).all();
    if ((available.results || []).length !== selectedFolders.length) throw new HttpError(404, "共有するフォルダが見つかりません。");
    if (selectedFolders[0].id !== targetId) throw new HttpError(400, "共有の基準フォルダを確認してください。");
    await requireShareFolderAccess(env, session, selectedFolders.map((folder) => folder.id));
  }
  const authProof = validCryptoText(body.authProof, 256, "共有認証");
  const tokenHash = await sha256Base64Url(token);
  const encryptedToken = validCryptoText(body.encryptedToken, 256, "共有URL");
  const tokenIv = validCryptoText(body.tokenIv, 64, "共有URL IV");
  const passwordSalt = validCryptoText(body.passwordSalt, 128, "共有Salt");
  const passwordWrappedKey = validCryptoText(body.passwordWrappedKey, 512, "共有鍵");
  const passwordWrapIv = validCryptoText(body.passwordWrapIv, 64, "共有鍵IV");
  const passwordHash = await hashPassword(authProof);
  try {
    const result = await env.DB.prepare(`INSERT INTO cloud_shares
      (token_hash, encrypted_token, token_iv, target_type, target_id, password_hash,
        password_salt, password_wrapped_key, password_wrap_iv, expires_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin')`)
      .bind(tokenHash, encryptedToken, tokenIv, storedTargetType, targetId, passwordHash,
        passwordSalt, passwordWrappedKey, passwordWrapIv, expiresAt).run();
    const id = Number(result.meta.last_row_id);
    if (selectedFiles.length) {
      try {
        await env.DB.batch(selectedFiles.map((file) => env.DB.prepare(`INSERT INTO cloud_share_files
          (share_id, file_id, share_wrapped_file_key, share_file_key_iv, position) VALUES (?, ?, ?, ?, ?)`)
          .bind(id, file.id, file.shareWrappedFileKey, file.shareFileKeyIv, file.position)));
      } catch (error) {
        await env.DB.prepare("DELETE FROM cloud_shares WHERE id = ?").bind(id).run();
        throw error;
      }
    }
    if (selectedFolders.length) {
      try {
        await env.DB.batch(selectedFolders.map((folder) => env.DB.prepare(`INSERT INTO cloud_share_folders
          (share_id, folder_id, share_wrapped_folder_key, share_folder_key_iv, position) VALUES (?, ?, ?, ?, ?)`)
          .bind(id, folder.id, folder.shareWrappedFolderKey, folder.shareFolderKeyIv, folder.position)));
      } catch (error) {
        await env.DB.prepare("DELETE FROM cloud_shares WHERE id = ?").bind(id).run();
        throw error;
      }
    }
    await audit(env, "share_created", session, targetType, targetId, {
      shareId: id,
      expiresAt,
      fileCount: selectedFiles.length || undefined,
      folderCount: selectedFolders.length || undefined
    });
    return json({ id, targetType, targetId, expiresAt, sharePath: `${BASE_PATH}/share/${token}` }, 201);
  } catch (error) {
    if (String(error?.message || error).includes("UNIQUE")) throw new HttpError(409, "共有URLが重複しました。もう一度生成してください。");
    throw error;
  }
}

async function listShares(env, session) {
  requireAdmin(session);
  const result = await env.DB.prepare(`
    SELECT s.id, s.encrypted_token AS encryptedToken, s.token_iv AS tokenIv,
      s.target_type AS targetType, s.target_id AS targetId, s.expires_at AS expiresAt,
      s.created_at AS createdAt, s.stopped_at AS stoppedAt,
      f.id AS fileId, f.folder_id AS fileFolderId, f.size_bytes AS fileSizeBytes,
      f.crypto_version AS fileCryptoVersion, f.encrypted_metadata AS fileEncryptedMetadata,
      f.metadata_iv AS fileMetadataIv, f.wrapped_file_key AS fileWrappedFileKey,
      f.file_key_iv AS fileFileKeyIv, f.deleted_at AS fileDeletedAt, f.status AS fileStatus,
      ff.crypto_version AS fileFolderCryptoVersion, ff.encrypted_name AS fileFolderEncryptedName,
      ff.name_iv AS fileFolderNameIv, ff.password_salt AS fileFolderPasswordSalt,
      ff.password_wrapped_key AS fileFolderPasswordWrappedKey, ff.password_wrap_iv AS fileFolderPasswordWrapIv,
      ff.admin_wrapped_key AS fileFolderAdminWrappedKey,
      fo.id AS folderId, fo.parent_id AS folderParentId, fo.name AS folderName, fo.crypto_version AS folderCryptoVersion,
      fo.encrypted_name AS folderEncryptedName, fo.name_iv AS folderNameIv,
      fo.password_salt AS folderPasswordSalt, fo.password_wrapped_key AS folderPasswordWrappedKey,
      fo.password_wrap_iv AS folderPasswordWrapIv, fo.admin_wrapped_key AS folderAdminWrappedKey,
      fo.parent_wrapped_key AS folderParentWrappedKey, fo.parent_wrap_iv AS folderParentWrapIv,
      fo.deleted_at AS folderDeletedAt,
      (SELECT COUNT(*) FROM cloud_share_events e WHERE e.share_id = s.id AND e.event_type = 'download_completed') AS downloadCount,
      (SELECT COUNT(*) FROM cloud_share_events e WHERE e.share_id = s.id AND e.event_type = 'download_failed') AS errorCount,
      (SELECT COUNT(*) FROM cloud_share_files sf WHERE sf.share_id = s.id) AS fileSetCount,
      (SELECT COUNT(*) FROM cloud_share_files sf JOIN cloud_files mf ON mf.id = sf.file_id
        WHERE sf.share_id = s.id AND mf.deleted_at IS NULL AND mf.status = 'ready') AS readyFileSetCount,
      (SELECT COUNT(*) FROM cloud_share_folders sf WHERE sf.share_id = s.id) AS folderSetCount,
      (SELECT COUNT(*) FROM cloud_share_folders sf JOIN cloud_folders mf ON mf.id = sf.folder_id
        WHERE sf.share_id = s.id AND mf.deleted_at IS NULL) AS readyFolderSetCount
    FROM cloud_shares s
    LEFT JOIN cloud_files f ON s.target_type = 'file' AND f.id = s.target_id
    LEFT JOIN cloud_folders ff ON ff.id = f.folder_id
    LEFT JOIN cloud_folders fo ON s.target_type = 'folder' AND fo.id = s.target_id
    ORDER BY s.created_at DESC, s.id DESC
    LIMIT 1000
  `).all();
  const now = Math.floor(Date.now() / 1000);
  const shares = (result.results || []).map((row) => {
    const isSelection = Number(row.fileSetCount || 0) > 0;
    const isFolderSelection = Number(row.folderSetCount || 0) > 0;
    const unavailable = isFolderSelection ? Number(row.readyFolderSetCount || 0) === 0
      : isSelection ? Number(row.readyFileSetCount || 0) === 0 : row.targetType === "file"
      ? !row.fileId || Boolean(row.fileDeletedAt) || row.fileStatus !== "ready"
      : !row.folderId || Boolean(row.folderDeletedAt);
    const status = row.stoppedAt ? "stopped" : Number(row.expiresAt) <= now ? "expired" : unavailable ? "unavailable" : "active";
    return {
      id: row.id,
      encryptedToken: row.encryptedToken,
      tokenIv: row.tokenIv,
      targetType: isFolderSelection ? "folder-selection" : isSelection ? "selection" : row.targetType,
      targetId: row.targetId,
      fileCount: Number(row.fileSetCount || 0),
      folderCount: Number(row.folderSetCount || 0),
      expiresAt: Number(row.expiresAt),
      createdAt: row.createdAt,
      stoppedAt: row.stoppedAt,
      status,
      downloadCount: Number(row.downloadCount || 0),
      errorCount: Number(row.errorCount || 0),
      file: row.fileId ? {
        id: row.fileId, folderId: row.fileFolderId, sizeBytes: Number(row.fileSizeBytes || 0),
        cryptoVersion: row.fileCryptoVersion, encryptedMetadata: row.fileEncryptedMetadata,
        metadataIv: row.fileMetadataIv, wrappedFileKey: row.fileWrappedFileKey, fileKeyIv: row.fileFileKeyIv,
        folderCryptoVersion: row.fileFolderCryptoVersion, folderEncryptedName: row.fileFolderEncryptedName,
        folderNameIv: row.fileFolderNameIv, folderPasswordSalt: row.fileFolderPasswordSalt,
        folderPasswordWrappedKey: row.fileFolderPasswordWrappedKey, folderPasswordWrapIv: row.fileFolderPasswordWrapIv,
        folderAdminWrappedKey: row.fileFolderAdminWrappedKey
      } : null,
      folder: row.folderId ? {
        id: row.folderId, parentId: row.folderParentId, name: row.folderName, cryptoVersion: row.folderCryptoVersion,
        encryptedName: row.folderEncryptedName, nameIv: row.folderNameIv,
        passwordSalt: row.folderPasswordSalt, passwordWrappedKey: row.folderPasswordWrappedKey,
        passwordWrapIv: row.folderPasswordWrapIv, adminWrappedKey: row.folderAdminWrappedKey,
        parentWrappedKey: row.folderParentWrappedKey, parentWrapIv: row.folderParentWrapIv
      } : null
    };
  });
  return json({ shares });
}

async function stopShare(id, env, session) {
  requireAdmin(session);
  const share = await env.DB.prepare("SELECT id, stopped_at AS stoppedAt FROM cloud_shares WHERE id = ?").bind(id).first();
  if (!share) throw new HttpError(404, "共有URLが見つかりません。");
  if (!share.stoppedAt) await env.DB.prepare("UPDATE cloud_shares SET stopped_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000), id).run();
  await audit(env, "share_stopped", session, "share", id);
  return json({ ok: true, status: "stopped" });
}

async function getPublicShareInfo(token, env) {
  const share = await requireShareByToken(token, env, true);
  const fileSetCount = await shareSelectionCount(env, share.id);
  const folderSetCount = await shareFolderSelectionCount(env, share.id);
  return json({
    targetType: folderSetCount ? "folder-selection" : fileSetCount ? "selection" : share.target_type,
    expiresAt: Number(share.expires_at),
    cryptoVersion: 1,
    passwordSalt: share.password_salt,
    passwordWrappedKey: share.password_wrapped_key,
    passwordWrapIv: share.password_wrap_iv
  });
}

async function unlockPublicShare(token, request, env, url) {
  const share = await requireShareByToken(token, env, true);
  const body = await readJson(request, 4096);
  const authProof = validCryptoText(body.authProof, 256, "共有認証");
  const fingerprint = await requestFingerprint(request, env);
  const attempt = await env.DB.prepare("SELECT failed_count, first_failed_at, locked_until FROM cloud_share_attempts WHERE share_id = ? AND fingerprint = ?")
    .bind(share.id, fingerprint).first();
  const now = Math.floor(Date.now() / 1000);
  if (Number(attempt?.locked_until || 0) > now) throw new HttpError(429, "共有パスワードの入力が一時停止されています。");
  if (!(await verifyPassword(authProof, share.password_hash))) {
    await recordFailedShareUnlock(env, share.id, fingerprint, attempt, now);
    await env.DB.prepare("INSERT INTO cloud_share_events (share_id, event_type, error_code) VALUES (?, 'unlock_failed', 'invalid_password')").bind(share.id).run();
    throw new HttpError(401, "共有パスワードが違います。");
  }
  await env.DB.prepare("DELETE FROM cloud_share_attempts WHERE share_id = ? AND fingerprint = ?").bind(share.id, fingerprint).run();
  const maxAge = Math.max(60, Math.min(24 * 60 * 60, Number(share.expires_at) - now));
  const sessionId = crypto.randomUUID();
  const sessionToken = await createShareSessionToken(share, sessionId, maxAge, env);
  const headers = new Headers({ "Set-Cookie": shareSessionCookie(sessionToken, maxAge, url.protocol === "https:") });
  await env.DB.prepare("INSERT INTO cloud_share_events (share_id, event_type, session_id) VALUES (?, 'unlock_success', ?)").bind(share.id, sessionId).run();
  const targetType = (await shareFolderSelectionCount(env, share.id))
    ? "folder-selection"
    : (await shareSelectionCount(env, share.id)) ? "selection" : share.target_type;
  return json({ authenticated: true, targetType, expiresAt: Number(share.expires_at) }, 200, headers);
}

async function listPublicShareItems(token, request, env, url) {
  const share = await requireAuthorizedShare(token, request, env);
  const folderSetCount = await shareFolderSelectionCount(env, share.id);
  const fileSetCount = await shareSelectionCount(env, share.id);
  if (fileSetCount) {
    const selected = await env.DB.prepare(`SELECT f.*, sf.share_wrapped_file_key AS shareWrappedFileKey,
      sf.share_file_key_iv AS shareFileKeyIv, sf.position
      FROM cloud_share_files sf JOIN cloud_files f ON f.id = sf.file_id
      WHERE sf.share_id = ? AND f.deleted_at IS NULL AND f.status = 'ready'
      ORDER BY sf.position ASC`).bind(share.id).all();
    return json({
      targetType: "selection",
      rootFileId: Number(share.target_id),
      files: await Promise.all((selected.results || []).map(async(file) => ({ ...await mapFile(file), shareWrappedFileKey: file.shareWrappedFileKey, shareFileKeyIv: file.shareFileKeyIv }))),
      expiresAt: Number(share.expires_at)
    });
  }
  if (share.target_type === "file") {
    const file = await requireReadyFile(env, Number(share.target_id), false);
    return json({ targetType: "file", file: await mapFile(file), expiresAt: Number(share.expires_at) });
  }
  const requestedFolderId = optionalId(url.searchParams.get("folderId"));
  if (folderSetCount && !requestedFolderId) {
    const roots = await env.DB.prepare(`SELECT f.id, f.parent_id AS parentId, f.name,
      f.crypto_version AS cryptoVersion, f.encrypted_name AS encryptedName, f.name_iv AS nameIv,
      f.created_at AS createdAt, f.updated_at AS updatedAt,
      sf.share_wrapped_folder_key AS shareWrappedFolderKey,
      sf.share_folder_key_iv AS shareFolderKeyIv, sf.position
      FROM cloud_share_folders sf JOIN cloud_folders f ON f.id = sf.folder_id
      WHERE sf.share_id = ? AND f.deleted_at IS NULL ORDER BY sf.position ASC`).bind(share.id).all();
    return json({
      targetType: "folder-selection",
      rootFolderId: Number(share.target_id),
      folders: (roots.results || []).map((folder) => ({
        ...publicFolderRecord(folder),
        shareWrappedFolderKey: folder.shareWrappedFolderKey,
        shareFolderKeyIv: folder.shareFolderKeyIv,
        position: Number(folder.position || 0)
      })),
      files: [],
      expiresAt: Number(share.expires_at)
    });
  }
  const effectiveFolderId = requestedFolderId || Number(share.target_id);
  const rootFolderId = folderSetCount
    ? await sharedFolderRoot(env, share.id, effectiveFolderId)
    : await folderWithinShare(env, effectiveFolderId, Number(share.target_id)) ? Number(share.target_id) : null;
  if (!rootFolderId) throw new HttpError(403, "共有範囲外のフォルダです。");
  const folder = await requireFolder(env, effectiveFolderId);
  const folders = await env.DB.prepare(`SELECT id, parent_id AS parentId, name, crypto_version AS cryptoVersion,
    encrypted_name AS encryptedName, name_iv AS nameIv, parent_wrapped_key AS parentWrappedKey,
    parent_wrap_iv AS parentWrapIv, created_at AS createdAt, updated_at AS updatedAt
    FROM cloud_folders WHERE parent_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC`).bind(effectiveFolderId).all();
  const files = await env.DB.prepare(`SELECT * FROM cloud_files WHERE folder_id = ? AND deleted_at IS NULL
    AND status = 'ready' ORDER BY created_at DESC, id DESC LIMIT 500`).bind(effectiveFolderId).all();
  return json({
    targetType: folderSetCount ? "folder-selection" : "folder",
    rootFolderId,
    folder: publicFolderRecord(folder),
    folders: (folders.results || []).map(publicFolderRecord),
    files: await Promise.all((files.results || []).map(mapFile)),
    expiresAt: Number(share.expires_at)
  });
}

async function getPublicShareThumbnail(token, fileId, request, env) {
  const share = await requireAuthorizedShare(token, request, env);
  const file = await requireSharedFile(env, share, fileId);
  if (!file.thumbnail_key) throw new HttpError(404, "サムネイルがありません。");
  const object = await env.FILES.get(file.thumbnail_key);
  if (!object) throw new HttpError(404, "サムネイルがありません。");
  return objectResponse(object, "inline", "encrypted-thumbnail.bin", "application/octet-stream");
}

async function getPublicShareContent(token, fileId, disposition, request, env) {
  const share = await requireAuthorizedShare(token, request, env);
  const current = await requireSharedFile(env, share, fileId);
  const file = await contentForRequest(request,env,current);
  const rangeHeader = request.headers.get("Range");
  const object = await env.FILES.get(file.object_key, rangeHeader ? { range: request.headers } : undefined);
  if (!object) throw new HttpError(404, "ファイル本体が見つかりません。");
  if (disposition === "download" && (!rangeHeader || /^bytes=0-/i.test(rangeHeader))) {
    const shareSession = await readShareSession(request, env, share);
    await env.DB.prepare("INSERT INTO cloud_share_events (share_id, event_type, file_id, session_id) VALUES (?, 'download_started', ?, ?)")
      .bind(share.id, fileId, shareSession.sessionId).run();
  }
  return objectResponse(object, disposition === "download" ? "attachment" : "inline", "encrypted-file.bin", "application/octet-stream", Boolean(rangeHeader));
}

async function getPublicShareDisplayThumbnail(token, fileId, request, env) {
  const share = await requireAuthorizedShare(token, request, env);
  await requireSharedFile(env, share, fileId);
  // Old share clients treat 410 as an expired share; 404 allows their encrypted fallback.
  throw new HttpError(404, "暗号化サムネイルを利用してください。");
}

async function recordPublicShareEvent(token, request, env) {
  const share = await requireAuthorizedShare(token, request, env);
  const shareSession = await readShareSession(request, env, share);
  const body = await readJson(request, 4096);
  const eventType = ["download_completed", "download_failed"].includes(body.eventType) ? body.eventType : "";
  const fileId = optionalId(body.fileId);
  if (!eventType || !fileId) throw new HttpError(400, "履歴情報を確認してください。");
  await requireSharedFile(env, share, fileId);
  const errorCode = eventType === "download_failed" ? normalizeText(body.errorCode || "client_error", 80) : null;
  await env.DB.prepare("INSERT INTO cloud_share_events (share_id, event_type, file_id, session_id, error_code) VALUES (?, ?, ?, ?, ?)")
    .bind(share.id, eventType, fileId, shareSession.sessionId, errorCode).run();
  return json({ ok: true }, 201);
}

async function listPublicShareEvents(token, request, env) {
  const share = await requireAuthorizedShare(token, request, env);
  return json({ events: await shareEvents(env, share.id) });
}

async function listAdminShareEvents(id, env, session) {
  requireAdmin(session);
  const share = await env.DB.prepare("SELECT id FROM cloud_shares WHERE id = ?").bind(id).first();
  if (!share) throw new HttpError(404, "共有URLが見つかりません。");
  return json({ events: await shareEvents(env, id) });
}

async function shareEvents(env, shareId) {
  const result = await env.DB.prepare(`SELECT e.id, e.event_type AS eventType, e.file_id AS fileId,
    e.error_code AS errorCode, e.occurred_at AS occurredAt,
    f.folder_id AS folderId, f.size_bytes AS sizeBytes, f.crypto_version AS cryptoVersion,
    f.encrypted_metadata AS encryptedMetadata, f.metadata_iv AS metadataIv,
    f.wrapped_file_key AS wrappedFileKey, f.file_key_iv AS fileKeyIv,
    fo.crypto_version AS folderCryptoVersion, fo.encrypted_name AS folderEncryptedName,
    fo.name_iv AS folderNameIv, fo.password_salt AS folderPasswordSalt,
    fo.password_wrapped_key AS folderPasswordWrappedKey, fo.password_wrap_iv AS folderPasswordWrapIv,
    fo.admin_wrapped_key AS folderAdminWrappedKey
    FROM cloud_share_events e LEFT JOIN cloud_files f ON f.id = e.file_id
    LEFT JOIN cloud_folders fo ON fo.id = f.folder_id
    WHERE e.share_id = ? ORDER BY e.occurred_at DESC, e.id DESC LIMIT 500`).bind(shareId).all();
  return (result.results || []).map((row) => ({
    id: row.id, eventType: row.eventType, fileId: row.fileId, errorCode: row.errorCode,
    occurredAt: row.occurredAt, folderId: row.folderId, sizeBytes: Number(row.sizeBytes || 0),
    cryptoVersion: row.cryptoVersion, encryptedMetadata: row.encryptedMetadata,
    metadataIv: row.metadataIv, wrappedFileKey: row.wrappedFileKey, fileKeyIv: row.fileKeyIv,
    folderCryptoVersion: row.folderCryptoVersion, folderEncryptedName: row.folderEncryptedName,
    folderNameIv: row.folderNameIv, folderPasswordSalt: row.folderPasswordSalt,
    folderPasswordWrappedKey: row.folderPasswordWrappedKey, folderPasswordWrapIv: row.folderPasswordWrapIv,
    folderAdminWrappedKey: row.folderAdminWrappedKey
  }));
}

function favoriteOwnerId(session) {
  if (session.authMethod === "passkey") {
    if (!session.identityId || !session.serviceLinkId || !session.serviceAccountId) throw new HttpError(403, "アカウントを確認できません。");
    return JSON.stringify(["passkey", session.identityId, session.serviceLinkId, session.serviceAccountId, session.role, session.rootFolderId || null]);
  }
  // Legacy PW accounts are the two durable service accounts, not login sessions.
  return JSON.stringify(["password", session.role]);
}

function favoriteOwnerIds(session) {
  return session.role === "member" ? memberFolderScopes(session).map((scope) => favoriteOwnerId({ ...session, ...scope })) : [favoriteOwnerId(session)];
}

async function favoriteReadOwnerIds(env, session) {
  const owners = favoriteOwnerIds(session);
  if (session.role !== "member") return owners;
  // Keep existing link/root storage identities. A moved item may still have its
  // favorite under a former root; reads/status/removal also find those records
  // for this same member Identity. Every target is separately checked against
  // the current session's folder/PW scope, including in searchItems.
  const condition = `json_valid(owner_id)
    AND json_extract(owner_id, '$[0]') = 'passkey'
    AND json_extract(owner_id, '$[1]') = ?
    AND json_extract(owner_id, '$[3]') = 'folder-member'
    AND json_extract(owner_id, '$[4]') = 'member'`;
  const { results } = await env.DB.prepare(`SELECT owner_id FROM cloud_favorite_files WHERE ${condition}
    UNION SELECT owner_id FROM cloud_favorite_folders WHERE ${condition}`)
    .bind(session.identityId, session.identityId).all();
  return [...new Set([...owners, ...(results || []).map(row => row.owner_id)])];
}

async function updateFavorites(request, env, session, statusOnly = false) {
  const owners = await favoriteReadOwnerIds(env, session), ownerSql = owners.map(() => "?").join(",");
  const targetOwners = new Map();
  const body = await request.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "対象IDを確認してください。");
  const ids = (value) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new HttpError(400, "対象IDを確認してください。");
    return [...new Set(value)];
  };
  const fileIds = ids(body.fileIds), folderIds = ids(body.folderIds);
  if (!fileIds.length && !folderIds.length || fileIds.length + folderIds.length > 100) throw new HttpError(400, "一度に100件まで選択してください。");
  const checked = new Set();
  const checkFolder = async id => {
    if (checked.has(id)) return;
    await requireFolder(env, id);
    await requireFolderAccess(env, id, session);
    const scope = session.role === "member" ? await requireMemberFolderScope(env, id, session) : null;
    targetOwners.set(`folder:${id}`, scope ? favoriteOwnerId({ ...session, ...scope }) : owners[0]);
    // Admin access does not itself check deleted ancestors.
    let current = id, depth = 0;
    while (current && depth++ < 100) current = (await requireFolder(env, current)).parent_id;
    if (current) throw new HttpError(400, "フォルダ階層を確認してください。");
    checked.add(id);
  };
  for (const id of folderIds) await checkFolder(id);
  for (const id of fileIds) {
    const file = await env.DB.prepare("SELECT folder_id FROM cloud_files WHERE id = ? AND deleted_at IS NULL AND status = 'ready'").bind(id).first();
    if (!file?.folder_id) throw new HttpError(404, "ファイルが見つかりません。");
    await checkFolder(file.folder_id);
    targetOwners.set(`file:${id}`, targetOwners.get(`folder:${file.folder_id}`));
  }
  const groups = [["cloud_favorite_files", "file_id", fileIds], ["cloud_favorite_folders", "folder_id", folderIds]];
  if (statusOnly) {
    const result = { fileIds: [], folderIds: [] };
    for (const [table, column, targets] of groups) for (const id of targets) {
      if (await env.DB.prepare(`SELECT 1 AS ok FROM ${table} WHERE owner_id IN (${ownerSql}) AND ${column} = ?`).bind(...owners, id).first()) result[column === "file_id" ? "fileIds" : "folderIds"].push(id);
    }
    return json(result);
  }
  const statements = groups.flatMap(([table, column, targets]) => targets.map(id => request.method === "DELETE"
    ? env.DB.prepare(`DELETE FROM ${table} WHERE owner_id IN (${ownerSql}) AND ${column} = ?`).bind(...owners, id)
    : env.DB.prepare(`INSERT INTO ${table}(owner_id, ${column}) VALUES (?, ?) ON CONFLICT(owner_id, ${column}) DO NOTHING`).bind(targetOwners.get(`${column === "file_id" ? "file" : "folder"}:${id}`), id)));
  await env.DB.batch(statements);
  return json({ ok: true });
}

async function listItems(url, env, session) {
  const folderId = optionalId(url.searchParams.get("folderId"));
  const uploadIndex = url.searchParams.get("uploadIndex") === "1";
  const foldersOnly = url.searchParams.get("foldersOnly") === "1";
  const filesOnly = url.searchParams.get("filesOnly") === "1";
  const continuation = url.searchParams.get("continuation") === "1";
  const fileOffset = Math.min(100000, Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0));
  const requestedPageSize = Number.parseInt(url.searchParams.get("pageSize") || "500", 10) || 500;
  const filePageSize = uploadIndex ? 500 : Math.min(500, Math.max(1, requestedPageSize));
  const folderOffset = uploadIndex ? 0 : fileOffset;
  const folderPageSize = uploadIndex ? 500 : filePageSize;
  const query = normalizeText(url.searchParams.get("q"), 100).toLowerCase();
  const kind = ["image", "video", "audio", "document", "other"].includes(url.searchParams.get("kind")) ? url.searchParams.get("kind") : "";
  const requestedSort = url.searchParams.get("sort") || "name-desc";
  const sort = ["updated-desc", "updated-asc", "name-asc", "name-desc", "size-desc", "size-asc", "newest", "oldest", "name", "size"].includes(requestedSort) ? requestedSort : "name-desc";
  const localSearch = url.searchParams.get("searchCandidates") === "1";
  if (localSearch || (query && url.searchParams.get("recursive") === "1")) {
    // Reuse recursive search's authenticated folder/PW scope without a phrase.
    return searchItems(url, env, session, { folderId, query: localSearch ? "" : query, kind, sort });
  }
  const folder = folderId ? (continuation
    ? await env.DB.prepare("SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(folderId).first()
    : await env.DB.prepare(`SELECT f.id, f.parent_id, f.name,
    f.crypto_version AS cryptoVersion, f.encrypted_name AS encryptedName, f.name_iv AS nameIv,
    f.password_salt AS passwordSalt, f.password_wrapped_key AS passwordWrappedKey,
    f.password_wrap_iv AS passwordWrapIv, f.admin_wrapped_key AS adminWrappedKey,
    f.parent_wrapped_key AS parentWrappedKey, f.parent_wrap_iv AS parentWrapIv,
    f.password_hash IS NOT NULL AS is_protected,
    (SELECT COUNT(*) FROM cloud_files cf WHERE cf.folder_id = f.id AND cf.deleted_at IS NULL AND cf.status = 'ready') AS fileCount,
    (SELECT COUNT(*) FROM cloud_folders sf WHERE sf.parent_id = f.id AND sf.deleted_at IS NULL) AS folderCount
    FROM cloud_folders f WHERE f.id = ? AND f.deleted_at IS NULL`).bind(folderId).first()) : null;
  if (folderId && !folder) throw new HttpError(404, "フォルダが見つかりません。");
  const memberScope = folderId && session.role === "member"
    ? await requireMemberListingScope(env, folderId, session) : null;
  const folderAccessGranted = folderId
    ? memberScope ? true : await requireFolderAccess(env, folderId, session) : false;
  if (!folderId && session.role === "member") {
    const roots = await Promise.all(memberFolderScopes(session).map((scope) => requireFolder(env, scope.rootFolderId)));
    return json({
      folder: null,
      canTrashContents: false,
      breadcrumbs: [],
      folders: filesOnly ? [] : roots.map((root) => ({ ...publicFolderRecord(root), parentId: null, isProtected: Boolean(root.password_hash), isUnlocked: true, adminAccess: false })),
      files: [],
      nextFolderOffset: null,
      nextFileOffset: null
    });
  }
  if (folderId && !continuation && session.role === "subadmin" && !foldersOnly && !uploadIndex && !filesOnly) {
    const total = await env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
      SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT child.id FROM cloud_folders child
      JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL
    )
    SELECT COUNT(cf.id) AS totalFileCount, COALESCE(SUM(cf.size_bytes), 0) AS totalSizeBytes
    FROM folder_tree ft
    LEFT JOIN cloud_files cf ON cf.folder_id = ft.id AND cf.deleted_at IS NULL AND cf.status = 'ready'`)
      .bind(folderId).first();
    folder.totalFileCount = Number(total?.totalFileCount || 0);
    folder.totalSizeBytes = Number(total?.totalSizeBytes || 0);
  }

  const folderClauses = [folderId ? "f.parent_id = ?" : "f.parent_id IS NULL", "f.deleted_at IS NULL"];
  const folderValues = [session.sessionId, Math.floor(Date.now() / 1000), ...(folderId ? [folderId] : [])];
  if (query) { folderClauses.push("LOWER(f.name) LIKE ?"); folderValues.push(`%${query}%`); }
  const folderStatement = filesOnly ? null : env.DB.prepare(`
    SELECT f.id, f.parent_id AS parentId, f.name, f.created_at AS createdAt, f.updated_at AS updatedAt,
      f.crypto_version AS cryptoVersion, f.encrypted_name AS encryptedName, f.name_iv AS nameIv,
      f.password_salt AS passwordSalt, f.password_wrapped_key AS passwordWrappedKey,
      f.password_wrap_iv AS passwordWrapIv, f.admin_wrapped_key AS adminWrappedKey,
      f.parent_wrapped_key AS parentWrappedKey, f.parent_wrap_iv AS parentWrapIv,
      f.password_hash IS NOT NULL AS isProtected,
      (SELECT COUNT(*) FROM cloud_files cf WHERE cf.folder_id = f.id AND cf.deleted_at IS NULL AND cf.status = 'ready') AS fileCount,
      (SELECT COUNT(*) FROM cloud_folders sf WHERE sf.parent_id = f.id AND sf.deleted_at IS NULL) AS folderCount,
      EXISTS(SELECT 1 FROM cloud_folder_unlocks u WHERE u.folder_id = f.id AND u.session_id = ? AND u.expires_at > ?) AS isUnlocked
    FROM cloud_folders f
    WHERE ${folderClauses.join(" AND ")}
    ORDER BY f.name COLLATE NOCASE ASC
    LIMIT ? OFFSET ?
  `).bind(...folderValues, folderPageSize + 1, folderOffset);

  const orderBySort = {
    "updated-desc": "created_at DESC", "updated-asc": "created_at ASC",
    "name-asc": "COALESCE(display_name, original_name) COLLATE NOCASE ASC", "name-desc": "COALESCE(display_name, original_name) COLLATE NOCASE DESC",
    "size-desc": "size_bytes DESC", "size-asc": "size_bytes ASC",
    newest: "created_at DESC", oldest: "created_at ASC", name: "original_name COLLATE NOCASE ASC", size: "size_bytes DESC"
  };
  const order = orderBySort[sort];
  let fileStatement = null;
  if (folderId && !foldersOnly) {
    const clauses = ["folder_id = ?", "deleted_at IS NULL", "status = 'ready'"];
    const values = [folderId];
    if (query) { clauses.push("(display_metadata_version = 0 OR LOWER(COALESCE(display_name, original_name)) LIKE ?)"); values.push(`%${query}%`); }
    if (kind) { clauses.push("(display_metadata_version = 0 OR COALESCE(display_media_kind, media_kind) = ?)"); values.push(kind); }
    fileStatement = env.DB.prepare(`
      SELECT id, object_key AS _contentKey, folder_id AS folderId, COALESCE(display_name, original_name) AS name,
        COALESCE(display_mime_type, mime_type) AS mimeType,
        COALESCE(display_media_kind, media_kind) AS mediaKind, size_bytes AS sizeBytes,
        display_metadata_version AS displayMetadataVersion,
        display_last_modified AS displayLastModified,
        display_duration_seconds AS displayDurationSeconds,
        crypto_version AS cryptoVersion, encrypted_metadata AS encryptedMetadata,
        metadata_iv AS metadataIv, wrapped_file_key AS wrappedFileKey, file_key_iv AS fileKeyIv,
        encrypted_size_bytes AS encryptedSizeBytes, chunk_size_bytes AS chunkSizeBytes,
        chunk_count AS chunkCount,
        thumbnail_key IS NOT NULL AS hasThumbnail,
        0 AS hasDisplayThumbnail,
        EXISTS(SELECT 1 FROM cloud_deletion_requests dr WHERE dr.file_id = cloud_files.id AND dr.status = 'pending') AS deletionPending,
        created_at AS createdAt, updated_at AS updatedAt
      FROM cloud_files WHERE ${clauses.join(" AND ")} ORDER BY ${order}${uploadIndex ? ", id ASC" : ""}
      LIMIT ? OFFSET ?
    `).bind(...values, filePageSize + 1, fileOffset);
  }
  // All access checks finish before the listing and path are read. Keep the
  // current request's member root; never cache authority across requests.
  const memberRootId = memberScope?.rootFolderId ?? null;
  const pathStatement = folderId && !filesOnly && !foldersOnly
    ? breadcrumbStatement(env, folderId, session, memberRootId) : null;
  const statements = [folderStatement, fileStatement, pathStatement].filter(Boolean);
  const pages = statements.length > 1 ? await env.DB.batch(statements)
    : statements.length ? [await statements[0].all()] : [];
  const folders = folderStatement ? pages.shift() : { results: [] };
  const files = fileStatement ? pages.shift() : { results: [] };
  const path = pathStatement ? pages.shift() : { results: [] };
  const fileResults = files.results || [];
  const visibleFiles = await versionListedFiles(fileResults.slice(0, filePageSize));
  const nextFileOffset = fileResults.length > filePageSize ? fileOffset + filePageSize : null;
  const folderResults = folders.results || [];
  const visibleFolders = folderResults.slice(0, folderPageSize).map((item) => ({
    ...item,
    isUnlocked: session.role === "admin" ? 1 : item.isUnlocked,
    adminAccess: session.role === "admin"
  }));
  const nextFolderOffset = !uploadIndex && folderResults.length > folderPageSize ? folderOffset + folderPageSize : null;
  const canTrashContents = Boolean(folderId && (session.canDelete
    || (session.canTrashUnlockedFiles && folderAccessGranted)));
  return json({
    folder,
    backupMount: ["admin", "member"].includes(session.role) && folderId === Number(env.DIARY_BACKUP_MOUNT_FOLDER_ID)
      ? { type: "diary-backup", folderId } : null,
    canTrashContents,
    breadcrumbs: mapBreadcrumbs(path.results || [], session, memberRootId),
    folders: visibleFolders,
    files: visibleFiles,
    nextFolderOffset,
    nextFileOffset
  });
}

async function searchItems(url, env, session, { folderId, query, kind, sort, favoriteOwner = null }) {
  const foldersOnly = url.searchParams.get("foldersOnly") === "1";
  const filesOnly = url.searchParams.get("filesOnly") === "1";
  const offset = Math.min(1000000, Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0));
  const folderOffset = Math.min(1000000, Math.max(0, Number.parseInt(url.searchParams.get("folderOffset") || String(offset), 10) || 0));
  const fileOffset = Math.min(1000000, Math.max(0, Number.parseInt(url.searchParams.get("fileOffset") || String(offset), 10) || 0));
  const pageSize = Math.min(250, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") || "100", 10) || 100));
  let folderAccessGranted = false;
  if (folderId) {
    await requireFolder(env, folderId);
    folderAccessGranted = await requireFolderAccess(env, folderId, session);
  }
  const now = Math.floor(Date.now() / 1000);
  const roots = folderId ? [folderId] : session.role === "member" ? memberFolderScopes(session).map((scope) => scope.rootFolderId) : [];
  const anchor = roots.length ? `folder.id IN (${roots.map(() => "?").join(",")})` : "folder.parent_id IS NULL";
  const scopeValues = roots;
  const favoriteOwners = favoriteOwner == null ? [] : Array.isArray(favoriteOwner) ? favoriteOwner : [favoriteOwner];
  const favoriteOwnerSql = favoriteOwners.map(() => "?").join(",");
  // A folder-member has already proved possession of the delegated root key via
  // WebAuthn PRF. The linked root is therefore the recursive search anchor even
  // when that folder also retains its legacy password wrap. Protected children
  // remain independent boundaries through accessChild below.
  const accessAnchor = ["admin", "member"].includes(session.role) ? "1" : `(folder.password_hash IS NULL OR EXISTS (
    SELECT 1 FROM cloud_folder_unlocks unlock
    WHERE unlock.folder_id = folder.id AND unlock.session_id = ? AND unlock.expires_at > ?
  ))`;
  const accessChild = session.role === "admin" ? "parent.is_allowed" : `(parent.is_allowed AND
    (child.password_hash IS NULL OR EXISTS (
      SELECT 1 FROM cloud_folder_unlocks unlock
      WHERE unlock.folder_id = child.id AND unlock.session_id = ? AND unlock.expires_at > ?
    )))`;
  const scopeSql = `WITH RECURSIVE folder_scope(id, parent_id, name, depth, path, is_allowed) AS (
    SELECT folder.id, folder.parent_id, folder.name, 0, folder.name, ${accessAnchor}
    FROM cloud_folders folder
    WHERE ${anchor} AND folder.deleted_at IS NULL
    UNION ALL
    SELECT child.id, child.parent_id, child.name, parent.depth + 1,
      parent.path || ' / ' || child.name, ${accessChild}
    FROM cloud_folders child
    JOIN folder_scope parent ON child.parent_id = parent.id
    WHERE child.deleted_at IS NULL AND parent.depth < 100
  )`;
  const bindPrefix = session.role === "admin"
    ? scopeValues
    : session.role === "member"
      ? [...scopeValues, session.sessionId, now]
      : [session.sessionId, now, ...scopeValues, session.sessionId, now];
  let folderRows = [];
  if (!filesOnly) {
    const rootExclusion = folderId ? "scope.depth > 0" : "1 = 1";
    const result = await env.DB.prepare(`${scopeSql}
      SELECT folder.id, folder.parent_id AS parentId, folder.name,
        folder.created_at AS createdAt, folder.updated_at AS updatedAt,
        folder.crypto_version AS cryptoVersion, folder.encrypted_name AS encryptedName,
        folder.name_iv AS nameIv, folder.password_salt AS passwordSalt,
        folder.password_wrapped_key AS passwordWrappedKey,
        folder.password_wrap_iv AS passwordWrapIv, folder.admin_wrapped_key AS adminWrappedKey,
        folder.parent_wrapped_key AS parentWrappedKey, folder.parent_wrap_iv AS parentWrapIv,
        folder.password_hash IS NOT NULL AS isProtected, 1 AS isUnlocked,
        scope.path AS searchPath, scope.depth AS searchDepth,
        (SELECT COUNT(*) FROM cloud_files file WHERE file.folder_id = folder.id
          AND file.deleted_at IS NULL AND file.status = 'ready') AS fileCount,
        (SELECT COUNT(*) FROM cloud_folders child WHERE child.parent_id = folder.id
          AND child.deleted_at IS NULL) AS folderCount
      FROM folder_scope scope JOIN cloud_folders folder ON folder.id = scope.id
      WHERE scope.is_allowed = 1 AND ${rootExclusion} AND LOWER(folder.name) LIKE ?
        ${favoriteOwner ? `AND EXISTS(SELECT 1 FROM cloud_favorite_folders fav WHERE fav.folder_id = folder.id AND fav.owner_id IN (${favoriteOwnerSql}))` : ""}
      GROUP BY folder.id
      ORDER BY scope.depth ASC,
        CASE
          WHEN LOWER(folder.name) = ? THEN 0
          WHEN LOWER(folder.name) LIKE ? THEN 1
          ELSE 2
        END ASC,
        folder.name COLLATE NOCASE ASC, folder.id ASC LIMIT ? OFFSET ?`)
      .bind(...bindPrefix, `%${query}%`, ...favoriteOwners, query, `${query}%`, pageSize + 1, folderOffset).all();
    folderRows = result.results || [];
  }

  const fileOrder = {
    "updated-desc": "file.created_at DESC", "updated-asc": "file.created_at ASC",
    "name-asc": "COALESCE(file.display_name, file.original_name) COLLATE NOCASE ASC",
    "name-desc": "COALESCE(file.display_name, file.original_name) COLLATE NOCASE DESC",
    "size-desc": "file.size_bytes DESC", "size-asc": "file.size_bytes ASC",
    newest: "file.created_at DESC", oldest: "file.created_at ASC",
    name: "COALESCE(file.display_name, file.original_name) COLLATE NOCASE ASC",
    size: "file.size_bytes DESC"
  }[sort] || "file.created_at DESC";
  let fileRows = [];
  if (!foldersOnly) {
    const fileClauses = [
      "scope.is_allowed = 1", "file.deleted_at IS NULL", "file.status = 'ready'",
      "(file.display_metadata_version = 0 OR LOWER(COALESCE(file.display_name, file.original_name)) LIKE ?)"
    ];
    const fileValues = [...bindPrefix, `%${query}%`];
    if (favoriteOwner) {
      fileClauses.push(`EXISTS(SELECT 1 FROM cloud_favorite_files fav WHERE fav.file_id = file.id AND fav.owner_id IN (${favoriteOwnerSql}))`);
      fileValues.push(...favoriteOwners);
    }
    if (kind) {
      fileClauses.push("(file.display_metadata_version = 0 OR COALESCE(file.display_media_kind, file.media_kind) = ?)");
      fileValues.push(kind);
    }
    const result = await env.DB.prepare(`${scopeSql}
      SELECT file.id, file.object_key AS _contentKey, file.folder_id AS folderId,
        COALESCE(file.display_name, file.original_name) AS name,
        COALESCE(file.display_mime_type, file.mime_type) AS mimeType,
        COALESCE(file.display_media_kind, file.media_kind) AS mediaKind,
        file.size_bytes AS sizeBytes, file.display_metadata_version AS displayMetadataVersion,
        file.display_last_modified AS displayLastModified,
        file.display_duration_seconds AS displayDurationSeconds,
        file.crypto_version AS cryptoVersion, file.encrypted_metadata AS encryptedMetadata,
        file.metadata_iv AS metadataIv, file.wrapped_file_key AS wrappedFileKey,
        file.file_key_iv AS fileKeyIv, file.encrypted_size_bytes AS encryptedSizeBytes,
        file.chunk_size_bytes AS chunkSizeBytes, file.chunk_count AS chunkCount,
        file.thumbnail_key IS NOT NULL AS hasThumbnail,
        0 AS hasDisplayThumbnail,
        EXISTS(SELECT 1 FROM cloud_deletion_requests request
          WHERE request.file_id = file.id AND request.status = 'pending') AS deletionPending,
        file.created_at AS createdAt, file.updated_at AS updatedAt,
        scope.path AS searchPath, scope.depth AS searchDepth
      FROM folder_scope scope JOIN cloud_files file ON file.folder_id = scope.id
      WHERE ${fileClauses.join(" AND ")} GROUP BY file.id ORDER BY scope.depth ASC,
        CASE
          WHEN file.display_metadata_version > 0 AND LOWER(COALESCE(file.display_name, file.original_name)) = ? THEN 0
          WHEN file.display_metadata_version > 0 AND LOWER(COALESCE(file.display_name, file.original_name)) LIKE ? THEN 1
          WHEN file.display_metadata_version > 0 THEN 2
          ELSE 3
        END ASC,
        ${fileOrder}, file.id ASC LIMIT ? OFFSET ?`)
      .bind(...fileValues, query, `${query}%`, pageSize + 1, fileOffset).all();
    fileRows = result.results || [];
  }

  const visibleFolders = folderRows.slice(0, pageSize);
  const visibleFiles = await versionListedFiles(fileRows.slice(0, pageSize));
  const folderIds = [...new Set([
    ...visibleFolders.map((folder) => Number(folder.id)),
    ...visibleFiles.map((file) => Number(file.folderId))
  ].filter(Boolean))];
  const cryptoFolders = await loadConflictFolderRecords(env, folderIds);
  const byId = new Map(cryptoFolders.map((folder) => [Number(folder.id), folder]));
  const depthMemo = new Map();
  const folderDepth = (record) => {
    if (!record) return 0;
    if (depthMemo.has(Number(record.id))) return depthMemo.get(Number(record.id));
    const depth = record.parentId ? 1 + folderDepth(byId.get(Number(record.parentId))) : 0;
    depthMemo.set(Number(record.id), depth);
    return depth;
  };
  const orderedCryptoFolders = cryptoFolders
    .map((folder) => ({ ...folder, isProtected: Boolean(folder.passwordWrappedKey), isUnlocked: true }))
    .sort((left, right) => folderDepth(left) - folderDepth(right) || Number(left.id) - Number(right.id));
  return json({
    folder: folderId ? (orderedCryptoFolders.find((folder) => Number(folder.id) === folderId) || null) : null,
    canTrashContents: Boolean(folderId && (session.canDelete
      || (session.canTrashUnlockedFiles && folderAccessGranted))),
    breadcrumbs: filesOnly || foldersOnly || !folderId ? [] : await breadcrumbs(env, folderId, session),
    folders: visibleFolders,
    files: visibleFiles,
    searchFolders: orderedCryptoFolders,
    recursiveSearch: true,
    nextFolderOffset: folderRows.length > pageSize ? folderOffset + pageSize : null,
    nextFileOffset: fileRows.length > pageSize ? fileOffset + pageSize : null
  });
}

async function listMoveDestinations(url, env, session) {
  const requestedScopeRootId = optionalId(url.searchParams.get("scopeRootId"));
  let anchorCondition = "f.parent_id IS NULL";
  let descendantAccessCondition = "1 = 1";
  const values = [];
  if (session.role === "subadmin") {
    if (!requestedScopeRootId) throw new HttpError(400, "移動元のPW解除済みフォルダを確認できません。");
    const unlockedScopeRootId = await unlockedMoveScopeId(env, requestedScopeRootId, session);
    if (Number(unlockedScopeRootId) !== Number(requestedScopeRootId)) {
      throw new HttpError(403, "PWで解除した最上位フォルダの配下だけ移動できます。");
    }
    anchorCondition = "f.id = ?";
    descendantAccessCondition = `(child.password_hash IS NULL OR EXISTS(
      SELECT 1 FROM cloud_folder_unlocks unlock
      WHERE unlock.folder_id = child.id AND unlock.session_id = ? AND unlock.expires_at > ?
    ))`;
    values.push(requestedScopeRootId, session.sessionId, Math.floor(Date.now() / 1000));
  } else if (session.role === "member") {
    const scopes = memberFolderScopes(session);
    if (requestedScopeRootId && !scopes.some(scope => scope.rootFolderId === requestedScopeRootId)) {
      throw new HttpError(403, "このフォルダへアクセスする権限がありません。");
    }
    anchorCondition = `f.id IN (${scopes.map(() => "?").join(",")})`;
    descendantAccessCondition = `(child.password_hash IS NULL OR EXISTS(
      SELECT 1 FROM cloud_folder_unlocks unlock
      WHERE unlock.folder_id = child.id AND unlock.session_id = ? AND unlock.expires_at > ?
    ))`;
    values.push(...scopes.map(scope => scope.rootFolderId), session.sessionId, Math.floor(Date.now() / 1000));
  }
  const result = await env.DB.prepare(`WITH RECURSIVE folder_tree(id, depth) AS (
      SELECT f.id, 0 FROM cloud_folders f WHERE ${anchorCondition} AND f.deleted_at IS NULL
      UNION ALL
      SELECT child.id, parent.depth + 1 FROM cloud_folders child
      JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL AND parent.depth < 100 AND ${descendantAccessCondition}
    )
    SELECT f.id, f.parent_id AS parentId, f.name,
      f.password_hash IS NOT NULL AS isProtected, folder_tree.depth
    FROM folder_tree JOIN cloud_folders f ON f.id = folder_tree.id
    ORDER BY folder_tree.depth ASC, f.name COLLATE NOCASE ASC, f.id ASC`).bind(...values).all();
  return json({ folders: result.results || [] });
}

async function listPlayerMedia(url, env, session) {
  const rootFolderId = optionalId(url.searchParams.get("rootFolderId"));
  if (!rootFolderId) throw new HttpError(400, "Playerに追加するフォルダを確認してください。");
  await requireFolder(env, rootFolderId);
  await requireFolderAccess(env, rootFolderId, session);
  const offset = Math.min(1000000, Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0));
  const pageSize = Math.min(250, Math.max(1, Number.parseInt(url.searchParams.get("pageSize") || "200", 10) || 200));
  // A protected child is a new security boundary. It only enters the library after
  // the user opens that folder and it is registered as its own root on the device.
  const result = await env.DB.prepare(`WITH RECURSIVE folder_scope(id, parent_id, depth, path_ids) AS (
      SELECT folder.id, folder.parent_id, 0, CAST(folder.id AS TEXT)
      FROM cloud_folders folder
      WHERE folder.id = ? AND folder.deleted_at IS NULL
      UNION ALL
      SELECT child.id, child.parent_id, parent.depth + 1,
        parent.path_ids || ',' || CAST(child.id AS TEXT)
      FROM cloud_folders child JOIN folder_scope parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL AND child.password_hash IS NULL AND parent.depth < 100
    )
    SELECT file.id, file.object_key AS _contentKey, file.folder_id AS folderId,
      COALESCE(file.display_name, file.original_name) AS name,
      COALESCE(file.display_mime_type, file.mime_type) AS mimeType,
      COALESCE(file.display_media_kind, file.media_kind) AS mediaKind,
      file.size_bytes AS sizeBytes, file.display_metadata_version AS displayMetadataVersion,
      file.display_last_modified AS displayLastModified,
      file.display_duration_seconds AS displayDurationSeconds,
      file.crypto_version AS cryptoVersion, file.encrypted_metadata AS encryptedMetadata,
      file.metadata_iv AS metadataIv, file.wrapped_file_key AS wrappedFileKey,
      file.file_key_iv AS fileKeyIv, file.encrypted_size_bytes AS encryptedSizeBytes,
      file.chunk_size_bytes AS chunkSizeBytes, file.chunk_count AS chunkCount,
      file.thumbnail_key IS NOT NULL AS hasThumbnail,
      0 AS hasDisplayThumbnail,
      file.created_at AS createdAt, file.updated_at AS updatedAt,
      scope.depth AS searchDepth, scope.path_ids AS pathFolderIds
    FROM folder_scope scope JOIN cloud_files file ON file.folder_id = scope.id
    WHERE file.deleted_at IS NULL AND file.status = 'ready'
      AND (file.display_metadata_version = 0
        OR COALESCE(file.display_media_kind, file.media_kind) IN ('audio', 'video'))
    ORDER BY file.updated_at DESC, file.id DESC LIMIT ? OFFSET ?`)
    .bind(rootFolderId, pageSize + 1, offset).all();
  const rows = result.results || [];
  const visible = await versionListedFiles(rows.slice(0, pageSize));
  const folderIds = [...new Set(visible.flatMap((file) => String(file.pathFolderIds || "")
    .split(",").map(Number).filter(Boolean)))];
  const folders = await loadConflictFolderRecords(env, folderIds);
  const byId = new Map(folders.map((folder) => [Number(folder.id), folder]));
  const depthMemo = new Map();
  const depth = (folder) => {
    if (!folder) return 0;
    if (depthMemo.has(Number(folder.id))) return depthMemo.get(Number(folder.id));
    const value = folder.parentId ? 1 + depth(byId.get(Number(folder.parentId))) : 0;
    depthMemo.set(Number(folder.id), value);
    return value;
  };
  return json({
    files: visible.map((file) => ({
      ...file,
      durationMs: Math.max(0, Number(file.displayDurationSeconds || 0) * 1000),
      pathFolderIds: String(file.pathFolderIds || "").split(",").map(Number).filter(Boolean)
    })),
    keyFolders: folders
      .map((folder) => ({ ...folder, isProtected: Boolean(folder.passwordWrappedKey), isUnlocked: true }))
      .sort((left, right) => depth(left) - depth(right) || Number(left.id) - Number(right.id)),
    nextOffset: rows.length > pageSize ? offset + pageSize : null
  });
}

async function getYouTubeMetadata(url, env) {
  const videoId = normalizeYouTubeVideoId(url.searchParams.get("videoId"));
  const cached = await readYouTubeCache(`metadata/${videoId}`);
  if (cached) return json(cached);
  requireYouTubeApiKey(env);
  const items = await fetchYouTubeVideos(env, [videoId]);
  const item = items.find((candidate) => candidate.videoId === videoId);
  if (!item) throw new HttpError(404, "YouTube動画を確認できません。");
  await writeYouTubeCache(`metadata/${videoId}`, item, 24 * 60 * 60);
  return json(item);
}

async function fetchYouTubeVideos(env, ids) {
  if (!ids.length) return [];
  const params = new URLSearchParams({
    part: "snippet,contentDetails,status", id: ids.join(","), key: env.YOUTUBE_API_KEY
  });
  const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params}`);
  if (!response.ok) throw new HttpError(response.status === 403 ? 503 : 502, "YouTube動画情報を取得できません。");
  const payload = await response.json();
  return (Array.isArray(payload.items) ? payload.items : []).map((item) => ({
    videoId: item.id,
    title: String(item.snippet?.title || "YouTube動画").slice(0, 300),
    channel: String(item.snippet?.channelTitle || "").slice(0, 200),
    thumbnailUrl: String(item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || ""),
    durationMs: parseYouTubeDuration(item.contentDetails?.duration),
    embeddable: item.status?.embeddable !== false
  })).filter((item) => item.embeddable);
}

function normalizeYouTubeVideoId(value, required = true) {
  const videoId = String(value || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(videoId)) return videoId;
  if (required) throw new HttpError(400, "YouTube video IDを確認してください。");
  return null;
}

function requireYouTubeApiKey(env) {
  if (!String(env.YOUTUBE_API_KEY || "").trim()) {
    throw new HttpError(503, "YouTube Data APIの設定が完了していません。");
  }
}

function parseYouTubeDuration(value) {
  const match = String(value || "").match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match) return 0;
  return (((Number(match[1] || 0) * 24 + Number(match[2] || 0)) * 60
    + Number(match[3] || 0)) * 60 + Number(match[4] || 0)) * 1000;
}

async function readYouTubeCache(key) {
  const response = await caches.default.match(`https://troom-player-cache.invalid/${key}`);
  return response ? response.json() : null;
}

async function writeYouTubeCache(key, value, ttlSeconds) {
  const response = new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttlSeconds}` }
  });
  await caches.default.put(`https://troom-player-cache.invalid/${key}`, response);
}

async function loadConflictFolderRecords(env, folderIds) {
  const uniqueFolderIds = [...new Set(folderIds.map(Number).filter(Boolean))];
  const folders = new Map();
  for (let start = 0; start < uniqueFolderIds.length; start += 75) {
    const batch = uniqueFolderIds.slice(start, start + 75);
    const placeholders = batch.map(() => "?").join(", ");
    const result = await env.DB.prepare(`WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, name, crypto_version, encrypted_name, name_iv,
          password_salt, password_wrapped_key, password_wrap_iv,
          admin_wrapped_key, parent_wrapped_key, parent_wrap_iv
        FROM cloud_folders WHERE id IN (${placeholders}) AND deleted_at IS NULL
        UNION
        SELECT parent.id, parent.parent_id, parent.name, parent.crypto_version,
          parent.encrypted_name, parent.name_iv, parent.password_salt,
          parent.password_wrapped_key, parent.password_wrap_iv,
          parent.admin_wrapped_key, parent.parent_wrapped_key, parent.parent_wrap_iv
        FROM cloud_folders parent JOIN ancestors child ON parent.id = child.parent_id
        WHERE parent.deleted_at IS NULL
      )
      SELECT id, parent_id AS parentId, name, crypto_version AS cryptoVersion,
        encrypted_name AS encryptedName, name_iv AS nameIv,
        password_salt AS passwordSalt, password_wrapped_key AS passwordWrappedKey,
        password_wrap_iv AS passwordWrapIv, admin_wrapped_key AS adminWrappedKey,
        parent_wrapped_key AS parentWrappedKey, parent_wrap_iv AS parentWrapIv
      FROM ancestors ORDER BY id ASC`).bind(...batch).all();
    for (const folder of result.results || []) folders.set(Number(folder.id), folder);
  }
  return [...folders.values()];
}

async function listUploadConflictCandidates(request, env, session) {
  requireUpload(session);
  const body = await readJson(request, 16384);
  const sizes = [...new Set((Array.isArray(body.sizes) ? body.sizes : [])
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0))];
  if (!sizes.length || sizes.length > 50) throw new HttpError(400, "確認するファイル容量を1〜50件で指定してください。");
  const folderId = optionalId(body.folderId);
  if (!folderId) throw new HttpError(400, "保存先フォルダを確認してください。");
  await requireFolder(env, folderId);
  await requireFolderAccess(env, folderId, session);
  const offset = Math.min(100000, Math.max(0, Number.parseInt(body.offset || "0", 10) || 0));
  const pageSize = 200;
  const sizePlaceholders = sizes.map(() => "?").join(", ");
  const select = `SELECT f.id, f.folder_id AS folderId,
      CASE WHEN f.crypto_version = 1 THEN '' ELSE f.original_name END AS name,
      f.size_bytes AS sizeBytes, f.crypto_version AS cryptoVersion,
      f.encrypted_metadata AS encryptedMetadata, f.metadata_iv AS metadataIv,
      f.wrapped_file_key AS wrappedFileKey, f.file_key_iv AS fileKeyIv,
      f.created_at AS createdAt, f.updated_at AS updatedAt
    FROM cloud_files f`;
  const query = `${select}
      WHERE f.folder_id = ?
        AND f.deleted_at IS NULL AND f.status = 'ready' AND f.size_bytes IN (${sizePlaceholders})
      ORDER BY f.id ASC LIMIT ? OFFSET ?`;
  const values = [folderId, ...sizes, pageSize + 1, offset];
  const result = await env.DB.prepare(query).bind(...values).all();
  const rows = result.results || [];
  const candidates = rows.slice(0, pageSize);
  const folderIds = [...new Set(candidates.map((file) => Number(file.folderId)).filter(Boolean))];
  const folders = await loadConflictFolderRecords(env, folderIds);
  return json({
    candidates,
    folders,
    nextOffset: rows.length > pageSize ? offset + pageSize : null
  });
}

async function listStoredConflictCandidates(url, env, session) {
  const offset = Math.min(100000, Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0));
  const pageSize = 300;
  const selectFields = (alias) => `${alias}.id, ${alias}.folder_id AS folderId,
      CASE WHEN ${alias}.crypto_version = 1 THEN '' ELSE ${alias}.original_name END AS name,
      ${alias}.mime_type AS mimeType, ${alias}.media_kind AS mediaKind,
      ${alias}.size_bytes AS sizeBytes, ${alias}.crypto_version AS cryptoVersion,
      ${alias}.encrypted_metadata AS encryptedMetadata, ${alias}.metadata_iv AS metadataIv,
      ${alias}.wrapped_file_key AS wrappedFileKey, ${alias}.file_key_iv AS fileKeyIv,
      ${alias}.created_at AS createdAt, ${alias}.updated_at AS updatedAt`;
  let query;
  let values;
  if (session.role === "admin") {
    query = `WITH RECURSIVE folder_scope(id, top_folder_id) AS (
        SELECT id, id FROM cloud_folders
        WHERE parent_id IS NULL AND deleted_at IS NULL
        UNION ALL
        SELECT child.id, parent.top_folder_id
        FROM cloud_folders child
        JOIN folder_scope parent ON child.parent_id = parent.id
        WHERE child.deleted_at IS NULL
      )
      SELECT ${selectFields("f")}, scope.top_folder_id AS topFolderId
      FROM cloud_files f
      JOIN folder_scope scope ON scope.id = f.folder_id
      WHERE f.deleted_at IS NULL AND f.status = 'ready' AND f.size_bytes > 0
      ORDER BY scope.top_folder_id ASC, f.id ASC LIMIT ? OFFSET ?`;
    values = [pageSize + 1, offset];
  } else if (session.role === "member") {
    query = `WITH RECURSIVE folder_access(id, top_folder_id, is_allowed) AS (
        SELECT id, id, 1 FROM cloud_folders WHERE id IN (${memberFolderScopes(session).map(() => "?").join(",")}) AND deleted_at IS NULL
        UNION ALL
        SELECT child.id, parent.top_folder_id,
          parent.is_allowed AND (child.password_hash IS NULL OR EXISTS (
            SELECT 1 FROM cloud_folder_unlocks unlock
            WHERE unlock.folder_id = child.id AND unlock.session_id = ? AND unlock.expires_at > ?
          ))
        FROM cloud_folders child JOIN folder_access parent ON child.parent_id = parent.id
        WHERE child.deleted_at IS NULL
      )
      SELECT ${selectFields("file")}, access.top_folder_id AS topFolderId
      FROM cloud_files file JOIN folder_access access ON access.id = file.folder_id
      WHERE access.is_allowed = 1 AND file.deleted_at IS NULL AND file.status = 'ready' AND file.size_bytes > 0
      ORDER BY access.top_folder_id ASC, file.id ASC LIMIT ? OFFSET ?`;
    values = [...memberFolderScopes(session).map((scope) => scope.rootFolderId), session.sessionId, Math.floor(Date.now() / 1000), pageSize + 1, offset];
  } else {
    const now = Math.floor(Date.now() / 1000);
    query = `WITH RECURSIVE folder_access(id, top_folder_id, is_allowed, has_protected_ancestor) AS (
        SELECT folder.id, folder.id,
          CASE WHEN folder.password_hash IS NULL THEN 1 ELSE EXISTS (
            SELECT 1 FROM cloud_folder_unlocks unlock
            WHERE unlock.folder_id = folder.id AND unlock.session_id = ? AND unlock.expires_at > ?
          ) END,
          CASE WHEN folder.password_hash IS NULL THEN 0 ELSE 1 END
        FROM cloud_folders folder
        WHERE folder.parent_id IS NULL AND folder.deleted_at IS NULL
        UNION
        SELECT child.id, parent.top_folder_id,
          parent.is_allowed AND (child.password_hash IS NULL OR EXISTS (
            SELECT 1 FROM cloud_folder_unlocks unlock
            WHERE unlock.folder_id = child.id AND unlock.session_id = ? AND unlock.expires_at > ?
          )),
          parent.has_protected_ancestor OR child.password_hash IS NOT NULL
        FROM cloud_folders child
        JOIN folder_access parent ON child.parent_id = parent.id
        WHERE child.deleted_at IS NULL
      )
      SELECT ${selectFields("file")}, access.top_folder_id AS topFolderId
      FROM cloud_files file
      JOIN folder_access access ON access.id = file.folder_id
      WHERE access.is_allowed = 1 AND access.has_protected_ancestor = 1
        AND file.deleted_at IS NULL AND file.status = 'ready' AND file.size_bytes > 0
      ORDER BY access.top_folder_id ASC, file.id ASC LIMIT ? OFFSET ?`;
    values = [session.sessionId, now, session.sessionId, now, pageSize + 1, offset];
  }
  const result = await env.DB.prepare(query).bind(...values).all();
  const rows = result.results || [];
  const candidates = rows.slice(0, pageSize);
  const folderIds = [...new Set(candidates.map((file) => Number(file.folderId)).filter(Boolean))];
  const folders = await loadConflictFolderRecords(env, folderIds);
  return json({ candidates, folders, nextOffset: rows.length > pageSize ? offset + pageSize : null });
}

async function listLegacyFolders(env, session) {
  requireAdmin(session);
  const result = await env.DB.prepare(`
    SELECT id, parent_id AS parentId, name,
      crypto_version AS cryptoVersion, encrypted_name AS encryptedName, name_iv AS nameIv,
      admin_wrapped_key AS adminWrappedKey
    FROM cloud_folders
    WHERE deleted_at IS NULL
      AND crypto_version = 1
      AND (name IS NULL OR TRIM(name) = '' OR name = '[encrypted]')
    ORDER BY id ASC
    LIMIT 5000
  `).all();
  return json({ folders: result.results || [] });
}

async function createFolder(request, env, session) {
  requireUpload(session);
  const body = await readJson(request, 8192);
  const name = validName(body.name);
  const parentId = optionalId(body.parentId);
  if (session.role === "member" && !parentId) throw new HttpError(403, "連携されたT-Cloudフォルダの配下だけ作成できます。");
  if (!parentId && !body.authProof) throw new HttpError(400, "最上位フォルダにはパスワードが必要です。");
  if (parentId) {
    await requireFolder(env, parentId);
    await requireFolderAccess(env, parentId, session);
  }
  if (Number(body.cryptoVersion) !== 1) throw new HttpError(400, "暗号化されたフォルダ情報が必要です。");
  const encrypted = normalizeEncryptedFolder(body, false);
  const parent = normalizeParentWrappedFolder(body, Boolean(parentId));
  const passwordHash = encrypted.authProof ? await hashPassword(encrypted.authProof) : null;
  const result = await env.DB.prepare(`INSERT INTO cloud_folders
    (parent_id, name, password_hash, created_by, crypto_version, encrypted_name, name_iv,
      password_salt, password_wrapped_key, password_wrap_iv, admin_wrapped_key,
      parent_wrapped_key, parent_wrap_iv)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(parentId, name, passwordHash, session.role, encrypted.encryptedName, encrypted.nameIv,
      encrypted.passwordSalt, encrypted.passwordWrappedKey, encrypted.passwordWrapIv, encrypted.adminWrappedKey,
      parent.parentWrappedKey, parent.parentWrapIv).run();
  const id = Number(result.meta.last_row_id);
  await rememberFolderUnlock(env, session, id);
  await audit(env, "folder_created", session, "folder", id, { encrypted: true, folderNameEncrypted: false, protected: Boolean(passwordHash), inheritedProtection: Boolean(parentId && !passwordHash) });
  return json({ ok: true, id }, 201);
}

async function updateFolder(id, request, env, session) {
  requireFolderEdit(session);
  const folder = await requireFolder(env, id);
  const unlocked = await requireFolderAccess(env, id, session);
  const body = await readJson(request, 8192);
  const name = validName(body.name);
  const windowsCondition=await windowsMetadataCondition(env,session,body,'folder',id);
  const moving = Object.prototype.hasOwnProperty.call(body, "parentId");
  const parentId = moving ? optionalId(body.parentId) : folder.parent_id;
  const conditionalMove = moving && Object.prototype.hasOwnProperty.call(body, "expectedParentId");
  if (conditionalMove && folder.parent_id !== optionalId(body.expectedParentId)) {
    throw new HttpError(409, "移動元が変更されています。現在の場所を確認してください。");
  }
  if (session.role === "member" && moving && !parentId) throw new HttpError(403, "連携されたT-Cloudフォルダの外へ移動できません。");
  const passwordAction = body.passwordAction === "replace" ? "replace" : "keep";
  if (moving && passwordAction !== "keep") throw new HttpError(400, "PWの変更と移動は別々に行ってください。");
  if (!session.canEditFolders) {
    if (!unlocked) throw new HttpError(403, "PWで解除したフォルダ内の名前だけ変更できます。");
    if (moving) await requireSameUnlockedMoveScope(env, id, parentId, session, true);
  }
  let parentPackage = null;
  if (moving) {
    await requireMemberMoveScope(env, id, parentId, session, true);
    if (parentId) {
      await requireFolder(env, parentId);
      await requireFolderAccess(env, parentId, session);
      await ensureValidFolderMove(env, id, parentId);
      parentPackage = normalizeParentWrappedFolder(body, true);
    } else {
      if (!folder.password_hash) throw new HttpError(400, "個別PWがない配下フォルダは、PWを設定してから最上位へ移動してください。");
      parentPackage = normalizeParentWrappedFolder(body, false);
    }
  }
  if (passwordAction === "replace") {
    const authProof = validCryptoText(body.authProof, 256, "フォルダ認証");
    const passwordSalt = validCryptoText(body.passwordSalt, 128, "フォルダSalt");
    const passwordWrappedKey = validCryptoText(body.passwordWrappedKey, 512, "フォルダ鍵");
    const passwordWrapIv = validCryptoText(body.passwordWrapIv, 64, "フォルダ鍵IV");
    const passwordHash = await hashPassword(authProof);
    await env.DB.prepare(`UPDATE cloud_folders SET name = ?, password_hash = ?,
      password_salt = ?, password_wrapped_key = ?, password_wrap_iv = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(name, passwordHash, passwordSalt, passwordWrappedKey, passwordWrapIv, id).run();
    await rememberFolderUnlock(env, session, id);
  } else if (!moving) {
    const changed=await env.DB.prepare(`UPDATE cloud_folders SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? ${windowsCondition.sql}`)
      .bind(name, id,...windowsCondition.values).run();
    if(changed.meta?.changes!==1)throw new HttpError(409,"フォルダが変更されています。");
  }
  if (moving) {
    // A move never renames the folder, including requests from older clients.
    // Always compare the authorized snapshot, even without expectedParentId.
    const result = await env.DB.prepare(`UPDATE cloud_folders SET name = ?, parent_id = ?, parent_wrapped_key = ?, parent_wrap_iv = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      AND deleted_at IS NULL AND parent_id IS ? AND parent_wrapped_key IS ? AND parent_wrap_iv IS ? AND name IS ? ${windowsCondition.sql}`)
      .bind(folder.name, parentId, parentPackage.parentWrappedKey, parentPackage.parentWrapIv, id,
        folder.parent_id, folder.parentWrappedKey, folder.parentWrapIv, folder.name,...windowsCondition.values).run();
    if (result.meta?.changes !== 1) throw new HttpError(409, "移動元が変更されています。現在の場所を確認してください。");
  }
  await audit(env, "folder_updated", session, "folder", id, { folderNameEncrypted: false, passwordChanged: passwordAction === "replace", moved: moving, parentId });
  return json({ ok: true });
}

async function deleteFolder(id, env, session) {
  const folder = await requireFolder(env, id);
  if (session.canDelete) {
    await requireFolderAccess(env, id, session);
  } else {
    if (!session.canTrashUnlockedFiles || !folder.parent_id) {
      throw new HttpError(403, "PWで解除した最初のフォルダ配下だけ削除できます。");
    }
    const parentProtectedFolderUnlocked = await requireFolderAccess(env, folder.parent_id, session);
    if (!parentProtectedFolderUnlocked) {
      throw new HttpError(403, "PWで解除した最初のフォルダ配下だけ削除できます。");
    }
    await requireFolderAccess(env, id, session);
  }
  await requireTrashCutoverReady(env);
  const deletedAt = new Date().toISOString();
  const operationId = crypto.randomUUID();
  const summary = await env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
      SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL AND parent_id IS ?
      UNION ALL
      SELECT child.id FROM cloud_folders child
      JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL
    )
    SELECT
      (SELECT COUNT(*) FROM folder_tree) AS folderCount,
      (SELECT COUNT(*) FROM cloud_files WHERE folder_id IN (SELECT id FROM folder_tree) AND deleted_at IS NULL) AS fileCount`)
    .bind(id, folder.parent_id).first();
  const folderCount = Number(summary?.folderCount || 0);
  const fileCount = Number(summary?.fileCount || 0);
  if (!folderCount) throw new HttpError(404, "フォルダが見つかりません。");
  const results = await env.DB.batch([
    trashOperationStatement(env, operationId, deletedAt, "folder", id),
    env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
        SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL AND parent_id IS ?
        UNION ALL
        SELECT child.id FROM cloud_folders child
        JOIN folder_tree parent ON child.parent_id = parent.id
        WHERE child.deleted_at IS NULL
      )
      UPDATE cloud_files SET deleted_at = ?, trash_operation_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE deleted_at IS NULL AND folder_id IN (SELECT id FROM folder_tree)`).bind(id, folder.parent_id, deletedAt, operationId),
    env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
        SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL AND parent_id IS ?
        UNION ALL
        SELECT child.id FROM cloud_folders child
        JOIN folder_tree parent ON child.parent_id = parent.id
        WHERE child.deleted_at IS NULL
      )
      UPDATE cloud_folders SET deleted_at = ?, trash_operation_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT id FROM folder_tree)`).bind(id, folder.parent_id, deletedAt, operationId)
  ]);
  if (!results[2].meta.changes) throw trashSafetyError("folder_trash_state_changed");
  await audit(env, "folder_trashed", session, "folder", id, { folderCount, fileCount, operationId });
  return json({ ok: true, folderCount, fileCount, deleted: folderCount + fileCount });
}

async function restoreFolder(id, env, session) {
  requireDelete(session);
  await requireTrashCutoverReady(env);
  const folder = await env.DB.prepare("SELECT * FROM cloud_folders WHERE id = ? AND deleted_at IS NOT NULL").bind(id).first();
  if (!folder) throw new HttpError(404, "ゴミ箱にフォルダが見つかりません。");
  const tree = `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM cloud_folders WHERE id = ? AND deleted_at = ? AND trash_operation_id IS ?
    UNION SELECT child.id FROM cloud_folders child JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at = ? AND child.trash_operation_id IS ?
  )`;
  const args = [id, folder.deleted_at, folder.trash_operation_id, folder.deleted_at, folder.trash_operation_id];
  // Keep the root trashed until the second statement so both statements select
  // the same generation. Any purge conflict rolls back the complete D1 batch.
  const results = await env.DB.batch([
    env.DB.prepare(`${tree} UPDATE cloud_files SET deleted_at = NULL, trash_operation_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE folder_id IN (SELECT id FROM folder_tree) AND deleted_at = ? AND trash_operation_id IS ?
      AND NOT EXISTS(SELECT 1 FROM cloud_folders p WHERE p.id = ? AND p.deleted_at IS NOT NULL)`)
      .bind(...args, folder.deleted_at, folder.trash_operation_id, folder.parent_id),
    env.DB.prepare(`${tree} UPDATE cloud_folders SET deleted_at = NULL, trash_operation_id = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id IN (SELECT id FROM folder_tree)
      AND NOT EXISTS(SELECT 1 FROM cloud_folders p WHERE p.id = ? AND p.deleted_at IS NOT NULL)`)
      .bind(...args, folder.parent_id)
  ]);
  const folderCount = Number(results[1].meta.changes), fileCount = Number(results[0].meta.changes);
  if (!folderCount) throw trashSafetyError("restore_state_changed");
  await audit(env, "folder_restored", session, "folder", id, { folderCount, fileCount, operationId: folder.trash_operation_id });
  return json({ ok: true, folderCount, fileCount, restored: folderCount + fileCount });
}

async function unlockFolder(id, request, env, session) {
  if (session.role === "member") await requireMemberFolderScope(env, id, session);
  const folder = await env.DB.prepare(`SELECT id, password_hash, crypto_version AS cryptoVersion,
    encrypted_name AS encryptedName, name_iv AS nameIv, password_salt AS passwordSalt,
    password_wrapped_key AS passwordWrappedKey, password_wrap_iv AS passwordWrapIv,
    admin_wrapped_key AS adminWrappedKey FROM cloud_folders WHERE id = ? AND deleted_at IS NULL`).bind(id).first();
  if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
  if (!folder.password_hash) return json({ ok: true });
  const body = await readJson(request, 8192);
  const proof = Number(folder.cryptoVersion) === 1
    ? validCryptoText(body.authProof, 256, "フォルダ認証")
    : normalizeFolderPassword(body.password, true);
  if (!(await verifyPassword(proof, folder.password_hash))) throw new HttpError(401, "フォルダのパスワードが違います。");
  await rememberFolderUnlock(env, session, id);
  await audit(env, "folder_unlocked", session, "folder", id);
  return json({ ok: true, folder });
}

async function lockFolder(id, env, session) {
  if (session.role !== "subadmin") throw new HttpError(403, "再ロックは副管理者の解除済み最上位フォルダで利用できます。");
  const folder = await env.DB.prepare("SELECT id, parent_id, password_hash FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
  if (!folder.password_hash) throw new HttpError(400, "PW付きフォルダだけロックできます。");
  const descendants = await env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
      SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT child.id FROM cloud_folders child JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL
    ) SELECT id FROM folder_tree`).bind(id).all();
  const folderIds = (descendants.results || []).map((item) => Number(item.id));
  await env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
      SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT child.id FROM cloud_folders child JOIN folder_tree parent ON child.parent_id = parent.id
      WHERE child.deleted_at IS NULL
    ) DELETE FROM cloud_folder_unlocks WHERE session_id = ? AND folder_id IN (SELECT id FROM folder_tree)`)
    .bind(id, session.sessionId).run();
  await audit(env, "folder_locked", session, "folder", id, { folderCount: folderIds.length });
  return json({ ok: true, folderIds });
}

async function createUpload(request, env, session) {
  requireUpload(session);
  const body = await readJson(request, 16384);
  const sizeBytes = Number(body.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new HttpError(400, "空ファイル（0バイト）はアップロード対象外です。");
  }
  if (sizeBytes > MAX_FILE_BYTES) {
    throw new HttpError(413, "現在のアップロード方式では1ファイル最大約640GBです。");
  }
  if (Number(body.cryptoVersion) !== 1) throw new HttpError(400, "暗号化されたファイルだけ保存できます。");
  const encrypted = normalizeEncryptedFile(body, sizeBytes);
  const display = normalizeFastDisplayMetadata(body.fastDisplay);
  const folderId = optionalId(body.folderId);
  if (!folderId) throw new HttpError(400, "ファイルはPW付きフォルダ内に保存してください。");
  await requireFolder(env, folderId);
  await requireFolderAccess(env, folderId, session);
  const packed = env.WEB_TRANSFER_V2 === "true" && !session.windowsDeviceId ? body.packedMultipart : undefined;
  const frames = packed === undefined ? 0 : packed?.frames;
  if (packed !== undefined && (typeof packed?.operation !== "string" || !WEB_UPLOAD_OPERATION.test(packed.operation) || !Number.isInteger(frames) || frames < 1
    || frames * encrypted.chunkSizeBytes > MAX_MULTIPART_CHUNK_BYTES || frames > encrypted.chunkCount)) {
    throw new HttpError(400, "アップロードの分割情報が不正です。");
  }
  const objectKey = frames ? await packedMultipartKey(session, packed.operation, frames) : `originals/${crypto.randomUUID()}`;
  const upload = await env.FILES.createMultipartUpload(objectKey, { httpMetadata: { contentType: "application/octet-stream" } });
  let result;
  try {
    result = await insertUploadingFile(env, session, { folderId, objectKey, sizeBytes, uploadId: upload.uploadId, encrypted, display }).run();
  } catch (error) {
    if (frames) await upload.abort().catch(() => {});
    throw error;
  }
  const id = Number(result.meta.last_row_id);
  await audit(env, "upload_started", session, "file", id, { encrypted: true, sizeBytes });
  return json({ id, uploadId: upload.uploadId, chunkSize: encrypted.chunkSizeBytes, ...(frames ? { multipartFrames: frames } : {}) }, 201);
}

function insertUploadingFile(env, session, { folderId, objectKey, sizeBytes, uploadId, encrypted, display }) {
  return env.DB.prepare(`
    INSERT INTO cloud_files (folder_id, object_key, original_name, mime_type, media_kind, size_bytes,
      multipart_upload_id, created_by, crypto_version, encrypted_metadata, metadata_iv,
      wrapped_file_key, file_key_iv, encrypted_size_bytes, chunk_size_bytes, chunk_count,
      display_metadata_version, display_name, display_mime_type, display_media_kind,
      display_last_modified, display_duration_seconds)
    VALUES (?, ?, '[encrypted]', 'application/octet-stream', 'other', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ${uploadId === null ? "ON CONFLICT(object_key) DO NOTHING" : ""}
  `).bind(folderId, objectKey, sizeBytes, uploadId, session.role, encrypted.encryptedMetadata,
    encrypted.metadataIv, encrypted.wrappedFileKey, encrypted.fileKeyIv, encrypted.encryptedSizeBytes,
    encrypted.chunkSizeBytes, encrypted.chunkCount, display ? 1 : 0, display?.name || null,
    display?.mimeType || null, display?.mediaKind || null, display?.lastModified || null,
    display?.durationSeconds || null);
}

async function uploadWebObject(operation, request, env, session) {
  requireUpload(session);
  const started = Date.now();
  const key = "originals/web-" + await sha256Base64Url(session.sessionId + ":" + operation);
  const readRecord = () => env.DB.prepare("SELECT * FROM cloud_files WHERE object_key = ?").bind(key).first();
  let file = await readRecord();
  if (request.method === "GET") {
    if (!file || file.deleted_at || file.status === "failed") throw new HttpError(404, "アップロードを確認できません。");
    await requireFolderAccess(env, file.folder_id, session);
    return json({ verified: file.status === "ready", id: file.id, storedBytes: file.status === "ready" ? file.encrypted_size_bytes : 0 });
  }

  const header = request.headers.get("X-TCloud-Upload");
  if (!header || header.length > 10000) throw new HttpError(400, "アップロード情報を確認してください。");
  let body;
  try { body = JSON.parse(new TextDecoder().decode(base64UrlToBytes(header))); } catch {
    throw new HttpError(400, "アップロード情報を確認してください。");
  }
  const sizeBytes = Number(body?.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_WEB_SINGLE_UPLOAD_BYTES) {
    throw new HttpError(413, "このサイズは分割アップロードを使用してください。");
  }
  if (body.cryptoVersion !== 1) throw new HttpError(400, "暗号化されたファイルだけ保存できます。");
  const encrypted = normalizeEncryptedFile(body, sizeBytes);
  if (!request.body || request.headers.get("Content-Type") !== "application/octet-stream"
    || request.headers.get("Content-Encoding") || Number(request.headers.get("Content-Length")) !== encrypted.encryptedSizeBytes) {
    throw new HttpError(400, "暗号化ファイルの送信サイズが一致しません。");
  }
  const folderId = optionalId(body.folderId);
  if (!folderId) throw new HttpError(400, "保存先のフォルダが必要です。");
  await requireFolder(env, folderId);
  await requireFolderAccess(env, folderId, session);
  const details = JSON.stringify({ encrypted: true, sizeBytes });
  if (!file) {
    const display = normalizeFastDisplayMetadata(body.fastDisplay);
    await env.DB.batch([
      insertUploadingFile(env, session, { folderId, objectKey: key, sizeBytes, uploadId: null, encrypted, display }),
      env.DB.prepare("INSERT INTO cloud_audit_logs (event_type, actor_role, target_type, target_id, details_json) SELECT 'upload_started', ?, 'file', id, ? FROM cloud_files WHERE object_key = ? AND changes() = 1").bind(session.role, details, key)
    ]);
    file = await readRecord();
  }
  if (!file || file.deleted_at || file.folder_id !== folderId || file.encrypted_size_bytes !== encrypted.encryptedSizeBytes
    || file.wrapped_file_key !== encrypted.wrappedFileKey || file.file_key_iv !== encrypted.fileKeyIv) {
    throw new HttpError(409, "送信済みの操作情報を確認してください。");
  }
  if (file.status === "ready") return json({ verified: true, id: file.id, storedBytes: file.encrypted_size_bytes });
  if (file.status !== "uploading" || Date.parse(file.created_at.replace(" ", "T") + "Z") < Date.now() - 20 * 60 * 1000) {
    throw new HttpError(409, "このアップロードの確定期限が終了しました。");
  }

  const writeStarted = Date.now();
  const uploadStream = new FixedLengthStream(encrypted.encryptedSizeBytes);
  const pipe = new AbortController();
  const forwarding = request.body.pipeTo(uploadStream.writable, { signal: AbortSignal.any([pipe.signal, AbortSignal.timeout(WEB_SINGLE_UPLOAD_TIMEOUT_MS)]) });
  // A conditional write can return before reading the body. Cancel that pipe
  // and recover the object already stored for this operation.
  forwarding.catch(() => {});
  let stored;
  try {
    stored = await env.FILES.put(key, uploadStream.readable, {
      onlyIf: new Headers({ "If-None-Match": "*" }), httpMetadata: { contentType: "application/octet-stream" }
    });
    if (stored) await forwarding;
  } finally { pipe.abort(); }
  stored ||= await env.FILES.head(key);
  const written = Date.now();
  if (stored?.size !== encrypted.encryptedSizeBytes) throw new HttpError(502, "保存サイズを照合できませんでした。");
  const currentSession = await readSession(request, env);
  assertSessionContext(request, currentSession);
  if (!currentSession || currentSession.sessionId !== session.sessionId) throw new HttpError(401, "ログインし直してください。");
  requireUpload(currentSession);
  await requireFolderAccess(env, folderId, currentSession);
  const [updated] = await env.DB.batch([
    env.DB.prepare("UPDATE cloud_files SET status = 'ready', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'uploading' AND folder_id = ? AND deleted_at IS NULL").bind(file.id, folderId),
    env.DB.prepare("INSERT INTO cloud_audit_logs (event_type, actor_role, target_type, target_id, details_json) SELECT 'upload_completed', ?, 'file', ?, ? WHERE changes() = 1").bind(session.role, file.id, details)
  ]);
  if (!updated.meta.changes) {
    const committed = await readRecord();
    if (committed?.status !== "ready" || committed.deleted_at || committed.folder_id !== folderId) {
      throw new HttpError(409, "アップロードの状態が変わりました。");
    }
  }
  return json({ verified: true, id: file.id, storedBytes: stored.size }, 200, {
    "Server-Timing": "prepare;dur=" + (writeStarted - started).toFixed(1) + ", r2;dur=" + (written - writeStarted).toFixed(1)
      + ", commit;dur=" + (Date.now() - written).toFixed(1)
  });
}

async function uploadPart(id, partNumber, request, env, session) {
  requireUpload(session);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) throw new HttpError(400, "分割番号が不正です。");
  const start = Date.now();
  const file = await requireUploadingFile(env, id);
  requireUploadOwnership(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  const frames = packedMultipartFrames(file);
  if (frames) {
    await requirePackedMultipartOperation(file, request, session, frames);
    const framesBefore = (partNumber - 1) * frames;
    const remainingFrames = file.chunk_count - framesBefore;
    const frameBytes = Math.min(file.size_bytes - framesBefore * file.chunk_size_bytes, frames * file.chunk_size_bytes);
    const expected = frameBytes + Math.min(frames, remainingFrames) * 32;
    if (remainingFrames <= 0 || !request.body || request.headers.get("Content-Type") !== "application/octet-stream"
      || request.headers.has("Content-Encoding") || Number(request.headers.get("Content-Length")) !== expected) {
      throw new HttpError(400, "アップロードの分割サイズが一致しません。");
    }
    await touchPackedMultipart(file, env);
  }
  const authorized = Date.now();
  const upload = env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id);
  const part = await upload.uploadPart(partNumber, request.body);
  const written = Date.now();
  if(session.windowsDeviceId)await env.DB.prepare("UPDATE cloud_windows_uploads SET created_at=CURRENT_TIMESTAMP WHERE upload_id=? AND device_id=? AND state='pending'")
    .bind(id,session.windowsDeviceId).run();
  return json({ partNumber: part.partNumber, etag: part.etag }, 200, {
    "Server-Timing": "prepare;dur=" + (authorized - start).toFixed(1) + ", r2;dur=" + (written - authorized).toFixed(1)
  });
}

async function completeUpload(id, request, env, session) {
  requireUpload(session);
  const body = await readJson(request, 1000000);
  if (!Array.isArray(body.parts) || !body.parts.length || body.parts.length > 10000) throw new HttpError(400, "アップロード情報が不正です。");
  const parts = body.parts.map((part) => ({ partNumber: Number(part.partNumber), etag: String(part.etag || "") }));
  if (request.headers.has("X-TCloud-Multipart")) {
    return completePackedMultipart(id, parts, request, env, session);
  }
  const file = await requireUploadingFile(env, id);
  if (packedMultipartFrames(file)) throw new HttpError(409, "元のアップロード操作から確定してください。");
  if(file.created_by.startsWith('windows:'))throw new HttpError(409,"Windowsのアップロードは同期アプリから確定してください。");
  requireUploadOwnership(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  const upload = env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id);
  const start = Date.now();
  await upload.complete(parts);
  const stored = await env.FILES.head(file.object_key);
  const verifiedAt = Date.now();
  const expectedBytes = Number(file.encrypted_size_bytes || 0);
  const storedBytes = Number(stored?.size || 0);
  if (!stored || storedBytes !== expectedBytes) {
    await env.FILES.delete(file.object_key).catch(() => {});
    await env.DB.prepare("DELETE FROM cloud_files WHERE id = ? AND status = 'uploading'").bind(id).run();
    throw new HttpError(502, "Cloudflare上の保存容量を確認できませんでした。最初から再試行します。");
  }
  await env.DB.prepare("UPDATE cloud_files SET status = 'ready', multipart_upload_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id).run();
  await audit(env, "upload_completed", session, "file", id, { encrypted: Number(file.crypto_version) === 1, sizeBytes: file.size_bytes });
  return json({ ok: true, id, verified: true, storedBytes }, 200, {
    "Server-Timing": "r2;dur=" + (verifiedAt - start).toFixed(1) + ", commit;dur=" + (Date.now() - verifiedAt).toFixed(1)
  });
}

function packedMultipartFrames(file) {
  return Number(file.object_key.match(/^originals\/multipart-web-([1-8])-[A-Za-z0-9_-]{43}$/)?.[1] || 0);
}

async function packedMultipartKey(session, operation, frames) {
  return WEB_MULTIPART_KEY_PREFIX + frames + "-" + await sha256Base64Url(session.sessionId + ":" + operation);
}

async function requirePackedMultipartOperation(file, request, session, frames) {
  const operation = request?.headers.get("X-TCloud-Multipart");
  if (session.windowsDeviceId || !frames || !WEB_UPLOAD_OPERATION.test(operation)
    || file.object_key !== await packedMultipartKey(session, operation, frames)) {
    throw new HttpError(403, "元のアップロード操作を確認できません。");
  }
}

async function touchPackedMultipart(file, env) {
  const lastSeen = Date.parse(file.updated_at.replace(" ", "T") + "Z");
  if (Date.now() - lastSeen < 5 * 60 * 1000) return;
  const touched = await env.DB.prepare("UPDATE cloud_files SET updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'uploading' AND deleted_at IS NULL").bind(file.id).run();
  if (!touched.meta.changes) throw new HttpError(409, "アップロードの状態が変わりました。");
}

async function completePackedMultipart(id, parts, request, env, session) {
  const file = await env.DB.prepare("SELECT * FROM cloud_files WHERE id = ? AND status IN ('uploading', 'ready') AND deleted_at IS NULL").bind(id).first();
  if (!file) throw new HttpError(404, "アップロードを確認できません。");
  const frames = packedMultipartFrames(file);
  await requirePackedMultipartOperation(file, request, session, frames);
  requireUploadOwnership(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  if (parts.length !== Math.ceil(file.chunk_count / frames) || parts.some((part, index) => part.partNumber !== index + 1 || !part.etag)) {
    throw new HttpError(400, "アップロード情報が不正です。");
  }
  const expected = Number(file.encrypted_size_bytes);
  if (file.status === "ready") return json({ ok: true, id, verified: true, storedBytes: expected });
  await touchPackedMultipart(file, env);
  const start = Date.now();
  const upload = env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id);
  let stored;
  try { stored = await upload.complete(parts); } catch (error) {
    // R2 may have committed before the response or the D1 write was lost.
    stored = await env.FILES.head(file.object_key);
    if (!stored) throw error;
  }
  const verified = Date.now();
  if (stored?.size !== expected) throw new HttpError(502, "保存サイズを照合できませんでした。");
  const current = await readSession(request, env);
  assertSessionContext(request, current);
  if (!current || current.sessionId !== session.sessionId) throw new HttpError(401, "ログインし直してください。");
  requireUpload(current);
  await requireFolderAccess(env, file.folder_id, current);
  const [result] = await env.DB.batch([
    env.DB.prepare("UPDATE cloud_files SET status = 'ready', multipart_upload_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND object_key = ? AND status = 'uploading' AND deleted_at IS NULL").bind(id, file.object_key),
    env.DB.prepare("INSERT INTO cloud_audit_logs (event_type, actor_role, target_type, target_id, details_json) SELECT 'upload_completed', ?, 'file', ?, ? WHERE changes() = 1").bind(session.role, id, JSON.stringify({ encrypted: true, sizeBytes: file.size_bytes }))
  ]);
  if (!result.meta.changes) {
    const committed = await env.DB.prepare("SELECT 1 AS ok FROM cloud_files WHERE id = ? AND object_key = ? AND status = 'ready' AND deleted_at IS NULL").bind(id, file.object_key).first();
    if (!committed) throw new HttpError(409, "アップロードの状態が変わりました。");
  }
  return json({ ok: true, id, verified: true, storedBytes: expected }, 200, {
    "Server-Timing": "r2;dur=" + (verified - start) + ", commit;dur=" + (Date.now() - verified)
  });
}

async function discardPackedMultipart(file, env) {
  try { await env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id).abort(); } catch (error) {
    if (!/\(10024\)$/.test(String(error?.message))) throw error;
  }
  // Only a claimed, unpublished row owns this unique object key.
  await env.FILES.delete(file.object_key);
  await env.DB.prepare("DELETE FROM cloud_files WHERE id = ? AND object_key = ? AND status = 'failed' AND deleted_at IS NULL").bind(file.id, file.object_key).run();
}

async function cancelUpload(id, env, session, request = null) {
  requireUpload(session);
  const file = await requireUploadingFile(env, id);
  if(file.created_by.startsWith('windows:'))throw new HttpError(409,"Windowsのアップロードは同期アプリから中止してください。");
  requireUploadOwnership(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  const frames = packedMultipartFrames(file);
  if (frames) {
    await requirePackedMultipartOperation(file, request, session, frames);
    const claimed = await env.DB.prepare("UPDATE cloud_files SET status = 'failed' WHERE id = ? AND object_key = ? AND status = 'uploading' AND deleted_at IS NULL").bind(file.id, file.object_key).run();
    if (!claimed.meta.changes) throw new HttpError(409, "アップロードの状態が変わりました。");
    await discardPackedMultipart(file, env);
    return json({ ok: true });
  }
  await env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id).abort();
  await env.DB.prepare("DELETE FROM cloud_files WHERE id = ? AND status = 'uploading'").bind(id).run();
  return json({ ok: true });
}

async function getFile(id, env, session) {
  const file = await requireReadyFile(env, id, true);
  requireTrashVisibility(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  const mapped = await mapFile(file);
  if (Number(file.crypto_version) === 1 && file.folder_id) {
    const folder = await requireFolder(env, file.folder_id);
    Object.assign(mapped, {
      folderCryptoVersion: folder.cryptoVersion,
      folderEncryptedName: folder.encryptedName,
      folderNameIv: folder.nameIv,
      folderPasswordSalt: folder.passwordSalt,
      folderPasswordWrappedKey: folder.passwordWrappedKey,
      folderPasswordWrapIv: folder.passwordWrapIv,
      folderAdminWrappedKey: folder.adminWrappedKey
    });
  }
  return json({ file: mapped });
}

async function windowsMetadataCondition(env,session,body,kind,id) {
  if(!session.windowsDeviceId)return {sql:'',values:[]};
  if(!Number.isSafeInteger(body.windowsExpectedRevision)||body.windowsExpectedRevision<1
    ||typeof body.windowsEpoch!=='string'||!/^[a-f0-9]{32}$/.test(body.windowsEpoch))throw new HttpError(400,'同期の確認位置が必要です。');
  return {sql:`AND EXISTS(SELECT 1 FROM cloud_windows_heads WHERE kind=? AND entity_id=? AND seq=?)
    AND EXISTS(SELECT 1 FROM cloud_windows_catalog_control WHERE id=1 AND epoch=?)
    AND EXISTS(SELECT 1 FROM cloud_windows_devices WHERE id=? AND status='active' AND revoked_at IS NULL)`,
    values:[kind,id,body.windowsExpectedRevision,body.windowsEpoch,session.windowsDeviceId]};
}

async function moveFilesBatch(request, env, session) {
  requireFileEdit(session);
  const body = await readJson(request, 24576);
  const folderId = optionalId(body?.folderId);
  const items = body?.items;
  if (!folderId || !Array.isArray(items) || !items.length || items.length > MAX_WEB_MOVE_BATCH
    || items.some(item => !optionalId(item?.id) || !optionalId(item.expectedFolderId))
    || new Set(items.map(item => Number(item.id))).size !== items.length) {
    throw new HttpError(400, "移動するファイルの情報を確認してください。");
  }
  const results = [];
  for (let start = 0; start < items.length; start += 4) {
    results.push(...await Promise.all(items.slice(start, start + 4).map(async item => {
      const id = Number(item.id);
      try {
        await updateFile(id, request, env, session, {
          folderId, expectedFolderId: item.expectedFolderId,
          wrappedFileKey: item.wrappedFileKey, fileKeyIv: item.fileKeyIv,
        });
        return { id, ok: true };
      } catch (error) {
        return { id, ok: false, status: error instanceof HttpError ? error.status : 500,
          message: error instanceof HttpError ? error.message : "移動結果を確認できませんでした。" };
      }
    })));
  }
  return json({ results });
}

async function updateFile(id, request, env, session, move = null) {
  requireFileEdit(session);
  const file = await requireReadyFile(env, id, false);
  const unlocked = await requireFolderAccess(env, file.folder_id, session);
  const body = move || await readJson(request, 16384);
  const windowsCondition=await windowsMetadataCondition(env,session,body,'file',id);
  const moving = Object.prototype.hasOwnProperty.call(body, "folderId");
  const conditionalMove = moving && Object.prototype.hasOwnProperty.call(body, "expectedFolderId");
  if (conditionalMove && file.folder_id !== optionalId(body.expectedFolderId)) {
    throw new HttpError(409, "移動元が変更されています。現在の場所を確認してください。");
  }
  if (moving) await requireMemberMoveScope(env, file.folder_id, optionalId(body.folderId), session);
  if (!session.canEditFiles) {
    if (!unlocked) throw new HttpError(403, "PWで解除したフォルダ内のファイル名だけ変更できます。");
    if (moving) await requireSameUnlockedMoveScope(env, file.folder_id, optionalId(body.folderId), session, false);
  }
  if (Number(file.crypto_version) === 1) {
    const retainMetadata = body.encryptedMetadata === undefined;
    const retainMetadataIv = body.metadataIv === undefined;
    const updatingMetadata = !retainMetadata || !retainMetadataIv;
    // New clients also guard the interval before the request reaches the server.
    // Keep snapshot-only checks for older native clients without this pair.
    const hasExpectedMetadata = body.expectedEncryptedMetadata !== undefined || body.expectedMetadataIv !== undefined;
    const expectedMetadata = hasExpectedMetadata ? normalizeMetadataPrecondition(body) : null;
    const encryptedMetadata = body.encryptedMetadata === undefined ? file.encrypted_metadata : validCryptoText(body.encryptedMetadata, 4096, "ファイル情報");
    const metadataIv = body.metadataIv === undefined ? file.metadata_iv : validCryptoText(body.metadataIv, 64, "ファイル情報IV");
    const folderId = moving ? optionalId(body.folderId) : file.folder_id;
    if (!folderId) throw new HttpError(400, "ファイルはPW付きフォルダ内に保存してください。");
    if (moving) {
      await requireFolder(env, folderId);
      await requireFolderAccess(env, folderId, session);
    }
    const wrappedFileKey = moving ? validCryptoText(body.wrappedFileKey, 512, "ファイル鍵") : file.wrapped_file_key;
    const fileKeyIv = moving ? validCryptoText(body.fileKeyIv, 64, "ファイル鍵IV") : file.file_key_iv;
    const display = body.fastDisplay === undefined ? null : normalizeFastDisplayMetadata(body.fastDisplay, file);
    const retainDisplay = body.fastDisplay === undefined;
    // Preserve fields omitted from PATCH at UPDATE time, rather than writing
    // their earlier SELECT snapshot over another request's completed changes.
    const result = await env.DB.prepare(`UPDATE cloud_files SET encrypted_metadata = CASE WHEN ? THEN encrypted_metadata ELSE ? END,
      metadata_iv = CASE WHEN ? THEN metadata_iv ELSE ? END,
      folder_id = CASE WHEN ? THEN ? ELSE folder_id END,
      wrapped_file_key = CASE WHEN ? THEN ? ELSE wrapped_file_key END,
      file_key_iv = CASE WHEN ? THEN ? ELSE file_key_iv END,
      display_metadata_version = CASE WHEN ? THEN display_metadata_version ELSE ? END,
      display_name = CASE WHEN ? THEN display_name ELSE ? END,
      display_mime_type = CASE WHEN ? THEN display_mime_type ELSE ? END,
      display_media_kind = CASE WHEN ? THEN display_media_kind ELSE ? END,
      display_last_modified = CASE WHEN ? THEN display_last_modified ELSE ? END,
      display_duration_seconds = CASE WHEN ? THEN display_duration_seconds ELSE ? END,
      updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'ready' AND deleted_at IS NULL
      AND folder_id IS ? AND wrapped_file_key IS ? AND file_key_iv IS ?
      ${updatingMetadata ? "AND encrypted_metadata IS ? AND metadata_iv IS ?" : ""} ${windowsCondition.sql}`)
      .bind(retainMetadata ? 1 : 0, encryptedMetadata, retainMetadataIv ? 1 : 0, metadataIv,
        moving ? 1 : 0, folderId, moving ? 1 : 0, wrappedFileKey, moving ? 1 : 0, fileKeyIv,
        retainDisplay ? 1 : 0, display ? 1 : 0,
        retainDisplay ? 1 : 0, display?.name || null,
        retainDisplay ? 1 : 0, display?.mimeType || null,
        retainDisplay ? 1 : 0, display?.mediaKind || null,
        retainDisplay ? 1 : 0, display?.lastModified || null,
        retainDisplay ? 1 : 0, display?.durationSeconds || null, id,
        file.folder_id, file.wrapped_file_key, file.file_key_iv,
        ...(updatingMetadata ? [expectedMetadata?.expectedEncryptedMetadata ?? file.encrypted_metadata,
          expectedMetadata?.expectedMetadataIv ?? file.metadata_iv] : []),...windowsCondition.values).run();
    // The unique ID limits the UPDATE to one file. D1 can also count trigger writes.
    if (!result.meta?.changes) throw new HttpError(409, "ファイルが変更されています。最新の状態を読み込み直してください。");
    await audit(env, "file_updated", session, "file", id, { encrypted: true, moved: moving, folderId });
    return json({ ok: true });
  }
  const name = body.name === undefined ? file.original_name : validName(body.name);
  const folderId = body.folderId === undefined ? file.folder_id : optionalId(body.folderId);
  if (folderId) {
    await requireFolder(env, folderId);
    await requireFolderAccess(env, folderId, session);
  }
  if (!folderId) throw new HttpError(400, "ファイルはPW付きフォルダ内に保存してください。");
  const updatingName = body.name !== undefined;
  const result = await env.DB.prepare(`UPDATE cloud_files SET original_name = CASE WHEN ? THEN ? ELSE original_name END,
    folder_id = CASE WHEN ? THEN ? ELSE folder_id END, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'ready' AND deleted_at IS NULL AND folder_id IS ? ${updatingName ? "AND original_name IS ?" : ""}`)
    .bind(updatingName ? 1 : 0, name, moving ? 1 : 0, folderId, id, file.folder_id, ...(updatingName ? [file.original_name] : [])).run();
  if (!result.meta?.changes) throw new HttpError(409, "ファイルが変更されています。最新の状態を読み込み直してください。");
  await audit(env, "file_updated", session, "file", id, { name, folderId });
  return json({ ok: true });
}

async function updateFileMetadataBatch(request, env, session) {
  requireAdmin(session);
  const body = await readJson(request, 512 * 1024);
  const operationId = String(body.operationId || "").trim();
  const entries = Array.isArray(body.entries) ? body.entries : [];
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(operationId)) throw new HttpError(400, "一括処理IDを確認してください。");
  if (!entries.length || entries.length > 50) throw new HttpError(400, "一度に更新できるファイルは1～50件です。");

  const normalized = entries.map((entry) => ({
    id: optionalId(entry?.id),
    ...normalizeMetadataPrecondition(entry),
    encryptedMetadata: validCryptoText(entry?.encryptedMetadata, 4096, "ファイル情報"),
    metadataIv: validCryptoText(entry?.metadataIv, 64, "ファイル情報IV"),
    fastDisplayInput: entry?.fastDisplay
  }));
  if (normalized.some((entry) => !entry.id)) throw new HttpError(400, "ファイルIDを確認してください。");
  const ids = normalized.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "同じファイルが一括処理内で重複しています。");

  const placeholders = ids.map(() => "?").join(", ");
  const rows = await env.DB.prepare(`SELECT id, crypto_version AS cryptoVersion, status, deleted_at AS deletedAt,
      display_metadata_version, display_media_kind
    FROM cloud_files WHERE id IN (${placeholders})`).bind(...ids).all();
  const byId = new Map((rows.results || []).map((row) => [Number(row.id), row]));
  for (const id of ids) {
    const file = byId.get(id);
    if (!file || file.status !== "ready" || file.deletedAt || Number(file.cryptoVersion) !== 1) {
      throw new HttpError(409, `更新できないファイルが含まれています（ID: ${id}）。`);
    }
  }
  for (const entry of normalized) {
    entry.fastDisplay = entry.fastDisplayInput === undefined
      ? null
      : normalizeFastDisplayMetadata(entry.fastDisplayInput, byId.get(entry.id));
    delete entry.fastDisplayInput;
  }

  // One atomic UPDATE: a failed precondition must not partially apply the batch.
  // JSON keeps even 50 entries below D1's per-statement bound-parameter limit.
  // Materialize eligibility before any row is changed by this statement.
  const result = await env.DB.prepare(`WITH metadata_input AS MATERIALIZED (
      SELECT json_extract(value, '$.id') AS id, value AS entry FROM json_each(?)
    ), eligible AS MATERIALIZED (
      SELECT file.id FROM cloud_files file JOIN metadata_input input ON input.id = file.id
      WHERE file.status = 'ready' AND file.deleted_at IS NULL AND file.crypto_version = 1
        AND file.encrypted_metadata IS json_extract(input.entry, '$.expectedEncryptedMetadata')
        AND file.metadata_iv IS json_extract(input.entry, '$.expectedMetadataIv')
    )
    UPDATE cloud_files SET
      (encrypted_metadata, metadata_iv, display_name, display_mime_type, display_last_modified, display_duration_seconds) = (
        SELECT json_extract(entry, '$.encryptedMetadata'), json_extract(entry, '$.metadataIv'),
          CASE WHEN json_type(entry, '$.fastDisplay') = 'object' THEN json_extract(entry, '$.fastDisplay.name') ELSE cloud_files.display_name END,
          CASE WHEN json_type(entry, '$.fastDisplay') = 'object' THEN json_extract(entry, '$.fastDisplay.mimeType') ELSE cloud_files.display_mime_type END,
          CASE WHEN json_type(entry, '$.fastDisplay') = 'object' THEN json_extract(entry, '$.fastDisplay.lastModified') ELSE cloud_files.display_last_modified END,
          CASE WHEN json_type(entry, '$.fastDisplay') = 'object' THEN json_extract(entry, '$.fastDisplay.durationSeconds') ELSE cloud_files.display_duration_seconds END
        FROM metadata_input WHERE metadata_input.id = cloud_files.id
      ), updated_at = CURRENT_TIMESTAMP
    WHERE id IN (SELECT id FROM eligible) AND (SELECT COUNT(*) FROM eligible) = ?`)
    .bind(JSON.stringify(normalized), normalized.length).run();
  if (result.meta?.changes !== normalized.length) throw new HttpError(409, "ファイルが変更されています。再度事前確認してください。");
  await audit(env, "file_metadata_batch_updated", session, "file_batch", null, {
    operationId,
    count: normalized.length,
    encrypted: true
  });
  return json({ ok: true, operationId, updated: ids });
}

async function moveFileToTrash(id, env, session) {
  const file = await requireReadyFile(env, id, false);
  if (session.canDelete) {
    await requireFolderAccess(env, file.folder_id, session);
  } else {
    if (!session.canTrashUnlockedFiles || !file.folder_id) throw new HttpError(403, "このファイルは削除できません。");
    const protectedFolderUnlocked = await requireFolderAccess(env, file.folder_id, session);
    if (!protectedFolderUnlocked) throw new HttpError(403, "PWで解除したフォルダ内のファイルだけ削除できます。");
  }
  await requireTrashCutoverReady(env);
  const deletedAt = new Date().toISOString(), operationId = crypto.randomUUID();
  const result = await env.DB.batch([
    trashOperationStatement(env, operationId, deletedAt, "file", id),
    env.DB.prepare("UPDATE cloud_files SET deleted_at = ?, trash_operation_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL AND purge_id IS NULL AND status = 'ready' AND folder_id IS ?").bind(deletedAt, operationId, id, file.folder_id),
    env.DB.prepare("UPDATE cloud_deletion_requests SET status = 'approved', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE file_id = ? AND status = 'pending'").bind(session.role, id)
  ]);
  if (!result[1].meta.changes) throw trashSafetyError("trash_state_changed");
  await audit(env, "file_trashed", session, "file", id, { operationId });
  return json({ ok: true });
}

async function restoreFile(id, env, session) {
  requireDelete(session);
  await requireTrashCutoverReady(env);
  const file = await env.DB.prepare("SELECT * FROM cloud_files WHERE id = ? AND deleted_at IS NOT NULL").bind(id).first();
  if (!file) throw new HttpError(404, "ゴミ箱にファイルが見つかりません。");
  await requireFolderAccess(env, file.folder_id, session);
  const result = await env.DB.prepare(`UPDATE cloud_files SET deleted_at = NULL, trash_operation_id = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND deleted_at = ? AND trash_operation_id IS ? AND purge_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM cloud_folders WHERE id = ? AND deleted_at IS NOT NULL)`)
    .bind(id, file.deleted_at, file.trash_operation_id, file.folder_id).run();
  if (!result.meta.changes) throw trashSafetyError("restore_state_changed_or_purge_started");
  await audit(env, "file_restored", session, "file", id, { operationId: file.trash_operation_id });
  return json({ ok: true });
}

async function permanentlyDeleteFile(id, env, session) {
  requireDelete(session);
  await requireTrashCutoverReady(env);
  const result = await executeTrashRun(env, "manual", session, id);
  if (result.failed || result.reason) throw trashSafetyError(result.reason || "purge_failed");
  return json({ ok: true });
}

async function emptyTrash(env, session) {
  requireDelete(session);
  await requireTrashCutoverReady(env);
  const result = await executeTrashRun(env, "manual", session);
  const remaining = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM cloud_files WHERE deleted_at IS NOT NULL)
    + (SELECT COUNT(*) FROM cloud_folders WHERE deleted_at IS NOT NULL) AS count`).first();
  return json({ ok: !result.failed && !result.reason && !remaining.count, deleted: result.deleted,
    deletedFolders: result.deletedFolders, failed: result.failed, remaining: Number(remaining.count),
    reason: result.reason, totalFiles: result.candidates, totalFolders: result.folderCandidates });
}

async function putThumbnail(id, request, env, session) {
  requireUpload(session);
  const file = await requireReadyFile(env, id, false);
  if (session.role !== "admin") {
    const completedAt = Date.parse(`${file.updated_at}Z`);
    const isFreshOwnUpload = file.created_by === session.role && !file.thumbnail_key && Number.isFinite(completedAt) && Date.now() - completedAt < 60 * 60 * 1000;
    if (!isFreshOwnUpload) throw new HttpError(403, "副管理者は既存ファイルのサムネイルを変更できません。");
  }
  await requireFolderAccess(env, file.folder_id, session);
  if (Number(file.crypto_version) !== 1) throw new HttpError(400, "暗号化されたファイルを選択してください。");
  await storeThumbnail(file, await readEncryptedThumbnail(request), env);
  return json({ ok: true });
}

async function putManualThumbnail(id, request, env, session) {
  requireAdmin(session);
  const file = await requireReadyFile(env, id, false);
  await requireFolderAccess(env, file.folder_id, session);
  // Encrypted uploads keep their media kind opaque here. The admin UI validates
  // the decrypted video kind locally; do not require plaintext display metadata.
  if (Number(file.crypto_version) !== 1) throw new HttpError(400, "暗号化されたファイルを選択してください。");
  const bytes = await readEncryptedThumbnail(request);
  await storeThumbnail(file, bytes, env, true);
  await audit(env, "video_thumbnail_manual_updated", session, "file", id);
  const saved = await env.DB.prepare("SELECT updated_at FROM cloud_files WHERE id = ?").bind(id).first();
  return json({ ok: true, updatedAt: saved.updated_at });
}

async function readEncryptedThumbnail(request) {
  const limit = 2 * 1024 * 1024;
  if (Number(request.headers.get("Content-Length")) > limit) throw new HttpError(413, "サムネイルが大きすぎます。");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "サムネイルがありません。");
  const parts = []; let length = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); throw new HttpError(413, "サムネイルが大きすぎます。"); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  if (length < 32) throw new HttpError(400, "暗号化サムネイルを確認してください。");
  const bytes = new Uint8Array(length); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  if (bytes[0] !== 0x54 || bytes[1] !== 0x52 || bytes[2] !== 0x54 || bytes[3] !== 0x48) throw new HttpError(400, "暗号化サムネイルを確認してください。");
  return bytes;
}

async function storeThumbnail(file, body, env, manual = false) {
  const key = file.thumbnail_key || `thumbnails/${crypto.randomUUID()}.webp`;
  await env.FILES.put(key, body, { httpMetadata: { contentType: "application/octet-stream" } });
  const timestamp = manual ? "strftime('%Y-%m-%d %H:%M:%f', 'now')" : "CURRENT_TIMESTAMP";
  await env.DB.prepare(`UPDATE cloud_files SET thumbnail_key = ?, updated_at = ${timestamp} WHERE id = ?`).bind(key, file.id).run();
}

async function getThumbnail(id, env, session) {
  const file = await requireReadyFile(env, id, true);
  requireTrashVisibility(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  if (!file.thumbnail_key) throw new HttpError(404, "サムネイルがありません。");
  const object = await env.FILES.get(file.thumbnail_key);
  if (!object) throw new HttpError(404, "サムネイルがありません。");
  return objectResponse(object, "inline", Number(file.crypto_version) === 1 ? "encrypted-thumbnail.bin" : "thumbnail.webp", Number(file.crypto_version) === 1 ? "application/octet-stream" : "image/webp");
}

async function putDisplayThumbnail(id, request, env, session) {
  requireUpload(session);
  const file = await requireReadyFile(env, id, false);
  await requireFolderAccess(env, file.folder_id, session);
  throw new HttpError(410, "平文サムネイルの保存は終了しました。アプリを更新してください。");
}

async function getDisplayThumbnail(id, env, session) {
  const file = await requireReadyFile(env, id, true);
  requireTrashVisibility(session, file);
  await requireFolderAccess(env, file.folder_id, session);
  throw new HttpError(404, "暗号化サムネイルを利用してください。");
}

async function streamFile(id, disposition, request, env, session) {
  const current = await requireReadyFile(env, id, true);
  requireTrashVisibility(session, current);
  await requireFolderAccess(env, current.folder_id, session);
  const file = await contentForRequest(request,env,current);
  if(file.id!==current.id)await requireFolderAccess(env,file.folder_id,session);
  if (file.stream_uid && disposition === "view" && env.STREAM) {
    const token = await env.STREAM.video(file.stream_uid).generateToken({ expiresIn: 900 });
    return json({ streamToken: token, streamUid: file.stream_uid });
  }
  const rangeHeader = request.headers.get("Range");
  const object = await env.FILES.get(file.object_key, rangeHeader ? { range: request.headers } : undefined);
  if (!object) throw new HttpError(404, "ファイルが見つかりません。");
  const encrypted = Number(file.crypto_version) === 1;
  return objectResponse(object, disposition === "download" ? "attachment" : "inline", encrypted ? "encrypted-file.bin" : file.original_name, encrypted ? "application/octet-stream" : file.mime_type, rangeHeader);
}

async function listTrash(env, session) {
  requireDelete(session);
  await requireTrashCutoverReady(env);
  const result = await env.DB.prepare(`
    SELECT f.id, f.object_key AS _contentKey, f.folder_id AS folderId, f.original_name AS name, f.mime_type AS mimeType, f.media_kind AS mediaKind,
      f.size_bytes AS sizeBytes, f.thumbnail_key IS NOT NULL AS hasThumbnail, f.deleted_at AS deletedAt,
      f.trash_operation_id AS trashOperationId,
      (f.purge_id IS NOT NULL OR COALESCE((SELECT op.purge_started FROM cloud_trash_operations op WHERE op.id=f.trash_operation_id),0)) AS purgeStarted,
      (SELECT op.deleted_at FROM cloud_trash_operations op WHERE op.id=f.trash_operation_id AND op.deleted_at=f.deleted_at) AS verifiedTrashAt,
      f.crypto_version AS cryptoVersion, f.encrypted_metadata AS encryptedMetadata, f.metadata_iv AS metadataIv,
      f.wrapped_file_key AS wrappedFileKey, f.file_key_iv AS fileKeyIv,
      f.encrypted_size_bytes AS encryptedSizeBytes, f.chunk_size_bytes AS chunkSizeBytes, f.chunk_count AS chunkCount,
      fo.crypto_version AS folderCryptoVersion, fo.encrypted_name AS folderEncryptedName, fo.name_iv AS folderNameIv,
      fo.password_salt AS folderPasswordSalt, fo.password_wrapped_key AS folderPasswordWrappedKey,
      fo.password_wrap_iv AS folderPasswordWrapIv, fo.admin_wrapped_key AS folderAdminWrappedKey
    FROM cloud_files f LEFT JOIN cloud_folders fo ON fo.id = f.folder_id
    WHERE f.deleted_at IS NOT NULL AND (f.folder_id IS NULL OR fo.deleted_at IS NULL)
    ORDER BY f.deleted_at DESC LIMIT 500
  `).all();
  const files = [];
  for (const file of result.results || []) {
    try {
      await requireFolderAccess(env, file.folderId, session);
      files.push(trashRetentionRecord((await versionListedFiles([file]))[0], env));
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 423) throw error;
    }
  }
  const folderResult = await env.DB.prepare(`SELECT f.id, f.parent_id AS parentId, f.name,
      f.created_at AS createdAt, f.updated_at AS updatedAt, f.deleted_at AS deletedAt,
      f.trash_operation_id AS trashOperationId,
      (SELECT op.purge_started FROM cloud_trash_operations op WHERE op.id=f.trash_operation_id) AS purgeStarted,
      (SELECT op.deleted_at FROM cloud_trash_operations op WHERE op.id=f.trash_operation_id AND op.deleted_at=f.deleted_at) AS verifiedTrashAt,
      f.crypto_version AS cryptoVersion, f.encrypted_name AS encryptedName, f.name_iv AS nameIv,
      f.password_salt AS passwordSalt, f.password_wrapped_key AS passwordWrappedKey,
      f.password_wrap_iv AS passwordWrapIv, f.admin_wrapped_key AS adminWrappedKey,
      f.parent_wrapped_key AS parentWrappedKey, f.parent_wrap_iv AS parentWrapIv,
      f.password_hash IS NOT NULL AS isProtected
    FROM cloud_folders f
    LEFT JOIN cloud_folders parent ON parent.id = f.parent_id
    WHERE f.deleted_at IS NOT NULL
      AND (parent.id IS NULL OR parent.deleted_at IS NULL OR parent.deleted_at <> f.deleted_at OR parent.trash_operation_id IS NOT f.trash_operation_id)
    ORDER BY f.deleted_at DESC, f.id DESC LIMIT 500`).all();
  const folders = [];
  for (const folder of folderResult.results || []) {
    const summary = await env.DB.prepare(`WITH RECURSIVE folder_tree(id) AS (
        SELECT id FROM cloud_folders WHERE id = ? AND deleted_at = ?
        UNION ALL
        SELECT child.id FROM cloud_folders child
        JOIN folder_tree parent ON child.parent_id = parent.id
        WHERE child.deleted_at = ?
      )
      SELECT
        (SELECT COUNT(*) FROM folder_tree) AS folderCount,
        (SELECT COUNT(*) FROM cloud_files WHERE folder_id IN (SELECT id FROM folder_tree) AND deleted_at = ?) AS fileCount,
        (SELECT COALESCE(SUM(size_bytes), 0) FROM cloud_files WHERE folder_id IN (SELECT id FROM folder_tree) AND deleted_at = ?) AS sizeBytes,
        EXISTS(WITH RECURSIVE all_tree(id) AS (
          SELECT ? UNION SELECT child.id FROM cloud_folders child JOIN all_tree parent ON child.parent_id=parent.id
        ) SELECT 1 FROM cloud_trash_purges p WHERE p.folder_id IN (SELECT id FROM all_tree)
            AND (julianday(?) IS NULL OR julianday(p.created_at)>=julianday(?))
          UNION ALL SELECT 1 FROM cloud_trash_folder_purges p WHERE p.parent_id IN (SELECT id FROM all_tree)
            AND (julianday(?) IS NULL OR julianday(p.occurred_at)>=julianday(?))) AS descendantPurgeStarted`)
      .bind(folder.id, folder.deletedAt, folder.deletedAt, folder.deletedAt, folder.deletedAt,
        folder.id, folder.deletedAt, folder.deletedAt, folder.deletedAt, folder.deletedAt).first();
    folders.push({
      ...trashRetentionRecord(folder, env),
      purgeStarted: Boolean(folder.purgeStarted || summary?.descendantPurgeStarted),
      folderCount: Math.max(0, Number(summary?.folderCount || 1) - 1),
      fileCount: Number(summary?.fileCount || 0),
      sizeBytes: Number(summary?.sizeBytes || 0),
      isUnlocked: 1,
      adminAccess: true
    });
  }
  return json({ files, folders });
}

async function getUsage(env, session) {
  requireAdmin(session);
  const row = await env.DB.prepare(`SELECT
    active_file_count AS activeFileCount, active_bytes AS activeBytes,
    trash_file_count AS trashFileCount, trash_bytes AS trashBytes
    FROM cloud_usage_summary WHERE id = 1`).first();
  const backup = await readDiaryBackupMount(env, session);
  const cloudBytes = Number(row?.activeBytes || 0);
  return json({
    activeFileCount: Number(row?.activeFileCount || 0),
    activeBytes: cloudBytes + (backup.backupBytes || 0),
    cloudBytes,
    backupBytes: backup.backupBytes,
    backupAvailable: backup.available,
    backupObservedAt: backup.observedAt || null,
    trashFileCount: Number(row?.trashFileCount || 0),
    trashBytes: Number(row?.trashBytes || 0)
  });
}

async function getUsageDetails(env, session) {
  requireAdmin(session);
  const result = await env.DB.prepare(`WITH RECURSIVE folder_tree(root_id, id) AS (
    SELECT id, id FROM cloud_folders WHERE parent_id IS NULL AND deleted_at IS NULL
    UNION ALL
    SELECT parent.root_id, child.id FROM cloud_folders child
    JOIN folder_tree parent ON child.parent_id = parent.id
    WHERE child.deleted_at IS NULL
  )
  SELECT root.id, root.name,
    COUNT(file.id) AS fileCount,
    COALESCE(SUM(file.size_bytes), 0) AS sizeBytes
  FROM cloud_folders root
  LEFT JOIN folder_tree tree ON tree.root_id = root.id
  LEFT JOIN cloud_files file ON file.folder_id = tree.id AND file.deleted_at IS NULL AND file.status = 'ready'
  WHERE root.parent_id IS NULL AND root.deleted_at IS NULL
  GROUP BY root.id, root.name
  ORDER BY sizeBytes DESC, root.name COLLATE NOCASE ASC`).all();
  const backup = await readDiaryBackupMount(env, session);
  return json({ backup, folders: (result.results || []).map((folder) => ({
    id: Number(folder.id),
    name: folder.name,
    fileCount: Number(folder.fileCount || 0),
    sizeBytes: Number(folder.sizeBytes || 0) + (Number(folder.id) === backup.folderId ? (backup.backupBytes || 0) : 0),
    ...(Number(folder.id) === backup.folderId ? { backupBytes: backup.backupBytes } : {})
  })) });
}

async function requireBackupMountAccess(env, session) {
  const folderId = Number(env.DIARY_BACKUP_MOUNT_FOLDER_ID);
  if (session.role === "admin") return folderId;
  if (session.role !== "member" || !Number.isSafeInteger(folderId) || folderId <= 0) {
    throw new HttpError(403, "このフォルダへアクセスする権限がありません。");
  }
  // Match listItems: the nearest delegated root and every protected descendant.
  // Always use the configured mount, never a client-supplied folder ID. Keep
  // authorization outside the snapshot error handler so 403/423 stay intact.
  await requireMemberListingScope(env, folderId, session);
  return folderId;
}

async function readDiaryBackupMount(env, session, refresh = false) {
  const folderId = await requireBackupMountAccess(env, session);
  let timer;
  try {
    if (!Number.isSafeInteger(folderId) || folderId <= 0) throw new Error("Mount unavailable");
    const folder = await env.DB.prepare("SELECT id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(folderId).first();
    if (!folder) throw new Error("Mount unavailable");
    const snapshot = await Promise.race([
      (async () => {
        const bounded = async read => {
          let sourceTimer;
          try {
            return await Promise.race([Promise.resolve().then(read), new Promise((_, reject) => {
              sourceTimer = setTimeout(() => reject(new Error('Source timeout')), 10000);
            })]);
          } finally { clearTimeout(sourceTimer); }
        };
        const results = await Promise.allSettled([
          bounded(() => env.DIARY_BACKUPS ? env.DIARY_BACKUPS.getSnapshot({ refresh }) : Promise.reject(new Error('Unavailable'))),
          bounded(() => env.SERVICE_BACKUPS ? env.SERVICE_BACKUPS.getSnapshot({ refresh }) : Promise.reject(new Error('Unavailable')))
        ]);
        const diary = results[0].status === 'fulfilled' ? results[0].value : null;
        const other = results[1].status === 'fulfilled' ? results[1].value : null;
        if (!diary && !other) throw new Error('Unavailable');
        const empty = { bytes: 0, objectCount: 0, objects: [] };
        return { ...(diary || { daily: empty, monthly: empty }),
          diaryAvailable: Boolean(diary), diaryBytes: diary?.backupBytes ?? null,
          serviceBackupsAvailable: Boolean(other), services: other?.services || [],
          storageObservedAt: other?.observedAt || diary?.observedAt || null,
          backupBytes: (diary?.backupBytes || 0) + (other?.backupBytes || 0), observedAt: diary?.observedAt || other?.observedAt };
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Backup timeout")), 15000); })
    ]);
    return { ...snapshot, available: true, folderId, type: "diary-backup", readOnly: true };
  } catch {
    return { available: false, folderId, backupBytes: null, error: "バックアップ情報を取得できませんでした" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function listUploadHistory(env, session) {
  requireHistory(session);
  const roleClause = session.role === "admin" ? "" : "AND l.actor_role = ?";
  const roleValues = session.role === "admin" ? [] : [session.role];
  const result = await env.DB.prepare(`
    SELECT l.event_type AS eventType, l.actor_role AS actorRole, l.target_id AS fileId, l.details_json AS detailsJson,
      l.occurred_at AS uploadedAt, f.original_name AS currentName, f.size_bytes AS currentSize,
      f.media_kind AS currentKind, f.deleted_at AS deletedAt, f.folder_id AS folderId,
      f.crypto_version AS cryptoVersion, f.encrypted_metadata AS encryptedMetadata,
      f.metadata_iv AS metadataIv, f.wrapped_file_key AS wrappedFileKey, f.file_key_iv AS fileKeyIv,
      fo.crypto_version AS folderCryptoVersion, fo.encrypted_name AS folderEncryptedName,
      fo.name_iv AS folderNameIv, fo.password_salt AS folderPasswordSalt,
      fo.password_wrapped_key AS folderPasswordWrappedKey, fo.password_wrap_iv AS folderPasswordWrapIv,
      fo.admin_wrapped_key AS folderAdminWrappedKey
    FROM cloud_audit_logs l
    LEFT JOIN cloud_files f ON f.id = l.target_id
    LEFT JOIN cloud_folders fo ON fo.id = f.folder_id
    WHERE l.event_type IN ('upload_completed', 'download_completed', 'download_failed') ${roleClause}
    ORDER BY l.occurred_at DESC, l.id DESC
    LIMIT 1000
  `).bind(...roleValues).all();
  const history = (result.results || []).map((row) => {
    let details = {};
    try { details = JSON.parse(row.detailsJson || "{}"); } catch {}
    return {
      fileId: row.fileId,
      name: details.name || row.currentName || "削除済みファイル",
      sizeBytes: Number(details.sizeBytes ?? row.currentSize ?? 0),
      mediaKind: details.mediaKind || row.currentKind || "other",
      uploadedAt: row.uploadedAt,
      folderId: row.folderId,
      cryptoVersion: row.cryptoVersion,
      encryptedMetadata: row.encryptedMetadata,
      metadataIv: row.metadataIv,
      wrappedFileKey: row.wrappedFileKey,
      fileKeyIv: row.fileKeyIv,
      folderCryptoVersion: row.folderCryptoVersion,
      folderEncryptedName: row.folderEncryptedName,
      folderNameIv: row.folderNameIv,
      folderPasswordSalt: row.folderPasswordSalt,
      folderPasswordWrappedKey: row.folderPasswordWrappedKey,
      folderPasswordWrapIv: row.folderPasswordWrapIv,
      folderAdminWrappedKey: row.folderAdminWrappedKey,
      actorRole: row.actorRole,
      actorLabel: row.actorRole === "subadmin" ? "副管理者" : "管理者",
      eventType: row.eventType,
      eventLabel: row.eventType === "upload_completed" ? "アップロード完了" : row.eventType === "download_failed" ? "ダウンロード失敗" : "ダウンロード完了",
      errorCode: details.errorCode || null,
      deleted: Boolean(row.deletedAt || !row.currentName)
    };
  });
  return json({ history });
}

async function recordDownloadEvent(request, env, session) {
  const body = await readJson(request, 4096);
  const fileId = optionalId(body.fileId);
  const eventType = ["download_started", "download_completed", "download_failed"].includes(body.eventType) ? body.eventType : "";
  if (!fileId || !eventType) throw new HttpError(400, "ダウンロード履歴を確認してください。");
  const file = await requireReadyFile(env, fileId, false);
  await requireFolderAccess(env, file.folder_id, session);
  const details = eventType === "download_failed" ? { errorCode: normalizeText(body.errorCode || "client_error", 80) } : null;
  await audit(env, eventType, session, "file", fileId, details);
  return json({ ok: true });
}

async function requestFileDeletion(id, env, session) {
  requireDeletionRequest(session);
  const file = await requireReadyFile(env, id, false);
  await requireFolderAccess(env, file.folder_id, session);
  try {
    const result = await env.DB.prepare(`INSERT INTO cloud_deletion_requests (file_id, file_name, requested_by)
      VALUES (?, ?, ?)` ).bind(id, file.original_name, session.role).run();
    const requestId = Number(result.meta.last_row_id);
    await audit(env, "deletion_requested", session, "file", id, { requestId, name: file.original_name });
    return json({ ok: true, requestId, status: "pending" }, 201);
  } catch (error) {
    if (String(error?.message || error).includes("UNIQUE")) throw new HttpError(409, "このファイルは削除申請中です。");
    throw error;
  }
}

async function listDeletionRequests(env, session) {
  requireDeletionReview(session);
  const result = await env.DB.prepare(`
    SELECT r.id, r.file_id AS fileId, r.file_name AS requestedName, r.requested_by AS requestedBy,
      r.requested_at AS requestedAt, f.original_name AS currentName, f.size_bytes AS sizeBytes,
      f.media_kind AS mediaKind, f.deleted_at AS deletedAt, f.folder_id AS folderId,
      f.crypto_version AS cryptoVersion, f.encrypted_metadata AS encryptedMetadata,
      f.metadata_iv AS metadataIv, f.wrapped_file_key AS wrappedFileKey, f.file_key_iv AS fileKeyIv,
      fo.name AS folderName, fo.crypto_version AS folderCryptoVersion,
      fo.encrypted_name AS folderEncryptedName, fo.name_iv AS folderNameIv,
      fo.password_salt AS folderPasswordSalt, fo.password_wrapped_key AS folderPasswordWrappedKey,
      fo.password_wrap_iv AS folderPasswordWrapIv, fo.admin_wrapped_key AS folderAdminWrappedKey
    FROM cloud_deletion_requests r
    LEFT JOIN cloud_files f ON f.id = r.file_id
    LEFT JOIN cloud_folders fo ON fo.id = f.folder_id
    WHERE r.status = 'pending'
    ORDER BY r.requested_at ASC, r.id ASC
  `).all();
  const requests = (result.results || []).map((row) => ({
    id: row.id,
    fileId: row.fileId,
    name: row.currentName || row.requestedName,
    folderName: row.folderName || "—",
    sizeBytes: Number(row.sizeBytes || 0),
    mediaKind: row.mediaKind || "other",
    folderId: row.folderId,
    cryptoVersion: row.cryptoVersion,
    encryptedMetadata: row.encryptedMetadata,
    metadataIv: row.metadataIv,
    wrappedFileKey: row.wrappedFileKey,
    fileKeyIv: row.fileKeyIv,
    folderCryptoVersion: row.folderCryptoVersion,
    folderEncryptedName: row.folderEncryptedName,
    folderNameIv: row.folderNameIv,
    folderPasswordSalt: row.folderPasswordSalt,
    folderPasswordWrappedKey: row.folderPasswordWrappedKey,
    folderPasswordWrapIv: row.folderPasswordWrapIv,
    folderAdminWrappedKey: row.folderAdminWrappedKey,
    requestedBy: row.requestedBy === "subadmin" ? "副管理者" : row.requestedBy,
    requestedAt: row.requestedAt,
    unavailable: !row.fileId || Boolean(row.deletedAt)
  }));
  return json({ requests, count: requests.length });
}

async function approveDeletionRequest(id, env, session) {
  requireDeletionReview(session);
  await requireTrashCutoverReady(env);
  const request = await env.DB.prepare(`SELECT r.id, r.file_id AS fileId, r.file_name AS fileName,
    f.deleted_at AS deletedAt FROM cloud_deletion_requests r
    LEFT JOIN cloud_files f ON f.id = r.file_id
    WHERE r.id = ? AND r.status = 'pending'`).bind(id).first();
  if (!request) throw new HttpError(404, "削除申請が見つかりません。");
  const statements = [
    env.DB.prepare("UPDATE cloud_deletion_requests SET status = 'approved', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE id = ? AND status = 'pending'").bind(session.role, id)
  ];
  if (request.fileId && !request.deletedAt) {
    const operationId = crypto.randomUUID(), deletedAt = new Date().toISOString();
    statements.unshift(trashOperationStatement(env, operationId, deletedAt, "file", request.fileId),
      env.DB.prepare("UPDATE cloud_files SET deleted_at = ?, trash_operation_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL AND purge_id IS NULL")
        .bind(deletedAt, operationId, request.fileId));
  }
  await env.DB.batch(statements);
  await audit(env, "deletion_approved", session, "file", request.fileId, { requestId: id, name: request.fileName });
  return json({ ok: true, movedToTrash: Boolean(request.fileId && !request.deletedAt) });
}

// Deploy before 0013. Missing/partial schema and every unacknowledged
// cutover fail closed, including after migration has created the tables.
async function trashSchemaReadiness(env) {
  try {
    const control = await env.DB.prepare("SELECT cutover_ready FROM cloud_trash_control WHERE id=1").first();
    if (!control) return { schemaReady: false, cutoverReady: false, reason: "control_missing" };
    const columns = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pragma_table_info('cloud_files') WHERE name IN ('trash_operation_id','purge_id')) +
      (SELECT COUNT(*) FROM pragma_table_info('cloud_folders') WHERE name='trash_operation_id') AS count`).first();
    const objects = await env.DB.prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE name IN (
      'cloud_trash_operations','cloud_trash_control','cloud_trash_purges',
      'cloud_trash_folder_purges','cloud_trash_file_frozen','cloud_trash_file_restore_guard',
      'cloud_trash_folder_restore_guard','cloud_trash_file_delete_guard','cloud_trash_folder_delete_guard',
      'cloud_trash_folder_claim','cloud_trash_folder_manifest_retain','cloud_trash_folder_manifest_immutable',
      'cloud_trash_file_parent_insert','cloud_trash_file_parent_update','cloud_trash_folder_parent_insert',
      'cloud_trash_folder_parent_update','cloud_trash_reserved_insert','cloud_trash_reserved_update',
      'cloud_trash_claim_guard','cloud_trash_claim_commit','cloud_trash_claim_tree_guard',
      'cloud_trash_manifest_immutable','cloud_trash_manifest_retain')`).first();
    const schemaReady = columns?.count === 3 && objects?.count === 23;
    return { schemaReady, cutoverReady: schemaReady && control.cutover_ready === 1,
      reason: !schemaReady ? "schema_incomplete" : control.cutover_ready !== 1 ? "cutover_not_acknowledged" : null };
  } catch {
    return { schemaReady: false, cutoverReady: false, reason: "schema_unavailable" };
  }
}

async function requireTrashCutoverReady(env) {
  if (env.TRASH_CUTOVER_MODE === "ready" && (await trashSchemaReadiness(env)).cutoverReady) return;
  const error = new HttpError(503, "ゴミ箱機能は安全な移行作業のため一時停止しています。完全削除・一括削除・復元・ゴミ箱への移動は再開までお待ちください。");
  error.trashReason = "cutover_maintenance";
  throw error;
}

const TRASH_RETENTION_MS = 720 * 60 * 60 * 1000;
// Covers the largest multipart file plus thumbnails without allowing an
// accidental configuration change to remove the automatic byte ceiling.
const TRASH_PURGE_BYTE_CEILING = 1024 ** 4;
const TRASH_PURGE_PAGE_SIZE = 20;

function trashSafetyError(reason) {
  const error = new HttpError(409, "安全確認のため処理を停止しました。完全削除の処理中は復元できません。再読み込みし、管理者へ確認してください。");
  error.trashReason = reason;
  return error;
}

function trashOperationStatement(env, id, deletedAt, type, targetId) {
  return env.DB.prepare("INSERT INTO cloud_trash_operations(id,deleted_at,target_type,target_id) VALUES(?,?,?,?)")
    .bind(id, deletedAt, type, targetId);
}

function trashRetentionRecord(record, env) {
  const at = record.verifiedTrashAt && Date.parse(record.verifiedTrashAt);
  return { ...record, autoDeleteEligibleAt: Number.isFinite(at) ? new Date(at + TRASH_RETENTION_MS).toISOString() : null,
    retentionMode: env.TRASH_RETENTION_MODE || "disabled", purgeStarted: Boolean(record.purgeStarted) };
}

function trashSettings(env) {
  const integer = (name, fallback, ceiling) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) throw trashSafetyError("invalid_configuration");
    return value;
  };
  const mode = env.TRASH_RETENTION_MODE || "disabled";
  if (!["disabled", "dry-run", "enabled"].includes(mode)) throw trashSafetyError("invalid_mode");
  return { mode, maxCount: integer("TRASH_PURGE_MAX_COUNT", 20, 5000),
    maxBytes: integer("TRASH_PURGE_MAX_BYTES", 104857600, TRASH_PURGE_BYTE_CEILING),
    maxDurationMs: integer("TRASH_PURGE_MAX_DURATION_MS", 480000, 480000),
    maxCandidates: integer("TRASH_PURGE_MAX_CANDIDATES", 200, 100000),
    growthFactor: integer("TRASH_PURGE_GROWTH_FACTOR", 3, 100),
    growthAllowance: integer("TRASH_PURGE_GROWTH_ALLOWANCE", 20, 100000) };
}

function trashDuePredicate(alias) {
  return `${alias}.deleted_at IS NOT NULL AND ${alias}.trash_operation_id IS NOT NULL
    AND julianday(${alias}.deleted_at) <= julianday(?)
    AND EXISTS(SELECT 1 FROM cloud_trash_operations op
      WHERE op.id=${alias}.trash_operation_id AND op.deleted_at=${alias}.deleted_at)`;
}

async function trashRunAudit(env, run, event, type = null, id = null, extra = {}) {
  await audit(env, event, { role: run.source === "automatic" ? "system" : run.actorRole },
    type, id, { ...run, ...extra });
}

async function assertTrashLease(env, run, settings) {
  const control = await env.DB.prepare("SELECT * FROM cloud_trash_control WHERE id=1").first();
  if (control?.cutover_ready !== 1) throw trashSafetyError("cutover_maintenance");
  if (!control || control.emergency_stop || String(env.TRASH_PURGE_EMERGENCY_STOP || "false") !== "false")
    throw trashSafetyError("emergency_stop");
  if (control.lease_owner !== run.runId || control.lease_until <= Date.now()) throw trashSafetyError("lease_lost");
  if (run.source === "automatic" && settings.mode !== "enabled") throw trashSafetyError("mode_not_enabled");
}

// Check the entire trashed ancestor tree, including independently trashed
// descendants. Unknown/mixed generations stop automatic deletion of the tree.
async function validateTrashTree(env, file, automatic) {
  const result = await env.DB.prepare(`WITH RECURSIVE
    ancestors(id,parent_id,deleted_at) AS (
      SELECT id,parent_id,deleted_at FROM cloud_folders WHERE id=?
      UNION SELECT p.id,p.parent_id,p.deleted_at FROM cloud_folders p JOIN ancestors a ON p.id=a.parent_id
    ), tree(id) AS (
      SELECT id FROM ancestors WHERE deleted_at IS NOT NULL
      UNION SELECT f.id FROM cloud_folders f JOIN tree t ON f.parent_id=t.id
    )
    SELECT
      (SELECT COUNT(*) FROM cloud_folders f JOIN tree t ON f.id=t.id WHERE f.deleted_at IS NULL
        OR (?=1 AND (f.deleted_at IS NOT ? OR f.trash_operation_id IS NOT ?))) +
      (SELECT COUNT(*) FROM cloud_files f JOIN tree t ON f.folder_id=t.id WHERE f.deleted_at IS NULL
        OR f.status<>'ready' OR (?=1 AND (f.deleted_at IS NOT ? OR f.trash_operation_id IS NOT ?))) AS invalid`)
    .bind(file.folder_id, automatic ? 1 : 0, file.deleted_at, file.trash_operation_id,
      automatic ? 1 : 0, file.deleted_at, file.trash_operation_id).first();
  if (!result || result.invalid) throw trashSafetyError("inconsistent_folder_tree");
}

async function measureTrashObjects(env, file, automatic) {
  if (file.status !== "ready") throw trashSafetyError("file_not_ready");
  if (file.stream_uid && (!env.STREAM || automatic)) throw trashSafetyError("stream_unverifiable");
  const keys = [...new Set([file.object_key, file.thumbnail_key, file.display_thumbnail_key].filter(Boolean))];
  if (!file.object_key || keys.some(key => typeof key !== "string" || !key.length)) throw trashSafetyError("invalid_object_key");
  let bytes = 0;
  for (const key of keys) {
    const head = await env.FILES.head(key);
    // A new claim with missing objects is anomalous, not a successful restore.
    if (!head || !Number.isSafeInteger(head.size) || head.size < 0) throw trashSafetyError("object_missing_or_invalid");
    bytes += head.size;
  }
  if (!Number.isSafeInteger(bytes)) throw trashSafetyError("invalid_object_size");
  return bytes;
}

async function claimTrashFile(env, run, file, bytes, cutoff) {
  const id = crypto.randomUUID();
  const automatic = run.source === "automatic";
  // The INSERT and its triggers atomically snapshot keys, exclude shared
  // references, freeze this generation and mark the operation irreversible.
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO cloud_trash_purges
      (id,file_id,operation_id,deleted_at,folder_id,object_key,thumbnail_key,display_thumbnail_key,stream_uid,size_bytes,source,run_id)
      SELECT ?,f.id,f.trash_operation_id,f.deleted_at,f.folder_id,f.object_key,f.thumbnail_key,f.display_thumbnail_key,f.stream_uid,?,?,?
      FROM cloud_files f WHERE f.id=? AND f.deleted_at=? AND f.trash_operation_id IS ?
      AND f.purge_id IS NULL AND f.status='ready'
      AND f.object_key=? AND f.thumbnail_key IS ? AND f.display_thumbnail_key IS ? AND f.stream_uid IS ?
      ${automatic ? `AND ${trashDuePredicate("f")}` : ""}`)
      .bind(id, bytes, run.source, run.runId, file.id, file.deleted_at, file.trash_operation_id,
        file.object_key, file.thumbnail_key, file.display_thumbnail_key, file.stream_uid, ...(automatic ? [cutoff] : [])),
    env.DB.prepare(`INSERT INTO cloud_audit_logs(event_type,actor_role,target_type,target_id,details_json)
      SELECT 'trash_purge_claimed',?,'file',file_id,? FROM cloud_trash_purges WHERE id=?`)
      .bind(run.actorRole, JSON.stringify({ runId: run.runId, operationId: file.trash_operation_id, source: run.source, bytes }), id)
  ]);
  if (!result[0].meta.changes) return null; // restoration/re-trash won the race
  return env.DB.prepare("SELECT * FROM cloud_trash_purges WHERE id=?").bind(id).first();
}

async function deleteClaimedTrashFile(env, run, settings, job) {
  await assertTrashLease(env, run, settings);
  const file = await env.DB.prepare("SELECT * FROM cloud_files WHERE id=? AND purge_id=? AND deleted_at=? AND trash_operation_id IS ?")
    .bind(job.file_id, job.id, job.deleted_at, job.operation_id).first();
  if (!file) throw trashSafetyError("manifest_state_mismatch");
  // Verify again before external effects. Triggers reserve these exact keys
  // even after the record has gone, so retries can never target a later file.
  const shared = await env.DB.prepare(`SELECT id FROM cloud_files WHERE id<>? AND (
    object_key IN (?,?,?) OR thumbnail_key IN (?,?,?) OR display_thumbnail_key IN (?,?,?)
    OR (stream_uid IS NOT NULL AND stream_uid=?)) LIMIT 1`)
    .bind(job.file_id, job.object_key, job.thumbnail_key, job.display_thumbnail_key,
      job.object_key, job.thumbnail_key, job.display_thumbnail_key,
      job.object_key, job.thumbnail_key, job.display_thumbnail_key, job.stream_uid).first();
  if (shared) throw trashSafetyError("shared_object_key");
  if (job.stream_uid && !env.STREAM) throw trashSafetyError("stream_unverifiable");
  if (job.phase === "claimed") {
    for (const key of [...new Set([job.object_key, job.thumbnail_key, job.display_thumbnail_key].filter(Boolean))]) {
      await assertTrashLease(env, run, settings);
      await env.FILES.delete(key); // R2 delete of an absent key is idempotent.
    }
    if (job.stream_uid) {
      await assertTrashLease(env, run, settings);
      // The Stream adapter must treat an already absent UID as success.
      await env.STREAM.video(job.stream_uid).delete();
    }
    await env.DB.prepare("UPDATE cloud_trash_purges SET phase='objects_deleted' WHERE id=? AND phase='claimed'").bind(job.id).run();
  }
  await assertTrashLease(env, run, settings);
  const result = await env.DB.batch([
    env.DB.prepare(`DELETE FROM cloud_files WHERE id=? AND purge_id=? AND deleted_at=?
      AND trash_operation_id IS ? AND EXISTS(SELECT 1 FROM cloud_trash_purges WHERE id=? AND phase='objects_deleted')`)
      .bind(job.file_id, job.id, job.deleted_at, job.operation_id, job.id),
    env.DB.prepare(`UPDATE cloud_trash_purges SET phase='completed',completed_at=CURRENT_TIMESTAMP
      WHERE id=? AND phase='objects_deleted' AND NOT EXISTS(SELECT 1 FROM cloud_files WHERE id=?)`).bind(job.id, job.file_id),
    env.DB.prepare("INSERT INTO cloud_audit_logs(event_type,actor_role,target_type,target_id,details_json) VALUES('file_deleted',?,'file',?,?)")
      .bind(run.actorRole, job.file_id, JSON.stringify({ runId: run.runId, operationId: job.operation_id, purgeId: job.id, source: job.source, bytes: job.size_bytes }))
  ]);
  if (!result[0].meta.changes) throw trashSafetyError("finalize_state_mismatch");
}

async function runTrashRetention(env) {
  // Do not even touch the new schema while disabled (migration is separate).
  if (!env.TRASH_RETENTION_MODE || env.TRASH_RETENTION_MODE === "disabled") return;
  return executeTrashRun(env, "automatic", { role: "system" });
}

async function executeTrashRun(env, source, session, onlyFileId = null) {
  const run = { runId: crypto.randomUUID(), source, actorRole: session.role,
    startedAt: new Date().toISOString(), candidates: 0, folderCandidates: 0, deleted: 0,
    deletedFolders: 0, success: 0, failed: 0, skipped: 0, bytes: 0, candidateBytes: 0, reason: null };
  let locked = false;
  try {
    const settings = trashSettings(env);
    const automatic = source === "automatic", dryRun = automatic && settings.mode === "dry-run";
    // Stop admitting new work before the ten-minute lease expires. An already
    // claimed file must finish through the existing irreversible protocol.
    const deadline = automatic ? Date.now() + settings.maxDurationMs : Infinity;
    const withinTime = () => {
      if (Date.now() < deadline) return true;
      run.reason ||= "time_limit";
      return false;
    };
    if (automatic && settings.mode === "disabled") return run;
    await requireTrashCutoverReady(env);
    const lock = await env.DB.prepare(`UPDATE cloud_trash_control SET lease_owner=?,lease_until=?
      WHERE id=1 AND (lease_owner IS NULL OR lease_until<=?)`)
      .bind(run.runId, Date.now() + 600000, Date.now()).run();
    if (!lock.meta.changes) throw trashSafetyError("another_purge_running");
    locked = true;
    await trashRunAudit(env, run, "trash_run_started");
    const control = await env.DB.prepare("SELECT * FROM cloud_trash_control WHERE id=1").first();
    if (!control || control.emergency_stop || String(env.TRASH_PURGE_EMERGENCY_STOP || "false") !== "false")
      throw trashSafetyError("emergency_stop");
    const cutoff = new Date(Date.now() - TRASH_RETENTION_MS).toISOString();
    const predicate = automatic ? trashDuePredicate("f") : "f.deleted_at IS NOT NULL";
    const args = automatic ? [cutoff] : [];
    const filePredicate = `${predicate}${onlyFileId ? " AND f.id=?" : ""}`;
    const fileArgs = [...args, ...(onlyFileId ? [onlyFileId] : [])];
    // Count first; do not silently truncate an anomalous backlog.
    const totals = await env.DB.prepare(`SELECT COUNT(*) AS count,COALESCE(SUM(MAX(size_bytes,COALESCE(encrypted_size_bytes,0))),0) AS bytes
      FROM cloud_files f WHERE ${filePredicate}`).bind(...fileArgs).first();
    const folders = onlyFileId ? { count: 0 } : await env.DB.prepare(`SELECT COUNT(*) AS count FROM cloud_folders f WHERE ${predicate}`).bind(...args).first();
    if (!totals || !folders) throw trashSafetyError("candidate_query_incomplete");
    run.candidates = Number(totals.count); run.folderCandidates = Number(folders.count); run.candidateBytes = Number(totals.bytes);
    if (![run.candidates, run.folderCandidates, run.candidateBytes].every(value => Number.isSafeInteger(value) && value >= 0))
      throw trashSafetyError("invalid_candidate_totals");
    const count = run.candidates + run.folderCandidates;
    if (automatic && (count > settings.maxCandidates || (control.last_candidate_count !== null
      && count > Math.max(settings.growthAllowance, control.last_candidate_count * settings.growthFactor)
      && count - control.last_candidate_count > settings.growthAllowance))) {
      await env.DB.prepare("UPDATE cloud_trash_control SET emergency_stop=1 WHERE id=1").run();
      throw trashSafetyError("candidate_spike");
    }
    if (onlyFileId && !run.candidates) throw trashSafetyError("file_no_longer_in_trash");
    const maxCount = automatic ? settings.maxCount : 20;
    // A corrupt folder with no eligible leaves must still stop and be audited,
    // rather than silently disappear from the leaf cleanup query.
    if (!onlyFileId) {
      let rootCursor = 0, checkedRoots = 0;
      const rootLimit = automatic ? settings.maxCandidates : maxCount;
      while (checkedRoots < rootLimit) {
        if (!withinTime()) return run;
        const roots = await env.DB.prepare(`SELECT f.id,f.deleted_at,f.trash_operation_id FROM cloud_folders f WHERE ${predicate}
        AND f.id>?
        AND NOT EXISTS(SELECT 1 FROM cloud_folders p WHERE p.id=f.parent_id
          AND p.deleted_at=f.deleted_at AND p.trash_operation_id IS f.trash_operation_id)
        ORDER BY f.id LIMIT ?`).bind(...args, rootCursor, Math.min(TRASH_PURGE_PAGE_SIZE, rootLimit - checkedRoots)).all();
        if (!roots.results) throw trashSafetyError("candidate_query_incomplete");
        if (!roots.results.length) break;
        for (const folder of roots.results) {
          if (!withinTime()) return run;
          run.targetFolderId = folder.id; run.operationId = folder.trash_operation_id;
          await validateTrashTree(env, { ...folder, folder_id: folder.id }, automatic);
          rootCursor = folder.id; checkedRoots++;
        }
      }
    }
    let fileCursor = null;
    while (run.deleted + run.skipped < maxCount && !run.reason) {
      if (!withinTime()) break;
      // Keyset pagination remains stable while completed rows disappear or a
      // concurrent restoration makes a snapshot ineligible. Never use OFFSET.
      const cursorSql = fileCursor ? `AND ((f.purge_id IS NULL)>? OR ((f.purge_id IS NULL)=?
        AND (f.deleted_at>? OR (f.deleted_at=? AND f.id>?))))` : "";
      const cursorArgs = fileCursor ? [fileCursor.pending, fileCursor.pending, fileCursor.at, fileCursor.at, fileCursor.id] : [];
      const rows = await env.DB.prepare(`SELECT f.id,f.folder_id,f.object_key,f.thumbnail_key,f.display_thumbnail_key,
        f.stream_uid,f.size_bytes,f.encrypted_size_bytes,f.status,f.deleted_at,f.trash_operation_id,f.purge_id
        FROM cloud_files f WHERE ${filePredicate} ${cursorSql}
        ORDER BY f.purge_id IS NULL,f.deleted_at,f.id LIMIT ?`)
        .bind(...fileArgs, ...cursorArgs, Math.min(TRASH_PURGE_PAGE_SIZE, maxCount - run.deleted - run.skipped)).all();
      if (!rows.results) throw trashSafetyError("candidate_query_incomplete");
      if (!rows.results.length) break;
      for (const file of rows.results) {
        if (!withinTime()) break;
        fileCursor = { pending: file.purge_id === null ? 1 : 0, at: file.deleted_at, id: file.id };
        run.targetFileId = file.id; run.operationId = file.trash_operation_id;
        await validateTrashTree(env, file, automatic);
        if (dryRun) {
          await trashRunAudit(env, run, "trash_dry_run_candidate", "file", file.id,
            { operationId: file.trash_operation_id, targetBytes: Math.max(file.size_bytes, file.encrypted_size_bytes || 0), purgeId: file.purge_id });
          run.skipped++; continue;
        }
        if (!withinTime()) break;
        await assertTrashLease(env, run, settings);
        let job = file.purge_id ? await env.DB.prepare("SELECT * FROM cloud_trash_purges WHERE id=? AND phase<>'completed'").bind(file.purge_id).first() : null;
        if (file.purge_id && !job) throw trashSafetyError("missing_manifest");
        const bytes = job ? job.size_bytes : await measureTrashObjects(env, file, automatic);
        if (automatic && run.bytes + bytes > settings.maxBytes) { run.reason = "byte_limit"; break; }
        if (!withinTime()) break;
        if (!job) job = await claimTrashFile(env, run, file, bytes, cutoff);
        if (!job) { run.skipped++; continue; }
        // Count attempted capacity, including a retry with already absent keys.
        run.bytes += bytes;
        await deleteClaimedTrashFile(env, run, settings, job);
        run.deleted++; run.success++;
      }
    }
    // Only empty leaves can be removed. No recursive physical deletion.
    // Separate generations, live children and legacy folders remain intact.
    let folderCursor = 0;
    while (!onlyFileId && run.deleted + run.deletedFolders + run.skipped < maxCount) {
      if (!withinTime()) break;
      const room = maxCount - run.deleted - run.deletedFolders - run.skipped;
      const leaves = await env.DB.prepare(`SELECT f.id,f.parent_id,f.deleted_at,f.trash_operation_id FROM cloud_folders f WHERE ${predicate}
        ${dryRun ? "AND f.id>?" : ""}
        ${dryRun ? "" : `AND NOT EXISTS(SELECT 1 FROM cloud_files c WHERE c.folder_id=f.id)
        AND NOT EXISTS(SELECT 1 FROM cloud_folders c WHERE c.parent_id=f.id)`}
        ORDER BY f.id LIMIT ?`).bind(...args, ...(dryRun ? [folderCursor] : []), Math.min(TRASH_PURGE_PAGE_SIZE, room)).all();
      if (!leaves.results) throw trashSafetyError("candidate_query_incomplete");
      if (!leaves.results.length) break;
      for (const folder of leaves.results) {
        if (!withinTime()) break;
        folderCursor = folder.id;
        run.targetFolderId = folder.id; run.operationId = folder.trash_operation_id;
        await validateTrashTree(env, { ...folder, folder_id: folder.id }, automatic);
        if (dryRun) {
          await trashRunAudit(env, run, "trash_dry_run_candidate", "folder", folder.id, { operationId: folder.trash_operation_id });
          run.skipped++; continue;
        }
        if (!withinTime()) break;
        await assertTrashLease(env, run, settings);
        const purgeId = crypto.randomUUID();
        const result = await env.DB.batch([
          env.DB.prepare(`INSERT INTO cloud_trash_folder_purges(id,folder_id,parent_id,operation_id,deleted_at,run_id,source)
            SELECT ?,id,parent_id,trash_operation_id,deleted_at,?,? FROM cloud_folders
            WHERE id=? AND deleted_at=? AND trash_operation_id IS ?
            AND NOT EXISTS(SELECT 1 FROM cloud_files WHERE folder_id=?)
            AND NOT EXISTS(SELECT 1 FROM cloud_folders WHERE parent_id=?)
            ${automatic ? `AND ${trashDuePredicate("cloud_folders")}` : ""}`)
            .bind(purgeId, run.runId, source, folder.id, folder.deleted_at, folder.trash_operation_id, folder.id, folder.id, ...(automatic ? [cutoff] : [])),
          env.DB.prepare(`DELETE FROM cloud_folders WHERE id=? AND deleted_at=? AND trash_operation_id IS ?
            AND EXISTS(SELECT 1 FROM cloud_trash_folder_purges WHERE id=?)`)
            .bind(folder.id, folder.deleted_at, folder.trash_operation_id, purgeId),
          env.DB.prepare(`INSERT INTO cloud_audit_logs(event_type,actor_role,target_type,target_id,details_json)
            SELECT 'folder_deleted',?,'folder',folder_id,? FROM cloud_trash_folder_purges WHERE id=?`)
            .bind(run.actorRole, JSON.stringify({ runId: run.runId, operationId: folder.trash_operation_id, source }), purgeId)
        ]);
        if (result[0].meta.changes) { run.deletedFolders++; run.success++; } else run.skipped++;
      }
      // Manual requests keep their existing twenty-item, single-pass contract.
      // Automatic requests revisit newly empty ancestors within the same run.
      if (!automatic) break;
    }
    if (automatic) await env.DB.prepare("UPDATE cloud_trash_control SET last_candidate_count=? WHERE id=1 AND lease_owner=?")
      .bind(count, run.runId).run();
    if (!run.reason && run.deleted + run.deletedFolders + run.skipped >= maxCount && count > maxCount) run.reason = "count_limit";
  } catch (error) {
    run.failed++; run.reason = error.trashReason || (String(error?.message || "").includes("trash_") ? "state_conflict" : "d1_or_storage_error");
    // No next target is processed after any error. Avoid object keys/exception
    // text in logs; manifests and target audit records support investigation.
  } finally {
    run.finishedAt = new Date().toISOString();
    try { await trashRunAudit(env, run, "trash_run_finished"); }
    catch { console.error(JSON.stringify({ event: "trash_audit_unavailable", runId: run.runId, reason: run.reason })); }
    if (locked) {
      try { await env.DB.prepare("UPDATE cloud_trash_control SET lease_owner=NULL,lease_until=0 WHERE id=1 AND lease_owner=?").bind(run.runId).run(); }
      catch { console.error(JSON.stringify({ event: "trash_lease_release_failed", runId: run.runId })); }
    }
  }
  return run;
}

async function abortStaleUploads(env) {
  await abortStaleWindowsUploads(env);
  const expiredWeb = await env.DB.prepare("SELECT id, object_key FROM cloud_files WHERE status IN ('uploading', 'failed') AND object_key GLOB 'originals/web-*' AND multipart_upload_id IS NULL AND deleted_at IS NULL AND created_at < datetime('now', '-1 day') LIMIT 100").all();
  for (const file of expiredWeb.results || []) {
    const claim = await env.DB.prepare("UPDATE cloud_files SET status = 'failed' WHERE id = ? AND status IN ('uploading', 'failed') AND deleted_at IS NULL").bind(file.id).run();
    if (!claim.meta.changes) continue;
    try { await env.FILES.delete(file.object_key); } catch { continue; }
    await env.DB.prepare("DELETE FROM cloud_files WHERE id = ? AND status = 'failed' AND deleted_at IS NULL").bind(file.id).run();
  }
  const expiredPacked = await env.DB.prepare("SELECT id, object_key, multipart_upload_id FROM cloud_files WHERE object_key GLOB 'originals/multipart-web-*' AND status IN ('uploading', 'failed') AND deleted_at IS NULL AND updated_at < datetime('now', '-1 day') LIMIT 100").all();
  for (const file of expiredPacked.results || []) {
    const claimed = await env.DB.prepare("UPDATE cloud_files SET status = 'failed' WHERE id = ? AND object_key = ? AND status IN ('uploading', 'failed') AND deleted_at IS NULL AND updated_at < datetime('now', '-1 day')").bind(file.id, file.object_key).run();
    if (!claimed.meta.changes) continue;
    await discardPackedMultipart(file, env).catch(() => {});
  }
  const stale = await env.DB.prepare("SELECT id, object_key, multipart_upload_id FROM cloud_files WHERE status = 'uploading' AND multipart_upload_id IS NOT NULL AND created_by NOT LIKE 'windows:%' AND object_key NOT GLOB 'originals/multipart-web-*' AND created_at < datetime('now', '-1 day') LIMIT 100").all();
  for (const file of stale.results || []) {
    try { await env.FILES.resumeMultipartUpload(file.object_key, file.multipart_upload_id).abort(); } catch {}
    await env.DB.prepare("DELETE FROM cloud_files WHERE id = ? AND status = 'uploading' AND deleted_at IS NULL").bind(file.id).run();
  }
  await env.DB.prepare("DELETE FROM cloud_folder_unlocks WHERE expires_at <= ?").bind(Math.floor(Date.now() / 1000)).run();
}

async function requireShareByToken(token, env, requireActive) {
  const cleanToken = normalizeShareToken(token);
  const tokenHash = await sha256Base64Url(cleanToken);
  const share = await env.DB.prepare("SELECT * FROM cloud_shares WHERE token_hash = ?").bind(tokenHash).first();
  if (!share) throw new HttpError(404, "共有URLが見つかりません。");
  if (requireActive) {
    const now = Math.floor(Date.now() / 1000);
    if (share.stopped_at) throw new HttpError(410, "この共有URLは停止されています。");
    if (Number(share.expires_at) <= now) throw new HttpError(410, "この共有URLの期限は終了しました。");
    const folderSetCount = await shareFolderSelectionCount(env, share.id);
    const fileSetCount = await shareSelectionCount(env, share.id);
    const target = folderSetCount
      ? await env.DB.prepare(`SELECT 1 AS ok FROM cloud_share_folders sf JOIN cloud_folders f ON f.id = sf.folder_id
        WHERE sf.share_id = ? AND f.deleted_at IS NULL LIMIT 1`).bind(share.id).first()
      : fileSetCount
      ? await env.DB.prepare(`SELECT 1 AS ok FROM cloud_share_files sf JOIN cloud_files f ON f.id = sf.file_id
        WHERE sf.share_id = ? AND f.deleted_at IS NULL AND f.status = 'ready' LIMIT 1`).bind(share.id).first()
      : share.target_type === "folder"
      ? await env.DB.prepare("SELECT 1 AS ok FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(share.target_id).first()
      : await env.DB.prepare("SELECT 1 AS ok FROM cloud_files WHERE id = ? AND deleted_at IS NULL AND status = 'ready'").bind(share.target_id).first();
    if (!target) throw new HttpError(410, "共有対象は利用できません。");
  }
  return share;
}

async function requireAuthorizedShare(token, request, env) {
  const share = await requireShareByToken(token, env, true);
  await readShareSession(request, env, share);
  return share;
}

async function createShareSessionToken(share, sessionId, maxAge, env) {
  requireSessionSecret(env.SESSION_SECRET, HttpError);
  const payload = {
    type: "share",
    shareId: Number(share.id),
    tokenHash: share.token_hash,
    sessionId,
    exp: Math.floor(Date.now() / 1000) + maxAge,
    version: String(env.SESSION_VERSION || "1")
  };
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  return `${encoded}.${await sign(encoded, env.SESSION_SECRET)}`;
}

async function readShareSession(request, env, share) {
  try {
    const token = readCookie(request, SHARE_SESSION_COOKIE);
    if (!token || !isValidSessionSecret(env.SESSION_SECRET)) throw new Error();
    const [encoded, signature] = token.split(".");
    if (!encoded || !signature || !(await constantTimeText(signature, await sign(encoded, env.SESSION_SECRET)))) throw new Error();
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded)));
    if (payload.type !== "share" || Number(payload.shareId) !== Number(share.id) || payload.tokenHash !== share.token_hash) throw new Error();
    if (payload.exp <= Math.floor(Date.now() / 1000) || String(payload.version) !== String(env.SESSION_VERSION || "1")) throw new Error();
    return payload;
  } catch {
    throw new HttpError(401, "共有パスワードを入力してください。");
  }
}

async function recordFailedShareUnlock(env, shareId, fingerprint, attempt, now) {
  const inWindow = attempt && now - Number(attempt.first_failed_at) <= LOGIN_WINDOW_SECONDS;
  const failedCount = inWindow ? Number(attempt.failed_count) + 1 : 1;
  const firstFailedAt = inWindow ? Number(attempt.first_failed_at) : now;
  const lockedUntil = failedCount >= LOGIN_LIMIT ? now + LOGIN_WINDOW_SECONDS : null;
  await env.DB.prepare(`INSERT INTO cloud_share_attempts
    (share_id, fingerprint, failed_count, first_failed_at, locked_until) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(share_id, fingerprint) DO UPDATE SET failed_count = excluded.failed_count,
    first_failed_at = excluded.first_failed_at, locked_until = excluded.locked_until`)
    .bind(shareId, fingerprint, failedCount, firstFailedAt, lockedUntil).run();
}

async function folderWithinShare(env, folderId, rootFolderId) {
  let current = folderId;
  let guard = 0;
  while (current && guard++ < 50) {
    if (Number(current) === Number(rootFolderId)) return true;
    const folder = await env.DB.prepare("SELECT parent_id AS parentId FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) return false;
    current = folder.parentId;
  }
  return false;
}

async function requireSharedFile(env, share, fileId) {
  const file = await requireReadyFile(env, fileId, false);
  const fileSetCount = await shareSelectionCount(env, share.id);
  if (fileSetCount) {
    const selected = await env.DB.prepare("SELECT 1 AS ok FROM cloud_share_files WHERE share_id = ? AND file_id = ?").bind(share.id, fileId).first();
    if (!selected) throw new HttpError(403, "共有範囲外のファイルです。");
    return file;
  }
  const folderSetCount = await shareFolderSelectionCount(env, share.id);
  if (folderSetCount) {
    if (!file.folder_id || !(await sharedFolderRoot(env, share.id, Number(file.folder_id)))) {
      throw new HttpError(403, "共有範囲外のファイルです。");
    }
    return file;
  }
  if (share.target_type === "file") {
    if (Number(file.id) !== Number(share.target_id)) throw new HttpError(403, "共有範囲外のファイルです。");
    return file;
  }
  if (!file.folder_id || !(await folderWithinShare(env, Number(file.folder_id), Number(share.target_id)))) {
    throw new HttpError(403, "共有範囲外のファイルです。");
  }
  return file;
}

async function shareSelectionCount(env, shareId) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM cloud_share_files WHERE share_id = ?").bind(shareId).first();
  return Number(row?.count || 0);
}

async function shareFolderSelectionCount(env, shareId) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM cloud_share_folders WHERE share_id = ?").bind(shareId).first();
  return Number(row?.count || 0);
}

async function sharedFolderRoot(env, shareId, folderId) {
  let current = folderId;
  let guard = 0;
  while (current && guard++ < 50) {
    const selected = await env.DB.prepare(`SELECT sf.folder_id AS folderId
      FROM cloud_share_folders sf JOIN cloud_folders root ON root.id = sf.folder_id
      WHERE sf.share_id = ? AND sf.folder_id = ? AND root.deleted_at IS NULL`).bind(shareId, current).first();
    if (selected) return Number(selected.folderId);
    const folder = await env.DB.prepare("SELECT parent_id AS parentId FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) return null;
    current = folder.parentId;
  }
  return null;
}

function publicFolderRecord(folder) {
  return {
    id: Number(folder.id),
    parentId: folder.parentId ?? folder.parent_id ?? null,
    name: folder.name,
    cryptoVersion: folder.cryptoVersion ?? folder.crypto_version,
    encryptedName: folder.encryptedName ?? folder.encrypted_name,
    nameIv: folder.nameIv ?? folder.name_iv,
    parentWrappedKey: folder.parentWrappedKey ?? folder.parent_wrapped_key ?? null,
    parentWrapIv: folder.parentWrapIv ?? folder.parent_wrap_iv ?? null,
    createdAt: folder.createdAt ?? folder.created_at,
    updatedAt: folder.updatedAt ?? folder.updated_at
  };
}

async function serveAsset(request, env, url, path) {
  const allowed = new Map([
    ["/", "/"],
    ["/session-guard.js", "/session-guard.js"],
    ["/ui.js", "/ui.js"],
    ["/listing-model.js", "/listing-model.js"],
    ["/listing-view.js", "/listing-view.js"],
    ["/search-input.js", "/search-input.js"],
    ["/selection-state.js", "/selection-state.js"],
    ["/bulk-delete.js", "/bulk-delete.js"],
    ["/transfer-progress.js", "/transfer-progress.js"],
    ["/upload-view.js", "/upload-view.js"],
    ["/preview-controls.js", "/preview-controls.js"],
    ["/photo-viewer.js", "/photo-viewer.js"],
    ["/iphone-photo-share.js", "/iphone-photo-share.js"],
    ["/photo-fullscreen.js", "/photo-fullscreen.js"],
    ["/photo-viewer.css", "/photo-viewer.css"],
    ["/tlain-login.css", "/tlain-login.css"],
    ["/tlain-login.js", "/tlain-login.js"],
    ["/thumbnail-codec.js", "/thumbnail-codec.js"],
    ["/cloud.css", "/cloud-runtime-20260815-1.css"],
    ["/cloud.js", "/cloud-runtime-20260816-1.js"],
    ["/password-login-audit.js", "/password-login-audit.js"],
    ["/crypto-vault.js", "/crypto-vault.js"],
    ["/file-safety.js", "/file-safety.js"],
    ["/media-range.js", "/media-range.js"],
    ["/media-format.js", "/media-format.js"],
    ["/media-remux.js", "/media-remux.js"],
    ["/media-remux-worker.mjs", "/media-remux-worker.mjs"],
    ["/vendor/mp4-generator-1.8.0.mjs", "/vendor/mp4-generator-1.8.0.mjs"],
    ["/offline-store.js", "/offline-store-20260811-2.js"],
    ["/display-cache.js", "/display-cache-20260813-1.js"],
    ["/media-client.js", "/media-client-20260811-12.js"],
    ["/media-worker.js", "/media-worker-20260811-19.js"],
    ["/manifest.webmanifest", "/manifest-20260811-1.webmanifest"],
    ["/manifest-v2.webmanifest", "/manifest-20260811-1.webmanifest"],
    ["/offline", "/offline"],
    ["/icons/icon-192.png", "/icons/icon-192.png"],
    ["/icons/icon-512.png", "/icons/icon-512.png"],
    ["/icons/icon-maskable-512.png", "/icons/icon-maskable-512.png"],
    ["/icons/apple-touch-icon.png", "/icons/apple-touch-icon.png"],
    ["/icons/icon-192-v2.png", "/icons/icon-192-v2.png"],
    ["/icons/icon-512-v2.png", "/icons/icon-512-v2.png"],
    ["/icons/icon-maskable-512-v2.png", "/icons/icon-maskable-512-v2.png"],
    ["/icons/apple-touch-icon-v2.png", "/icons/apple-touch-icon-v2.png"],
    ["/icons/icon-192-v3.png", "/icons/icon-192-v3.png"],
    ["/icons/icon-512-v3.png", "/icons/icon-512-v3.png"],
    ["/icons/icon-maskable-512-v3.png", "/icons/icon-maskable-512-v3.png"],
    ["/icons/apple-touch-icon-v3.png", "/icons/apple-touch-icon-v3.png"],
    ["/share.css", "/share-runtime-20260814-6.css"],
    ["/share.js", "/share-runtime-20260816-1.js"],
    ["/vendor/argon2.umd.min.js", "/vendor/argon2.umd.min.js"],
    ["/vendor/mpegts-1.8.0.js", "/vendor/mpegts-1.8.0.js"],
    ["/vendor/mpegts-1.8.0.LICENSE.txt", "/vendor/mpegts-1.8.0.LICENSE.txt"]
  ]);
  // Exact vendored decoder variants and corresponding sources only. Never
  // expose the asset directory through a general path-prefix bypass.
  for (const variant of ["demuxer-asf", "demuxer-mp4", "demuxer-mpegts", "demuxer-flv", "decoder-mpeg4", "decoder-wmv1", "decoder-wmv2", "decoder-wmv3"]) {
    for (const extension of ["mjs", "wasm.mjs", "wasm.wasm"]) {
      const asset = `/vendor/libav/libav-6.7.7.1.1-${variant}.${extension}`;
      allowed.set(asset, asset);
    }
  }
  for (const name of ["NOTICE.md", "sources/ffmpeg-7.1.1.tar.xz", "sources/libav.js.tar.xz", "sources/zlib-1.3.1.tar.gz", "sources/emfiberthreads-1.2.tar.gz"]) {
    allowed.set(`/vendor/libav/${name}`, `/vendor/libav/${name}`);
  }
  const assetPath = /^\/share\/[A-Za-z0-9_-]{43}\/?$/.test(path) ? "/share" : allowed.get(path);
  if (!assetPath) return new Response("Not found", { status: 404 });
  const response = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), request));
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  const isAuthenticationAsset = ["/session-guard.js", "/cloud.js", "/crypto-vault.js", "/file-safety.js", "/media-range.js", "/media-format.js", "/media-remux.js", "/media-remux-worker.mjs", "/offline-store.js", "/display-cache.js", "/media-client.js", "/media-worker.js", "/share.js"].includes(path);
  const isPwaMetadataAsset = path === "/manifest.webmanifest" || path === "/manifest-v2.webmanifest" || path.startsWith("/icons/");
  const isVersionedAsset = url.searchParams.has("v") || url.searchParams.has("rev");
  const isServiceWorkerAsset = path === "/media-worker.js";
  headers.set("Cache-Control", assetPath === "/" || assetPath === "/share" || isServiceWorkerAsset || isPwaMetadataAsset
    ? "no-store"
    : isVersionedAsset
      ? "public, max-age=31536000, immutable"
      : isAuthenticationAsset
        ? "no-cache"
        : "public, max-age=3600");
  if (path === "/media-worker.js") headers.set("Service-Worker-Allowed", "/cloud/");
  if (path === "/manifest.webmanifest" || path === "/manifest-v2.webmanifest") headers.set("Content-Type", "application/manifest+json; charset=utf-8");
  if (assetPath === "/offline") headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(response.body, { status: response.status, headers });
}

async function requireReadyFile(env, id, allowDeleted) {
  const file = await env.DB.prepare(`SELECT * FROM cloud_files WHERE id = ? AND status = 'ready' ${allowDeleted ? "" : "AND deleted_at IS NULL"}`).bind(id).first();
  if (!file) throw new HttpError(404, "ファイルが見つかりません。");
  return file;
}

async function requireUploadingFile(env, id) {
  const file = await env.DB.prepare("SELECT * FROM cloud_files WHERE id = ? AND status = 'uploading' AND multipart_upload_id IS NOT NULL").bind(id).first();
  if (!file) throw new HttpError(404, "アップロード情報が見つかりません。");
  return file;
}

async function requireFolder(env, id) {
  const folder = await env.DB.prepare(`SELECT id, parent_id, name, crypto_version AS cryptoVersion,
    encrypted_name AS encryptedName, name_iv AS nameIv, password_salt AS passwordSalt,
    password_wrapped_key AS passwordWrappedKey, password_wrap_iv AS passwordWrapIv,
    admin_wrapped_key AS adminWrappedKey, parent_wrapped_key AS parentWrappedKey,
    parent_wrap_iv AS parentWrapIv, password_hash FROM cloud_folders WHERE id = ? AND deleted_at IS NULL`).bind(id).first();
  if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
  return folder;
}

async function ensureValidFolderMove(env, folderId, parentId) {
  let current = parentId;
  let guard = 0;
  while (current && guard++ < 100) {
    if (Number(current) === Number(folderId)) throw new HttpError(400, "フォルダを自分自身または配下へ移動できません。");
    const folder = await env.DB.prepare("SELECT parent_id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) throw new HttpError(404, "移動先フォルダが見つかりません。");
    current = folder.parent_id;
  }
  if (guard >= 100) throw new HttpError(400, "フォルダ階層を確認してください。");
}

async function requireFolderAccess(env, folderId, session) {
  if (session.role === "admin") return true;
  if (session.role === "member") {
    const scope = await requireMemberFolderScope(env, folderId, session);
    let current = folderId;
    let guard = 0;
    const now = Math.floor(Date.now() / 1000);
    while (current && guard++ < 100) {
      const folder = await env.DB.prepare("SELECT id, parent_id, password_hash FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
      if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
      if (Number(folder.id) === scope.rootFolderId) return true;
      if (folder.password_hash) {
        const unlocked = await env.DB.prepare("SELECT 1 AS ok FROM cloud_folder_unlocks WHERE session_id = ? AND folder_id = ? AND expires_at > ?")
          .bind(session.sessionId, folder.id, now).first();
        if (!unlocked) throw new HttpError(423, "フォルダのロックを解除してください。");
      }
      current = folder.parent_id;
    }
    throw new HttpError(403, "このフォルダへアクセスする権限がありません。");
  }
  let current = folderId;
  let guard = 0;
  let protectedFolderUnlocked = false;
  const now = Math.floor(Date.now() / 1000);
  while (current && guard++ < 30) {
    const folder = await env.DB.prepare("SELECT id, parent_id, password_hash FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
    if (folder.password_hash) {
      protectedFolderUnlocked = true;
      const unlocked = await env.DB.prepare("SELECT 1 AS ok FROM cloud_folder_unlocks WHERE session_id = ? AND folder_id = ? AND expires_at > ?").bind(session.sessionId, folder.id, now).first();
      if (!unlocked) throw new HttpError(423, "フォルダのロックを解除してください。");
    }
    current = folder.parent_id;
  }
  return protectedFolderUnlocked;
}

function normalizeMemberFolderScopes(value) {
  if (!Array.isArray(value) || !value.length || value.length > 16) return null;
  const ids = new Set(), roots = new Set(), scopes = [];
  for (const item of value) {
    if (typeof item?.serviceLinkId !== "string" || !item.serviceLinkId || item.serviceLinkId.length > 128
      || !Number.isSafeInteger(item.rootFolderId) || item.rootFolderId <= 0
      || ids.has(item.serviceLinkId) || roots.has(item.rootFolderId)) return null;
    ids.add(item.serviceLinkId); roots.add(item.rootFolderId);
    scopes.push({ serviceLinkId: item.serviceLinkId, rootFolderId: item.rootFolderId });
  }
  return scopes.sort((a, b) => a.rootFolderId - b.rootFolderId);
}

function memberFolderScopes(session) {
  return session.folderScopes || [{ serviceLinkId: session.serviceLinkId, rootFolderId: Number(session.rootFolderId) }];
}

async function requireMemberFolderScope(env, folderId, session) {
  if (!session.rootFolderId) throw new HttpError(403, "利用できるT-Cloudフォルダが設定されていません。");
  const scopes = memberFolderScopes(session);
  let current = folderId, depth = 0;
  while (current && depth++ < 100) {
    const folder = await env.DB.prepare("SELECT id, parent_id FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) break;
    const scope = scopes.find((item) => item.rootFolderId === Number(folder.id));
    if (scope) return scope;
    current = folder.parent_id;
  }
  throw new HttpError(403, "このフォルダへアクセスする権限がありません。");
}

async function requireMemberListingScope(env, folderId, session) {
  if (!session.rootFolderId) throw new HttpError(403, "利用できるT-Cloudフォルダが設定されていません。");
  const scopes = memberFolderScopes(session);
  // Match the two existing walks: the nearest assigned root must be reached
  // within 100 folders, and every protected descendant must be unlocked.
  const { results } = await env.DB.prepare(`WITH RECURSIVE
    allowed_roots(id) AS (VALUES ${scopes.map(() => "(?)").join(",")}),
    listing_access(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM cloud_folders WHERE id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT parent.id, parent.parent_id, child.depth + 1
      FROM cloud_folders parent JOIN listing_access child ON parent.id = child.parent_id
      WHERE parent.deleted_at IS NULL AND child.depth < 99
        AND NOT EXISTS(SELECT 1 FROM allowed_roots WHERE id = child.id)
    )
    SELECT f.id, f.password_hash IS NOT NULL AS isProtected,
      EXISTS(SELECT 1 FROM cloud_folder_unlocks unlock WHERE unlock.folder_id = f.id
        AND unlock.session_id = ? AND unlock.expires_at > ?) AS isUnlocked
    FROM listing_access access JOIN cloud_folders f ON f.id = access.id ORDER BY access.depth ASC`)
    .bind(...scopes.map(scope => scope.rootFolderId), folderId, session.sessionId, Math.floor(Date.now() / 1000)).all();
  const chain = results || [];
  const scope = scopes.find(item => Number(item.rootFolderId) === Number(chain.at(-1)?.id));
  if (!scope) throw new HttpError(403, "このフォルダへアクセスする権限がありません。");
  if (chain.slice(0, -1).some(folder => folder.isProtected && !folder.isUnlocked)) {
    throw new HttpError(423, "フォルダのロックを解除してください。");
  }
  return scope;
}

// Both endpoints must belong to the authenticated session's fixed scope.
// Assigned roots themselves remain immovable; folder/PW access is also checked
// by the update handlers before any mutation.
async function requireMemberMoveScope(env, sourceId, destinationId, session, movingFolder = false) {
  if (session.role !== "member") return;
  const source = await requireMemberFolderScope(env, sourceId, session);
  await requireMemberFolderScope(env, destinationId, session);
  if (movingFolder && Number(sourceId) === source.rootFolderId) {
    throw new HttpError(403, "割り当てられた親フォルダ自体は移動できません。");
  }
}

async function requireShareFolderAccess(env, session, folderIds) {
  if (session.role === "admin") return true;
  const uniqueFolderIds = [...new Set(folderIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!uniqueFolderIds.length) throw new HttpError(403, "PWで解除したフォルダ内のデータだけ共有できます。");
  for (const folderId of uniqueFolderIds) {
    const unlocked = await requireFolderAccess(env, folderId, session);
    if (!unlocked) throw new HttpError(403, "PWで解除したフォルダ内のデータだけ共有できます。");
  }
  return true;
}

async function unlockedMoveScopeId(env, folderId, session) {
  if (!folderId) throw new HttpError(403, "PWで解除したフォルダ内だけ移動できます。");
  await requireFolderAccess(env, folderId, session);
  let current = folderId;
  let outermostProtectedId = null;
  let guard = 0;
  while (current && guard++ < 30) {
    const folder = await env.DB.prepare("SELECT id, parent_id, password_hash FROM cloud_folders WHERE id = ? AND deleted_at IS NULL").bind(current).first();
    if (!folder) throw new HttpError(404, "フォルダが見つかりません。");
    if (folder.password_hash) outermostProtectedId = Number(folder.id);
    current = folder.parent_id;
  }
  if (!outermostProtectedId) throw new HttpError(403, "PWで解除したフォルダ内だけ移動できます。");
  return outermostProtectedId;
}

async function requireSameUnlockedMoveScope(env, sourceFolderId, destinationFolderId, session, movingFolder) {
  if (session.role === "admin") return true;
  if (!destinationFolderId) throw new HttpError(403, "副管理者はCloud Storageの最上位へ移動できません。");
  const sourceScope = await unlockedMoveScopeId(env, sourceFolderId, session);
  const destinationScope = await unlockedMoveScopeId(env, destinationFolderId, session);
  if (sourceScope !== destinationScope) throw new HttpError(403, "同じPW解除済みフォルダの配下だけ移動できます。");
  if (movingFolder && Number(sourceFolderId) === sourceScope) throw new HttpError(403, "PWで保護された最上位フォルダ自体は移動できません。");
  return true;
}

async function rememberFolderUnlock(env, session, folderId) {
  const expiresAt = Math.floor(Date.now() / 1000) + 2592000;
  await env.DB.prepare(`INSERT INTO cloud_folder_unlocks (session_id, folder_id, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(session_id, folder_id) DO UPDATE SET expires_at = excluded.expires_at`).bind(session.sessionId, folderId, expiresAt).run();
}

async function breadcrumbs(env, folderId, session) {
  const memberRootId = session.role === "member" ? (await requireMemberFolderScope(env, folderId, session)).rootFolderId : null;
  if (!folderId) return [];
  const { results } = await breadcrumbStatement(env, folderId, session, memberRootId).all();
  return mapBreadcrumbs(results || [], session, memberRootId);
}

function breadcrumbStatement(env, folderId, session, memberRootId) {
  // Preserve the existing 20-level bound and stop at the assigned member root.
  // One recursive read replaces one DB round trip for each ancestor.
  return env.DB.prepare(`WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM cloud_folders WHERE id = ? AND deleted_at IS NULL
      UNION ALL
      SELECT parent.id, parent.parent_id, child.depth + 1
      FROM cloud_folders parent JOIN ancestors child ON parent.id = child.parent_id
      WHERE parent.deleted_at IS NULL AND child.depth < 19
        AND (? IS NULL OR child.id != ?)
    )
    SELECT f.id, f.parent_id AS parentId, f.name, f.crypto_version AS cryptoVersion,
      f.encrypted_name AS encryptedName, f.name_iv AS nameIv, f.password_salt AS passwordSalt,
      f.password_wrapped_key AS passwordWrappedKey, f.password_wrap_iv AS passwordWrapIv,
      f.admin_wrapped_key AS adminWrappedKey, f.parent_wrapped_key AS parentWrappedKey,
      f.parent_wrap_iv AS parentWrapIv, f.password_hash IS NOT NULL AS isProtected,
      EXISTS(SELECT 1 FROM cloud_folder_unlocks unlock WHERE unlock.folder_id = f.id AND unlock.session_id = ? AND unlock.expires_at > ?) AS isUnlocked
    FROM ancestors a JOIN cloud_folders f ON f.id = a.id ORDER BY a.depth DESC`)
    .bind(folderId, memberRootId, memberRootId, session.sessionId, Math.floor(Date.now() / 1000));
}

function mapBreadcrumbs(results, session, memberRootId) {
  return results.map((folder) => ({
    id: folder.id,
    parentId: session.role === "member" && Number(folder.id) === memberRootId ? null : folder.parentId,
    name: folder.name,
    cryptoVersion: folder.cryptoVersion,
    encryptedName: folder.encryptedName,
    nameIv: folder.nameIv,
    passwordSalt: folder.passwordSalt,
    passwordWrappedKey: folder.passwordWrappedKey,
    passwordWrapIv: folder.passwordWrapIv,
    adminWrappedKey: folder.adminWrappedKey,
    parentWrappedKey: folder.parentWrappedKey,
    parentWrapIv: folder.parentWrapIv,
    isProtected: Boolean(folder.isProtected),
    isUnlocked: session.role === "admin"
      || (session.role === "member" && Number(folder.id) === memberRootId)
      ? true
      : Boolean(folder.isUnlocked),
    adminAccess: session.role === "admin"
  }));
}

async function contentForRequest(request,env,current) {
  const version=new URL(request.url).searchParams.get('contentVersion');
  if(!version)return current;
  if(!/^[a-f0-9]{64}$/.test(version))throw new HttpError(400,'ファイル内容の版を確認してください。');
  if(await fileContentVersion(current)===version)return current;
  if(!await env.DB.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cloud_file_versions'").first())
    throw new HttpError(409,'ファイルの内容が更新されました。最新の状態を読み込み直してください。');
  const candidates=await env.DB.prepare(`WITH RECURSIVE lineage(candidate_id,source_id,depth) AS (
      SELECT file_id,source_file_id,0 FROM cloud_file_versions WHERE content_version=?
      UNION ALL SELECT l.candidate_id,v.source_file_id,l.depth+1 FROM lineage l JOIN cloud_file_versions v ON v.file_id=l.source_id WHERE l.depth<100
    ) SELECT f.* FROM cloud_file_versions v JOIN cloud_files f ON f.id=v.file_id
      WHERE v.content_version=? AND f.status='ready' AND f.purge_id IS NULL
      AND EXISTS(SELECT 1 FROM lineage WHERE candidate_id=f.id AND source_id=?) ORDER BY f.id DESC LIMIT 200`)
    .bind(version,version,current.id).all();
  for(const file of candidates.results||[])if(await fileContentVersion(file)===version)return file;
  throw new HttpError(409,'ファイル内容の指定した版を取得できません。最新の状態を読み込み直してください。');
}
async function versionListedFiles(rows) {
  return Promise.all(rows.map(async({_contentKey,...file})=>({...file,contentVersion:await fileContentVersion({object_key:_contentKey})})));
}
async function mapFile(file) {
  return {
    contentVersion: await fileContentVersion(file),
    id: file.id, folderId: file.folder_id, name: file.display_name || file.original_name,
    mimeType: file.display_mime_type || file.mime_type,
    mediaKind: file.display_media_kind || file.media_kind, sizeBytes: file.size_bytes,
    displayMetadataVersion: Number(file.display_metadata_version || 0),
    displayLastModified: Number(file.display_last_modified || 0),
    displayDurationSeconds: Number(file.display_duration_seconds || 0),
    cryptoVersion: file.crypto_version, encryptedMetadata: file.encrypted_metadata,
    metadataIv: file.metadata_iv, wrappedFileKey: file.wrapped_file_key, fileKeyIv: file.file_key_iv,
    encryptedSizeBytes: file.encrypted_size_bytes, chunkSizeBytes: file.chunk_size_bytes,
    chunkCount: file.chunk_count,
    hasThumbnail: Boolean(file.thumbnail_key),
    hasDisplayThumbnail: false, createdAt: file.created_at, updatedAt: file.updated_at,
    deletedAt: file.deleted_at
  };
}

function objectResponse(object, disposition, filename, contentType, rangeRequested = false) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", contentType || headers.get("Content-Type") || "application/octet-stream");
  headers.set("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, no-store");
  headers.set("ETag", object.httpEtag);
  if (rangeRequested && object.range) {
    const offset = Number(object.range.offset || 0);
    const length = Number(object.range.length || object.size);
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}

async function recordFailedLogin(env, fingerprint, attempt, now) {
  const inWindow = attempt && now - Number(attempt.first_failed_at) <= LOGIN_WINDOW_SECONDS;
  const failedCount = inWindow ? Number(attempt.failed_count) + 1 : 1;
  const firstFailedAt = inWindow ? Number(attempt.first_failed_at) : now;
  const lockedUntil = failedCount >= LOGIN_LIMIT ? now + LOGIN_WINDOW_SECONDS : null;
  await env.DB.prepare(`INSERT INTO cloud_login_attempts (fingerprint, failed_count, first_failed_at, locked_until)
    VALUES (?, ?, ?, ?) ON CONFLICT(fingerprint) DO UPDATE SET failed_count = excluded.failed_count,
    first_failed_at = excluded.first_failed_at, locked_until = excluded.locked_until`).bind(fingerprint, failedCount, firstFailedAt, lockedUntil).run();
}

async function requestFingerprint(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  return sha256Base64Url(`${ip}:${env.LOGIN_FINGERPRINT_SECRET || env.SESSION_SECRET}`);
}

async function createSessionToken(session, maxAge, env) {
  requireSessionSecret(env.SESSION_SECRET, HttpError);
  const payload = { ...session, ...passwordLifetimeClaims(session), exp: session.exp ?? sessionExpiresAt(Math.floor(Date.now() / 1000), sessionPolicyForAuthMethod(env, session.authMethod, maxAge)), version: String(env.SESSION_VERSION || "1") };
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  return `${encoded}.${await sign(encoded, env.SESSION_SECRET)}`;
}

async function refreshAuthenticatedSession(request, response, env, url, path) {
  if (["/api/login", "/api/password-login-audit", "/api/passkey/handoff", "/api/logout", "/api/auth-mode", "/api/app-version"].includes(path)
    || path.startsWith("/api/public/")) return response;
  // Only successful foreground app operations count. Session/config/version,
  // maintenance, static assets and hidden-tab polling never renew a passkey.
  if (!response.ok || request.headers.get("X-TCloud-Activity") !== "foreground"
    || !(/^\/api\/(items|favorites|folders|files|uploads|shares)(\/|$)/.test(path))) return response;
  const session = authorizedSessions.get(request);
  if (!session || session.authMethod !== "passkey" || session.exp <= Math.floor(Date.now() / 1000)
    || String(session.version) !== String(env.SESSION_VERSION || "1") || String(env.PASSKEY_ENABLED || "true") !== "true") {
    throw new HttpError(401, "ログインし直してください。");
  }
  assertSessionContext(request, session);
  // Preserve the final local root check; Security's touch rechecks all live links.
  for (const root of new Set(session.folderScopes?.map(scope => scope.rootFolderId) || (session.rootFolderId ? [session.rootFolderId] : []))) {
    await requireFolder(env, root);
  }
  const policy = cloudSessionPolicy(env, session.authMethod, session.role);
  const renewed = await cloudPasskeySession(env, session, "touch", policy.ttlSeconds);
  if (!renewed.valid) throw new HttpError(401, "ログインし直してください。");
  const token = await createSessionToken({ ...session, folderScopes: undefined, exp: renewed.expiresAt }, policy.ttlSeconds, env);
  const headers = new Headers(response.headers);
  headers.set("Set-Cookie", sessionCookie(token, policy, url.protocol === "https:"));
  headers.set("X-TCloud-Session", session.sessionId);
  headers.set("X-TCloud-Session-Expires", String(renewed.expiresAt));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function readSignedSession(request, env) {
  try {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token || !isValidSessionSecret(env.SESSION_SECRET)) return null;
    const [encoded, signature] = token.split(".");
    if (!encoded || !signature || !(await constantTimeText(signature, await sign(encoded, env.SESSION_SECRET)))) return null;
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded)));
  } catch { return null; }
}

async function readSession(request, env) {
  try {
    const payload = await readSignedSession(request, env);
    if (payload?.authMethod !== "passkey" || !validSessionLifetime(payload)) return null;
    if (String(env.PASSKEY_ENABLED || "true") !== "true" || !payload.sessionId) return null;
    if (payload.exp <= Math.floor(Date.now() / 1000) || String(payload.version) !== String(env.SESSION_VERSION || "1")) return null;
    const account = payload.role === "member" ? PASSKEY_MEMBER_ACCOUNT : ACCOUNTS.find((item) => item.role === payload.role);
    if (!account) return null;
    if (payload.authMethod === "passkey") {
      if (payload.serviceAccountId === "admin") {
        if (payload.role !== "admin" || payload.rootFolderId != null) return null;
      } else if (payload.serviceAccountId === "folder-member") {
        if (payload.role !== "member" || !optionalId(payload.rootFolderId)) return null;
      } else return null;
      if (payload.rootFolderId != null) await requireFolder(env, Number(payload.rootFolderId));
    } else if (payload.role === "member") return null;
    let folderScopes = null;
    const trackedSession = await cloudPasskeySession(env, payload, "read");
    if (trackedSession?.valid !== true) return null;
    if (payload.cloudScopeId != null) {
      if (payload.authMethod !== "passkey" || payload.role !== "member" || String(env.PASSKEY_ENABLED || "true") !== "true") return null;
      const result = trackedSession;
      folderScopes = normalizeMemberFolderScopes(result?.folderScopes);
      if (result?.valid !== true || !folderScopes || folderScopes[0].serviceLinkId !== payload.serviceLinkId || folderScopes[0].rootFolderId !== Number(payload.rootFolderId)) return null;
    } else if (payload.folderScopes != null) return null;
    if (folderScopes) for (const scope of folderScopes) await requireFolder(env, scope.rootFolderId);
    const session = {
      role: account.role,
      label: payload.authMethod === "passkey" ? payload.label || account.label : account.label,
      canUpload: account.canUpload,
      canDelete: account.canDelete,
      canTrashUnlockedFiles: account.canTrashUnlockedFiles,
      canEditFiles: account.canEditFiles,
      canEditFolders: account.canEditFolders,
      canRenameUnlockedItems: account.canRenameUnlockedItems,
      canViewHistory: account.canViewHistory,
      canRequestDelete: account.canRequestDelete,
      canReviewDeletion: account.canReviewDeletion,
      sessionId: payload.sessionId || crypto.randomUUID(),
      loginId: payload.authMethod === "passkey" ? payload.loginId : configuredLoginId(env, account.role),
      credentialSalt: await accountCredentialSalt(env),
      identityId: payload.identityId || null,
      credentialId: payload.credentialId || null,
      serviceLinkId: payload.serviceLinkId || null,
      serviceAccountId: payload.serviceAccountId || null,
      passkeySessionEpoch: payload.passkeySessionEpoch || null,
      version: payload.version,
      authMethod: payload.authMethod || "password",
      startedAt: payload.startedAt || null,
      exp: Number(payload.exp),
      rootFolderId: payload.rootFolderId == null ? null : Number(payload.rootFolderId),
      ...(folderScopes ? { folderScopes, cloudScopeId: payload.cloudScopeId } : {})
    };
    authorizedSessions.set(request, session);
    return session;
  } catch { return null; }
}

async function verifyPassword(password, encodedHash) {
  try {
    const [algorithm, iterationsText, saltText, hashText] = String(encodedHash || "").trim().split("$");
    if (algorithm !== "pbkdf2-sha256") return false;
    const iterations = Number(iterationsText);
    if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 2000000) return false;
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const actual = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: base64UrlToBytes(saltText), iterations }, key, base64UrlToBytes(hashText).length * 8));
    return constantTimeBytes(actual, base64UrlToBytes(hashText));
  } catch { return false; }
}

async function hashPassword(password) {
  const iterations = 100000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
  return `pbkdf2-sha256$${iterations}$${bytesToBase64Url(salt)}$${bytesToBase64Url(bits)}`;
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: SESSION_ALGORITHM, hash: "SHA-256" }, false, ["sign"]);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign(SESSION_ALGORITHM, key, encoder.encode(value))));
}

async function sha256Base64Url(value) {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

async function audit(env, eventType, session, targetType, targetId, details = null) {
  await env.DB.prepare("INSERT INTO cloud_audit_logs (event_type, actor_role, target_type, target_id, details_json) VALUES (?, ?, ?, ?, ?)")
    .bind(eventType, session?.role || null, targetType, targetId, details ? JSON.stringify(details) : null).run();
}

function detectKind(mime, name) {
  if (mime.startsWith("image/") || /\.(jpe?g|png|gif|webp)$/i.test(name)) return "image";
  if (mime.startsWith("video/") || /\.(mp4|m4v|flv|mkv|mov|avi|webm|mpg|mpeg|mxf|gxf|lxf|3gp|ts|m2ts|mts)$/i.test(name)) return "video";
  if (mime.startsWith("audio/") || /\.(m4a|mp3|wav|aac|flac|ogg)$/i.test(name)) return "audio";
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|csv)$/i.test(name)) return "document";
  return "other";
}

function isBlockedFile(name, mime) {
  return /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|wsh|reg|apk|app|dmg|pkg)$/i.test(name)
    || ["application/x-msdownload", "application/x-sh", "application/x-executable"].includes(mime);
}

function validName(value) {
  const name = String(value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!name || name.length > 240 || name === "." || name === "..") throw new HttpError(400, "名前を確認してください。");
  return name;
}

function normalizeFolderPassword(value, required) {
  const password = String(value || "");
  if (!password && !required) return "";
  if (password.length < 4 || password.length > 128) throw new HttpError(400, "フォルダパスワードは4文字以上128文字以内で設定してください。");
  return password;
}

function normalizeFastDisplayMetadata(value, existingFile = null) {
  if (value == null || value === false) return null;
  if (!value || typeof value !== "object") throw new HttpError(400, "表示用情報を確認してください。");
  const signature = String(value.signature || "").toLowerCase();
  const mediaKind = String(value.mediaKind || "").toLowerCase();
  const allowedSignatures = {
    image: new Set(["jpeg", "png", "gif", "webp"]),
    audio: new Set(["wav", "ogg", "flac", "mpeg-audio"]),
    document: new Set(["pdf", "zip"])
  };
  const confirmedExisting = Number(existingFile?.display_metadata_version || 0) === 1
    && existingFile?.display_media_kind === mediaKind
    && mediaKind !== "video";
  if (!confirmedExisting && !allowedSignatures[mediaKind]?.has(signature)) {
    throw new HttpError(400, "動画または判定が曖昧な形式は、オンライン表示用の平文情報を保存できません。");
  }
  const name = validName(value.name);
  const mimeType = normalizeMime(value.mimeType);
  if (detectKind(mimeType, name) !== mediaKind || mediaKind === "video") {
    throw new HttpError(400, "表示用情報の形式を確認してください。");
  }
  const lastModified = Number(value.lastModified || 0);
  const durationSeconds = Number(value.durationSeconds || 0);
  return {
    name,
    mimeType,
    mediaKind,
    lastModified: Number.isSafeInteger(lastModified) && lastModified > 0 ? lastModified : null,
    durationSeconds: Number.isSafeInteger(durationSeconds) && durationSeconds > 0 ? durationSeconds : null
  };
}

function normalizeEncryptedFolder(body, passwordRequired = true) {
  const encrypted = {
    encryptedName: validCryptoText(body.encryptedName, 2048, "フォルダ名"),
    nameIv: validCryptoText(body.nameIv, 64, "フォルダ名IV"),
    adminWrappedKey: validCryptoText(body.adminWrappedKey, 2048, "管理者用フォルダ鍵"),
    passwordSalt: null,
    passwordWrappedKey: null,
    passwordWrapIv: null,
    authProof: null
  };
  const hasPasswordPackage = Boolean(body.authProof || body.passwordSalt || body.passwordWrappedKey || body.passwordWrapIv);
  if (passwordRequired || hasPasswordPackage) {
    encrypted.passwordSalt = validCryptoText(body.passwordSalt, 128, "フォルダSalt");
    encrypted.passwordWrappedKey = validCryptoText(body.passwordWrappedKey, 512, "フォルダ鍵");
    encrypted.passwordWrapIv = validCryptoText(body.passwordWrapIv, 64, "フォルダ鍵IV");
    encrypted.authProof = validCryptoText(body.authProof, 256, "フォルダ認証");
  }
  return encrypted;
}

function normalizeParentWrappedFolder(body, required) {
  if (!required) return { parentWrappedKey: null, parentWrapIv: null };
  return {
    parentWrappedKey: validCryptoText(body.parentWrappedKey, 512, "親フォルダ用の鍵"),
    parentWrapIv: validCryptoText(body.parentWrapIv, 64, "親フォルダ用の鍵IV")
  };
}

function normalizeEncryptedFile(body, sizeBytes) {
  const chunkSizeBytes = Number(body.chunkSizeBytes);
  const chunkCount = Number(body.chunkCount);
  const encryptedSizeBytes = Number(body.encryptedSizeBytes);
  const expectedChunks = Math.ceil(sizeBytes / chunkSizeBytes);
  const validChunkSize = Number.isSafeInteger(chunkSizeBytes)
    && chunkSizeBytes >= MIN_MULTIPART_CHUNK_BYTES
    && chunkSizeBytes <= MAX_MULTIPART_CHUNK_BYTES
    && chunkSizeBytes % MIN_MULTIPART_CHUNK_BYTES === 0;
  if (!validChunkSize || chunkCount !== expectedChunks || chunkCount < 1 || chunkCount > MAX_MULTIPART_PARTS
    || encryptedSizeBytes !== sizeBytes + chunkCount * 32) {
    throw new HttpError(400, "暗号化ファイルの分割情報を確認してください。");
  }
  return {
    encryptedMetadata: validCryptoText(body.encryptedMetadata, 4096, "ファイル情報"),
    metadataIv: validCryptoText(body.metadataIv, 64, "ファイル情報IV"),
    wrappedFileKey: validCryptoText(body.wrappedFileKey, 512, "ファイル鍵"),
    fileKeyIv: validCryptoText(body.fileKeyIv, 64, "ファイル鍵IV"),
    encryptedSizeBytes,
    chunkSizeBytes,
    chunkCount
  };
}

function normalizeMime(value) {
  const mime = String(value || "application/octet-stream").trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime) ? mime : "application/octet-stream";
}

function normalizeText(value, maxLength) { return String(value || "").trim().slice(0, maxLength); }
function normalizeShareToken(value) {
  const token = String(value || "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(400, "共有URLを確認してください。");
  return token;
}
function normalizeMetadataPrecondition(body) {
  return {
    expectedEncryptedMetadata: validCryptoText(body?.expectedEncryptedMetadata, 4096, "更新前のファイル情報"),
    expectedMetadataIv: validCryptoText(body?.expectedMetadataIv, 64, "更新前のファイル情報IV")
  };
}

function validCryptoText(value, maxLength, label) {
  const text = String(value || "");
  if (!text || text.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(text)) throw new HttpError(400, `${label}の暗号化情報を確認してください。`);
  return text;
}
function validateRsaPublicJwk(value) {
  if (!value || typeof value !== "object" || value.kty !== "RSA" || value.alg !== "RSA-OAEP-256" || value.ext !== true) {
    throw new HttpError(400, "公開鍵の形式を確認してください。");
  }
  const n = validCryptoText(value.n, 2048, "公開鍵");
  const e = validCryptoText(value.e, 32, "公開鍵");
  return { kty: "RSA", alg: "RSA-OAEP-256", ext: true, key_ops: ["encrypt"], n, e };
}
function optionalId(value) { const id = Number(value); return Number.isInteger(id) && id > 0 ? id : null; }
function publicSession(session, env) { return { webTransferV2: env?.WEB_TRANSFER_V2 === "true", identityId: session.identityId || null, credentialId: session.credentialId || null, sessionVersion: session.version || null, passkeySessionEpoch: session.passkeySessionEpoch || null, cloudScopeId: session.cloudScopeId || null, role: session.role, accountName: accountDisplayName({ service: "cloud", identityId: session.identityId, accountId: session.serviceAccountId || session.role, role: session.role }, session.label), loginId: session.loginId, credentialSalt: session.credentialSalt, sessionCacheId: session.sessionId, expiresAt: session.exp, authMethod: session.authMethod || "password", ...(session.folderScopes ? { folderScopes: session.folderScopes } : {}), rootFolderId: session.rootFolderId || null, serviceLinkId: session.serviceLinkId || null, serviceAccountId: session.serviceAccountId || session.role, canUpload: session.canUpload, canDelete: session.canDelete, canTrashUnlockedFiles: session.canTrashUnlockedFiles, canEditFiles: session.canEditFiles, canEditFolders: session.canEditFolders, canRenameUnlockedItems: session.canRenameUnlockedItems, canViewHistory: session.canViewHistory, canRequestDelete: session.canRequestDelete, canReviewDeletion: session.canReviewDeletion }; }
function configuredLoginId(env, role) {
  const roleSpecific = role === "admin" ? env.ADMIN_LOGIN_ID : env.SUBADMIN_LOGIN_ID;
  return String(roleSpecific || env.LOGIN_ID || "").trim().toLowerCase();
}
async function accountCredentialSalt(env) {
  const credentialIdentity = String(env.ACCOUNT_KDF_ID || env.LOGIN_ID || "").trim().toLowerCase();
  if (!credentialIdentity || credentialIdentity.length > 254) throw new HttpError(503, "Cloud Storageの暗号化認証設定が完了していません。");
  const context = "T-ROOM Cloud Storage account key v1|tanaka-note.com|";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${context}${credentialIdentity}`)));
  return bytesToBase64Url(digest.slice(0, 16));
}
function sessionMaxAge(env, role) {
  const configured = role === "subadmin" ? env.SUBADMIN_SESSION_TTL_SECONDS : env.SESSION_TTL_SECONDS;
  return clampNumber(configured, 3600, 43200, 43200);
}
function cloudSessionVersion(env) { return String(env.SESSION_VERSION || "1"); }
function cloudSessionPolicy(env, authMethod, role) { return cloudSessionPolicyForAuthMethod(env, authMethod, sessionMaxAge(env, role)); }

async function cloudPasskeySession(env, session, action, ttlSeconds = undefined) {
  try {
    return await env.SECURITY.cloudPasskeySession({ service: "cloud", action,
      sessionIdHash: await sign(session.sessionId, env.AUDIT_IP_SALT || env.SESSION_SECRET),
      identityId: session.identityId, credentialId: session.credentialId,
      serviceLinkId: session.serviceLinkId, serviceAccountId: session.serviceAccountId,
      cloudRootFolderId: session.rootFolderId, cloudScopeId: session.cloudScopeId, sessionEpoch: session.passkeySessionEpoch,
      role: session.role, sessionVersion: session.version, expiresAt: session.exp,
      startedAt: session.startedAt, ttlSeconds });
  } catch { return { valid: false }; }
}
function requireAdmin(session) { if (session.role !== "admin") throw new HttpError(403, "この操作は管理者のみ行えます。"); }
function requireShareCreation(session) { if (!["admin", "subadmin"].includes(session.role)) throw new HttpError(403, "共有URLを発行できません。"); }
function requireUpload(session) { if (!session.canUpload) throw new HttpError(403, "副管理者はアップロードできません。"); }
function requireUploadOwnership(session, file) {
  if(file.created_by.startsWith('windows:')) {
    if(file.created_by!=='windows:'+session.windowsDeviceId)throw new HttpError(403,"別端末のアップロードは操作できません。");
    return;
  }
  if(session.role!=="admin"&&file.created_by!==session.role)throw new HttpError(403,"別アカウントの処理途中アップロードは操作できません。");
}
function requireDelete(session) { if (!session.canDelete) throw new HttpError(403, "副管理者は削除できません。"); }
function requireFileEdit(session) { if (!session.canEditFiles && !session.canRenameUnlockedItems) throw new HttpError(403, "既存ファイルの情報を変更できません。"); }
function requireFolderEdit(session) { if (!session.canEditFolders && !session.canRenameUnlockedItems) throw new HttpError(403, "フォルダ情報を変更できません。"); }
function requireHistory(session) { if (!session.canViewHistory) throw new HttpError(403, "アップロード履歴は管理者のみ確認できます。"); }
function requireDeletionRequest(session) { if (!session.canRequestDelete) throw new HttpError(403, "削除申請は副管理者のみ行えます。"); }
function requireDeletionReview(session) { if (!session.canReviewDeletion) throw new HttpError(403, "削除申請の確認は管理者のみ行えます。"); }
function requireTrashVisibility(session, file) { if (file.deleted_at && !session.canDelete) throw new HttpError(404, "ファイルが見つかりません。"); }
function sameOrigin(request, url) { return !request.headers.get("Origin") || request.headers.get("Origin") === url.origin; }
function validMutationRequest(request, url) { return sameOrigin(request, url) && (request.headers.get("Content-Type") || "").toLowerCase() !== "application/x-www-form-urlencoded"; }
function sessionCookie(token, policy, secure) { return sessionCookieValue(SESSION_COOKIE, token, BASE_PATH, policy, secure); }
function clearCookie(secure) { return `${SESSION_COOKIE}=; Path=${BASE_PATH}; Max-Age=0; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`; }
function shareSessionCookie(token, maxAge, secure) { return `${SHARE_SESSION_COOKIE}=${token}; Path=${BASE_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`; }
function readCookie(request, name) { const match = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)); return match ? match[1] : ""; }
function bytesToBase64Url(bytes) { let text = ""; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""); }
function base64UrlToBytes(text) { const base64 = String(text).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(text).length / 4) * 4, "="); return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)); }
function constantTimeBytes(a, b) { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]; return diff === 0; }
async function constantTimeText(a, b) { return constantTimeBytes(encoder.encode(a), encoder.encode(b)); }
function clampNumber(value, min, max, fallback) { const number = Number(value); return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback; }

async function readJson(request, maxBytes) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > maxBytes) throw new HttpError(413, "送信内容が大きすぎます。");
  try { return await request.json(); } catch { throw new HttpError(400, "送信内容を確認してください。"); }
}

function json(value, status = 200, extraHeaders) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(value), { status, headers });
}

function secureResponse(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob: https://*.cloudflarestream.com https://*.videodelivery.net; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://*.cloudflarestream.com https://*.videodelivery.net; frame-src https://*.cloudflarestream.com https://*.videodelivery.net; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
