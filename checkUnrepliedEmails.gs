// ============================================================
// checkUnrepliedEmails - Vertex AI (asia-northeast1) で優先順位付きSlack通知
// 判定基準はすべてプロンプトに記述。ルール関数なし。
// ============================================================

// ============================================================
// 判定プロンプト（ここを編集することで判定基準を変更できます）
// ============================================================
const CLASSIFICATION_PROMPT = `あなたはメール管理アシスタントです。
以下のメール一覧を読み、それぞれの優先順位を判定してください。

【メタ情報の見方】
- fromAddress: 送信元のメールアドレス（From ヘッダーのアドレス部分のみ。署名内のアドレスとは別物）
- fromName: 送信者の表示名
- isDirectRecipient: true = To に直接宛てられたメール / false = CC・BCC 受信
- iReplied: true = 自分がすでにこのスレッドで返信済み

【判定の大前提：人間から特定の自分への個別メールかを最初に判断する】
以下をすべて満たす場合は「個別の人間同士のメール」とみなし、優先順位を高く評価する。
- fromAddress が実名・個人名・会社名+個人名の形式（例: m.imoto@nobdata.co.jp, k.furumoto@persol.co.jp）
- 本文に個人の署名がある（氏名・会社名・電話番号・携帯番号のいずれか）
- 受信者（自分）を名指し、または紹介経由で個別に送られていると読み取れる

このようなメールは、件名や本文に一斉配信的なキーワード（「回答受付期間」など）が含まれていても
fromAddress や本文から個別送信と判断できる場合は C にしない。

【優先順位（priority）の判定基準】

■ C（返信不要・スキップ）に該当するもの：
※ 上記「個別の人間同士のメール」に該当する場合は C にしないこと。

- fromAddress が以下の自動送信パターンに該当するメール:
  noreply, no-reply, notice@, notify@, newsletter, mailmagazine, magazine,
  news@, announce, notification, campaign,
  noreply@note.com, noreply@zenn.dev, noreply_mail@,
  event@techplay.jp, notice@techplay.jp, mailmagazine@findy, noreply@freelance-start.com
  ※ info@, mail@, event@, hello@ は fromAddress だけでは C 判定しない（本文・文脈で総合判断）
  ※ 本文・署名内に含まれるメールアドレスは判定に使用しない

- 以下のキーワードが件名に含まれ、かつ個別送信でないと判断できるメール:
  メルマガ, ニュースレター, 配信停止, unsubscribe, 新着イベント,
  セミナー, ウェビナー, 新作が届きました, 月号, 登録の希望条件,
  ダイレクトスカウト, 後援イベント, 博覧会, 展示会, カンファレンス,
  ハンズオン, 試験日程, 資格, タグを登録, ご登録情報, 閲覧情報, 名画, 読書, コラム

- 本文に「配信停止」「登録解除」「unsubscribe」が含まれ、かつ個別送信でないと判断できるメール

- 企業名・業務内容・報酬・期間など具体的な情報を一切伴わない面談打診
  （例：「まずはお話しませんか」「ぜひ一度ご挨拶を」のみで構成されるメール）

- 複数名に一斉送信されていると本文から明確に読み取れるメール
  （「回答受付期間」「案件番号」「募集要項」「複数名募集」などがあっても、
  　個人名義の fromAddress・個人署名・個別宛ての文面があれば C にしない）

- CC・BCC 受信（isDirectRecipient: false）かつ自分への個別アクション要求がないメール

- やりとりが完結していて返信不要なメール

■ A（最優先・要即対応）に該当するもの：
※ 自動送信メール（noreply 系の fromAddress）は緊急ワードが含まれていても A にしないこと。

- 人間から個別に送られたメールで、以下の緊急ワードを含むもの:
  未払い, 支払遅延, 滞納, 請求期限, 料金未払, 未払料金, 契約更新, 更新期限,
  契約開始, 契約締結, 契約終了, 解約期限, 不正アクセス, 不正ログイン,
  アカウント停止, サービス停止, 利用停止, アカウントロック, 法的措置, 訴訟, 督促, 内容証明

- 人間から個別に送られたメールで、明確な返信期限・候補日提出・日程調整を求めているもの
  （例：「〜までにご返信ください」「候補日をいくつかご教示ください」「2〜3候補いただけますか」）

- 具体的な案件情報（企業名・業務内容・期間・報酬体系のいずれか複数）が揃っており、
  かつ個別にアサイン・打診されていると読み取れるメール
  （「回答受付期間」などの文言があっても fromAddress が個人名義・個人署名ありなら A として扱う）

- 紹介経由で送られてきた依頼・打ち合わせ要求で、具体的な内容・候補日要求を含むもの

■ B（通常優先・返信推奨）に該当するもの：
- 人間から個別に送られてきたメールで、返信を期待されているが明確な期限がないもの
- A の条件を満たすが isDirectRecipient: false（CC・BCC 受信）のもの
- 紹介経由・個別送信だが、期限や候補日の明示がないもの

【期限（deadline）の抽出ルール】
- 本文中に具体的な期限・日時があれば「12月16日9:00まで」のように抽出
- なければ null

【ボール保持者（ball）の判定ルール】
- "me": 自分が返信・アクションすべき状態
- "them": 相手が次のアクションをする状態（自分が返信済みで相手待ち、など）
- "none": 返信不要・完結済み

【出力形式】JSON 配列のみ返してください。前後に説明文・コードブロック記号は不要です。
[{"id":0,"priority":"B","replyStatus":"B","deadline":null,"ball":"me","reason":"理由30文字以内"}]

【メール一覧】
`;

