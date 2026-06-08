const HOVER_BORDER_ID = "__stepmaster_hover_border__";
const STEP_BOX_PREFIX = "__stepmaster_step_box__";
const STORAGE_KEY = "stepmaster_state";
/** 与 background persistState 同步；新标签页必须以 storage 为准，不能只依赖内存变量（bug修复.md） */
const RECORDING_ACTIVE_KEY = "stepmaster_recording_active";

/** 与 getTargetElement 一致，用于悬停高亮 */
const INTERACTIVE_SELECTOR =
  "button, a, input, textarea, select, summary, [role='button'], [role='link'], [onclick], [tabindex]";

let isRecording = false;
let cachedStepCount = 0;
let visualMarkerId = 0;

let lastCaptureSignature = "";
let lastCaptureAt = 0;

const DUPLICATE_WINDOW_MS = 1100;
/** 预捕获后短时间内忽略 click，避免同一步记录两次 */
const PRE_CAPTURE_SUPPRESS_MS = 500;
let preCapturedSignature = "";
let preCapturedAt = 0;

function elementSignature(el) {
  if (!(el instanceof Element)) {
    return "";
  }
  const tag = el.tagName.toLowerCase();
  const id = el.id || "";
  const nm = el.getAttribute("name") || "";
  const ph = el.getAttribute("placeholder") || "";
  const aria = el.getAttribute("aria-label") || "";
  const text = (el.innerText || "").trim().slice(0, 160);
  let val = "";
  try {
    if ("value" in el && typeof el.value === "string") {
      val = el.value.trim().slice(0, 120);
    }
  } catch {
    /* ignore */
  }
  return [tag, id, nm, ph, aria, text, val].join("\x1f");
}

function applyRecordingFlag(value) {
  isRecording = Boolean(value);
  if (!isRecording) {
    const hover = document.getElementById(HOVER_BORDER_ID);
    if (hover) {
      hover.style.display = "none";
    }
  }
}

function isInteractiveElement(element) {
  if (!element || !(element instanceof Element)) {
    return false;
  }

  return element.matches(INTERACTIVE_SELECTOR);
}

function hasPointerCursor(element) {
  if (!element || !(element instanceof Element)) {
    return false;
  }
  try {
    const cursor = window.getComputedStyle(element).cursor;
    return cursor === "pointer" || cursor === "grab";
  } catch {
    return false;
  }
}

function isReasonableHitTarget(element) {
  if (!element || !(element instanceof Element)) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width >= 2 && rect.height >= 2;
}

/**
 * Vue/React 常用 div + 事件委托：DOM 上没有 button/a/tabindex，但样式为 cursor:pointer。
 * 仅能在点击时使用（mousemove 启用 pointerFallback 时请配合节流）。
 */
function getPointerCursorTargetFromComposedPath(event) {
  const path =
    event && typeof event.composedPath === "function" ? event.composedPath() : [];

  for (const node of path) {
    if (!(node instanceof Element)) {
      continue;
    }
    if (node === document.documentElement || node === document.body) {
      break;
    }
    if (!isReasonableHitTarget(node)) {
      continue;
    }
    if (hasPointerCursor(node)) {
      return node;
    }
  }

  return null;
}

/** LayUI / ERP 表格单元格常为默认光标（非 pointer），但在 table 内点击应视为一步 */
function getTableInteractionTarget(event) {
  const raw = event?.target;
  if (!(raw instanceof Element)) {
    return null;
  }
  const cell = raw.closest("td, th");
  if (cell && cell.closest("table") && isReasonableHitTarget(cell)) {
    return cell;
  }
  const row = raw.closest("tr");
  if (row && row.closest("table") && isReasonableHitTarget(row)) {
    return row;
  }
  return null;
}

/**
 * @param {MouseEvent} event
 * @param {{ pointerFallback?: boolean }} options pointerFallback：录制点击时开启，用于识别「纯 div 卡片」等
 */
