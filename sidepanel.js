const STORAGE_KEY = "stepmaster_state";
const RECORDING_ACTIVE_KEY = "stepmaster_recording_active";
const AI_MD_CACHE_KEY = "stepmaster_ai_md_cache";

const apiKeyInput = document.getElementById("apiKeyInput");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const exportBtn = document.getElementById("exportBtn");
const clearBtn = document.getElementById("clearBtn");
const aiOptimizeBtn = document.getElementById("aiOptimizeBtn");
const copyMdBtn = document.getElementById("copyMdBtn");
const videoBtn = document.getElementById("videoBtn");
const statusEl = document.getElementById("status");
const stepListEl = document.getElementById("stepList");
const previewEl = document.getElementById("preview");
const videoProgressWrap = document.getElementById("videoProgressWrap");
const videoProgressBar = document.getElementById("videoProgressBar");
const videoProgressText = document.getElementById("videoProgressText");
const debugLogEl = document.getElementById("debugLog");
const copyLogBtn = document.getElementById("copyLogBtn");
const clearLogBtn = document.getElementById("clearLogBtn");
const previewWrap = document.getElementById("previewWrap");
const mdEditor = document.getElementById("mdEditor");
const aiPromptTutorialEl = document.getElementById("aiPromptTutorialEl");
const aiPromptSmartEl = document.getElementById("aiPromptSmartEl");
let aiMarkdownCache = "";
let videoDebugLogs = [];
let lastStepSignature = "";
/** 是否在编辑 Markdown 源码（避免 storage 刷新覆盖未保存的正文） */
let mdEditMode = false;
let mdSaveTimer = null;

let aiPromptSaveTimer = null;

async function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function isSafeImageUrl(src) {
  if (!src || typeof src !== "string") {
    return false;
  }
  return /^(https?:\/\/|data:image\/[a-z0-9.+-]+;base64,)/i.test(src.trim());
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

/**
 * 侧边栏预览：## / ###、段落、独占一行的 ![alt](url)；图片仅允许 http(s) 或 data:image/*;base64,
 */
function markdownPreviewToHtml(md) {
  const lines = md.split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t) {
      i++;
      continue;
    }

    if (t.startsWith("## ") && !t.startsWith("### ")) {
      html += `<h2>${escapeHtml(t.slice(3))}</h2>`;
      i++;
      continue;
    }

    if (t.startsWith("### ")) {
      html += `<h3>${escapeHtml(t.slice(4))}</h3>`;
      i++;
      continue;
    }

    const imgMatch = t.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (imgMatch && isSafeImageUrl(imgMatch[2])) {
      const alt = escapeHtml(imgMatch[1]);
      const srcAttr = escapeAttr(imgMatch[2].trim());
      html += `<figure class="md-img-wrap"><img class="md-img" src="${srcAttr}" alt="${alt}" /></figure>`;
      i++;
      continue;
    }

    const paraLines = [raw.trim()];
    i++;
    while (i < lines.length) {
      const nt = lines[i].trim();
      if (!nt) {
        break;
      }
      if (
        nt.startsWith("## ") ||
        nt.startsWith("### ") ||
        /^!\[/.test(nt)
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i++;
    }
    const paraText = paraLines.join("\n").trim();
    html += `<p>${escapeHtml(paraText).replace(/\n/g, "<br/>")}</p>`;
  }

  return html || `<p class="md-muted">${escapeHtml("（无可预览内容）")}</p>`;
}

function buildPreviewMarkdown(steps) {
  if (!steps?.length) {
    return "暂无步骤，请在网页中点击可交互元素进行录制。";
  }
  let md = "";

  steps.forEach((step, index) => {
    const label = step.text || step.placeholder || step.title || step.tagName || "元素";
    md += `### 第 ${index + 1} 步\n\n`;
    md += `${label}\n\n`;
    if (step.screenshot) {
      md += `![步骤 ${index + 1}](${step.screenshot})\n\n`;
    }
  });

  return md;
}

function renderPreview(steps) {
  const md = buildPreviewMarkdown(steps || []);
  previewEl.innerHTML = markdownPreviewToHtml(md);
}

function buildStepsSignature(steps) {
  return (steps || [])
    .map((s) => [
      s.stepNumber || 0,
      s.tagName || "",
      s.text || "",
      s.placeholder || "",
      s.title || "",
      (s.screenshot || "").length
    ].join("|"))
    .join("||");
}

function renderStepList(steps) {
  stepListEl.innerHTML = "";

  if (!steps?.length) {
    const empty = document.createElement("div");
    empty.className = "step-row";
    empty.textContent = "暂无步骤";
    stepListEl.appendChild(empty);
    return;
  }

  steps.forEach((step, index) => {
    const row = document.createElement("div");
    row.className = "step-row";

    const meta = document.createElement("div");
    meta.className = "step-meta";
    const snippet = step.text || step.placeholder || step.title || step.tagName || "元素";
    meta.textContent = `${index + 1}. ${snippet}`;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "del";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async () => {
      delBtn.disabled = true;
      try {
        const res = await sendMessage({ type: "DELETE_STEP", index });
        if (!res?.ok) {
          throw new Error(res?.error || "删除失败");
        }
      } catch (e) {
        alert(`删除失败: ${e.message}`);
      } finally {
        delBtn.disabled = false;
      }
    });

    row.appendChild(meta);
    row.appendChild(delBtn);
    stepListEl.appendChild(row);
  });
}