// ============================================================
// メイン関数
// ============================================================
function checkUnrepliedEmails() {
  const scriptProperties  = PropertiesService.getScriptProperties();
  const SLACK_WEBHOOK_URL = scriptProperties.getProperty("SLACK_WEBHOOK_URL");
  const GCP_PROJECT_ID    = scriptProperties.getProperty("GCP_PROJECT_ID");
  const VERTEX_SA_KEY     = scriptProperties.getProperty("VERTEX_SA_KEY");
  const MY_EMAIL          = Session.getActiveUser().getEmail();

  if (!SLACK_WEBHOOK_URL) { Logger.log("エラー: SLACK_WEBHOOK_URL が未設定です。"); return; }
  if (!GCP_PROJECT_ID)    { Logger.log("エラー: GCP_PROJECT_ID が未設定です。");    return; }
  if (!VERTEX_SA_KEY)     { Logger.log("エラー: VERTEX_SA_KEY が未設定です。");     return; }

  const threads = GmailApp.search("in:inbox -from:me -label:spam -in:spam", 0, 50);
  const now     = new Date();
  const hours24 = 24 * 60 * 60 * 1000;

  const aiTargets = [];

  threads.forEach(thread => {
    const messages = thread.getMessages();
    const lastMsg  = messages[messages.length - 1];

    if (now - lastMsg.getDate() > hours24) return;
    if (lastMsg.getFrom().indexOf(MY_EMAIL) !== -1) return;

    const labels = thread.getLabels().map(l => l.getName().toLowerCase());
    if (labels.some(l => l === "spam" || l === "迷惑メール")) return;

    const rawSender   = lastMsg.getFrom();
    const subject     = lastMsg.getSubject();
    const link        = "https://mail.google.com/mail/u/0/#inbox/" + thread.getId();

    // From ヘッダーから表示名とアドレスを分離
    const fromMatch   = rawSender.match(/<([^>]+)>/);
    const fromAddress = fromMatch ? fromMatch[1] : rawSender;
    const fromName    = rawSender.replace(/<[^>]+>/, "").trim().replace(/^"|"$/g, "");

    const rawBody   = lastMsg.getPlainBody();
    const cleanBody = rawBody
      .split("\n")
      .filter(line => !line.trim().startsWith(">"))
      .join("\n")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 800);

    const toHeader          = lastMsg.getTo() || "";
    const isDirectRecipient = toHeader.toLowerCase().indexOf(MY_EMAIL.toLowerCase()) !== -1;
    const iReplied          = messages.some(m => m.getFrom().indexOf(MY_EMAIL) !== -1);

    aiTargets.push({
      fromAddress, fromName, subject, body: cleanBody, link,
      iReplied, isDirectRecipient,
    });
  });

  Logger.log("AI判定対象: " + aiTargets.length + "件");

  if (aiTargets.length === 0) {
    sendToSlack("【未返信メール 優先順位一覧】\n✅ 対応が必要なメールはありません。", SLACK_WEBHOOK_URL);
    return;
  }

  const accessToken = getVertexAIAccessToken(VERTEX_SA_KEY);
  if (!accessToken) { Logger.log("エラー: アクセストークン取得失敗"); return; }

  const allPriorities = classifyWithVertexAI(aiTargets, GCP_PROJECT_ID, accessToken);
  const priorities    = allPriorities.filter(item => item.priority !== "C");

  const ORDER = { A: 0, B: 1 };
  priorities.sort((a, b) => (ORDER[a.priority] ?? 1) - (ORDER[b.priority] ?? 1));

  const countAll = { A: 0, B: 0, C: 0 };
  allPriorities.forEach(item => { if (countAll[item.priority] !== undefined) countAll[item.priority]++; });

  const EMOJI       = { A: "🔴", B: "🟡" };
  const REPLY_LABEL = { A: "⚡要返信（期限・日程あり）", B: "↩️ 返信期待" };
  const BALL_LABEL  = { me: "🙋 自分", them: "👤 相手", none: "－" };

  let messageText =
    "【未返信メール 優先順位一覧】\n" +
    "🔴 A: " + countAll.A + "件　🟡 B: " + countAll.B + "件　🟢 C: " + countAll.C + "件（C は省略）\n" +
    "================================";

  if (priorities.length === 0) {
    messageText += "\n✅ 対応が必要なメールはありません。";
  } else {
    priorities.forEach(item => {
      const e          = EMOJI[item.priority] || "🟡";
      const replyLabel = REPLY_LABEL[item.replyStatus] || "";
      const ballLabel  = BALL_LABEL[item.ball] || "";
      const deadline   = item.deadline ? "📅 期限: " + item.deadline : "";
      const senderDisplay = item.fromName
        ? item.fromName + " <" + item.fromAddress + ">"
        : item.fromAddress;

      messageText +=
        "\n" + e + " [" + item.priority + "] " + item.subject + "\n" +
        "👤 送信者: " + senderDisplay + "\n" +
        replyLabel + "\n" +
        (deadline    ? deadline + "\n"               : "") +
        "🏀 ボール: " + ballLabel + "\n" +
        (item.reason ? "📝 判定理由: " + item.reason + "\n" : "") +
        "🔗 " + item.link + "\n" +
        "----------------";
    });
  }

  sendToSlack(messageText, SLACK_WEBHOOK_URL);
  Logger.log("Slack 送信完了。表示件数: " + priorities.length + "件（C " + countAll.C + "件除外）");
}

