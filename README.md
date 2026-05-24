# メールフィルタープロンプト調整ツール

`checkUnrepliedEmails.gs` の `CLASSIFICATION_PROMPT` を、AIとの対話形式でブラウザ上から編集するローカルWebアプリ。

## 構成

```
.
├── checkUnrepliedEmails.gs   # GASファイル（編集対象）
├── app.py                    # Flask バックエンド
├── templates/
│   └── index.html            # チャットUI
└── requirements.txt
```

## セットアップ

### 1. 依存パッケージのインストール

```powershell
pip install -r requirements.txt
```

### 2. gcloud ADC 認証

```powershell
gcloud auth application-default login
```

### 3. GCPプロジェクトIDを環境変数にセット

```powershell
$env:GOOGLE_CLOUD_PROJECT = "your-project-id"
```

## 起動

```powershell
python app.py
```

ブラウザで `http://localhost:5000` を開く。

## 使い方

1. **右パネル**のチャット欄にプロンプトへの修正要望を入力して送信
   - 例：「noreply系のアドレスの判定条件をもう少し厳しくしたい」
   - 例：「特定のドメインからのメールは常にAにしたい」
2. AIが修正案を提案すると**左パネルのテキストエリアに自動反映**（背景が黄色になる）
3. 内容を確認し、**「ファイルに保存」**を押すと `checkUnrepliedEmails.gs` に書き戻される
4. 変更が気に入らなければ**「元に戻す」**で保存済みの状態に戻せる

## 技術仕様

- バックエンド：Flask 3.x（Python）
- AI：Vertex AI `gemini-2.5-flash`（リージョン：asia-northeast1）
- 認証：gcloud Application Default Credentials
- プロンプト抽出・書き戻し：正規表現で `CLASSIFICATION_PROMPT` のテンプレートリテラル部分を置換