function updateRecordingButtons(recording) {
  if (recording) {
    startBtn.hidden = true;
    stopBtn.hidden = false;
  } else {
    startBtn.hidden = false;
    stopBtn.hidden = true;
  }
}

function renderFromStored(data) {
  if (!data) {
    statusEl.textContent = "状态: 未初始化";
    previewEl.innerHTML = "";
    renderStepList([]);
    updateRecordingButtons(false);
    aiMarkdownCache = "";
    lastStepSignature = "";
    mdEditMode = false;
    previewEl.hidden = false;
    mdEditor.hidden = true;
    previewWrap?.classList.remove("is-editing");
    return;
  }

  const recordingText = data.recording ? "录制中" : "未录制";
  statusEl.textContent = `状态: ${recordingText} | 步骤数: ${data.steps?.length || 0}`;
  apiKeyInput.value = data.apiKey || "";
  renderStepList(data.steps || []);
  if (!mdEditMode) {
    previewEl.hidden = false;
    mdEditor.hidden = true;
    previewWrap?.classList.remove("is-editing");
    if (aiMarkdownCache) {
      previewEl.innerHTML = markdownPreviewToHtml(aiMarkdownCache);
    } else {
      renderPreview(data.steps || []);
    }
  } else {
    previewEl.hidden = true;
    mdEditor.hidden = false;
    previewWrap?.classList.add("is-editing");
  }
  updateRecordingButtons(Boolean(data.recording));
}

async function refreshFromStorage() {
  const result = await chrome.storage.local.get([
    STORAGE_KEY,
    AI_MD_CACHE_KEY
  ]);
  const state = result[STORAGE_KEY];
  const steps = state?.steps || [];
  lastStepSignature = buildStepsSignature(steps);

  const cache = result[AI_MD_CACHE_KEY];
  if (cache?.markdown && cache?.stepsSignature === lastStepSignature) {
    aiMarkdownCache = cache.markdown;
  } else {
    aiMarkdownCache = "";
  }

  renderFromStored(state);
}

async function refreshAiPrompts() {
  if (!aiPromptTutorialEl || !aiPromptSmartEl) {
    return;
  }
  const res = await sendMessage({ type: "GET_AI_PROMPTS" }).catch(() => null);
  if (!res?.ok) {
    return;
  }
  if (typeof res.tutorialPrompt === "string") {
    aiPromptTutorialEl.value = res.tutorialPrompt;
  }
  if (typeof res.smartPrompt === "string") {
    aiPromptSmartEl.value = res.smartPrompt;
  }
}

function scheduleAiPromptSave() {
  if (!aiPromptTutorialEl || !aiPromptSmartEl) {
    return;
  }
  clearTimeout(aiPromptSaveTimer);
  aiPromptSaveTimer = setTimeout(() => {
    void sendMessage({
      type: "SET_AI_PROMPTS",
      tutorialPrompt: aiPromptTutorialEl.value,
      smartPrompt: aiPromptSmartEl.value
    });
  }, 600);
}

aiPromptTutorialEl?.addEventListener("input", () => {
  scheduleAiPromptSave();
});
aiPromptSmartEl?.addEventListener("input", () => {
  scheduleAiPromptSave();
});

async function getCurrentDraftMarkdown() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const steps = result[STORAGE_KEY]?.steps || [];
  return buildPreviewMarkdown(steps);
}

async function getCurrentSteps() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY]?.steps || [];
}

