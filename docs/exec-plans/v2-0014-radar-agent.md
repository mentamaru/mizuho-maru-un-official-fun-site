# ExecPlan v2-0014 — Apify対応の調査エージェント

## 目的と範囲（2026-12-09）

ユーザー依頼のレーダーエージェント化を実装する。Instagramは追加指示に従いApifyの登録アカウント投稿取得を採用する。ハッシュタグを必須にしない。GoogleニュースRSS、公開Web検索、元情報確認をLLMが途中結果から選ぶ。Static First、既存JSON、Human-managed Data、公開前検証を維持する。

起点: 最新main `ff46b56`、作業ブランチ `feat/radar-agent`。既存収集は単一のResponses API呼び出しで、Web SearchのURL照合とタイトル依存fingerprintを使用している。

## 計画

- [x] 仕様・上限・出典の扱いをSPECへ反映。
- [x] RSS・Apify・調査ループ・出典検証・重複排除の失敗テストを先に実行。
- [x] 固定API接続先と既発見URLだけを扱う取得ツール、LLMによる再計画、予算制限を実装。
- [x] 日次Workflow・README・環境変数例を更新。
- [x] lint / typecheck / unit / build / E2E / dependency audit、差分レビュー。
- [x] コミット・push・PR作成。Approve・Mergeは行わない。

## 設計上の判断

- Apifyは `apify/instagram-post-scraper` のみ。入力は登録アカウント、件数、期間。Instagramの資格情報・Cookie・任意Actor・任意入力をAIに渡さない。未設定・失敗時はWeb検索で補完し、取得不能を成功扱いしない。
- 公式Instagram APIはBusiness/Creator等の条件があり、一般公開投稿の横断収集には不十分。今回のユーザー選択によりApifyを使用。画像解析は利用許諾未確認のため行わない。
- Google RSSの集約URLと元記事URLを区別。RSS見出しだけで掲載せず元情報を確認。非公開IPへの接続・無制限URLアクセスは禁止。
- 取得本文は一時的な検証資料であり保存しない。投稿のコメント・個人プロフィール等はLLMへ渡さない。
- 既存の厳密な記事schemaとURL照合に加えて取得本文との証拠照合を行う。AIによる意味判定の完全性は保証しない。
- 重複判定は既存IDを変更せず、元情報に存在する出来事名と開催日を補助キーに使う。同一URLだけでは統合しない。

## 参照

- https://apify.com/apify/instagram-post-scraper/api/openapi
- https://docs.apify.com/api/v2/actors-runs-post
- https://developers.openai.com/api/docs/guides/function-calling
- https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/business_discovery

## 結果・制限

実装・ローカル検証完了。認証が必要な外部APIはモック試験で確認し、実取得品質・料金は未検証。PR #102を作成済み。

## 実装・検証結果（2026-12-11）

- Mermaidのフロー図・クラス図と拡張手順を `docs/radar-agent-architecture.md` へ追加。`RadarAgent`、`RadarPlanner`、`RadarExecutor`、`RadarTool`、`RadarToolRegistry` の責務を分離。Providerを差し替えられる構成にした。DIフレームワーク・新Dependencyは追加していない。
- 最新mainの `a812122`（12月の記事追加）までfast-forwardして取り込んだ。Human-managed YAML、既存Generated JSON、UI、package/lockfileは今回の差分に含めない。
- TDD: 新モジュール未実装による失敗を確認後に実装。間接イベント名だけでキャラクター関係を誤認するケース、別イベントの重複判定、同一タイトルのID衝突、Instagramへのリダイレクト、架空日付の採用の失敗を再現し修正した。
- 収集スクリプトへ新エージェントを接続し、旧記事schema・出典照合・月別追加・0件時の空コミット防止を維持。新規候補には取得経路と確認済み出来事名を付ける。Instagramには追加のOGP取得を行わない。
- Web元情報取得は、各リダイレクト先の公開IP検証、検証済みIPへの接続固定、容量上限・時間制限を追加。Apifyは固定ホスト・固定Actor・Bearer認証、課金上限、サーバー側timeout、開始リクエストの再試行なし。秘密・生の例外・本文はログに出さない。