function getTargetElement(event, options = {}) {
  const pointerFallback = Boolean(options.pointerFallback);

  const path =
    event && typeof event.composedPath === "function" ? event.composedPath() : [];

  for (const node of path) {
    if (!(node instanceof Element)) {
      continue;
    }
    if (node === document.documentElement || node === document.body) {
      break;
    }
    if (node.matches(INTERACTIVE_SELECTOR)) {
      return node;
    }
  }

  const primary = event?.target;
  if (primary instanceof Element) {
    const nearby = primary.closest(INTERACTIVE_SELECTOR);
    if (nearby) {
      return nearby;
    }
  }

  if (pointerFallback) {
    const pointerTarget = getPointerCursorTargetFromComposedPath(event);
    if (pointerTarget) {
      return pointerTarget;
    }
    return getTableInteractionTarget(event);
  }

  return null;
}

/** 若本次点击会触发同窗口导航，必须先拦截默认跳转，否则页面卸载会导致 await 后的录制丢失 */
function findSameWindowNavigationAnchor(element) {
  if (!(element instanceof Element)) {
    return null;
  }
  const a = element.closest("a[href]");
  if (!a || !a.href) {
    return null;
  }
  if (a.target === "_blank") {
    return null;
  }
  if (a.hasAttribute("download")) {
    return null;
  }
  const raw = (a.getAttribute("href") || "").trim().toLowerCase();
  if (raw.startsWith("javascript:") || raw.startsWith("mailto:") || raw.startsWith("tel:")) {
    return null;
  }
  return a;
}

function ensureHoverBorder() {
  let border = document.getElementById(HOVER_BORDER_ID);
  if (border) {
    return border;
  }

  border = document.createElement("div");
  border.id = HOVER_BORDER_ID;
  border.style.position = "absolute";
  border.style.border = "2px dashed #2563eb";
  border.style.pointerEvents = "none";
  border.style.zIndex = "2147483646";
  border.style.display = "none";
  document.documentElement.appendChild(border);
  return border;
}

function isTableHitTarget(element) {
  if (!element || !(element instanceof Element)) {
    return false;
  }
  const cell = element.closest("td, th");
  if (cell && cell.closest("table")) {
    return isReasonableHitTarget(cell);
  }
  const row = element.closest("tr");
  return !!(row && row.closest("table") && isReasonableHitTarget(row));
}

function updateHoverBorder(target) {
  const border = ensureHoverBorder();
  if (
    !target ||
    (!isInteractiveElement(target) &&
      !hasPointerCursor(target) &&
      !isTableHitTarget(target))
  ) {
    border.style.display = "none";
    return;
  }

  const rect = target.getBoundingClientRect();
  border.style.top = `${rect.top + window.scrollY}px`;
  border.style.left = `${rect.left + window.scrollX}px`;
  border.style.width = `${rect.width}px`;
  border.style.height = `${rect.height}px`;
  border.style.display = "block";
}

/** 红框比元素多外扩的像素，截进图里更醒目 */
const STEP_BOX_OUTSET = 6;
const STEP_BOX_BORDER = "5px solid #dc2626";
/** 元素很小时，强制放大红框最小尺寸，确保可见 */
const STEP_BOX_MIN_WIDTH = 120;
const STEP_BOX_MIN_HEIGHT = 72;

function drawStepBox(rect, markerId) {
  const o = STEP_BOX_OUTSET;
  const rawTop = rect.top + window.scrollY - o;
  const rawLeft = rect.left + window.scrollX - o;
  const rawW = rect.width + o * 2;
  const rawH = rect.height + o * 2;
  const w = Math.max(STEP_BOX_MIN_WIDTH, rawW);
  const h = Math.max(STEP_BOX_MIN_HEIGHT, rawH);
  const left = rawLeft - (w - rawW) / 2;
  const top = rawTop - (h - rawH) / 2;

  const box = document.createElement("div");
  box.id = `${STEP_BOX_PREFIX}${markerId}`;
  box.style.position = "absolute";
  box.style.top = `${top}px`;
  box.style.left = `${left}px`;
  box.style.width = `${w}px`;
  box.style.height = `${h}px`;
  box.style.boxSizing = "border-box";
  box.style.border = STEP_BOX_BORDER;
  /* 白描边 + 红晕，在截图里更跳 */
  box.style.boxShadow =
    "0 0 0 2px #ffffff, 0 2px 14px rgba(220, 38, 38, 0.55)";
  box.style.pointerEvents = "none";
  box.style.zIndex = "2147483647";

  document.documentElement.appendChild(box);
  return box;
}