async function loadImageFromUrl(src) {
  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function parseScenesFromMarkdown(md) {
  const lines = md.split("\n");
  const scenes = [];
  let current = null;

  const pushCurrent = () => {
    if (!current) {
      return;
    }
    const subtitle = current.paragraphs.join(" ").trim();
    scenes.push({
      title: current.title || `步骤 ${scenes.length + 1}`,
      subtitle: subtitle || "请按图示完成当前步骤",
      image: current.image || ""
    });
    current = null;
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      continue;
    }
    if (t.startsWith("## ") || t.startsWith("### ")) {
      pushCurrent();
      current = { title: t.replace(/^#{2,3}\s+/, ""), paragraphs: [], image: "" };
      continue;
    }
    const img = t.match(/^!\[[^\]]*\]\(([^)]+)\)\s*$/);
    if (img) {
      if (!current) {
        current = { title: `步骤 ${scenes.length + 1}`, paragraphs: [], image: "" };
      }
      current.image = img[1].trim();
      continue;
    }
    if (!current) {
      current = { title: `步骤 ${scenes.length + 1}`, paragraphs: [], image: "" };
    }
    current.paragraphs.push(t);
  }
  pushCurrent();

  return scenes.filter((s) => s.title || s.subtitle || s.image);
}

function buildScenesFromSteps(steps) {
  return (steps || []).map((step, idx) => ({
    title: `第 ${idx + 1} 步`,
    subtitle:
      step.text || step.placeholder || step.title || step.tagName || "请按图示完成当前步骤",
    image: step.screenshot || ""
  }));
}

function extractNarrationsFromMarkdown(md) {
  const lines = String(md || "").split("\n");
  const narrations = [];
  let current = [];

  const flush = () => {
    if (current.length) {
      narrations.push(current.join(" ").trim());
      current = [];
    }
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      continue;
    }
    if (t.startsWith("#")) {
      flush();
      continue;
    }
    if (/^!\[[^\]]*\]\(([^)]+)\)\s*$/.test(t)) {
      continue;
    }
    current.push(t);
  }
  flush();
  return narrations.filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setVideoProgress(value, text) {
  const safe = Math.max(0, Math.min(100, Math.round(value)));
  videoProgressBar.value = safe;
  videoProgressText.textContent = text || `${safe}%`;
}

function logVideo(message, data) {
  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  let line = `[${time}] ${message}`;
  if (typeof data !== "undefined") {
    try {
      line += ` | ${typeof data === "string" ? data : JSON.stringify(data)}`;
    } catch {
      line += " | [无法序列化]";
    }
  }
  videoDebugLogs.push(line);
  if (videoDebugLogs.length > 400) {
    videoDebugLogs = videoDebugLogs.slice(-300);
  }
  if (debugLogEl) {
    debugLogEl.textContent = videoDebugLogs.join("\n");
    debugLogEl.scrollTop = debugLogEl.scrollHeight;
  }
}

function clearVideoLogs() {
  videoDebugLogs = [];
  if (debugLogEl) {
    debugLogEl.textContent = "";
  }
}

function drawSceneFrame(ctx, canvas, scene, progress) {
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, w, h);

  const padding = 36;
  const titleY = 58;
  ctx.fillStyle = "#e5e7eb";
  ctx.font = "bold 36px 'Microsoft YaHei', sans-serif";
  ctx.fillText(scene.title || "步骤", padding, titleY);

  const imageAreaTop = 88;
  const imageAreaHeight = h - 240;
  if (scene._imgObj) {
    const img = scene._imgObj;
    const scale = Math.min((w - padding * 2) / img.width, imageAreaHeight / img.height);
    const iw = img.width * scale;
    const ih = img.height * scale;
    const ix = (w - iw) / 2;
    const iy = imageAreaTop + (imageAreaHeight - ih) / 2;
    ctx.drawImage(img, ix, iy, iw, ih);
  } else {
    ctx.fillStyle = "#1f2937";
    ctx.fillRect(padding, imageAreaTop, w - padding * 2, imageAreaHeight);
  }

  // 底部字幕区
  const subH = 130;
  ctx.fillStyle = "rgba(0,0,0,0.62)";
  ctx.fillRect(0, h - subH, w, subH);
  ctx.fillStyle = "#ffffff";
  ctx.font = "28px 'Microsoft YaHei', sans-serif";
  const subtitle = scene.subtitle || "";
  const maxChars = 40;
  const lines = [];
  for (let i = 0; i < subtitle.length; i += maxChars) {
    lines.push(subtitle.slice(i, i + maxChars));
  }
  for (let i = 0; i < lines.length && i < 3; i++) {
    ctx.fillText(lines[i], padding, h - subH + 44 + i * 34);
  }
}

async function loadSingleSceneImage(imageUrl) {
  if (!imageUrl || !isSafeImageUrl(imageUrl)) {
    return null;
  }
  try {
    return await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imageUrl;
    });
  } catch {
    return null;
  }
}

