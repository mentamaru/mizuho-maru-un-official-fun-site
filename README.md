# 非公式みずほまる情報ポータル

東京都瑞穂町公式キャラクター「みずほまる」に関する公開情報を整理し、元情報へ移動しやすくする個人運営・非公式・非営利の情報ポータルです。

> 本サイトは個人が運営する非公式のみずほまる情報サイトです。瑞穂町および掲載している企業・団体等とは関係ありません。

## Project Overview

- Astro による Static First 構成
- Tailwind CSS + daisyUI による White Base / Mizuho Accent UI
- 最新情報 / 関連情報 / 関連SNS / リンク集を 1 ページに整理
- Human-managed Data と Generated Data を分離
- RSS 収集、要約、手動投入のワークフローを GitHub Actions で分離

## Local Setup

```bash
npm install
npx playwright install --with-deps chromium
```

## Development Commands

```bash
npm run dev
npm run lint
npm run typecheck
npm run build
```

## Test Commands

```bash
npm run test:unit
npm run test:e2e
npm run test:e2e:preview
```

`test:e2e:preview` は `.calendar-preview/` にテスト用の静的ビルドを作り、カレンダーのJS/CSS遅延読み込み・操作・フォールバックを確認します。通常の配信用 `dist/` は変更しません。

## Build

```bash
npm run build
npm run preview
```

## Environment Variables

`.env.example` にキー名のみを置いています。

- `AI_API_KEY`
- `AI_MODEL`
- `SUMMARY_PROVIDER`
- `OPENAI_API_KEY` — みずほまるレーダーのOpenAI Responses API用

## Data Directory

- `data/sources.yml` — 公式リンクの参照元定義
- `data/social.yml` — SNS Whitelist
- `data/links.yml` — 恒久リンク集
- `data/official/YYYY-MM.json` — 公式RSSから収集した月別情報
- `data/research-sources.yml` — レーダーの重点確認サイト
- `data/radar/YYYY-MM.json` — レーダーが生成する月別ニュース

## データパイプライン

- `npm run collect:official` — 指定RSSから公式情報を収集
- `npm run collect:radar` — みずほまるレーダーを収集

公式情報（`official.yml`）は毎週木曜日の日本時間13:17頃に実行され、`workflow_dispatch` で同じRSS収集を手動実行できます。対象は指定RSSのタイトルに「みずほまる」を含む記事、またはcategoryが「みずほまる情報」の記事だけです。AIは使用せず、RSS以外は公式リンク集として案内します。結果が0件ならデータ変更・空commitを行いません。

レーダー（`radar.yml`）は毎日の日本時間13:17頃に実行され、`workflow_dispatch` で同じ収集処理を手動実行できます。結果が0件ならデータ変更・空commitを行いません。レーダーは `OPENAI_API_KEY` をRepository Secretとして必要とします。

## レーダーエージェントとApify

[Mermaid構成図・拡張ポイント](docs/radar-agent-architecture.md) / [実施記録](docs/exec-plans/v2-0014-radar-agent.md)

LLMが途中結果と既存記事を見て、Web検索、GoogleニュースRSS、登録InstagramアカウントのApify取得、発見済みURLの本文確認、終了を選択します。検索候補だけでは掲載せず、取得本文・出典URL・証拠引用・日付を検証し、出来事の重複を除きます。既存の記事ID・JSONと画面は維持します。

### 設定

GitHubの Settings → Secrets and variables → Actions で以下を登録します。ローカルでは環境変数として渡してください（`.env` の自動読込は行いません）。値をチャットやGitへ貼らないでください。

|名前|種別|既定値・用途|
|---|---|---|
|`OPENAI_API_KEY`|Secret|既存のOpenAIキー、必須|
|`APIFY_API_TOKEN`|Secret|Apify API token。未設定ならInstagram取得はunavailable|
|`APIFY_INSTAGRAM_ENABLED`|Variable|未設定は無効。利用条件・取得方式を確認して `true`|
|`APIFY_POSTS_PER_ACCOUNT`|Variable|5。1〜20投稿／アカウント|
|`APIFY_MAX_CHARGE_USD`|Variable|0.10。0.01〜1 USD／Apify実行|
|`RADAR_MAX_TOOLS`|Variable|10。1〜10操作／収集|