function extractContext(target) {
  const parent = target.parentElement;
  if (!parent) {
    return "";
  }
  return parent.innerText?.trim()?.slice(0, 120) || "";
}

/**
 * 用 chrome.storage.local 作为是否录制的唯一依据（与后台 persist 一致）。
 * 不要在这里再调 GET_STATE：页面加载时发起的请求可能很晚才返回，若晚于用户点击
 *「开始录制」，会带着过期的 recording:false 把本页已变为 true 的状态又改回 false。
 */
/** 是否录制必须以 chrome.storage 为唯一真相（跨标签、新开 tab 内存变量会重置） */
async function readRecordingFromStorage() {
  try {
    const result = await chrome.storage.local.get([RECORDING_ACTIVE_KEY, STORAGE_KEY]);
    if (typeof result[RECORDING_ACTIVE_KEY] === "boolean") {
      return result[RECORDING_ACTIVE_KEY];
    }
    const saved = result[STORAGE_KEY];
    if (saved && typeof saved.recording === "boolean") {
      return saved.recording;
    }
    return false;
  } catch {
    return false;
  }
}

async function hydrateRecordingState() {
  const [rec, result] = await Promise.all([
    readRecordingFromStorage(),
    chrome.storage.local.get(STORAGE_KEY).catch(() => ({}))
  ]);
  applyRecordingFlag(rec);
  const saved = result[STORAGE_KEY];
  if (saved && Array.isArray(saved.steps)) {
    cachedStepCount = saved.steps.length;
  }
}

function shouldPreCaptureTarget(target) {
  if (!(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === "a" || tag === "button") {
    return true;
  }
  if (target.closest(".module-item, .system_overlay_btn, .layui-layer-btn, .dialog, .modal")) {
    return true;
  }
  if (target.closest(".add_pay, .btn2, .back, .sbtn_green, .sbtn_hui")) {
    return true;
  }
  if (target.getAttribute("data-group_id") || target.closest("[data-group_id]")) {
    return true;
  }
  const a = target.closest("a");
  if (a) {
    const href = String(a.getAttribute("href") || "").trim().toLowerCase();
    if (!href || href.startsWith("javascript:") || a.hasAttribute("onclick")) {
      return true;
    }
  }
  if (target.hasAttribute("onclick") || target.closest("[onclick]")) {
    return true;
  }
  return false;
}

function buildCapturePayload(target, rect, triggerPhase) {
  return {
    type: "CAPTURE_STEP",
    tagName: target.tagName.toLowerCase(),
    text: target.innerText?.trim()?.slice(0, 120) || "",
    placeholder: target.getAttribute("placeholder") || "",
    title: target.getAttribute("title") || "",
    context: extractContext(target),
    // 预捕获给一帧渲染时间，确保红框能进截图；click 维持原延迟
    captureDelayMs: triggerPhase === "pre" ? 26 : 70,
    triggerPhase,
    rect: {
      top: rect.top + window.scrollY,
      left: rect.left + window.scrollX,
      width: rect.width,
      height: rect.height
    }
  };
}

function handleClick(event) {
  if (!isRecording) {
    void hydrateRecordingState();
    return;
  }

  const target = getTargetElement(event, { pointerFallback: true });
  if (!target) {
    return;
  }

  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    return;
  }

  const triggerPhase = event.type === "pointerdown" ? "pre" : "click";
  const deferredNav = findSameWindowNavigationAnchor(target);

  const sig = elementSignature(target);
  const now = Date.now();
  if (
    triggerPhase === "click" &&
    sig &&
    sig === preCapturedSignature &&
    now - preCapturedAt < PRE_CAPTURE_SUPPRESS_MS
  ) {
    return;
  }
  if (sig && sig === lastCaptureSignature && now - lastCaptureAt < DUPLICATE_WINDOW_MS) {
    return;
  }
  lastCaptureSignature = sig;
  lastCaptureAt = now;
  if (triggerPhase === "pre") {
    preCapturedSignature = sig;
    preCapturedAt = now;
  }

  if (deferredNav && triggerPhase === "click") {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  const optimisticStepNumber = cachedStepCount + 1;
  cachedStepCount = optimisticStepNumber;
  visualMarkerId += 1;
  const stepBox = drawStepBox(rect, visualMarkerId);

  const payload = buildCapturePayload(target, rect, triggerPhase);

  chrome.runtime
    .sendMessage(payload)
    .then((response) => {
      if (!response?.ok) {
        throw new Error(response?.error || "截图记录失败");
      }
    })
    .catch((error) => {
      console.error(error);
      cachedStepCount = Math.max(cachedStepCount - 1, 0);
      void hydrateRecordingState();
    })
    .finally(() => {
      stepBox.remove();
      if (deferredNav && triggerPhase === "click") {
        window.location.assign(deferredNav.href);
      }
    });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "RECORDING_STARTED") {
    lastCaptureSignature = "";
    lastCaptureAt = 0;
    preCapturedSignature = "";
    preCapturedAt = 0;
    visualMarkerId = 0;
    applyRecordingFlag(true);
  } else if (message.type === "RECORDING_STOPPED") {
    applyRecordingFlag(false);
  }
});