function withTimeout(promise, ms, label = "操作超时") {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

async function getSceneAudioBuffer(audioCtx, text) {
  logVideo("请求TTS", { textLen: String(text || "").length });
  let result = null;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      result = await withTimeout(
        sendMessage({ type: "GENERATE_TTS_AUDIO", text }),
        70000,
        "TTS生成超时"
      );
      break;
    } catch (e) {
      lastError = e;
      logVideo("TTS请求重试", {
        attempt: attempt + 1,
        error: e?.message || "未知错误"
      });
      if (attempt === 0) {
        await sleep(600);
      }
    }
  }
  if (!result) {
    throw lastError || new Error("TTS生成失败");
  }
  const dataUrls = result?.dataUrls;
  if (!result?.ok || !Array.isArray(dataUrls) || !dataUrls.length) {
    logVideo("TTS返回为空/失败", { ok: result?.ok, error: result?.error || "" });
    return null;
  }
  const source = result?.source || "unknown";
  logVideo("TTS分段数", { segments: dataUrls.length, source });

  function trimFreeTtsTail(audioBuffer) {
    if (!audioBuffer) {
      return null;
    }
    const duration = Number(audioBuffer.duration) || audioBuffer.length / audioBuffer.sampleRate;
    // Free tier watermark/label通常在结尾几秒：优先裁尾，但要保留最后一点内容，避免切到正文
    const keepMinSec = 0.9;
    const minSec = 1.2;
    const maxSec = 3.0;
    let trimSec = duration * 0.33;
    trimSec = Math.min(maxSec, Math.max(minSec, trimSec));
    trimSec = Math.min(trimSec, duration - keepMinSec);
    if (!Number.isFinite(trimSec) || trimSec <= 0.01) {
      return audioBuffer;
    }
    const trimSamples = Math.floor(trimSec * audioBuffer.sampleRate);
    const newLen = Math.max(1, audioBuffer.length - trimSamples);
    if (newLen >= audioBuffer.length) {
      return audioBuffer;
    }
    const clipped = audioCtx.createBuffer(
      audioBuffer.numberOfChannels,
      newLen,
      audioBuffer.sampleRate
    );
    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
      clipped
        .getChannelData(ch)
        .set(audioBuffer.getChannelData(ch).subarray(0, newLen));
    }
    return clipped;
  }

  const parts = [];
  for (const u of dataUrls) {
    const resp = await withTimeout(fetch(u), 5000, "TTS音频读取超时");
    const ab = await resp.arrayBuffer();
    const decoded = await withTimeout(
      audioCtx.decodeAudioData(ab.slice(0)),
      6000,
      "TTS解码超时"
    );
    parts.push(decoded);
  }

  if (parts.length === 1) {
    let outSingle = parts[0];
    if (source === "freetts") {
      const before = outSingle.duration;
      const clipped = trimFreeTtsTail(outSingle);
      if (clipped && clipped !== outSingle) {
        outSingle = clipped;
        logVideo("FreeTTS尾部裁剪(自适应)", {
          beforeSec: Number(before.toFixed(2)),
          afterSec: Number(outSingle.duration.toFixed(2))
        });
      }
    }
    return outSingle;
  }

  const channels = Math.max(...parts.map((p) => p.numberOfChannels));
  const sampleRate = parts[0].sampleRate;
  let finalParts = parts;
  if (source === "freetts") {
    // 多段拼接时，每段都可能自带尾部水印：先逐段裁尾，再拼接，避免“中间残留一截水印”
    finalParts = parts
      .map((p, i) => {
        const out = trimFreeTtsTail(p);
        return out || p;
      })
      .filter(Boolean);
  }
  const totalLength = parts.reduce((n, p) => n + p.length, 0);
  const out = audioCtx.createBuffer(
    channels,
    finalParts.reduce((n, p) => n + p.length, 0),
    sampleRate
  );
  let offset = 0;
  for (const p of finalParts) {
    for (let ch = 0; ch < channels; ch++) {
      const src = p.getChannelData(Math.min(ch, p.numberOfChannels - 1));
      out.getChannelData(ch).set(src, offset);
    }
    offset += p.length;
  }
  return out;
}

