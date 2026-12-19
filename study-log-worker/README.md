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
