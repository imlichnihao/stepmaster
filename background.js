const STORAGE_KEY = "stepmaster_state";
/** 与 content 脚本快速对齐「是否正在录制」，新开标签页时优先读此布尔值（见 bug 修复：状态全局化） */
const RECORDING_ACTIVE_KEY = "stepmaster_recording_active";

const AI_PROMPT_TUTORIAL_KEY = "stepmaster_ai_prompt_tutorial_v1";
const AI_PROMPT_SMART_KEY = "stepmaster_ai_prompt_smart_v1";

const DEFAULT_AI_PROMPT_TUTORIAL = [
  "你是教程撰写助手。根据用户在网页上的点击步骤，生成简短中文教程。",
  "要求：",
  "1. title：5～25 个汉字，概括整体操作，用于保存文件时的文件名（不要扩展名、不要特殊符号）。",
  "2. intro：1～3 句话，说明这次是在做什么、适合新手阅读。",
  "3. steps：与输入步骤数量相同的数组，每项一句话说明「第几步要做什么」，用「第一步…第二步…」口吻写成完整短句。",
  "只输出一个 JSON 对象，不要 markdown 代码围栏，不要其它解释。格式严格如下：",
  '{"title":"...","intro":"...","steps":["...","..."]}',
  "输入步骤（JSON）：{{INPUT_STEPS_JSON}}"
].join("\n");

const DEFAULT_AI_PROMPT_SMART = [
  "你是网页操作教程分析助手。用户录制了页面上的多次点击，其中可能包含：重复点击、误点、或同一意图下的连续操作。",
  "任务：",
  "1）合并「同一意图」下的连续步骤（例如多次点击同一入口才生效，合并为一条说明）。",
  "2）仅在非常确定时删除明显多余、完全重复且无新界面变化的步骤；拿不准则保留。",
  "3）title：5～25 个汉字，概括整体操作，可作保存文件名（不要扩展名、特殊符号）。",
  "4）intro：1～3 句话，说明本次操作目的，适合新手。",
  "5）segments：每个元素表示教程中的一步。indices 为该步对应的原始步骤序号（从 1 开始）；合并时把多个序号放在同一对象的 indices 数组中。description 为用一句中文说明用户在这一步要做什么。",
  "被删除的步骤不得出现在任何 indices 中。至少保留 1 个 segment。segments 按各段最小原始序号排序。",
  "只输出一个 JSON 对象，不要 markdown 代码围栏，不要其它解释。格式严格如下：",
  '{"title":"...","intro":"...","segments":[{"indices":[1,2],"description":"..."}]}',
  "原始步骤 JSON：{{INPUT_STEPS_JSON}}"
].join("\n");

/** 官方 API 模型 ID，见 https://api-docs.deepseek.com */
const DEEPSEEK_MODEL = "deepseek-v4-pro";

/** 视频配音默认走国内线路：FreeTTS（晓晓）优先，失败再回退 Google TTS */
const TTS_DEFAULT_MODE = "domestic";
const TTS_DOMESTIC_VOICE = "zh-CN-XiaoxiaoNeural";

function getTtsProviderOrder(mode = TTS_DEFAULT_MODE) {
  return mode === "global" ? ["google", "freetts"] : ["freetts", "google"];
}

const state = {
  recording: false,
  apiKey: "",
  steps: [],
  /** DeepSeek 提示词（可在侧栏编辑） */
  aiPromptTutorial: DEFAULT_AI_PROMPT_TUTORIAL,
  aiPromptSmart: DEFAULT_AI_PROMPT_SMART
};

let initialized = false;
let initPromise = null;