async function resampleToMono(audioBuffer, targetRate = 48000) {
  if (!audioBuffer) {
    return null;
  }
  if (audioBuffer.sampleRate === targetRate && audioBuffer.numberOfChannels === 1) {
    return audioBuffer;
  }
  const length = Math.max(1, Math.ceil(audioBuffer.duration * targetRate));
  const offline = new OfflineAudioContext(1, length, targetRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start();
  return await offline.startRendering();
}

async function chooseWebCodecsConfig(width, height, fps) {
  const videoCandidates = [
    { codec: "avc1.42001f", width, height, framerate: fps, bitrate: 2_200_000 },
    { codec: "avc1.4d001f", width, height, framerate: fps, bitrate: 3_200_000 }
  ];
  let videoConfig = null;
  for (const c of videoCandidates) {
    try {
      const support = await VideoEncoder.isConfigSupported(c);
      if (support?.supported) {
        videoConfig = support.config || c;
        break;
      }
    } catch {
      // ignore
    }
  }
  if (!videoConfig) {
    throw new Error("WebCodecs 不支持 H264 编码");
  }

  const audioCandidates = [
    { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 }
  ];
  let audioConfig = null;
  for (const c of audioCandidates) {
    try {
      const support = await AudioEncoder.isConfigSupported(c);
      if (support?.supported) {
        audioConfig = support.config || c;
        break;
      }
    } catch {
      // ignore
    }
  }
  if (!audioConfig) {
    throw new Error("WebCodecs 不支持 AAC 编码");
  }

  return { videoConfig, audioConfig };
}

async function encodeAudioBufferIntoMuxer(audioEncoder, audioBuffer, sceneStartUs, idx) {
  if (!audioBuffer) {
    return;
  }
  const sampleRate = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const frameSize = 1024;
  for (let offset = 0; offset < ch0.length; offset += frameSize) {
    const end = Math.min(ch0.length, offset + frameSize);
    const chunk = new Float32Array(end - offset);
    chunk.set(ch0.subarray(offset, end));
    const timestamp = sceneStartUs + Math.round((offset / sampleRate) * 1_000_000);
    const audioData = new AudioData({
      format: "f32-planar",
      sampleRate,
      numberOfFrames: chunk.length,
      numberOfChannels: 1,
      timestamp,
      data: chunk
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }
  logVideo("音频编码入轨", { index: idx, samples: ch0.length });
}

async function preloadSceneAudioBuffers(audioCtx, scenes, onProgress) {
  const total = scenes.length;
  if (!total) {
    return;
  }
  const concurrency = Math.min(3, total);
  let cursor = 0;
  let finished = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= total) {
        return;
      }
      const scene = scenes[idx];
      const textForAudio = (scene.subtitle || scene.title || "").slice(0, 220);
      try {
        scene._audioBuffer = await getSceneAudioBuffer(audioCtx, textForAudio);
      } catch (e) {
        logVideo("预取语音失败", { index: idx + 1, error: e?.message || "未知错误" });
        scene._audioBuffer = null;
      } finally {
        finished += 1;
        if (typeof onProgress === "function") {
          onProgress(finished, total);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
}

async function generateVideoFromMarkdown(md, recordedSteps) {
  logVideo("开始生成视频", { mdLen: String(md || "").length, steps: recordedSteps?.length || 0 });
  const stepScenes = buildScenesFromSteps(recordedSteps);
  const parsedScenes = parseScenesFromMarkdown(md);
  logVideo("分镜解析结果", { parsedScenes: parsedScenes.length, stepScenes: stepScenes.length });
  let scenes = parsedScenes;

  if (stepScenes.length) {
    const narrations = extractNarrationsFromMarkdown(md);
    const total = Math.max(stepScenes.length, narrations.length || 0);
    const leadNarrationCount = Math.max(0, total - stepScenes.length);
    scenes = Array.from({ length: total }, (_, idx) => {
      const imageIdx = Math.max(0, Math.min(stepScenes.length - 1, idx - leadNarrationCount));
      const base = stepScenes[imageIdx];
      return {
        ...base,
        title: parsedScenes[idx]?.title || base.title,
        subtitle: narrations[idx] || parsedScenes[idx]?.subtitle || base.subtitle
      };
    });
    logVideo("文案-图片映射", {
      narrations: narrations.length,
      totalScenes: total,
      leadNarrationCount
    });
  }

  if (!scenes.length) {
    throw new Error("没有可生成视频的步骤");
  }
  logVideo("最终分镜数量", { scenes: scenes.length });
  videoProgressWrap.classList.add("show");
  setVideoProgress(1, "准备中");

  if (
    typeof Mp4Muxer === "undefined" ||
    typeof VideoEncoder === "undefined" ||
    typeof AudioEncoder === "undefined" ||
    typeof VideoFrame === "undefined" ||
    typeof AudioData === "undefined"
  ) {
    throw new Error("当前环境不支持 WebCodecs/mp4-muxer");
  }

  const width = 1280;
  const height = 720;
  const fps = 25;
  const frameIntervalUs = Math.round(1_000_000 / fps);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }

  const { videoConfig, audioConfig } = await chooseWebCodecsConfig(width, height, fps);
  logVideo("编码配置", { video: videoConfig.codec, audio: audioConfig.codec });

  const target = new Mp4Muxer.ArrayBufferTarget();
  const muxer = new Mp4Muxer.Muxer({
    target,
    fastStart: "in-memory",
    video: { codec: "avc", width, height, frameRate: fps },
    audio: {
      codec: "aac",
      sampleRate: audioConfig.sampleRate,
      numberOfChannels: audioConfig.numberOfChannels
    }
  });

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      throw e;
    }
  });
  videoEncoder.configure({
    ...videoConfig,
    avc: { format: "avc" }
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => {
      throw e;
    }
  });
  audioEncoder.configure(audioConfig);

  setVideoProgress(6, `语音预处理 0/${scenes.length}`);
  await preloadSceneAudioBuffers(audioCtx, scenes, (done, total) => {
    const p = 6 + (done / total) * 24;
    setVideoProgress(p, `语音预处理 ${done}/${total}`);
    logVideo("语音预取进度", { done, total });
  });

  setVideoProgress(5, `0/${scenes.length}`);
  logVideo("编码开始");
  let timelineUs = 0;

  for (let idx = 0; idx < scenes.length; idx++) {
    const scene = scenes[idx];
    logVideo("处理分镜", {
      index: idx + 1,
      title: scene.title,
      subtitleLen: (scene.subtitle || "").length,
      hasImage: Boolean(scene.image)
    });
    scene._imgObj = await loadSingleSceneImage(scene.image);
    logVideo("图片加载", {
      index: idx + 1,
      loaded: Boolean(scene._imgObj),
      width: scene._imgObj?.width || 0,
      height: scene._imgObj?.height || 0
    });
    setVideoProgress(30 + (idx / scenes.length) * 60, `${idx + 1}/${scenes.length} 编码`);

    let audioDurationSec = 0;
    let audioForEncode = null;
    try {
      if (scene._audioBuffer) {
        audioForEncode = await resampleToMono(scene._audioBuffer, audioConfig.sampleRate || 48000);
        audioDurationSec = audioForEncode.duration;
        logVideo("语音时长", { index: idx + 1, durationSec: Number(audioDurationSec.toFixed(3)) });
      } else {
        logVideo("语音缺失(使用静默时长)", { index: idx + 1 });
      }
    } catch (e) {
      audioDurationSec = 0;
      logVideo("语音失败", { index: idx + 1, error: e?.message || "未知错误" });
    }

    const durMs = audioDurationSec > 0
      ? (() => {
          // 用 length/sampleRate 计算更精确，避免 duration 存在小数舍入导致“尾巴少一截”
          const msExact = (audioForEncode.length / audioForEncode.sampleRate) * 1000;
          const safetyMs = Math.round(1000 / fps) * 2; // 至少多留 2 帧，避免下一分镜截断音频尾巴
          return Math.max(1800, Math.ceil(msExact + safetyMs));
        })()
      : Math.max(1800, Math.min(8000, Math.round((scene.subtitle || "").slice(0, 220).length * 90)));
    const frameCount = Math.max(1, Math.ceil((durMs / 1000) * fps));
    const sceneStartUs = timelineUs;

    if (audioForEncode) {
      await encodeAudioBufferIntoMuxer(audioEncoder, audioForEncode, sceneStartUs, idx + 1);
    }

    for (let f = 0; f < frameCount; f++) {
      const p = frameCount <= 1 ? 1 : f / (frameCount - 1);
      drawSceneFrame(ctx, canvas, scene, p);
      const vf = new VideoFrame(canvas, {
        timestamp: sceneStartUs + f * frameIntervalUs
      });
      videoEncoder.encode(vf, { keyFrame: f % fps === 0 });
      vf.close();
    }
    timelineUs += frameCount * frameIntervalUs;
    logVideo("分镜完成", { index: idx + 1, durMs });
    scene._imgObj = null;
    scene._audioBuffer = null;
    setVideoProgress(
      10 + ((idx + 1) / scenes.length) * 80,
      `${idx + 1}/${scenes.length}`
    );
  }

  await videoEncoder.flush();
  await audioEncoder.flush();
  videoEncoder.close();
  audioEncoder.close();
  muxer.finalize();
  await audioCtx.close();
  setVideoProgress(96, "封装文件");
  logVideo("编码结束");

  const blob = new Blob([target.buffer], { type: "video/mp4" });
  logVideo("文件信息", { size: blob.size, type: blob.type, ext: "mp4" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `stepmaster-video-${Date.now()}.mp4`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  setVideoProgress(100, "完成");
  logVideo("导出完成", { filename: a.download });
}

function resetAiPreviewCache() {
  aiMarkdownCache = "";
  mdEditMode = false;
  previewEl.hidden = false;
  mdEditor.hidden = true;
  previewWrap?.classList.remove("is-editing");
  void chrome.storage.local.remove(AI_MD_CACHE_KEY);
}

async function persistAiMarkdownCache(markdown) {
  const text = String(markdown ?? "");
  aiMarkdownCache = text;
  const steps = await getCurrentSteps();
  const stepsSignature = buildStepsSignature(steps);
  await chrome.storage.local.set({
    [AI_MD_CACHE_KEY]: {
      markdown: text,
      stepsSignature,
      edited: true,
      createdAt: Date.now()
    }
  });
}

function getMarkdownForExport() {
  if (mdEditMode && mdEditor) {
    return mdEditor.value;
  }
  return aiMarkdownCache;
}

function extractMarkdownTitle(md) {
  const m = String(md || "").match(/^#\s+(.+)$/m);
  return m ? m[1].trim().slice(0, 80) : "";
}

async function enterMdEditMode() {
  if (mdEditMode) {
    return;
  }
  mdEditMode = true;
  previewWrap?.classList.add("is-editing");
  const md =
    aiMarkdownCache ||
    (await getCurrentDraftMarkdown());
  mdEditor.value = md;
  previewEl.hidden = true;
  mdEditor.hidden = false;
  requestAnimationFrame(() => {
    mdEditor.focus();
    mdEditor.setSelectionRange(mdEditor.value.length, mdEditor.value.length);
  });
}

async function exitMdEditModeAndSave() {
  clearTimeout(mdSaveTimer);
  mdSaveTimer = null;
  await persistAiMarkdownCache(mdEditor.value);
  mdEditMode = false;
  previewWrap?.classList.remove("is-editing");
  previewEl.innerHTML = markdownPreviewToHtml(aiMarkdownCache);
  previewEl.hidden = false;
  mdEditor.hidden = true;
}

function scheduleMdAutosave() {
  clearTimeout(mdSaveTimer);
  mdSaveTimer = setTimeout(() => {
    mdSaveTimer = null;
    void persistAiMarkdownCache(mdEditor.value);
  }, 450);
}

previewWrap?.addEventListener("click", (e) => {
  if (mdEditMode || e.target === mdEditor) {
    return;
  }
  void enterMdEditMode();
});

mdEditor.addEventListener("input", scheduleMdAutosave);

mdEditor.addEventListener("blur", () => {
  void exitMdEditModeAndSave();
});

startBtn.addEventListener("click", async () => {
  resetAiPreviewCache();
  await sendMessage({ type: "SET_API_KEY", apiKey: apiKeyInput.value.trim() });
  await sendMessage({ type: "START_RECORDING" });
  await refreshFromStorage();
});

stopBtn.addEventListener("click", async () => {
  await sendMessage({ type: "STOP_RECORDING" });
  await refreshFromStorage();
});

aiOptimizeBtn.addEventListener("click", async () => {
  await sendMessage({ type: "SET_API_KEY", apiKey: apiKeyInput.value.trim() });
  aiOptimizeBtn.disabled = true;
  const prevText = aiOptimizeBtn.textContent;
  aiOptimizeBtn.textContent = "优化中…";

  try {
    const result = await sendMessage({ type: "GENERATE_AI_MARKDOWN" });
    if (!result?.ok) {
      throw new Error(result?.error || "AI 优化失败");
    }
    aiMarkdownCache = result.markdown || "";
    mdEditMode = false;
    previewWrap?.classList.remove("is-editing");
    previewEl.hidden = false;
    mdEditor.hidden = true;
    const steps = await getCurrentSteps();
    const stepsSignature = buildStepsSignature(steps);
    await chrome.storage.local.set({
      [AI_MD_CACHE_KEY]: {
        markdown: aiMarkdownCache,
        stepsSignature,
        createdAt: Date.now()
      }
    });
    previewEl.innerHTML = markdownPreviewToHtml(aiMarkdownCache);
    await refreshFromStorage();
    if (
      typeof result.beforeCount === "number" &&
      typeof result.afterCount === "number" &&
      result.beforeCount > result.afterCount
    ) {
      statusEl.textContent += ` | AI 已整理步骤：${result.beforeCount} → ${result.afterCount}`;
    }
  } catch (e) {
    alert(`AI优化失败: ${e.message}`);
  } finally {
    aiOptimizeBtn.disabled = false;
    aiOptimizeBtn.textContent = prevText;
  }
});

copyMdBtn.addEventListener("click", async () => {
  copyMdBtn.disabled = true;
  const prev = copyMdBtn.textContent;
  try {
    const md =
      getMarkdownForExport() || (await getCurrentDraftMarkdown());
    await navigator.clipboard.writeText(md);
    copyMdBtn.textContent = "已复制";
    setTimeout(() => {
      copyMdBtn.textContent = prev;
    }, 1600);
  } catch (e) {
    alert(`复制失败: ${e.message || "请检查剪贴板权限"}`);
    copyMdBtn.textContent = prev;
  } finally {
    copyMdBtn.disabled = false;
  }
});

videoBtn.addEventListener("click", async () => {
  clearVideoLogs();
  const videoLogDetails = document.getElementById("videoLogDetails");
  if (videoLogDetails) {
    videoLogDetails.open = true;
  }
  videoBtn.disabled = true;
  const prev = videoBtn.textContent;
  videoBtn.textContent = "生成中…";
  videoProgressWrap.classList.add("show");
  setVideoProgress(0, "开始");
  try {
    const md =
      getMarkdownForExport() || (await getCurrentDraftMarkdown());
    const steps = await getCurrentSteps();
    await generateVideoFromMarkdown(md, steps);
    videoBtn.textContent = "已生成";
    setTimeout(() => {
      videoBtn.textContent = prev;
    }, 1500);
  } catch (e) {
    alert(`生成视频失败: ${e.message || "未知错误"}`);
    videoBtn.textContent = prev;
  } finally {
    videoBtn.disabled = false;
    setTimeout(() => {
      videoProgressWrap.classList.remove("show");
      setVideoProgress(0, "0%");
    }, 1400);
  }
});

copyLogBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(videoDebugLogs.join("\n"));
    copyLogBtn.textContent = "已复制";
    setTimeout(() => {
      copyLogBtn.textContent = "复制";
    }, 1200);
  } catch (e) {
    alert(`复制日志失败: ${e.message || "未知错误"}`);
  }
});

