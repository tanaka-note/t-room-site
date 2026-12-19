# D1バックアップと監査履歴の保管

通常の利用画面に案内・進捗・通知を追加せず、サーバー側で定期保存する。管理はT-Cloudの既存`Backup-data`（folder ID 2850、名称変更可）に限定した管理者と正当なフォルダ閲覧権限を持つ一般ユーザーに共通の読み取り専用表示で行う。公開HTTP API、共有、移動、削除、復元操作は提供しない。

## 対象と保持

- 専用Worker `t-room-backup` の `D1BackupWorkflow` が本番9 D1を定期保存する。Portfolio / Cloud / Security / Billing / Payments / Inventory / Calendar / Householdは03:40 JSTのCron、日記D1は既存の03:25 JSTから、DBごとに独立したWorkflowを起動する。開始は30秒ずつずらす。Calendarのローカル利用は対象外。
- 学習記録は同じ03:40 JSTの定期バックアップに含める。専用D1の学習記録とアカウント状態を日次30・月次12世代で保存し、隔離復元ではアカウントを無効化する。初回の順序は[学習記録の運用手順](../study-log-worker/README.md#初回公開とバックアップ)に従う。
- Portfolio（資産運用報告）は他サービスD1と同じ `40 18 * * *`（毎日03:40 JST）のscheduled呼び出しで起動する。独立したCronは追加しない。`portfolio-db` のアカウント状態、報告設定とrevision、日付別評価額・更新時刻・銘柄内訳、訂正前後の履歴・保存IDを全て対象にする。保存先は既存の非公開R2の `d1/portfolio/v3/daily/` と `monthly/`、保持は日次30・月次12世代。手動JSON出力・旧静的ページとは独立し、動的ページの更新が対象になる。Backup-dataには「資産運用報告」として保存世代・成否を表示する。新規のSecretやパスキーは収集せず、新旧両形式の隔離復元では両アカウントを無効化しsession versionを進める。
- Householdの端末側暗号化対応後は、家計の暗号文と `household_crypto_config/vaults/grants` の暗号化済み鍵情報を同じD1 snapshotへ保存する。復号鍵・PRFは取得しない。鍵IDと復旧用envelopeを保持し、Securityの別時点の保存に家計鍵の正本を依存させない。0006の旧平文v2/v3バックアップは旧schemaで隔離復元し、内容照合後に0007を適用する。暗号文の保存成功と、管理者の端末で復旧鍵を解除して実際に復号できることは別に検証する。移行中・過去世代の平文残存と公開手順は[家計簿README](../household-worker/README.md#移行公開手順)に従う。
- Householdは専用D1のアカウント状態・現行世代/revision・家計record（保持中の旧世代を含む）・再送履歴を保存し、Backup-dataへ「家計簿」として表示する。手動JSON出力とは別の定期保存。Secret・Cookie・パスキーは収集せず、隔離復元ではアカウントを無効化してsession versionを進める。通常保存は公式exportをストリーム処理するため、旧方式の合計10,000行・行JSON 8MiB制約には依存しない。
- ワークアウトの本番設定を追加した後は、同じ毎日03:40 JST枠で `workout-db` を保存する。固定snapshotにアカウント状態、暗号化済み実績・索引、revision・再送履歴、復旧に必要な暗号化済み鍵情報を含め、既存の非公開R2の `d1/workout/v3/` に保存する。共通の保持・読み戻し・隔離復元手順を適用する。
- 日次30世代・月次12世代。月次はその月の最初の成功分。同日・同月の正常世代は再実行で上書きしない。世代数で整理するため、障害が続けば暦上の30日・12か月より古い世代が残る。
- 対象のテーブル・列・既知schemaは`src/registry.js`を正本とする。未知のテーブル、対象テーブルの列変更、取得失敗は保存を停止して要確認にする。schema変更と同じPRで許可リスト・復元fixture・src/schema-guard.jsのmigration由来fingerprintを更新する。列だけでなくindex・trigger・制約を含むDDL差分も停止対象とし、D1内部table/migration管理tableは除外する。本番の既存DDLがmigrationと異なる場合も停止するので、初回公開前に読取専用で差分を確認し、内容を精査してから基準を更新する。
- JSON gzipに実際のschema SQL、想定migration、サービス・DB名、取得時刻、列・行・件数を含める。各DBの全対象行は一回の公式D1 exportの固定snapshotから取得する。export前後のschemaを検査し、途中のschema変更では公開しない。取得開始・完了・予定時刻を記録する。DB間、D1とR2写真の同時点の保証はない。
- 「T-Cloud D1」は管理情報、暗号化済み鍵情報、ゴミ箱の操作・完全削除の記録を保存する。隔離復元では完全削除済みキーの再利用防止と処理中の復元禁止を保持する。ゴミ箱の切替承認・実行リースは復元せず、初期値で停止する。R2のファイル本体、動画、サムネイルは複製しない。共有リンクと一時解除状態も自動復元対象にしない。
- AI ChatとDownloader利用集計は定期保存とBackup-dataの対象から除外する。既存2範囲の削除手順は[サービス終了手順](../docs/history/2026-11-19-downloader-ai-retirement.md#既存バックアップの削除)を参照。
- 体調管理の定期保存とBackup-dataへの表示は終了する。旧世代と復元仕様の参照先は[サービス終了の記録](../docs/history/2026-11-18-service-retirement.md)に記載する。
- Password hashやサービスの一時セッション、challenge、handoff、Downloaderの処理中ジョブ・一時ファイルは対象外。AIの利用実績と料金予約・再送状態は照合に必要なため保持するが、復旧時に処理を再実行しない。
- Windows HDD同期の端末認可・nonce・access token hash・認可世代は認証状態として自動データ復元の対象外とする。Windowsの追加DDLは既存baselineと分離した厳密なfingerprintで検査し、部分適用・未知のtrigger変更は拒否する。認証状態を失うサーバー復旧後は端末の初回登録が必要だが、既にHDDへ保存した平文本体は認証なしで利用できる。
- Windows用catalogも原本とは別の再構築可能な状態とする。0014のみ／0014+0015の追加DDLをそれぞれ厳密照合し、現行のCloud baseline 0013と併用する。隔離復元では原本の管理情報から新しい世代のcatalogを組み立て直し、Windows端末認可は復元しない。Securityの認可世代も復元後の失効済みIdentityを基準に作り直す。Windowsの追加fragment照合で未知のschema差分を無視しない。
- 日記D1は専用R2・03:25 JSTを維持し、写真処理と完全に独立する。写真の未処理・破損・R2障害はD1保存・検証・保持の成否に参加しない。写真本体は日記用R2に保存し、別バケットへの画像バックアップは廃止する。D1の成功だけで日記全体を復元可能と表示しない。

## D1 exportによる保存

通常のD1保存はREST export API (`output_format: polling`, `dump_options.no_schema: true`, 対象table許可リスト) を使う。export用Secretは専用Workerだけに設定する。API token・一時署名URL・SQL本文をログやWorkflowのstep結果へ返さない。元のSQLをR2や作業diskへ保存せず、SQLも実行しない。データ用INSERT・既知のprologueだけを厳格に解析し、`registry.js`の対象列へ射影する。日記は既存`BACKUP_TABLES`を利用する。Password hash、login ID、session、challenge等の既存除外は維持し、Worker Secrets・PRF・復号鍵を追加取得しない。

SQLはUTF-8のstreamとして読み、概ね1 MiBまたは1,000行でJSON gzip partへ分ける。全DB分の巨大JSONは作らず、ライブDBのページ分割SELECTも使わない。単一SQL文16 Mi文字、token 10,000個、単一行JSON 8 MiB、圧縮前後object16 MiB、最大20,000 partを安全停止条件とする。これは無制限の処理ではなく、巨大DBではWorkflowのCPU/subrequest/15分step制限も評価が必要。上限の単純緩和をしない。50,000監査行・旧8 MiB超の合成データと全12 DBの実workerd export構文で保存・隔離復元を検証する。本番の実行時間・CPU・最大メモリの測定は別に行う。

API・署名URL取得にはWorkers対応の`redirect: manual`を使い、3xxを含む非2xxは拒否する。API credentialを取得先へ転送しない。Nodeのfetch mockだけではWorkers非対応のredirect指定を見逃すため、実workerdのfetch・D1・R2による保存/リース/読戻し/保持と、API・取得先それぞれのリダイレクト拒否を合成データで回帰検証する。

新形式は共通D1が`d1/{service}/v3/daily/`・`monthly/`、日記D1が`v9/daily/`・`monthly/`。各JSON gzipはschema・DB名・migration・export bookmark・取得時刻・列・行数・part key/byte数/SHA-256を含むmanifest。本文partは同namespaceの`data/{一意ID}/`へcreate-only保存する。日次と月次は同じ検証済みpartを参照し、月次のために本文を再コピーしない。manifestだけの成功ではなく、本文partの読み戻し・SHA確認後に世代を公開する。中断後は既存の正常日次を検証し、未完の月次から再開する。同日・同月の正常世代は上書きしない。

保持は日次30・月次12。残すmanifestの内容と全partのHEADによるSHA metadata/サイズを確認してから、古いmanifestを削除する。partは残す全日次・月次からの参照を照合し、参照のない旧世代分だけを削除する。毎晩30世代の本文全量を読み直さない。実際の復元では各part本文を再hash検証する。旧v1/v2および日記v2〜v8と旧写真はこの整理対象に含めない。

DB単位のR2 CASリースを20分保持し、15分Workflow stepより長くする。公開・整理の各更新前に所有者と期限を確認する。期限切れの所有者は新所有者のリースを解除せず、期限切れ後は更新しない。Workflowは最大3試行（5分から指数待機）。保存・検証・成功監査の後だけ整理する。保存前に失敗した自身のpartは後処理するが、publish結果不明のpartは復旧点から参照されている可能性があるため消さず、孤立候補として運用確認する。

以前の方式は合計10,000行/8 MiB上限で、2026-10-26時点のT-Cloudを既に保存できなかった。互換用の旧capture/JSON readerは残すが、Workflow bindingを設定した通常Cronは新方式を使う。新方式でも未知schema・不正SQL・整数精度喪失・破損・保存失敗を成功扱いしない。schemaの変更と同じPRでregistry/schema guard/復元fixtureを更新する。

取得SQLはD1のcompound SELECT分岐数制限に合わせて5分岐以下の入れ子へ分け、単一SQL・全体上限の判定を維持する。全11サービスと日記について、実際のローカルworkerd/D1でもSQLの実行・schema照合・上限による本文抑止を検証する。本番bindingは使わない。

公式export中は対象DBの他のリクエストがブロックされるため夜間に実行する。公式の[export制約](https://developers.cloudflare.com/d1/best-practices/import-export-data/#known-limitations)と[WorkflowsのD1→R2例](https://developers.cloudflare.com/workflows/examples/backup-d1/)を参照。FTS等のvirtual tableはexport非対応なので、追加時に設計を再確認し、本番tableを削除して回避しない。Time Travelは並行した短期復旧手段として維持する。

### 初回切り替え（このPRのmerge・自動Diary公開より前）

1. 別途承認されたインフラ手順で、専用Workerに12 D1と`DIARY_BACKUP`、`D1_EXPORT_ACCOUNT_ID`、専用Secret `D1_EXPORT_API_TOKEN`、Workflow `t-room-d1-backup`を準備する。tokenは対象D1のexportに必要な最小権限だけを持たせ、Git・ログへ保存しない。通常のコード公開tokenや読み取り専用MCPの権限を広げない。
   - export APIには対象アカウントの **D1 Write** が必要。2026-11-02の本番API照合で、D1 ReadはDB metadata取得に成功してもexportは401/code 10000で拒否されることを確認した。専用tokenにはD1以外のWorker/R2/token管理権限を付けない。GETによる資格情報の確認だけで公開準備完了とせず、代表DBのWorkflow完了・保存物・成功監査まで確認する。exportは読取操作であり、本番データを変更・復元するAPIは実行しない。
2. `backup-worker`を専用手順で先に公開し、Workflowの実在・active version・binding・Secret名を読み戻す。新しいpublic route、workers.dev、写真R2本体へのbindingは追加しない。日記の既存バックアップR2とD1だけを追加する。
3. Diaryの`D1_BACKUPS`はこのWorkflowを参照する。Diary Actions公開は専用WorkerのWorkflow/Secret/日記bindingが未準備ならpreflightで停止する。日記D1のCronは03:25 JSTを維持する。DB migrationは不要。
4. 初回定期実行後、12 DBそれぞれのWorkflow完了・成功監査・manifest/part読戻し・既存世代維持を確認する。Cronのdispatch成功だけで完了としない。schema/内容hash/整合性は隔離復元で確認し、本番DBを巻き戻さない。日記写真のバックアップ・再検証は廃止済みで、D1の成否には含めない。
5. 問題時はDiaryを先に旧versionへ戻して旧D1 Cronへ戻し、その後専用Workerを戻す。新旧世代・part・写真・証明は削除しない。初回の実環境時間・利用量が想定を超える場合は増枠で押し切らず処理分割を見直す。

バックアップR2は既存の非公開構成・保存時暗号化を維持する。Securityの監査長期保管・Downloader一時R2の扱いは変更せず、バックアップ保管先を毎日再複製する機能は追加しない。

## 家計簿の旧平文バックアップの移行準備

`tools/household-archive.mjs` はCloudflare外の信頼できる復旧環境で使う、ネットワーク・削除機能を持たないNode専用helper。既存のT-Cloud管理者RSA公開鍵で、家計簿の旧v1/v2/v3世代と参照partをまとめてAES-GCM暗号化し、ランダムな一時鍵をRSA-OAEPで包む。暗号化の作成にはログイン・PRF・管理者秘密鍵は不要。公開鍵の指紋は現行Householdの復旧用公開鍵と照合する。秘密鍵・生の一時鍵をR2、ファイル、ログへ保存しない。

原本のgzip bytes・key・bucket・SHA-256 metadataを暗号化内容に保持し、AADとRSA labelでarchive ID・作成時刻・recipientを固定する。元objectのSHA検証、全世代の隔離DB復元、暗号化前後のメモリー内照合、アップロードした暗号文の読戻し照合はそれぞれ別の検証として扱う。暗号化コピーは既存世代と別の `d1/household/sealed/v1/` に作成し、既存の日次・月次一覧と通常の保持処理を変更しない。上限は原本合計8 MiB・1,000 objectで、安全停止を優先する。

`openHouseholdArchive(archive, privateKey)` は管理者の既存RSA秘密鍵CryptoKeyでのみ開く。`rehearseHouseholdArchive(objects)` は全世代を既存の隔離復元へ渡し、復旧したアカウントを無効のまま照合する。これらはT-Cloud/Householdの通常画面へ新しいログイン・復元操作を追加しない。実管理者鍵での開封確認前は `recipientPrivateKeyVerified=false` と記録し、原本を削除しない。このhelperに削除機能はなく、別途の原本整理でも現在のkey/ETag/参照集合の再照合が必要。

このコピー作成だけでは、既存平文世代の削除、通常Cronの全DB snapshotの外側暗号化、Time Travelの完了を意味しない。未移行の家計が現行DBに残る間は、以降の定期snapshotにも平文が含まれる。`householdHistoryStatus()` は現在の全家計の `crypto_version` を検査し、平文があれば履歴移行を完了扱いしない。最後の平文を除去した検証済み時刻と保持期間（Free 7日、Paid 30日、契約未確認なら上限30日）が揃ってから期限経過を判定する。Time Travelへの過去時点の復元は古い履歴を消去しない。履歴消去目的で本番DBをrestore/deleteしない。公式仕様は[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)を参照。

`node --use-env-proxy backup-worker/tools/check-household-history.mjs --state-file /secure/path/history-status.json` は既存のインフラ用認証でD1の世代metadataだけを読み、日時・件数だけをローカルへ記録する。最初に全家計の暗号化済みを観測した時刻から、上限30日を保守的に数える。平文の再出現・DB切替では開始時刻をリセットする。定期実行を追加するコマンドではなく、再確認時にも同じstate fileを使用する。期限経過の判定だけでR2原本の削除済み・管理者鍵での復元確認済みとは扱わない。

隔離復元は0005形式の旧Household v2も扱う。元の列・行を照合してから信頼済み0006/0007 migrationを適用し、後から追加されるアカウントも含めて無効化する。本番のcapture schemaや復元APIは変更しない。

## 日記の旧D1バックアップの暗号化

`tools/diary-archive.mjs` は、第一管理者の信頼済み端末から使う Node.js 24 用の移行・復元ツール。旧`daily/`・`monthly/`、`v8/`、`v9/`のD1世代を扱う。v3・v6の元の列で隔離SQLiteに復元できる。v9は日次と月次の目録から分割ファイルを照合し、同じ参照集合を一つのアーカイブに保存する。参照されない分割ファイルは棚卸し結果に記録する。

原本のgzip、キー、ETag、元のメタデータと検証用SHA-256を暗号化内容に保持する。記録済みのSHA-256があるファイルは照合する。古いファイルに記録がない場合は、一覧で固定したETagに条件付けて独立した2回の取得を行い、今回観測したSHA-256を照合する。結果は `recorded-sha256` と `repeated-source-read` で記録し、後者は作成時の状態を証明するものとは区別する。一つのアーカイブは原本合計8 MiB・1,000オブジェクトまで。

アーカイブごとのAES-256-GCM鍵を、既存の第一管理者の復旧用公開鍵で包む。公開鍵の指紋には信頼済みの日記ディレクトリに記録された `recoveryFingerprint` を使う。第一管理者が既存の復旧経路で端末内に解除した `CryptoKey` で実際に開封してから、復元済みと扱う。平文、秘密鍵、PRFは端末内だけで扱う。詳細は[日記の中央復旧](../docs/security/diary-encryption.md#復旧失効)を参照。

呼び出し元が、既存の認可を使ったR2互換の接続を渡す。`source.get(key, { onlyIf: { etagMatches } })` は独立したR2取得を行い、`body`、`size`、`etag`、`customMetadata` を返す。宛先は既存の非公開バックアップR2で、`put` の `etagDoesNotMatch: '*'` を条件付きで適用する。ツール側で接続や認証情報を生成しない。

1. 日記の旧D1ファイルを一覧し、`{ key, etag, size }` を `planDiaryArchives(source, inventory)` に渡す。`batches` を処理し、`unreferencedParts` は別途参照を調べる。
2. `sealDiaryArchive(source, batch, { recoveryPublicKey, expectedRecoveryFingerprint })` で暗号化する。原本の隔離復元が通ったバッチだけが暗号文を返す。返された `sourceReport` は管理者端末の信頼済み記録に保持する。
3. `publishDiaryArchive(destination, archive)` で `sealed/diary-legacy/v1/` に新規保存する。R2から暗号文を読み戻してSHA-256を確認する。通信中断時は同じ `archive` を再送し、一致する既存オブジェクトから再開する。返された `receipt` と `sourceReport` の対応を管理者端末の信頼済み記録に保管する。
4. `verifyStoredDiaryArchive(destination, receipt, { recoveryPrivateKey, expectedRecoveryFingerprint, sourceReport })` を実行する。実際に保存した暗号文を復号し、原本レポートとの一致、全世代の復元、行数・値、SQLiteの整合性と復元済みアカウントの無効化を確認する。保管後に個別世代を取り出す場合は `restoreDiaryArchiveGeneration(archive, originalKey, { recoveryPrivateKey, expectedRecoveryFingerprint })` でメモリー上のSQLiteを開き、使用後に閉じる。

原本整理は全世代の合格を確認し、削除候補のキー・ETagと共有参照を再照合したうえで別途承認する。写真本体やD1 Time Travelの旧履歴は別の保管対象として扱う。

## 日記写真のバックアップ廃止

日記写真は既存の `t-room-diary-media` を正本とし、別R2への差分コピー・再検証・初回追いつき処理を廃止する。日記WorkerのCronは `25 18 * * *`（03:25 JST）のみで、D1と従来の通常cleanupを維持する。アップロード・表示・写真管理と `diary/staging/` の正式写真は変更しない。`backup_identity` 列と旧形式のDB復元互換性は維持し、列削除・migrationは行わない。旧写真形式の読取・隔離復元helperは互換試験用に残すが、本番からコピー処理は呼び出さない。

既存画像バックアップの削除対象は **`t-room-diary-backups` バケットの次の6 prefixだけ**。

- `media/formal-photos/`
- `media/verified-photos/`
- `media/photo-receipts/`
- `media/photo-versions/`
- `media/photo-issues/`
- `_metadata/diary-photos/`

`diary-worker/scripts/retire-photo-backups.mjs` は削除対象を固定し、定期実行停止の読み戻しと実行中ジョブの猶予を確認してから、最大1,000 keyの明示リストで並列削除する。空prefixによる削除・バケット削除・本体画像バケットの変更要求・D1書込は拒否する。既存の正当な管理者認証を使う呼出元から `retirePhotoBackups({ request, apply: false })` で件数・容量を確認し、承認済みの場合だけ `apply: true` を実行する。Secretはログ・引数・ファイルへ渡さない。削除後は対象0件と、対象外バックアップのkey/ETag/サイズ一覧、本体画像の代表metadataの一致を照合する。

D1の日次・月次manifest/part、旧DB世代、同バケット内の他サービスのデータ、過去のSecurity監査は削除しない。`t-room-diary-media` には削除要求を送らない。削除した画像コピーは復元できないので、D1復元時は正本R2に残る写真を別途照合する。D1の正常表示を画像復元の保証として扱わない。

T-Cloudの `Backup-data` は日記DBの成否・世代・容量と他サービスの表示を維持し、廃止した写真の進捗・成否・再検証・容量一覧を表示／取得しない。旧世代の `mediaComplete` も現在の画像コピーの保証として表示しない。日記側の集計cache keyを更新し、旧写真容量を持つcacheを再利用しない。コード／画面変更はPRのmergeと対象公開後に反映し、非version設定のCron停止とデータ削除は別途実施する。

## 成否と管理画面

開始・成功・失敗・一部未完了・世代整理失敗を、内容を含まない実行ID・時刻・工程・固定理由コード・試行回数として既存Security監査へ記録する。日記を含むD1 Workflowは監査への同期記録と既存Queueへの配送が両方失敗した場合、保存を開始しない。画像バックアップ廃止前の監査履歴は保持する。

通常のCronはDBごとにWorkflowを作成し、1 DBのdispatch失敗でも後続DBを試す。`backup_dispatched`は起動依頼の完了だけを表し、保存成功を意味しない。起動に失敗したDBは固定項目の`backup_dispatch_failed`ログに残し、Cronも失敗する。日記D1のCronもdispatchだけを担当し、日記の通常処理とは独立する。

各Workflowは開始記録、公式export・列選別・分割保存・読戻し、成功監査、世代整理を行う。保存失敗・監査不能・整理失敗はWorkflowの失敗終了とし、既存監査へ`backup_failed`または`backup_prune_failed`を残す。安全な固定理由コード以外の例外本文はWorkflowの永続step状態にも渡さない。成功監査を残せない場合は世代整理しない。全体の完了は対象の11 DBそれぞれのWorkflow終端・成功監査・保存世代で確認する。

Cronのdispatch結果とBackup-dataの監査表示は別の確認元。監査RPCとQueueが両方使えない場合、画面に前回の正常状態や実行中が残り得るため、Workflowの状態とCronの失敗も監視する。stepは最大3試行で、同日の正常日次があれば再取得せず検証・月次から再開する。旧bindingなしの互換Cronは従来の同期処理を維持するが、新構成の完了判定には使用しない。

`Backup-data`は最終成功・最新実行・履歴・世代・容量・長期保管月を表示する。正常、実行中、失敗、一部未完了、未実行/遅延、世代整理失敗、状態取得不可を区別する。予定時刻から2時間の猶予後、開始記録自体がない場合も遅延とする。失敗後の成功で過去の失敗履歴を消さない。R2容量・世代一覧は通常6時間cache、手動更新は最短1分。実行状態はそのcacheと分け、アクセス時に監査DBから取得する。取得不能は正常扱いしない。

## セキュリティ監査の期限なし保管

Security Centerの一覧・詳細・ユーザー詳細は直近180日だけ表示する。180日超の記録は、03:41 JSTの既存Securityメンテナンスで非公開R2の`security-audit/`へJSON gzipで保管する。通常バックアップの世代削除とは分離し、保持期限を設定しない。バックアップ運用の監査イベントは通常のSecurity Center履歴には表示せず、Backup-dataに集約する。

日次は最大1,000件（100件×10回）、既存の毎時17分の実行枠では未処理がある場合だけ最大500件を追加処理する（最大約13,000件/日、実際には負荷・失敗により減る）。従来の500件/日を超える流入では滞留が増え続けるため、この追いつき処理を追加した。残りはD1に保持し「一部未完了」と記録する。occurred_at索引で最古から最大1,001件だけ調べ、件数（1,001件以上は下限値）・最古日時をBackup-dataへ記録する。全件COUNTは行わない。流入が処理能力以上なら運用上の増枠・別ジョブ設計が必要で、追いつきを保証するものではない。元のイベント項目とIdentity表示名を保存し、読み戻しのSHA-256照合と月別メタデータ保存を確認してから、保存時と全列が同一の行だけを削除する。書込・読戻し・メタデータ更新の失敗時は未保管の行を削除しない。同時更新された行も残す。

`_metadata/security-audit/`の月別集計は条件付き書込で更新する。管理画面はこのメタデータだけを読み、履歴本文の全走査をしない。再試行・並行実行で同じevent IDの複数コピーを保管する場合があるため、件数は延べ件数。監査の再構成時はevent IDと各版の内容を照合する。既に削除されて存在しない過去の記録を復元する機能ではない。

古い行の削除は100 bind上限内に分割し、全列の値が一致する行だけを同一batchで削除する。メタデータのCAS競合も失敗として未削除の原本を維持する。

停止済みIdentityの整理は従来の依存関係guardを維持し、保管処理が成功した場合だけ実行する。認証用の一時データと失効方式は変更しない。長期保管の対象はログイン成功・失敗・重要操作などの監査原本であり、有効な認証セッションを半永久化しない。

## 初回公開の前提

新Workerと新バケットは既存mainの自動公開で作成されない。**通常のmain公開より前に、別途承認されたインフラ準備と公開順序の調整が必要**。既存サービスを本番binding付きでPreview公開しない。

1. 非公開R2 `t-room-service-backups` を準備し、r2.dev無効・公開カスタムドメインなしを確認する。`security-audit/`と`_metadata/`へ期限削除を設定しない。バケット全体へのLifecycle削除も設定しない。
2. `backup-worker/wrangler.jsonc`の12個のD1、Security Service Binding、監査Queueを照合する。専用Workerは必要なDBを読取るが、D1 binding自体は読取専用権限ではない点に注意する。T-CloudにはR2 bindingを追加せず、メタデータ用RPCだけを渡す。
3. Security D1へ`0026_backup_status_index.sql`を適用して状態取得の走査を絞る。新Workerを準備・公開し、Security（R2 binding・監査保管・状態RPC）→Diary（状態記録）→Cloud（集約表示）の順で公開する。新Workerに公開route・workers.dev・preview URLを付けない。mainの自動公開を先に走らせない。
4. 安全なテストデータで初回成功・失敗記録・読戻し・未実行検知・権限を持つ一般ユーザーの成功と無権限ユーザーの拒否を確認する。本番の巻戻しや実ファイルの削除試験は行わない。

R2は標準の保存時暗号化と認証付きアクセスを使用し、既存の端末側暗号化は維持する。Cloudflareアカウント全体の喪失に対する独立コピーではない。容量・リクエストは既存契約と合算される。

### Portfolio追加の反映

2026-11-02の読取専用調査で、既存の `t-room-backup` は毎日03:40 JSTのままで、`portfolio-db` のD1 bindingが欠けていることを確認した。対象レジストリ、WorkflowのDB ID許可リスト、schema fingerprint、`PORTFOLIO_DB` bindingを同じ変更で追加する。元のD1・利用者・認証・財務データを変更するmigrationは不要。

PR作成・テストだけでは本番の自動保存は始まらない。公開時は検証済みmainからBackup Workerのコードと `PORTFOLIO_DB` bindingを反映し、既存のCronが `40 18 * * *` の1件のまま、接続先がPortfolio Workerの専用D1と一致することを読み戻す。レジストリとschema guardをbundleするSecurity・Diaryも対応版を公開する。既存の限定production tokenへ新しい権限を自動追加せず、Backup Workerは既存の専用インフラ公開手順を使う。

反映後の次の共通03:40 JST枠で、`portfolio` の成功監査と日次・月次世代が揃っていることを確認する。既存世代を保持する規則は変えず、初回の保存前に過去の世代を作成済みとは扱わない。切り戻し時も保存済みのPortfolio世代・原本D1・訂正履歴を削除しない。

## 復元と検証

本番への自動復元APIはない。R2から対象世代を認証付きで取得し、メタデータのSHA-256・形式・サービス・schemaを照合する。対応版のmigrationを適用した空の隔離DBへ、依存順序・外部キーを維持して必要な行を戻し、件数・内容・整合性とサービス固有の残高/在庫/配分を検証する。seed行と衝突させず、派生集計も再構成する。原本・一時署名URL・機密データをGitやログへ出さない。

Security/Cloud/Healthは組み合わせる世代を照合し、最新の失効状態を優先する。復元した古いcredential・link・招待・Password policyをそのまま有効化しない。第一管理者の既存復旧手段を維持し、epoch・有効session・処理中ジョブ・AIの料金予約を巻き戻して再実行しない。本番切替は別途承認した災害復旧手順で行う。

`tools/restore-isolated.mjs`は新manifest/partと旧形式に対応し、Node専用で必ず自ら作る`:memory:`へ復元する。新形式はpartごとにSHA・列・件数を検証し、INSERT RETURNINGで各cellの保存値を照合する。payload内のschema SQLは実行せず、信頼済みmigrationだけを適用する。復元時の在庫trigger二重加算等を避けるため隔離DB内だけでmigration由来triggerを一時停止し再作成する。全列・行数照合後、Identity/credential/link/招待/各accountは隔離無効化し、処理中AI requestは再実行不可とする。鍵暗号文と料金予約は保存して手動照合に使う。本番切替用の復元器ではない。

`pnpm test`は実migrationを用いた全11サービスの取得・隔離SQLite復元・内容照合・integrity/foreign_key_check、読戻し不一致、保存失敗、schema drift、保持、監査配送失敗、cacheと状態の分離を検証する。`security-worker/test/audit-archive.test.js`は長期保管の保存・検証・更新競合を検証する。非空の合成データをR2 fixtureに保存した世代から各サービスを復元し、在庫数量・支払配分・請求/精算金額・AI利用額を照合する。Portfolio専用fixtureはWorkflowあり/なしの両形式を使い、実際の保存APIで銘柄変更・過去日追加・同日訂正を行い、共通scheduledから保存した世代の全列・全履歴・revisionの隔離復元とアカウント無効化、revision triggerの復旧を確認する。メモリ内で生成した合成RSA/AES鍵のwrap/unwrap・暗号文復号も確認する。日記は別の復元/写真fixtureで検証する。いずれも合成データで、実R2/本番D1の復元実証・実端末PRF・本番鍵の復号を行ったものではない。


### 日記D1暗号化の追加形式（候補・未切替）

日記の候補schemaを検出した後、legacy状態では従来のv9を維持する。移行中は書込fenceと全sourceの移行完了を確認してから、暗号文だけの`v10/daily/`・`monthly/`へ保存する。本文・タグ・旧写真metadata・お気に入り・投資履歴の平文tableは新形式へ含めない。公開済みdirectory、PRF封印vault、scope/個別record grants、中央復旧envelopeを日記snapshotと同梱し、取得前後の鍵世代と各recordの署名・epochを検証する。Security側の追加tableは`d1/security/v4/`へ保存する。両形式とも候補DDL fragmentと従来DDLを別々に完全hash照合し、未知schemaを黙認しない。

移行・鍵更新には`v10/checkpoints/{UUID}.json.gz`を使い、同日の正常日次を上書きしない。これは手動の復元確認点であり日次/月次の自動整理へ含めない。checkpoint本体partも自動整理で削除せず、参照を維持する。移行完了後に保管量と不要な手動確認点を確認する。

`restoreIsolated(bucket,key,'diary',{anchor,minimumGeneration})`は別経路の公開trustを必須とし、候補SQLから空の隔離SQLiteを構築して各暗号文・署名済みgrantを検証する。復元直後はpaused、既存アカウントは無効化する。`diaryRestoreReport(restored)`のJSONはciphertextだけであり、管理者端末が実際に再復号・全件照合して切替証明へ署名する。元のPRFや復号鍵をNode処理・Worker・CIへ渡さない。旧backupとTime Travelの平文履歴、R2写真本体の暗号化は別工程として残る。