async function loadState() {
  if (initialized) {
    return;
  }
  const result = await chrome.storage.local.get([
    STORAGE_KEY,
    RECORDING_ACTIVE_KEY,
    AI_PROMPT_TUTORIAL_KEY,
    AI_PROMPT_SMART_KEY
  ]);
  if (!result[STORAGE_KEY]) {
    state.aiPromptTutorial =
      typeof result[AI_PROMPT_TUTORIAL_KEY] === "string" &&
      String(result[AI_PROMPT_TUTORIAL_KEY]).trim()
        ? String(result[AI_PROMPT_TUTORIAL_KEY])
        : DEFAULT_AI_PROMPT_TUTORIAL;
    state.aiPromptSmart =
      typeof result[AI_PROMPT_SMART_KEY] === "string" && String(result[AI_PROMPT_SMART_KEY]).trim()
        ? String(result[AI_PROMPT_SMART_KEY])
        : DEFAULT_AI_PROMPT_SMART;
    initialized = true;
    return;
  }

  const saved = result[STORAGE_KEY];
  state.recording = Boolean(saved.recording);
  state.apiKey = saved.apiKey || "";
  state.steps = Array.isArray(saved.steps) ? saved.steps : [];

  state.aiPromptTutorial =
    typeof result[AI_PROMPT_TUTORIAL_KEY] === "string" &&
    String(result[AI_PROMPT_TUTORIAL_KEY]).trim()
      ? String(result[AI_PROMPT_TUTORIAL_KEY])
      : DEFAULT_AI_PROMPT_TUTORIAL;
  state.aiPromptSmart =
    typeof result[AI_PROMPT_SMART_KEY] === "string" && String(result[AI_PROMPT_SMART_KEY]).trim()
      ? String(result[AI_PROMPT_SMART_KEY])
      : DEFAULT_AI_PROMPT_SMART;
  initialized = true;

  if (typeof result[RECORDING_ACTIVE_KEY] !== "boolean") {
    await chrome.storage.local.set({
      [RECORDING_ACTIVE_KEY]: state.recording
    });
  }
}

async function ensureInitialized() {
  if (initialized) {
    return;
  }
  if (!initPromise) {
    initPromise = loadState().finally(() => {
      initPromise = null;
    });
  }
  await initPromise;
}

async function persistState() {
  await chrome.storage.local.set({
    [STORAGE_KEY]: {
      recording: state.recording,
      apiKey: state.apiKey,
      steps: state.steps
    },
    [RECORDING_ACTIVE_KEY]: state.recording
  });
}

function applyPromptTemplate(template, payloadJson, fallback) {
  const base = typeof template === "string" && template.trim() ? template : fallback;
  const safePayload = String(payloadJson || "");
  if (!base.includes("{{INPUT_STEPS_JSON}}")) {
    // 没找到占位符时，追加到末尾兜底（尽量不让用户误删变量导致完全失效）
    const extra = `\n输入步骤（JSON）：{{INPUT_STEPS_JSON}}`;
    return (base + extra).replace(/\{\{INPUT_STEPS_JSON\}\}/g, safePayload);
  }
  return base.replace(/\{\{INPUT_STEPS_JSON\}\}/g, safePayload);
}

function buildStepDescription(step) {
  const mainText = step.text || step.placeholder || step.title || step.tagName || "目标元素";
  return `点击「${mainText}」继续。`;
}

function stripJsonFences(text) {
  let t = text.trim();
  if (t.startsWith("```")) {
    t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  }
  return t.trim();
}

/**
 * 按 AI 给出的 segments 合并原始步骤；截图取每组「最后一条」原始步骤。
 * 返回的 stepLines 与 mergedSteps 长度一致。
 */
function buildMergedStepsAndLines(originalSteps, segments) {
  const n = originalSteps.length;
  if (!Array.isArray(segments) || !segments.length) {
    return null;
  }
  const merged = [];
  const stepLines = [];
  for (const seg of segments) {
    const idxs = [...new Set(
      (seg.indices || seg.sourceIndices || [])
        .map((x) => Number(x))
        .filter((i) => i >= 1 && i <= n && Number.isFinite(i))
    )].sort((a, b) => a - b);
    if (!idxs.length) {
      continue;
    }
    const last = originalSteps[idxs[idxs.length - 1] - 1];
    const desc = String(seg.description || seg.stepText || "").trim();
    const line = desc || buildStepDescription(last);
    stepLines.push(line);
    merged.push({
      stepNumber: merged.length + 1,
      tagName: last.tagName || "unknown",
      text: desc || last.text || "",
      placeholder: last.placeholder || "",
      title: last.title || "",
      context: last.context || "",
      rect: last.rect || null,
      screenshot: last.screenshot
    });
  }
  if (!merged.length) {
    return null;
  }
  return { mergedSteps: merged, stepLines };
}

