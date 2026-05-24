import os
import re
import json
import requests
from pathlib import Path
from flask import Flask, request, jsonify, render_template

import google.auth
import google.auth.transport.requests

app = Flask(__name__)

GAS_FILE = Path(__file__).parent / "checkUnrepliedEmails.gs"
REGION = "asia-northeast1"
MODEL = "gemini-2.5-flash"

SYSTEM_INSTRUCTION = """あなたはGASのメールフィルタリングプロンプトの編集アシスタントです。
ユーザーは Gmail の未返信メールを優先順位付け（A/B/C）するためのプロンプトを運用しています。

ユーザーの要望に基づいてプロンプトの改善案を提案してください。日本語で丁寧に回答してください。

プロンプトを修正する場合は、必ず修正後のプロンプト全文を以下のマーカーで囲んで出力してください：
<<<PROMPT_START>>>
(修正後のプロンプト全文)
<<<PROMPT_END>>>

部分的な変更例を示すだけでなく、必ず完全なプロンプト全文をマーカー付きで提示してください。"""


def get_credentials():
    credentials, project_id = google.auth.default(
        scopes=["https://www.googleapis.com/auth/cloud-platform"]
    )
    auth_req = google.auth.transport.requests.Request()
    credentials.refresh(auth_req)
    project = project_id or os.environ.get("GOOGLE_CLOUD_PROJECT")
    return credentials.token, project


def read_prompt():
    content = GAS_FILE.read_text(encoding="utf-8")
    match = re.search(r"const CLASSIFICATION_PROMPT = `(.*?)`;", content, re.DOTALL)
    return match.group(1) if match else ""


def write_prompt(new_prompt: str):
    content = GAS_FILE.read_text(encoding="utf-8")

    def replacer(m):
        return m.group(1) + new_prompt + m.group(2)

    new_content = re.sub(
        r"(const CLASSIFICATION_PROMPT = `)(.*?)(`;\n)",
        replacer,
        content,
        flags=re.DOTALL,
        count=1,
    )
    GAS_FILE.write_text(new_content, encoding="utf-8")


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/prompt", methods=["GET"])
def get_prompt():
    return jsonify({"prompt": read_prompt()})


@app.route("/api/prompt", methods=["POST"])
def save_prompt():
    new_prompt = request.json.get("prompt", "")
    write_prompt(new_prompt)
    return jsonify({"success": True})


@app.route("/api/chat", methods=["POST"])
def chat():
    data = request.json
    messages = data.get("messages", [])
    current_prompt = data.get("current_prompt", read_prompt())

    try:
        access_token, project_id = get_credentials()
    except Exception as e:
        return jsonify({"error": f"認証エラー: {e}"}), 500

    if not project_id:
        return jsonify({
            "error": "GCPプロジェクトIDが見つかりません。"
                     "GOOGLE_CLOUD_PROJECT 環境変数を設定してください。"
        }), 500

    endpoint = (
        f"https://{REGION}-aiplatform.googleapis.com/v1/projects/{project_id}"
        f"/locations/{REGION}/publishers/google/models/{MODEL}:generateContent"
    )

    system_with_prompt = (
        SYSTEM_INSTRUCTION
        + f"\n\n【現在のプロンプト】\n```\n{current_prompt}\n```"
    )

    payload = {
        "system_instruction": {"parts": [{"text": system_with_prompt}]},
        "contents": [
            {"role": m["role"], "parts": [{"text": m["content"]}]}
            for m in messages
        ],
        "generationConfig": {"temperature": 0.3},
    }

    try:
        resp = requests.post(
            endpoint,
            headers={"Authorization": f"Bearer {access_token}"},
            json=payload,
            timeout=60,
        )
        result = resp.json()
    except Exception as e:
        return jsonify({"error": f"Vertex AI エラー: {e}"}), 500

    if "candidates" not in result:
        return jsonify({"error": "Vertex AI 応答異常: " + json.dumps(result, ensure_ascii=False)}), 500

    text = result["candidates"][0]["content"]["parts"][0]["text"]

    match = re.search(r"<<<PROMPT_START>>>(.*?)<<<PROMPT_END>>>", text, re.DOTALL)
    new_prompt = match.group(1).strip() if match else None

    display_text = re.sub(
        r"<<<PROMPT_START>>>.*?<<<PROMPT_END>>>",
        "*(修正案を左パネルに反映しました)*",
        text,
        flags=re.DOTALL,
    )

    return jsonify({"message": display_text, "new_prompt": new_prompt})


if __name__ == "__main__":
    app.run(debug=True, port=5000)
