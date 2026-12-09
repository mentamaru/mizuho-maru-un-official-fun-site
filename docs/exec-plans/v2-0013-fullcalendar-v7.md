# ExecPlan v2-0013 — FullCalendar v7移行とPR #90のCI修正

## 目的・根拠（2026-12-08）

PR #90はcoreだけを7.1.5へ更新し、daygrid 6.1.22のpeer依存と衝突してnpm ciがERESOLVEで失敗する。公式v7移行ガイドではVanilla JS用にfullcalendarへ統合し、temporal-polyfillと明示的なテーマCSSを利用する。v7のAPI・DOM変更に追従してSPEC §35の表示と操作を維持する。

- https://fullcalendar.io/docs/upgrading-from-v6
- https://fullcalendar.io/docs/upgrading-from-v6-js
- https://fullcalendar.io/docs/upgrading-from-v6-css

## 計画

- [x] SPECとCIログを確認し、npm ciの失敗を再現する。
- [x] 公式fullcalendar 7.1.5とtemporal-polyfillへ移行する。既存フレームワーク非依存・遅延読み込み・CSPを維持する。
- [x] 既存カレンダーE2Eの機能検証を維持しつつ、新しいDOM/APIへ移行する。必要な回帰テストを追加する。
- [x] Theme Token、月またぎバー、今日のTokyo日付、選択と一覧、フォールバックを検証する。
- [x] Dependabotでカレンダー関連依存をまとめる。SPECの使用パッケージ記述を更新する（UX仕様は変更なし）。
- [x] lint / typecheck / unit / build / E2E / npm auditを実行する。PR #90へpush後、Security CIの結果を確認する。

## 制約

データ・元URL・CSP・収集処理を変更しない。React等は追加しない。完了済みExecPlanは変更しない。PRのApprove/Mergeは行わない。

## 実施結果

### 実装（2026-12-08〜09）

- `fullcalendar@7.1.5` と `temporal-polyfill@1.0.8` に直接依存を置き換えた。core / headless-calendar 7.1.5、preact 10.29.8、temporal-utils 1.0.4、temporal-spec 1.0.1をlockfileで固定。対象パッケージにinstall lifecycle scriptはなく、MIT（temporal-specのみApache-2.0）。
- public class hook・Classicテーマ・v7のbutton / dayCell APIへ移行。ユーザー向け文言・期間・Tokyo日付・色・元情報URLは維持。
- `src/lib/fullcalendar.ts` でJSとCSSを遅延読み込み。CSSは `?url&no-inline` で同一オリジンの実ファイルとして出力し、全CSSのload後に描画する。CSPを変更せず、失敗時は静的一覧を維持。
- CSSを個別にdynamic importする案は本番ビルドで小さなpalette CSSが消えて404になり、静的プレビューの既存テストで失敗した。static importだけではAstroがCSSを初期HTMLへ引き上げるため、URL importに切り替えた。
- v6固有のテストセレクターをpublic hookによる自前クラスへ置換。既存の機能アサーションは保持。タブ復帰・viewport外での遅延読み込み・CSS失敗時の一覧維持を追加。
- `test:e2e:preview` とCIステップを追加し、開発サーバーでは通るCSS回帰を静的ビルドでも検出する。フィクスチャは配信用distと分離した `.calendar-preview/` に出力する。
- SPEC §35のパッケージ名を更新し、DependabotにFullCalendarグループを追加した。

### 検証

- Red: 変更前の `npm ci --ignore-scripts --no-audit --no-fund --cache /private/tmp/mizuho-npm-cache` がERESOLVEで失敗。
- Green: `npm ci --cache /private/tmp/mizuho-npm-cache` 成功。
- `npm run lint` / `npm run typecheck` / `npm run test:unit`（192件）/ `npm run build`（7ページ）成功。
- `npm run test:e2e:preview`（22件）成功。通常の `npm run test:e2e`（56件）も成功。
- `npm audit --json --cache /private/tmp/mizuho-npm-cache`: 脆弱性0件。`npm ls` は依存関係の不整合なし。
- `git diff --check`、Dependabot YAMLの解析・グループ設定確認が成功。
- 375px / 1280pxのスクリーンショットでタイトル・期間バー・色・ボタンを目視確認。Browser接続が利用不可だったためPlaywrightを使用した。
- PRのCI / Security結果はPR #90のChecksに記録する。

### 既知の課題・未実施

- 開発サーバーの375pxテストで `ResizeObserver loop completed with undelivered notifications` の警告が出る場合がある。表示・操作・幅検証は成功。例外抑制やCSP緩和は加えていない。
- 既存のZod API非推奨ヒント4件。ローカルnpmは既存のesbuild / fsevents install-script確認メッセージを出すが、インストールとbuildは成功。
- 実機Safari・Lighthouseは未実行。Approve / Mergeは対象外。

