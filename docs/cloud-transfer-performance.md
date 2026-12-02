# T-Cloud Webのファイル転送と切り戻し

## 転送経路

- Webでは32 MiB以下のファイルを、既存の8 MiB単位の暗号フレームを連結して同一オリジンのWorkerへ1回で送る。Workerは暗号文をR2へストリーム転送する。保存サイズと確定時の認可を照合した後に、D1の公開状態と完了監査を同じトランザクションで確定する。
- 応答を受け取れない場合は同じセッション・操作IDで照合する。再送は同じ操作ID・暗号文に限定し、R2の条件付き書き込みとD1の状態確認で重複を防ぐ。確定できなかったオブジェクトは通常の一覧に出ず、既存の定期処理で1日後に回収する。
- 32 MiBを超えるWebアップロード、ブラウザが低速回線・データ節約を報告する場合、ネイティブクライアント、従来の分割APIは既存の分割方式を利用する。Webの動画は本体保存後に再生時間とサムネイルを端末で算出する。ファイルの暗号形式、鍵、DBスキーマに移行は不要。
- 複数のファイル移動は最大20件のリクエストにまとめ、項目ごとに元の移動処理の認可・競合条件を評価する。応答喪失時は各項目を読み直してから再試行する。単体移動とフォルダ移動は従来のAPIを使う。

## 初回公開での確認

公開直前に、Cloudflareで稼働中の **t-room-cloud の100% version ID** と [本番ページ] のbuild markerを記録する。2026-12-02の調査時点では version `7542e5ef-e98c-4e56-bc3b-378bf8f3b2a6`、build `cloud-38db66074fe9`。実際の切り戻し先には公開直前に取得した値を使う。

同じブラウザ・回線の合成ファイルで、約30 MBの新旧経路を比較する。選択からR2保存・D1確定までの時間を計り、ブラウザのPerformanceログの `tcloud-upload-encryption` と転送リクエストの `Server-Timing` を参照する。R2の計測にはリクエスト本文の到着待ちも含まれる。大容量の分割転送はローカルfixtureで確認する。

## 切り戻し

1. **旧経路へ切り替える。** `cloud-worker/wrangler.jsonc` の `WEB_TRANSFER_V2` を `"false"` にし、T-Cloudだけを [既存の公開手順] で反映する。認証済みセッションに旧経路を通知する。既に新しい画面を開いていたタブも、次の新規転送で停止応答を受けたら旧経路に切り替わる。送信結果が未確認の操作は別のファイルとして自動再送しない。
2. **必要な場合は公開前のWorkerとWeb資産へ戻す。** 停止中のWorkerで定期回収を維持し、新方式の未完了・回収待ちが0件になったことを次の読み取り専用SQLで確認する。その後、Cloudflare WorkersのDeploymentsで公開直前のversionを100%に戻す。管理済みcheckoutから実行する場合は `cloud-worker` で `pnpm exec wrangler rollback <version-id>` を使える。旧versionが有効であることと [本番ページ] のbuild markerが公開直前の値に戻ったことを読み戻す。既存のPWA自動更新が安全なタイミングで旧buildへ切り替える。公開済みの変更が次のデプロイで復活しないよう、GitHubでもPRをrevertする。別のT-Cloud変更が公開済みなら、その変更を保持したrevertを使う。
3. 保存済みファイルと完了済み移動は既存の形式・DBでそのまま読める。DB・R2のスナップショットを巻き戻す必要はない。

```sql
SELECT COUNT(*) AS pending
FROM cloud_files
WHERE object_key GLOB 'originals/web-*'
  AND multipart_upload_id IS NULL
  AND status IN ('uploading', 'failed')
  AND deleted_at IS NULL
```

[本番ページ]: https://tanaka-note.com/cloud/
[既存の公開手順]: development-flow.md#ciと失敗の調査