clearLogBtn.addEventListener("click", () => {
  clearVideoLogs();
});

exportBtn.addEventListener("click", async () => {
  await sendMessage({ type: "SET_API_KEY", apiKey: apiKeyInput.value.trim() });
  exportBtn.disabled = true;
  exportBtn.textContent = "处理中…";

  try {
    let payload = { type: "EXPORT_MARKDOWN" };
    const useSidepanelMd =
      Boolean(aiMarkdownCache && aiMarkdownCache.trim()) || mdEditMode;
    if (useSidepanelMd) {
      const md =
        getMarkdownForExport() ||
        aiMarkdownCache ||
        (await getCurrentDraftMarkdown());
      const trimmed = String(md || "").trim();
      if (trimmed) {
        payload = {
          type: "EXPORT_MARKDOWN",
          markdown: trimmed,
          downloadTitle: extractMarkdownTitle(trimmed) || "教程"
        };
      }
    }
    const result = await sendMessage(payload);
    if (!result?.ok) {
      throw new Error(result?.error || "导出失败");
    }
  } catch (e) {
    alert(`导出失败: ${e.message}`);
  } finally {
    exportBtn.disabled = false;
    exportBtn.textContent = "下载 Markdown";
    await refreshFromStorage();
  }
});

clearBtn.addEventListener("click", async () => {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const n = result[STORAGE_KEY]?.steps?.length || 0;
  if (!n) {
    return;
  }
  if (!confirm(`确定清空当前 ${n} 条录制步骤？清空后列表与预览将重置（可随时重新录制）。`)) {
    return;
  }
  clearBtn.disabled = true;
  try {
    resetAiPreviewCache();
    const res = await sendMessage({ type: "CLEAR_STEPS" });
    if (!res?.ok) {
      throw new Error(res?.error || "清空失败");
    }
  } catch (e) {
    alert(`清空失败: ${e.message}`);
  } finally {
    clearBtn.disabled = false;
    await refreshFromStorage();
  }
});

apiKeyInput.addEventListener("change", async () => {
  await sendMessage({ type: "SET_API_KEY", apiKey: apiKeyInput.value.trim() });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  if (
    changes[STORAGE_KEY] ||
    changes[AI_MD_CACHE_KEY] ||
    changes[RECORDING_ACTIVE_KEY]
  ) {
    void refreshFromStorage();
  }
});

refreshFromStorage();
void refreshAiPrompts();