|実行Command|結果|
|---|---|
|`npm ci --cache /tmp/radar-agent-npm-cache --fetch-retries=0 --fetch-timeout=30000`|成功。初回sandboxのDNS制限後、許可付きで再実行。lockfile変更なし|
|`npm run lint`|成功|
|`npm run typecheck`|成功。0 errors / 0 warnings / 6 hints（既存Zod形式4件と既存DependencyのXMLValidator非推奨2件）|
|`npm run test:unit`|成功。22ファイル・241件|
|`npm run build`|成功。静的7ページ|
|`npm run test:e2e`|56件成功。最新main取込み後の再確認も実行。サーバー起動制限時は許可付きで再実行|
|`npm run test:e2e:preview`|22件成功。localhost起動制限後に許可付きで再実行|
|`npm audit --audit-level=high --cache /tmp/radar-agent-npm-cache --fetch-retries=0 --fetch-timeout=30000`|終了0。High/Criticalなし、既存Astro → svgo → css-select → css-what経路にModerate 4件。破壊的なAstroダウングレードを伴う自動fixは適用しない|
|`git diff --check`|成功|
|`tsx -e` による `searchGoogleNews("みずほまる")` の実取得|成功。発見11件、検証済み0件。RSSを1回読むだけで記事保存なし|

### モックと実サービスの区別

ApifyとOpenAIは外部応答モックで検証。ローカル環境変数 `APIFY_API_TOKEN` と `OPENAI_API_KEY` は未設定（値を読み出さず設定有無のみ確認）。有料API呼出し、実アカウントの取得可否・精度・実料金、本番Workflow実行は未検証。Googleニュースのみ読取り専用の実取得を実施した。RSSからの発見は掲載可能という意味ではない。

### 制限・未実装

- 画像解析・Stories・Instagram公式API接続は未実装。本文で確認できないポスターは自動掲載しない。
- Apify Actorの内部動作を本Repositoryから保証するものではない。運営者が取得方式・利用条件を確認後、Secretと有効化Variableを設定する。無制限クロールやCookie渡しの設定は提供しない。
- Google集約URLの独自デコードはしない。HTTPリダイレクトで解決できなければAIが別検索を選び、別検索の記事はWeb出典として扱う。対応関係を推測で保持しない。
- 同一性は確認済み出来事名と開始日を使う保守的な比較。出来事名が別表記の場合や名前・日付がない情報の意味的重複を完全に防ぐものではない。既存記事は書換えない。
- 本文内に証拠引用・日付があることは記事全体の事実関係を保証しない。AI意味判定、人による訂正・取下げを併用する。
- 既存OGP取得のDNS再解決・本文容量に関する制約は今回の新規本文取得とは別であり、既存経路には残る。
- E2Eのdev serverでResizeObserver通知が記録されたが56件は成功。previewで22件も成功。今回UI変更なし。
- 追加Dependencyなし。Semgrep・Trivy・CodeQLはPRのSecurity Workflowで確認する。Moderate脆弱性は別のDependency更新で対応する。

次の推奨Step: PRのレビューとCI確認、Apify設定・少量の手動実行で取得品質と費用確認。Approve・Merge・本番収集はこの作業では実行しない。


## 変更ファイル

- `src/lib/radar-agent.ts`: インターフェース、ツール登録、調査ループ、証拠照合。
- `src/lib/radar-agent-client.ts`: OpenAIによる計画・検索・最終候補生成と既存設定の接続。
- `src/lib/radar-tools.ts`: Googleニュース、Apify、元情報確認。
- `src/lib/radar-http.ts`: 接続先検証・IP固定・リダイレクトと容量制限。
- `src/lib/radar.ts`: 後方互換な出典metadata・出来事名・重複判定。
- `src/lib/radar-collector.ts`: 既存プロンプト・重点情報源の再利用向けexport。
- `src/lib/rss.ts`: RSS媒体名の任意フィールド。
- `src/lib/ogp.ts`: 既存公開IP判定関数のexport（OGP自体の処理は変更なし）。
- `scripts/collect-radar.ts`: 本番収集接続・重複件数ログ。
- `tests/unit/radar-agent.test.ts`、`radar-agent-client.test.ts`、`radar-tools.test.ts`、`radar-http.test.ts`、`radar-collection-isolation.test.ts`: 新機能と既存保存経路の回帰試験。
- `.github/workflows/radar.yml`、`.env.example`、`prompts/collect-latest.md`: 日次実行・設定・調査指示。
- `SPEC.md`、`README.md`、`docs/radar-agent-architecture.md`、本ExecPlan: 現在仕様・運用手順・構成図・実施記録。

## PR

[PR #102](https://github.com/mentamaru/mizuho-maru-un-official-fun-site/pull/102) を作成。実装コミット `d482f1f` を作業ブランチへpush済み。Approve・Mergeは未実施。CIの実行結果はPR側で確認する。
