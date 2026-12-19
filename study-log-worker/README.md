# 学習記録

社会保険労務士の学習日、時間、科目、範囲とポイントを保存する本人用サービス。URLは `/study-log/`。日付は日本時間、週の集計は月曜始まり。学習範囲とポイントは自由記入で、教材名・ページ番号は自由記入に含められる。同じ日付の複数件を別々に保存し、学習時間を日別・週別・月別で集計する。

- [domain.mjs](public/domain.mjs) は固定科目、日付・期間、時間とキーワードの整形を管理する。
- [study-log.js](public/study-log.js) はログイン、通信とセッション、[editor.mjs](public/editor.mjs) は登録・編集、[timeline.mjs](public/timeline.mjs) は検索と一覧を管理する。
- [records.js](src/records.js) は入力検証、集計、検索と永続化を管理する。記録IDと保存操作IDで二重登録を避け、revisionで別画面からの書き込みと競合する場合に保存を止める。
- [session.js](src/session.js) は Security Center の第一管理者とサービス内アカウントを対応させ、共通のhandoff・12時間rolling session・失効・監査を利用する。サービス固有の署名Secretを使う。

記録はゼロ知識暗号化の例外として専用D1へ保存する。Service Workerの保存対象は公開静的資産。記録本文と認証APIはキャッシュしない。公開停止済みの社労士学習ログとは別サービス。

## 初回公開とバックアップ

専用DBに `0001_study_log.sql` を適用し、検証済みmainの学習記録Workerを専用Secretとともに公開する。Security Centerの書き込み前に、既存のSecurityスキーマと `0036_study_log_service.sql` の適用後に対応したBackup Workerを公開する。共通WorkflowによるSecurityバックアップを確認後にSecurity D1のmigrationを適用し、Security Worker、日記・請求書の関連ビルドをこの順で公開する。最後にサイトトップのRoomsを公開する。初回mainではこの順序を維持するため、対象の自動公開を保留する。

学習記録は共通スケジュールで日次30・月次12世代を非公開R2の `d1/study-log/v3/` へ保存する。Backup-dataで結果を確認する。隔離復元では内容照合後にオーナーアカウントを無効化し、セッション世代を進める。アプリ側のアクセスにはSecurity Centerの有効な連携も必要となる。

## 画像の保存と復元

学習記録にJPEG、PNG、GIF、WebP、AVIF、HEIC、HEIFを原寸で添付できる。1件あたりの枚数制限はなく、一覧は20件ずつ読み込む。1ファイルの転送には配信基盤のリクエスト上限が適用される。開いた画像は日記と共通のビューアで拡大・縮小し、元画像を保存できる。表示対応は利用中のブラウザに従う。

画像本体は非公開の `t-room-study-log-images`、検証済みコピーは独立した非公開の `t-room-study-log-image-backups` に保存する。SHA-256、サイズ、種類を照合し、コピーを読み戻してからD1へ参照を登録する。再送では同じオブジェクトを上書きしない。削除では通常画面から参照を外し、復元世代が参照する可能性がある画像は保持する。両バケットに一律の自動削除ルールは設定しない。

画像付きD1は既存の03:40 JSTの共通Workflowで `d1/study-log/v4/` に日次30・月次12世代を保存し、従来のv3も読み戻せる。画像バケットはアップロード時にコピーするため、D1の保存時に原本を全件転送しない。復元は [隔離D1復元](../backup-worker/tools/restore-isolated.mjs) でアカウントを無効化してから、[画像の隔離復元](../backup-worker/tools/restore-study-images.mjs) で写真を別の空バケットへ復元し、D1の参照・SHA-256と照合する。

画像対応を初めて公開する際は両バケットの非公開設定を確認する。v3・v4に対応したBackup Workerを先に公開し、`0002_study_log_images.sql` を適用した後、学習記録Workerと共通復元アセットを順に公開する。最初のv4の日次・月次世代を読み戻し、画像の復元照合は隔離データで行う。
