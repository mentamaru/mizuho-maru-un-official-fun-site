# レーダーエージェントの構成

更新: 2026-12-11。現在の仕様は `SPEC.md`、実施記録は [ExecPlan v2-0014](exec-plans/v2-0014-radar-agent.md)。本図は今回の実装構成を示す。コード接続とモック試験を実装済み。外部APIの認証を用いた実取得は未検証であり、取得成功を示す図ではない。

## 全体像（簡易図）

```mermaid
flowchart TD
    Agent[調査エージェント] --> Planner[AIが次の行動を判断]
    Planner --> Registry[ツール登録・実行]
    Registry --> Apify[Instagram / Apify]
    Registry --> News[GoogleニュースRSS]
    Registry --> Web[Web検索・元情報確認]
    Apify --> Results[取得結果・失敗状況]
    News --> Results
    Web --> Results
    Results --> Agent
    Planner -->|終了| Verify[出典・日付・重複の検証]
    Verify --> Save[月別JSONへ保存]
```

## 調査から掲載まで（詳細図）

```mermaid
flowchart TD
    Start[GitHub Actions 毎日・手動] --> Config[人が管理する情報源・既存記事]
    Config --> Agent[RadarAgent 調査ループ]
    Agent --> Planner[RadarPlanner 次の行動をAIが選択]
    Planner --> Guard{回数・時間・同一クエリ・URL検査}
    Guard -->|許可| Registry[RadarToolRegistry]
    Registry --> Web[Web Search]
    Registry --> News[GoogleニュースRSS]
    Registry --> Instagram[Apify 登録アカウントの投稿]
    Registry --> Read[発見済みURLの本文確認]
    Web --> Result[発見情報・取得本文・失敗状況]
    News --> Result
    Instagram --> Result
    Read --> Result
    Result --> Agent
    Guard -->|上限| Finish[調査終了]
    Planner -->|十分に調査| Finish
    Finish --> Candidates[AIによる掲載候補生成]
    Candidates --> Verify[Zod・出典URL・本文の証拠照合]
    Verify --> Dedupe[出来事の重複排除]
    Dedupe --> Save[実行月のJSONへ追加]
    Save --> Checks[差分制限・lint・型・テスト・build]
    Checks --> Publish[既存GitHub Appによる限定反映]
```

AIはツールと検索語を選ぶが、使用回数、許可される取得先、認証情報、掲載可否の機械的な検証、ファイル保存はTypeScript側が管理する。失敗した情報源は結果としてAIへ返し、他の検索への切替を判断させる。

## オブジェクトの責務と交換点

```mermaid
classDiagram
    class RadarAgent {
      +run(options) AgentResult
    }
    class RadarPlanner {
      <<interface>>
      +decide(state) ToolAction
    }
    class RadarExecutor {
      <<interface>>
      +execute(action) ToolResult
    }
    class RadarToolRegistry {
      -tools Map
      +execute(action) ToolResult
    }
    class RadarTool {
      <<interface>>
      +name
      +execute(input) ToolResult
    }
    class OpenAiRadarPlanner {
      +decide(state) ToolAction
    }
    class ToolResult {
      +discoveries
      +documents
      +status
    }
    RadarAgent --> RadarPlanner : 判断を依頼
    RadarAgent --> RadarExecutor : 実行を依頼
    OpenAiRadarPlanner ..|> RadarPlanner
    RadarToolRegistry ..|> RadarExecutor
    RadarToolRegistry o-- RadarTool : 登録されたツール
    RadarTool --> ToolResult : 共通の結果形式
```

|責務|実装・拡張先|変えなくてよい部分|
|回数制限・反復・終了|`src/lib/radar-agent.ts` の `RadarAgent`|取得先ごとのAPI仕様|
|AIによる判断|`RadarPlanner` / `OpenAiRadarPlanner`|保存形式・HTTP取得処理|
|情報源の追加|`RadarTool` と `RadarToolRegistry`|調査ループ本体|
|Apify・RSS・本文取得|`src/lib/radar-tools.ts`|記事表示UI|
|安全なHTTP・容量制限|`src/lib/radar-http.ts`|AIプロンプト|
|候補の形式・証拠検証|`verifyAgentCandidates`、既存 `parseVerifiedCandidates`|ツールの実行順|
|重複排除・月別保存|`src/lib/radar.ts`、`scripts/collect-radar.ts`|AIモデル|

インターフェースを使って依存を注入する。状態を持つ調査ループ・APIクライアント・ツール登録をオブジェクトにし、RSS解析や重複判定などの変換は純粋関数のままにする。継承階層やDIフレームワークは追加しない。

## 将来の追加例（未実装）

|追加したい機能|追加する部品|必要な検討|
|別のSNS・イベントAPI|新しい `RadarTool`|認証・取得範囲・出典の検証方法|
|画像のポスター解析|許諾確認後の画像解析ツール|画像利用許諾・キャラクター誤認・人の確認|
|別のAIモデル／Provider|別の `RadarPlanner`|同じ判断schema・費用制限・回帰試験|
|公開前の人による確認|保存後のレビュー用PR出力|現在の限定自動更新からの仕様変更|

新しいツールは、実装して登録するだけで無制限に利用可能にはしない。許可されたaction名、入力schema、モデルに渡す説明、出典方式とテストを同じ変更で追加する。秘密や任意シェル実行をツールとして公開しない。