/**
 * 合并重复步骤、删除多余步骤，并生成 Markdown；无 API Key 时仅为逐步骤润色（不删减步骤）。
 */
async function generateSmartTutorial(steps) {
  const beforeCount = steps.length;
  if (!beforeCount) {
    throw new Error("没有步骤");
  }

  if (!state.apiKey) {
    const tutorial = await generateTutorialWithAI(steps);
    const stable = steps.map((s, i) => ({ ...s, stepNumber: i + 1 }));
    return {
      title: tutorial.title,
      intro: tutorial.intro,
      mergedSteps: stable,
      markdown: generateMarkdown(stable, tutorial),
      beforeCount,
      afterCount: beforeCount,
      deduped: false
    };
  }

  const payload = steps.map((s, i) => ({
    index: i + 1,
    tag: s.tagName,
    text: s.text,
    placeholder: s.placeholder,
    title: s.title
  }));

  const payloadJson = JSON.stringify(payload);
  const prompt = applyPromptTemplate(
    state.aiPromptSmart,
    payloadJson,
    DEFAULT_AI_PROMPT_SMART
  );

  try {
    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.apiKey}`
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        temperature: 0.2,
        messages: [{ role: "user", content: prompt }]
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`DeepSeek 请求失败: ${response.status} ${errorText}`);
    }

    const data = await response.json();
    const raw = data?.choices?.[0]?.message?.content?.trim();
    if (!raw) {
      throw new Error("DeepSeek 返回空内容");
    }

    const parsed = JSON.parse(stripJsonFences(raw));
    const title = String(parsed.title || "").trim() || "网页操作教程";
    const intro =
      String(parsed.intro || "").trim() || `按顺序完成以下 ${beforeCount} 步中的有效操作。`;
    const segments = parsed.segments;

    const built = buildMergedStepsAndLines(steps, segments);
    if (!built?.mergedSteps?.length) {
      throw new Error("合并结果为空");
    }

    const { mergedSteps, stepLines } = built;

    const tutorial = {
      title,
      intro,
      steps: stepLines
    };

    const markdown = generateMarkdown(mergedSteps, tutorial);

    return {
      title,
      intro,
      mergedSteps,
      markdown,
      beforeCount,
      afterCount: mergedSteps.length,
      deduped: mergedSteps.length !== beforeCount
    };
  } catch (error) {
    console.warn("智能整理失败，退回逐步润色（不删减步骤）", error);
    const tutorial = await generateTutorialWithAI(steps);
    const stable = steps.map((s, i) => ({ ...s, stepNumber: i + 1 }));
    return {
      title: tutorial.title,
      intro: tutorial.intro,
      mergedSteps: stable,
      markdown: generateMarkdown(stable, tutorial),
      beforeCount,
      afterCount: beforeCount,
      deduped: false
    };
  }
}

async function generateTutorialWithAI(steps) {
  if (!state.apiKey) {
    return {
      title: "网页操作教程",
      intro: `按下面 ${steps.length} 步操作即可完成本次流程。`,
      steps: steps.map(buildStepDescription)
    };
  }

  const payload = steps.map((s, i) => ({
    index: i + 1,
    tag: s.tagName,
    text: s.text,
    placeholder: s.placeholder,
    title: s.title
  }));

  const payloadJson = JSON.stringify(payload);
  const prompt = applyPromptTemplate(
    state.aiPromptTutorial,
    payloadJson,
    DEFAULT_AI_PROMPT_TUTORIAL
  );

  const response = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${state.apiKey}`
    },
    body: JSON.stringify({
      model: DEEPSEEK_MODEL,
      temperature: 0.25,
      messages: [{ role: "user", content: prompt }]
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`DeepSeek 请求失败: ${response.status} ${errorText}`);
  }

  const data = await response.json();
  const raw = data?.choices?.[0]?.message?.content?.trim();
  if (!raw) {
    throw new Error("DeepSeek 返回空内容");
  }

  try {
    const parsed = JSON.parse(stripJsonFences(raw));
    const title = String(parsed.title || "").trim();
    const intro = String(parsed.intro || "").trim();
    const stepLines = parsed.steps;

    if (!Array.isArray(stepLines) || stepLines.length !== steps.length) {
      throw new Error("steps 数量与录制不一致");
    }

    return {
      title: title || "网页操作教程",
      intro: intro || `按顺序完成以下 ${steps.length} 步即可。`,
      steps: stepLines.map((item) => String(item))
    };
  } catch (error) {
    console.warn("AI 结构化解析失败，使用兜底。", error);
    return {
      title: "网页操作教程",
      intro: `按下面 ${steps.length} 步操作即可完成本次流程。`,
      steps: steps.map(buildStepDescription)
    };
  }
}