hydrateRecordingState().catch(() => {});

/* 新开标签页时注入与首屏时序不一，补几次拉取，避免 isRecording 一直为 false */
window.addEventListener("load", () => {
  hydrateRecordingState().catch(() => {});
});
document.addEventListener("readystatechange", () => {
  if (document.readyState === "complete") {
    hydrateRecordingState().catch(() => {});
  }
});
setTimeout(() => hydrateRecordingState().catch(() => {}), 350);
setTimeout(() => hydrateRecordingState().catch(() => {}), 900);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  let recordingValue;
  if (
    changes[RECORDING_ACTIVE_KEY] &&
    typeof changes[RECORDING_ACTIVE_KEY].newValue === "boolean"
  ) {
    recordingValue = changes[RECORDING_ACTIVE_KEY].newValue;
  }
  const nested = changes[STORAGE_KEY]?.newValue;
  if (nested && typeof nested.recording === "boolean") {
    recordingValue = nested.recording;
    if (Array.isArray(nested.steps)) {
      cachedStepCount = nested.steps.length;
    }
  }
  if (typeof recordingValue === "boolean") {
    applyRecordingFlag(recordingValue);
  }
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    hydrateRecordingState().catch(() => {});
  }
});

window.addEventListener("focus", () => {
  hydrateRecordingState().catch(() => {});
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    hydrateRecordingState().catch(() => {});
  }
});

let lastHoverMoveTs = 0;

document.addEventListener("mousemove", (event) => {
  if (!isRecording) {
    return;
  }
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (now - lastHoverMoveTs < 40) {
    return;
  }
  lastHoverMoveTs = now;
  updateHoverBorder(getTargetElement(event, { pointerFallback: true }));
});

document.addEventListener(
  "pointerdown",
  (event) => {
    if (!isRecording) {
      return;
    }
    const target = getTargetElement(event, { pointerFallback: true });
    if (!target || !shouldPreCaptureTarget(target)) {
      return;
    }
    handleClick(event).catch((error) => console.error("处理预捕获失败:", error));
  },
  true
);

document.addEventListener(
  "click",
  (event) => {
    handleClick(event).catch((error) => console.error("处理点击失败:", error));
  },
  true
);