// ============================================================
// サービスアカウントJSONキーからアクセストークンを取得
// ============================================================
function getVertexAIAccessToken(saKeyJson) {
  try {
    const saKey = JSON.parse(saKeyJson);
    const now   = Math.floor(Date.now() / 1000);
    const header   = { alg: "RS256", typ: "JWT" };
    const claimSet = {
      iss:   saKey.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud:   "https://oauth2.googleapis.com/token",
      exp:   now + 3600,
      iat:   now,
    };
    const encHeader   = Utilities.base64EncodeWebSafe(JSON.stringify(header)).replace(/=+$/, "");
    const encClaim    = Utilities.base64EncodeWebSafe(JSON.stringify(claimSet)).replace(/=+$/, "");
    const unsignedJwt = encHeader + "." + encClaim;
    const signature  = Utilities.base64EncodeWebSafe(
      Utilities.computeRsaSha256Signature(unsignedJwt, saKey.private_key)
    ).replace(/=+$/, "");
    const jwt = unsignedJwt + "." + signature;

    const tokenResponse = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
      method: "post",
      contentType: "application/x-www-form-urlencoded",
      payload: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + jwt,
      muteHttpExceptions: true,
    });
    const tokenJson = JSON.parse(tokenResponse.getContentText());
    if (!tokenJson.access_token) {
      Logger.log("トークン取得エラー: " + tokenResponse.getContentText());
      return null;
    }
    Logger.log("アクセストークン取得成功");
    return tokenJson.access_token;
  } catch (e) {
    Logger.log("getVertexAIAccessToken エラー: " + e);
    return null;
  }
}

// ============================================================
// Vertex AI (asia-northeast1 / gemini-2.5-flash) で優先順位を分類
// ============================================================
function classifyWithVertexAI(emailData, projectId, accessToken) {
  const REGION   = "asia-northeast1";
  const MODEL    = "gemini-2.5-flash";
  const ENDPOINT = "https://" + REGION + "-aiplatform.googleapis.com/v1/projects/" + projectId + "/locations/" + REGION + "/publishers/google/models/" + MODEL + ":generateContent";

  const emailsJson = JSON.stringify(
    emailData.map(function(e, i) {
      return {
        id:                i,
        fromAddress:       e.fromAddress,
        fromName:          e.fromName,
        subject:           e.subject,
        body:              e.body,
        iReplied:          e.iReplied,
        isDirectRecipient: e.isDirectRecipient,
      };
    })
  );

  const prompt = CLASSIFICATION_PROMPT + emailsJson;

  const options = {
    method: "post",
    contentType: "application/json",
    headers: { "Authorization": "Bearer " + accessToken },
    payload: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2 },
    }),
    muteHttpExceptions: true,
  };

  let geminiResults = null;
  try {
    const response = UrlFetchApp.fetch(ENDPOINT, options);
    const rawText  = response.getContentText();
    Logger.log("Vertex AI レスポンス全文: " + rawText);
    const json = JSON.parse(rawText);
    if (json.candidates && json.candidates[0]?.content?.parts) {
      const text      = json.candidates[0].content.parts[0].text;
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) geminiResults = JSON.parse(jsonMatch[0]);
      else Logger.log("Vertex AI エラー: JSONなし。返答: " + text);
    } else {
      Logger.log("Vertex AI エラー: candidates 空。 " + JSON.stringify(json));
    }
  } catch (e) {
    Logger.log("Vertex AI 判定エラー: " + e);
  }

  // フォールバック: AI失敗時は全件 B 扱い
  if (!geminiResults) {
    return emailData.map(function(e) {
      return Object.assign({}, e, {
        priority: "B", replyStatus: "B",
        deadline: null, ball: "me",
        reason: "AI判定失敗・要確認",
      });
    });
  }

  return geminiResults.map(function(r) {
    return Object.assign({}, emailData[r.id], {
      priority:    r.priority    || "B",
      replyStatus: r.replyStatus || "B",
      deadline:    r.deadline    || null,
      ball:        r.ball        || "me",
      reason:      r.reason      || "",
    });
  });
}

// ============================================================
// Slack 送信
// ============================================================
function sendToSlack(text, url) {
  UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify({ text: text }),
  });
}