function sanitizeFilename(name) {
  const cleaned = String(name || "教程")
    .replace(/[\\/:*?"<>|\r\n]/g, "")
    .trim()
    .slice(0, 80);
  return cleaned || "教程";
}

function toBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function splitTtsChunks(text, maxLen = 220) {
  const input = String(text || "").trim();
  if (!input) {
    return [];
  }
  if (input.length <= maxLen) {
    return [input];
  }
  const chunks = [];
  let buf = "";
  for (const ch of input) {
    buf += ch;
    if (buf.length >= maxLen && /[，。！？；,.!?; ]/.test(ch)) {
      chunks.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) {
    chunks.push(buf.trim());
  }
  return chunks;
}

async function fetchGoogleTts(chunk) {
  const url =
    "https://translate.googleapis.com/translate_tts?ie=UTF-8" +
    `&q=${encodeURIComponent(chunk)}` +
    "&tl=zh-CN&client=tw-ob";
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeoutMs = 60000;
    const timer = setTimeout(() => controller.abort("tts-timeout"), timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`GoogleTTS状态码: ${resp.status}`);
      }
      return await resp.arrayBuffer();
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`GoogleTTS失败: ${lastError?.message || "未知错误"}`);
}

async function fetchFreeTts(chunk) {
  const ttsResp = await fetch("https://freetts.org/api/tts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      text: chunk,
      voice: TTS_DOMESTIC_VOICE,
      rate: "+0%",
      pitch: "+0Hz"
    })
  });
  if (!ttsResp.ok) {
    throw new Error(`FreeTTS /tts 状态码: ${ttsResp.status}`);
  }
  const ttsJson = await ttsResp.json();
  if (!ttsJson?.file_id) {
    throw new Error("FreeTTS 未返回 file_id");
  }
  const audioResp = await fetch(`https://freetts.org/api/audio/${ttsJson.file_id}`);
  if (!audioResp.ok) {
    throw new Error(`FreeTTS /audio 状态码: ${audioResp.status}`);
  }
  return await audioResp.arrayBuffer();
}

async function synthesizeTtsChunks(text, mode = TTS_DEFAULT_MODE) {
  const chunks = splitTtsChunks(text);
  if (!chunks.length) {
    return { dataUrls: [], source: "none", mode };
  }
  const dataUrls = [];
  let chosenSource = "unknown";
  const order = getTtsProviderOrder(mode);

  for (const chunk of chunks) {
    let mp3ArrayBuffer = null;
    const errors = [];

    for (const source of order) {
      try {
        if (source === "google") {
          mp3ArrayBuffer = await fetchGoogleTts(chunk);
          chosenSource = "google";
        } else {
          mp3ArrayBuffer = await fetchFreeTts(chunk);
          chosenSource = "freetts";
        }
        break;
      } catch (e) {
        errors.push(`${source}: ${e?.message || "未知错误"}`);
      }
    }

    if (!mp3ArrayBuffer) {
      throw new Error(`TTS失败(${mode}): ${errors.join("; ")}`);
    }

    dataUrls.push(`data:audio/mpeg;base64,${toBase64(mp3ArrayBuffer)}`);
  }

  return { dataUrls, source: chosenSource, mode };
}