アカウントは `data/social.yml` の有効なプロフィールと `data/research-sources.yml` のInstagramプロフィールから重複排除して取得します。現在の `marumaru_mizuho`、`ekinishifurima`、`hamakiya_4649` を含みます。新しい主要アカウントは人が設定へ追加してください。Apifyは登録済み最大20アカウントに限定し、その他の公開情報はWeb検索で発見します。

採用Actorは [Apify提供のInstagram Post Scraper](https://apify.com/apify/instagram-post-scraper)。1回の収集で最大1バッチ、直近30日の投稿を件数上限付きで取得します。ハッシュタグは不要です。本文・投稿ID・投稿URL・投稿者・公開日時のみを利用し、コメントや個人プロフィールはAI入力から除外します。InstagramログインCookieや資格情報を渡す実装、画像解析、Stories取得はありません。

Actorには120秒の実行上限、課金上限と投稿数上限を渡します。有料POSTの再試行はしません。開始応答を失うと実行IDが不明なまま処理が走る可能性がありますが、サーバー側の制限は残ります。取得エラー・非公開投稿・投稿者不一致は成功扱いせず、AIへ失敗を返してWeb検索への切替を判断させます。外部サービスの変更による欠落や、取得上限を超える投稿の取りこぼしは残ります。

Apifyの `maxTotalChargeUsd` はActorの課金方式に依存するため、サービス全体の請求額の保証ではありません。料金・利用条件・対象アカウントの実際の取得結果をApify Consoleで確認し、アカウントの利用上限も設定してください。APIトークンは必要なActor実行・Dataset読取り等だけに制限します。実際の料金は[Actor料金表](https://apify.com/apify/instagram-post-scraper/pricing)を参照してください。

GoogleニュースRSSは見出し・媒体名・公開日・集約URLを取得します。集約リンクが元記事へHTTPリダイレクトする場合だけ直接解決し、非公開のデコードAPIには依存しません。未解決の場合はタイトル等でWeb検索を続けます。別検索で見つかった元記事はWeb出典として検証し、未確認のGoogle記事との対応を推測で保存しません。

### 実行量・ログ・検証

調査は最大10ツール操作、12回の計画判断、8分で停止します。OpenAI自動リトライは0回、各API呼出し60秒。1回の検索にWeb Search操作1回、生成上限は計画1,000、検索2,000、最終候補8,000 tokensです。最大で計画12＋Web検索10＋最終生成1の23リクエストですが、結果と残予算を見て早期終了します。最終生成は別途最大60秒、Workflow全体は20分です。予算超過・取得不能で情報がなくても記事を生成しません。

ログの `start`、`action`、`termination`、`verification`、`deduplication` を確認してください。検索クエリは公開トピック語彙に一致する場合だけ表示し、任意の名前等は `[redacted]` とqueryIdに置き換えます。元本文・証拠引用・APIの生エラー・認証値は記録しません。`unavailable` は取得不能、`failed` はツール失敗、`duplicate_query` は再実行抑止です。

意味の正しさ・出演の同定はAIにも依存し、完全自動判定を保証しません。日付は本文中の年を含むISO・スラッシュ・日本語表記、または取得済み公開日時で照合します。省略された年や和暦等しかない場合は推測せず、不明日付として出力するか候補を除外します。掲載後の訂正・取り下げ運用を維持してください。

実API接続なしでも `npm run test:unit` でApify・RSS・OpenAIの応答をモックして検証できます。モック成功は実際のInstagram取得成功を意味しません。初回は少数アカウント・低い上限で `workflow_dispatch` を実行し、追加内容とApify Consoleの料金を確認してください。

## GitHub Actions

- `ci.yml` — lint / typecheck / unit test / build / Playwright
- `security.yml` — Dependency Review / Semgrep（簡易SAST、公開Registryルール・ログイン不要） / Trivy（依存脆弱性・Secret・設定ミスのfsスキャン） / CodeQL
- `official.yml` — 毎週木曜日の公式RSS収集、検証、mainへの限定反映
- `radar.yml` — 毎日のレーダー収集、検証、mainへの限定反映
- `tool-versions.yml` — 毎月1日にTrivy / Semgrepの固定バージョンを確認し、公開から7日以上経った新しい版があればIssueで通知（`issues: write` のみ追加）

### セキュリティツールの更新手順

Actionの更新（commit SHA固定）はDependabotが週次でPRにします。Dependabotが更新しない次の2つは、`tool-versions.yml` のIssueを受けて手動で更新します。

1. 公式のSecurity Advisory・リリースノートで、侵害や取り下げがないことを確認する。
2. `.github/workflows/security.yml` の `semgrep/semgrep:<版>` を更新する。
3. Trivyは `ghcr.io/aquasecurity/trivy:<版>@sha256:<digest>` の版とdigestを同時に更新する（digestは `docker buildx imagetools inspect ghcr.io/aquasecurity/trivy:<版>` 等で取得し、公式Releaseと一致することを確認する）。
4. ローカルまたはPRのCIで `semgrep` / `trivy` ジョブが成功することを確認する。

### GitHub Actions Secrets / Variables

通常CIに必須のRepository Secretはありません。レーダーworkflowには `OPENAI_API_KEY` が必要です。

- `TAKUMI_GUARD_BOT_ID`（**Secretではなく Variable**）: 全Workflowで [Takumi Guard by GMO](https://github.com/flatt-security/setup-takumi-guard-npm) の監査ログ・Dashboard機能を有効にするための任意のBot ID。
  - 取得先: [Shisho Cloud by GMO](https://cloud.shisho.dev)
  - 登録場所: リポジトリの Settings → Secrets and variables → Actions → **Variables** タブ → New repository variable → Name `TAKUMI_GUARD_BOT_ID`
  - 未設定でもnpm installのBlocking自体は有効なまま（匿名モード）CIは継続します。設定済みの場合、OIDC認証のため該当Workflowに `id-token: write` が必要で、認証に失敗するとActionはエラー終了します。
  - `ci.yml` はOIDC tokenが発行されないFork / Dependabot起点のPRではBot IDを渡さず、匿名モードで実行します。
- Vercel PreviewはGitHub Actions経由ではなくVercelのGitHub連携によりDeployされるため、Vercel用のSecretをGitHubリポジトリ側へ登録する必要はありません（VercelのProject Settings側でEnvironment Variablesを設定します）。
- `OPENAI_API_KEY`（**Repository Secret**）: `radar.yml` がOpenAI Responses API + Web Searchを呼び出すためのキー。登録場所は Settings → Secrets and variables → Actions → **Secrets** → New repository secret。Environment SecretではなくRepository Secretとして登録する。
- 将来外部AI Providerへ接続する場合は、`.env.example` に列挙した `AI_API_KEY` 等をLocalでは `.env`（Gitignore対象）、GitHub Actionsでは Settings → Secrets and variables → Actions → **Secrets** タブへ登録する想定です（v1では未使用のため登録不要）。

## Vercel Release

Static出力を前提にしており、`vercel.json` でSecurity Headersを設定しています。v2の正式URLは `https://mizuho-maru-un-official-fun-site.vercel.app/` です。Preview Deploymentは検索対象にせず、正式URLのcanonicalやSNS共有URLを出力しません。

`PUBLIC_SITE_URL` で正式URLを上書きできます。値にはHTTPS URLを設定します。VercelのPreview/Production環境では、Vercelが設定する`VERCEL_ENV`を利用します。Secretは不要です。

## Specification / Plan

- [SPEC.md](./SPEC.md)
- [ExecPlan 0001](./docs/exec-plans/0001-initial.md)
- [ExecPlan 0003](./docs/exec-plans/0003-mizuhomaru-radar.md)
- [ExecPlan 0004](./docs/exec-plans/0004-official-information-radar.md)
- [ExecPlan v2-0001](./docs/exec-plans/v2-0001-production-release.md)

## License / Rights

- 本Projectの自作Source Codeと付随する自作文書は [MIT License](./LICENSE) で提供します。著作権者表記は公開用ハンドル `mentamaru` とします。
- MIT Licenseは第三者のコンテンツや権利には適用されません。`data/` 内の収集記事・要約・SNS情報、外部リンク先の記事・画像、キャラクターArtwork・名称・商標、Dependencyの利用条件について、このLicenseは利用許諾を付与しません。各権利者の条件を確認してください。
- みずほまる公式 Artwork は利用条件・承認確認前に同梱しません。
- 第三者記事画像や SNS 画像はリポジトリへ複製しません。