function generateMarkdown(steps, tutorial) {
  let md = `# ${tutorial.title}\n\n`;
  md += `${tutorial.intro}\n\n`;

  steps.forEach((step, index) => {
    const line = tutorial.steps[index] || buildStepDescription(step);
    md += `## 第 ${index + 1} 步\n\n`;
    md += `${line}\n\n`;
    md += `![步骤 ${index + 1}](${step.screenshot})\n\n`;
  });

  return md;
}

async function downloadMarkdown(markdownText, baseTitle) {
  const encoded = encodeURIComponent(markdownText);
  const url = `data:text/markdown;charset=utf-8,${encoded}`;
  const filename = `${sanitizeFilename(baseTitle)}.md`;

  await chrome.downloads.download({
    url,
    filename,
    saveAs: true
  });
}

async function captureStep(message, sender) {
  const tab = sender.tab;
  if (!tab) {
    throw new Error("无法定位当前标签页");
  }

  const delayMsRaw = Number(message.captureDelayMs);
  const delayMs = Number.isFinite(delayMsRaw)
    ? Math.max(0, Math.min(220, Math.round(delayMsRaw)))
    : 80;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });

  const step = {
    stepNumber: state.steps.length + 1,
    tagName: message.tagName || "unknown",
    text: message.text || "",
    placeholder: message.placeholder || "",
    title: message.title || "",
    context: message.context || "",
    rect: message.rect || null,
    screenshot
  };

  state.steps.push(step);
  await persistState();
  return { ok: true };
}

/**
 * 新开标签页 / 首次导航时，content script 往往尚未就绪，单次 sendMessage 会失败。
 * 录制中需多次重试，否则新标签里 isRecording 一直为 false。
 */
async function notifyRecordingStartedToTab(tabId) {
  if (!tabId) {
    return;
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: "RECORDING_STARTED" });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)));
    }
  }
}

async function broadcastRecording(active) {
  const tabs = await chrome.tabs.query({});
  const messageType = active ? "RECORDING_STARTED" : "RECORDING_STOPPED";

  if (active) {
    await Promise.all(
      tabs.filter((t) => t.id).map((t) => notifyRecordingStartedToTab(t.id))
    );
    return;
  }

  for (const tab of tabs) {
    if (!tab.id) {
      continue;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: messageType });
    } catch {
      /* 页面未注入或受限 */
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup.addListener(loadState);
loadState();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void (async () => {
    await ensureInitialized();
    if (!state.recording || changeInfo.status !== "complete") {
      return;
    }
    await notifyRecordingStartedToTab(tabId);
  })();
});

chrome.tabs.onCreated.addListener((tab) => {
  void (async () => {
    await ensureInitialized();
    if (!state.recording || !tab.id) {
      return;
    }
    await notifyRecordingStartedToTab(tab.id);
  })();
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  void (async () => {
    await ensureInitialized();
    if (!state.recording) {
      return;
    }
    await notifyRecordingStartedToTab(activeInfo.tabId);
  })();
});

chrome.webNavigation.onCompleted.addListener((details) => {
  if (details.frameId !== 0) {
    return;
  }
  void (async () => {
    await ensureInitialized();
    if (!state.recording || !details.tabId) {
      return;
    }
    await notifyRecordingStartedToTab(details.tabId);
  })();
});

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) {
    return;
  }
  void (async () => {
    await ensureInitialized();
    if (!state.recording || !details.tabId) {
      return;
    }
    await notifyRecordingStartedToTab(details.tabId);
  })();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    await ensureInitialized();

    switch (message.type) {
      case "GET_STATE":
        sendResponse({
          recording: state.recording,
          apiKey: state.apiKey,
          stepCount: state.steps.length
        });
        break;

      case "SET_API_KEY":
        state.apiKey = message.apiKey || "";
        await persistState();
        sendResponse({ ok: true });
        break;

      case "GET_AI_PROMPTS":
        sendResponse({
          ok: true,
          tutorialPrompt: state.aiPromptTutorial,
          smartPrompt: state.aiPromptSmart
        });
        break;

      case "SET_AI_PROMPTS": {
        const t = String(message.tutorialPrompt || "").trim();
        const s = String(message.smartPrompt || "").trim();
        state.aiPromptTutorial =
          t.length > 20 ? t : DEFAULT_AI_PROMPT_TUTORIAL;
        state.aiPromptSmart =
          s.length > 20 ? s : DEFAULT_AI_PROMPT_SMART;

        await chrome.storage.local.set({
          [AI_PROMPT_TUTORIAL_KEY]: state.aiPromptTutorial,
          [AI_PROMPT_SMART_KEY]: state.aiPromptSmart
        });
        sendResponse({ ok: true });
        break;
      }

      case "START_RECORDING":
        state.recording = true;
        state.steps = [];
        await persistState();
        await broadcastRecording(true);
        sendResponse({ ok: true });
        break;

      case "STOP_RECORDING":
        state.recording = false;
        await persistState();
        await broadcastRecording(false);
        sendResponse({ ok: true });
        break;

      case "DELETE_STEP": {
        const idx = message.index;
        if (typeof idx !== "number" || idx < 0 || idx >= state.steps.length) {
          sendResponse({ ok: false, error: "无效的步骤序号" });
          break;
        }
        state.steps.splice(idx, 1);
        state.steps.forEach((s, i) => {
          s.stepNumber = i + 1;
        });
        await persistState();
        sendResponse({ ok: true });
        break;
      }

      case "CLEAR_STEPS":
        state.steps = [];
        await persistState();
        sendResponse({ ok: true });
        break;

      case "REQUEST_STEP_NUMBER":
        if (!state.recording) {
          sendResponse({ ok: false, error: "当前未开始录制" });
          break;
        }
        sendResponse({ ok: true, stepNumber: state.steps.length + 1 });
        break;

      case "CAPTURE_STEP":
        if (!state.recording) {
          sendResponse({ ok: false, error: "当前未开始录制" });
          break;
        }
        sendResponse(await captureStep(message, sender));
        break;

      case "EXPORT_MARKDOWN": {
        const rawMd = message.markdown != null ? String(message.markdown).trim() : "";
        if (rawMd) {
          const downloadTitle =
            sanitizeFilename(message.downloadTitle || message.title || "") || "教程";
          await downloadMarkdown(rawMd, downloadTitle);
          sendResponse({ ok: true });
          break;
        }
        if (!state.steps.length) {
          sendResponse({ ok: false, error: "没有可导出的步骤" });
          break;
        }
        const tutorial = await generateTutorialWithAI(state.steps);
        const markdown = generateMarkdown(state.steps, tutorial);
        await downloadMarkdown(markdown, tutorial.title);
        sendResponse({ ok: true });
        break;
      }

      case "GENERATE_AI_MARKDOWN":
        if (!state.steps.length) {
          sendResponse({ ok: false, error: "没有可生成的步骤" });
          break;
        }
        {
          const smart = await generateSmartTutorial(state.steps);
          state.steps = smart.mergedSteps;
          state.steps.forEach((s, i) => {
            s.stepNumber = i + 1;
          });
          await persistState();
          sendResponse({
            ok: true,
            markdown: smart.markdown,
            title: smart.title,
            beforeCount: smart.beforeCount,
            afterCount: smart.afterCount,
            deduped: smart.deduped
          });
        }
        break;

      case "GENERATE_TTS_AUDIO":
        if (!message.text || !String(message.text).trim()) {
          sendResponse({ ok: false, error: "缺少语音文本" });
          break;
        }
        {
          const mode =
            message.mode === "global" ? "global" : TTS_DEFAULT_MODE;
          const tts = await synthesizeTtsChunks(String(message.text), mode);
          sendResponse({
            ok: true,
            dataUrls: tts.dataUrls,
            source: tts.source,
            mode: tts.mode
          });
        }
        break;

      default:
        sendResponse({ ok: false, error: "未知消息类型" });
        break;
    }
  })().catch((error) => {
    console.error("消息处理失败:", error);
    sendResponse({ ok: false, error: error.message || "未知错误" });
  });

  return true;
});
