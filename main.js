const { Plugin, PluginSettingTab, Setting, Notice, setIcon, requestUrl } = require('obsidian');

// Optional lightweight diagnostic log (written to the OS temp folder; never logs API keys)
let diagFs = null;
try {
  diagFs = require('fs');
} catch (e) {
  diagFs = null;
}
// 语音对话（本地 whisper.cpp 听写）需要的 Node 模块；桌面端可用，测试环境也可用
let nodeChildProcess = null;
let nodeOs = null;
let nodePath = null;
try {
  nodeChildProcess = require('child_process');
  nodeOs = require('os');
  nodePath = require('path');
} catch (e) {
  nodeChildProcess = null;
  nodeOs = null;
  nodePath = null;
}
const DIAG_LOG = (() => {
  try {
    return nodePath && nodeOs ? nodePath.join(nodeOs.tmpdir(), 'copilot-voice.log') : '';
  } catch (e) {
    return '';
  }
})();
function diagLog(...args) {
  try {
    if (!diagFs || !DIAG_LOG) return;
    const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    diagFs.appendFileSync(DIAG_LOG, line, 'utf8');
  } catch (e) {
    /* ignore */
  }
}

// ============================================================================
// Copilot Voice（copilot-voice）v1.7.0
// 给 Obsidian Copilot 对话加“语音朗读回复”“语音对话（说话给我听）”和“语音通话（通话模式）”：
//   - 每条 Copilot 回复底部注入一个 🔊 按钮；点击朗读 / 再点停止
//   - 设置里可选微软 Edge 在线神经音色、语速、音调，并可试听
//   - 可开启“自动朗读新回复”
//   - v1.4.0：Copilot 输入框旁注入 🎤 按钮，点一下说话 → 本地 whisper.cpp 或
//     ElevenLabs Scribe 听写 → 自动填入并发送 → 回复用 ElevenLabs 音色读出
//   - v1.5.0：通话模式——点一次 🎤 进入类似电话的连续语音对话：麦克风常开、
//     静音自动断句、回复边生成边读（流式 TTS）、说完自动接着听、
//     回答中开口说话可打断（barge-in），再点 🎤 挂断
// 只改本插件目录，不修改 Copilot 本体文件（Copilot 更新不受影响）。
// 语音合成直接使用 Microsoft Edge Read Aloud 接口（免费、免 Key）；
// 2026-10 起该接口要求 Sec-MS-GEC v2 令牌，这里已按 edge-tts 7.4.2 的
// 参考实现移植（v1 令牌会被 403 拒绝）。
// ============================================================================

const BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud';
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WSS_URL = `wss://${BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`;
const VOICE_LIST_URL = `https://${BASE_URL}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`;
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;
// 2026-10 起朗读接口除了 v2 令牌，还要求 Edge 风格的 User-Agent（Chrome UA 会被 403）。
// 浏览器 WebSocket 无法自定义 UA，因此桌面端走 Node https 自建 WebSocket 连接。
const EDGE_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`;

let nodeHttps = null;
let nodeCrypto = null;
try {
  nodeHttps = require('https');
  nodeCrypto = require('crypto');
} catch (e) {
  nodeHttps = null;
  nodeCrypto = null;
}

const MAX_READ_CHARS = 6000; // 单条回复最多朗读的字数
const CHUNK_CHARS = 1200; // Edge TTS 每次 WebSocket 请求的文本长度
const ELEVEN_CHUNK_CHARS = 450; // ElevenLabs 每次请求的文本长度（短一点首句出声更快，段间停顿靠预取消除）
const AUTO_READ_ACTIVE_WINDOW_MS = 30 * 60 * 1000; // 发出消息后 30 分钟内才自动朗读完成的回复

const ELEVEN_BASE = 'https://api.elevenlabs.io/v1/text-to-speech';
const ELEVEN_MODELS = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_v4_turbo'];
// 语音识别（说话给我听）：ElevenLabs Scribe（用同一个 Key，按音频时长扣额度）或本地 whisper.cpp（免费离线）
const ELEVEN_STT_URL = 'https://api.elevenlabs.io/v1/speech-to-text';
const ELEVEN_STT_MODEL = 'scribe_v1';
const WHISPER_EXE_DEFAULT = '';
const WHISPER_MODEL_DEFAULT = '';
// 通话模式：附在语音消息后面的提示词，让模型用口语短答、别调工具、别把思考过程打出来（延迟更低）
const VOICE_CALL_HINT_DEFAULT = '（语音通话中：请直接用简短口语回答，控制在两三句话内；不要调用工具，不要展示思考或推理过程。）';

const DEFAULT_SETTINGS = {
  // 朗读引擎：'elevenlabs'（专属音色，需 API Key）或 'edge'（微软免费音色）
  provider: 'edge',
  autoRead: true,
  // ElevenLabs
  elevenApiKey: '',
  elevenVoiceId: '',
  elevenModel: 'eleven_v4',
  elevenStability: 0.5,
  elevenSimilarity: 0.75,
  // 可选：每条朗读前自动加的语气标签，如 [softly] / [whispers]（v3/v4 支持；留空不加）
  elevenStylePrefix: '',
  // Edge TTS
  voice: 'zh-CN-XiaoxiaoNeural',
  rate: 1,
  pitch: 0,
  // 语音对话（麦克风输入）
  sttProvider: 'local', // 'local' = 本地 whisper.cpp（免费） | 'elevenlabs' = ElevenLabs Scribe（扣额度）
  sttLanguage: 'auto', // auto | zh | en（本地 whisper 用；Scribe 自动检测）
  voiceAutoSend: true, // 识别完自动发送（关 = 只填入输入框）
  voiceAutoStop: true, // 说完静音自动结束录音
  voiceSilenceMs: 1100, // 静音多久算说完
  voiceContinuous: false, // 通话模式（连续对话）：点 🎤 进入通话，免按键一轮接一轮
  voiceStreamRead: true, // 通话中边生成边读（降低延迟）
  voiceBargeIn: true, // 通话中允许开口打断我的回答
  voiceCallHint: true, // 通话时在用户消息后附一句“口语短答、不要工具、不要思考过程”的提示，加快回复
  voiceCallHintText: VOICE_CALL_HINT_DEFAULT,
  voiceHideThinking: true, // 通话时在屏幕上隐藏思考 / 工具调用过程（只留正文）
  whisperExe: WHISPER_EXE_DEFAULT,
  whisperModel: WHISPER_MODEL_DEFAULT,
  whisperThreads: 8,
};

const PREVIEW_TEXT = '你好，我是你的 Obsidian 助手。现在我可以把回复读给你听了。喜欢这个声音吗？';
const PREVIEW_TEXT_ELEVEN_PLAIN = '你好呀……我是你的 Obsidian 助手。Hey… this is how I sound, yeah? 喜欢这个声音吗？';
const PREVIEW_TEXT_ELEVEN_TAGGED = '[softly] 你好呀……我是你的 Obsidian 助手。Hey… this is how I sound, yeah? 喜欢这个声音吗？';

// 中文音色排序与中文名（其余音色动态从接口拉取后附在后面）
const ZH_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', gender: 'Female', locale: 'zh-CN', friendly: '晓晓 · 女声 · 温暖自然（推荐）' },
  { id: 'zh-CN-XiaoyiNeural', gender: 'Female', locale: 'zh-CN', friendly: '晓伊 · 女声 · 活泼' },
  { id: 'zh-CN-YunxiNeural', gender: 'Male', locale: 'zh-CN', friendly: '云希 · 男声 · 阳光' },
  { id: 'zh-CN-YunjianNeural', gender: 'Male', locale: 'zh-CN', friendly: '云健 · 男声 · 沉稳有力' },
  { id: 'zh-CN-YunyangNeural', gender: 'Male', locale: 'zh-CN', friendly: '云扬 · 男声 · 新闻播报' },
  { id: 'zh-CN-YunxiaNeural', gender: 'Male', locale: 'zh-CN', friendly: '云夏 · 男童声' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', gender: 'Female', locale: 'zh-CN-liaoning', friendly: '晓北 · 女声 · 东北话' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', gender: 'Female', locale: 'zh-CN-shaanxi', friendly: '晓妮 · 女声 · 陕西话' },
];
const ZH_ORDER = ZH_VOICES.map((v) => v.id);
const ZH_LABELS = Object.fromEntries(ZH_VOICES.map((v) => [v.id, v.friendly]));

// ============================================================================
// 一、Sec-MS-GEC v2 令牌（按 rany2/edge-tts 7.4.2 的 drm.py 逐位移植）
// ============================================================================

const WIN_EPOCH_SECONDS = 11644473600;
const ROUND_SECONDS = 300;
const TICKS_PER_UNIX_SECOND = 1e7;

const rol16 = (v) => ((v << 16) | (v >>> 16)) >>> 0;
const rotr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;

const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;
const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
];
const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

function sigma0(value) {
  return ((value >>> 7) ^ (value << 25) ^ (value >>> 18) ^ (value << 14) ^ (value >>> 3)) >>> 0;
}
function sigma1(value) {
  return ((value >>> 17) ^ (value << 15) ^ (value >>> 19) ^ (value << 13) ^ (value >>> 10)) >>> 0;
}

function sha256Rounds(state, words, firstRound = 0) {
  const [s0, s1, s2, s3, s4, s5, s6, s7] = state;
  let a = s0, b = s1, c = s2, d = s3, e = s4, f = s5, g = s6, h = s7;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let index = firstRound; index < 64; index++) {
    const t1 = (h + ((rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0) + ((g ^ (e & (f ^ g))) >>> 0) + constants[index] + words[index]) >>> 0;
    const t2 = (((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0) + (((a & b) | (c & (a | b))) >>> 0)) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words, firstWord = 16) {
  for (let index = firstWord; index < 64; index++) {
    words.push((sigma1(words[index - 2]) + words[index - 7] + sigma0(words[index - 15]) + words[index - 16]) >>> 0);
  }
}

function sha256Init(data) {
  const words = new Array(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0);
  for (let index = 16; index < 30; index++) {
    let value = SHA256_SCHEDULE[index - 16] >>> 0;
    if (index - 2 >= 14) {
      const sigma = sigma1(words[index - 2]);
      value = (value + (index === 16 ? (sigma ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : sigma)) >>> 0;
    }
    if (index - 7 >= 14) value = (value + words[index - 7]) >>> 0;
    if (index - 15 >= 14) {
      const sigma = sigma0(words[index - 15]);
      value = (value + (index === 29 ? (sigma ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : sigma)) >>> 0;
    }
    words.push(value);
  }
  words.push((sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]) >>> 0);
  expandSchedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return working.map((value, index) => (value + SHA256_INITIAL[index]) >>> 0);
}

function sha256Digest(data) {
  const length = 57 + data.length;
  const padding = (((55 - length) % 64) + 64) % 64;
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(padding), Buffer.alloc(8)]);
  padded.writeBigUInt64BE(BigInt(length) * 8n, padded.length - 8);
  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = [];
    for (let word = 0; word < 16; word++) words.push(padded.readUInt32BE(offset + word * 4));
    expandSchedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = state.map((value, index) => (value + working[index]) >>> 0);
  }
  const digest = Buffer.alloc(32);
  state.forEach((value, index) => digest.writeUInt32BE(value, index * 4));
  return digest;
}

function wordsLe4Even(data) {
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
  const words = [];
  for (let offset = 0; offset < padded.length; offset += 4) words.push(padded.readUInt32LE(offset));
  if (words.length % 2) words.push(0);
  return words;
}

function cs64Digest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];
  const terms = [];
  const offsets = [];
  CS64_COEFFICIENTS.forEach(([coefficient, offset], index) => {
    terms.push(Math.imul(coefficient, factors[index % 2]) >>> 0);
    offsets.push(offset >>> 0);
  });
  wordsLe4Even(Buffer.concat([Buffer.from([0]), data])).forEach((word, index) => {
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (index === 0) {
      term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  });
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];
    let rotated = rol16((offsets[index] + x) >>> 0);
    let q = Math.imul(rotated, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + (Math.imul(rol16(q), 0xc3efea97) >>> 0) + q) >>> 0;
    rotated = rol16((offsets[index + 1] + y) >>> 0);
    q = Math.imul(rotated, 0x1881ce3c) >>> 0;
    swapLast = ((Math.imul(rol16(q), 0x35bd1ec9) >>> 0) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;
    rotated = (Math.imul(state, keyB) + y) >>> 0;
    rotated = Math.imul(rol16(rotated), 0xa27416f5) >>> 0;
    rotated = Math.imul(rol16(rotated), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(rotated), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function tokenHash(data) {
  const digest = sha256Digest(data);
  const cs64 = Buffer.alloc(8);
  const [first, second] = cs64Digest(data, digest);
  cs64.writeUInt32LE(first, 0);
  cs64.writeUInt32LE(second, 4);
  return `${cs64.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`;
}

/** 生成 v2 Sec-MS-GEC 令牌（<16 hex>-<64 hex>）。 */
function generateSecMsGecV2(unixTimestampSeconds) {
  let ticks = unixTimestampSeconds + WIN_EPOCH_SECONDS;
  ticks -= ticks % ROUND_SECONDS;
  const strToHash = Buffer.from(`${Math.round(ticks * TICKS_PER_UNIX_SECOND)}${TRUSTED_CLIENT_TOKEN}`, 'ascii');
  return tokenHash(strToHash);
}

// ============================================================================
// 二、文本处理
// ============================================================================

function uuidNoDash() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** zh-CN-XiaoxiaoNeural → Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural) */
function toFullVoiceName(shortName) {
  const name = String(shortName || '').trim();
  const m = /^([a-z]{2,})-([A-Z]{2,})-(.+Neural)$/.exec(name);
  if (!m) return name;
  let lang = m[1];
  let region = m[2];
  let voice = m[3];
  if (voice.includes('-')) {
    const parts = voice.split('-');
    region += `-${parts[0]}`;
    voice = parts.slice(1).join('-');
  }
  return `Microsoft Server Speech Text to Speech Voice (${lang}-${region}, ${voice})`;
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function dateToString() {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function formatRate(rate) {
  const pct = Math.round((Number(rate) - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

function formatPitch(pitch) {
  const hz = Math.round(Number(pitch) || 0);
  return `${hz >= 0 ? '+' : ''}${hz}Hz`;
}

/** 把 Markdown 纯文本清成适合朗读的句子（去掉符号、链接、代码等噪音）。 */
function cleanSpeechText(raw) {
  if (!raw) return '';
  let s = String(raw).replace(/\r/g, '');
  s = s.replace(/!\[\[[^\]]*\]\]/g, ' ');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2');
  s = s.replace(/\[\[([^\]]+)\]\]/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/\[\^?\d+\]/g, ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/[`*_~#>|]+/g, ' ');
  s = s.replace(/^\s*(?:[-–—•+]|\d+[.)、])\s+/gm, '');
  s = s.replace(/[ \t\u00a0]+/g, ' ');
  s = s.replace(/ *\n[\s]*/g, '\n');
  s = s.replace(/\n{2,}/g, '\n');
  return s.trim();
}

/** 把渲染后的 Markdown DOM 元素转成朗读文本（跳到代码块、表格、公式、思维链 details）。 */
function markdownElToText(el) {
  if (!el) return '';
  const doc = el.ownerDocument || document;
  const clone = el.cloneNode(true);
  const REMOVE_SEL = 'pre, table, svg, img, video, audio, button, style, script, details, mjx-container, template, iframe, canvas, input, textarea, select, .copy-code-button, .math, .frontmatter, .internal-embed, .mod-header, .mod-footer';
  clone.querySelectorAll(REMOVE_SEL).forEach((n) => n.remove());
  clone.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
  clone.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, tr, div, section, article, header, footer, ul, ol').forEach((node) => {
    node.append(doc.createTextNode('\n'));
  });
  return clone.textContent || '';
}

/** 判断 [data-message-id] 容器是否为 Copilot 助手回复（而不是用户消息）。 */
function isAssistantContainer(container) {
  if (!container || !container.querySelector) return false;
  if (container.querySelector('[class~="tw-group/response"]')) return true;
  const wrap = container.querySelector('[class~="tw-group/message"]');
  if (!wrap) return false;
  const userBubble = wrap.querySelector(':scope > .tw-border-solid.tw-border-border');
  return !userBubble;
}

/** 提取一条 Copilot 助手回复的朗读文本。 */
function collectAssistantText(container) {
  if (!container) return '';
  const root =
    container.querySelector('[class~="tw-group/response"]') ||
    container.querySelector('[class~="message-content"]');
  if (!root) return '';
  let els = Array.from(root.querySelectorAll('.markdown-rendered'));
  els = els.filter((el) => {
    const parentMd = el.parentElement && el.parentElement.closest ? el.parentElement.closest('.markdown-rendered') : null;
    return !parentMd;
  });
  if (els.length === 0) {
    return cleanSpeechText(markdownElToText(root));
  }
  const parts = [];
  for (const el of els) {
    const t = cleanSpeechText(markdownElToText(el));
    if (t) parts.push(t);
  }
  return parts.join('\n').replace(/\n{2,}/g, '\n').trim();
}

/** 长文本按句子切块（每块 ≤ maxLen 字符），逐块合成并播放。 */
function splitSpeechText(text, maxLen = CHUNK_CHARS) {
  const s = String(text || '').trim();
  if (!s) return [];
  // 中文标点/换行处切句；英文句号（后面跟空白）也当作句末，避免长英文段落被硬切在单词中间
  const rawParts = s.split(/(?<=[。！？!?；;…\n])|(?<=\.)(?=\s)/);
  const chunks = [];
  let cur = '';
  const pushCur = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = '';
  };
  for (let part of rawParts) {
    if (!part) continue;
    while (part.length > maxLen) {
      pushCur();
      chunks.push(part.slice(0, maxLen).trim());
      part = part.slice(maxLen);
    }
    if (cur.length + part.length > maxLen) pushCur();
    cur += part;
  }
  pushCur();
  return chunks;
}

// ============================================================================
// 三、语音合成与播放
// ============================================================================

function buildSpeechConfig() {
  return JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
          outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        },
      },
    },
  });
}

function buildSsml(text, voice, rate, pitch) {
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${toFullVoiceName(voice)}'><prosody pitch='${formatPitch(pitch)}' rate='${formatRate(rate)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
}

/** 桌面端：Node https 自建 WebSocket 连接（可带 Edge UA 等请求头，不依赖浏览器 WebSocket 的 UA）。 */
function synthEdgeNode(text, { voice, rate = 1, pitch = 0, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket = null;
    let req = null;
    let timer = null;
    const audio = [];
    let recvBuf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragChunks = [];

    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (socket) socket.destroy();
      } catch (e) {
        /* ignore */
      }
      try {
        if (req && !req.destroyed) req.destroy();
      } catch (e) {
        /* ignore */
      }
      if (err) reject(err);
      else resolve(Buffer.concat(audio));
    };

    const sendFrame = (opcode, payload) => {
      if (!socket || socket.destroyed) return;
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
      const len = data.length;
      let header;
      if (len < 126) {
        header = Buffer.from([0x80 | opcode, 0x80 | len]);
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      const mask = nodeCrypto.randomBytes(4);
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
      socket.write(Buffer.concat([header, mask, masked]));
    };

    const handleMessage = (opcode, payload) => {
      if (opcode === 0x1) {
        const str = payload.toString('utf8');
        const idx = str.indexOf('\r\n\r\n');
        const head = idx >= 0 ? str.slice(0, idx) : str;
        const headers = {};
        for (const line of head.split('\r\n')) {
          const i = line.indexOf(':');
          if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        if (headers.Path === 'turn.end') finish(null);
      } else if (opcode === 0x2) {
        if (payload.length < 2) return;
        const headerLen = payload.readUInt16BE(0);
        if (payload.length > headerLen + 2) audio.push(Buffer.from(payload.subarray(headerLen + 2)));
      }
    };

    const consumeFrames = () => {
      while (!settled) {
        if (recvBuf.length < 2) return;
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (recvBuf.length < 4) return;
          len = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (recvBuf.length < 10) return;
          len = Number(recvBuf.readBigUInt64BE(2));
          offset = 10;
        }
        let maskKey = null;
        if (masked) {
          if (recvBuf.length < offset + 4) return;
          maskKey = recvBuf.subarray(offset, offset + 4);
          offset += 4;
        }
        if (recvBuf.length < offset + len) return;
        let payload;
        if (masked) {
          payload = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) payload[i] = recvBuf[offset + i] ^ maskKey[i & 3];
        } else {
          payload = Buffer.from(recvBuf.subarray(offset, offset + len));
        }
        recvBuf = recvBuf.subarray(offset + len);
        if (opcode === 0x9) {
          sendFrame(0xa, payload);
          continue;
        }
        if (opcode === 0xa) continue;
        if (opcode === 0x8) {
          finish(new Error('朗读服务提前断开'));
          return;
        }
        if (opcode === 0x0) {
          fragChunks.push(payload);
          if (fin) {
            const whole = Buffer.concat(fragChunks);
            const op = fragOpcode;
            fragChunks = [];
            fragOpcode = 0;
            handleMessage(op, whole);
          }
        } else if (fin) {
          handleMessage(opcode, payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
        }
      }
    };

    try {
      const host = 'speech.platform.bing.com';
      const path = `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${uuidNoDash()}&Sec-MS-GEC=${generateSecMsGecV2(Date.now() / 1000)}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
      const headers = {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': nodeCrypto.randomBytes(16).toString('base64'),
        'User-Agent': EDGE_USER_AGENT,
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Cookie: `muid=${nodeCrypto.randomBytes(16).toString('hex').toUpperCase()};`,
      };
      req = nodeHttps.request({ host, port: 443, path, method: 'GET', headers });
      req.on('upgrade', (res, sock, head) => {
        socket = sock;
        try {
          socket.setNoDelay(true);
        } catch (e) {
          /* ignore */
        }
        try {
          sendFrame(0x1, `X-Timestamp:${dateToString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${buildSpeechConfig()}\r\n`);
          sendFrame(0x1, `X-RequestId:${uuidNoDash()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateToString()}Z\r\nPath:ssml\r\n\r\n${buildSsml(text, voice, rate, pitch)}`);
        } catch (e) {
          finish(e);
          return;
        }
        if (head && head.length) recvBuf = Buffer.concat([recvBuf, head]);
        consumeFrames();
        socket.on('data', (chunk) => {
          recvBuf = Buffer.concat([recvBuf, chunk]);
          consumeFrames();
        });
        socket.on('close', () => {
          if (!settled) finish(new Error('朗读服务提前断开'));
        });
        socket.on('error', (e) => finish(new Error('朗读连接出错：' + (e && e.message ? e.message : e))));
      });
      req.on('response', (res) => {
        try {
          res.resume();
        } catch (e) {
          /* ignore */
        }
        finish(new Error(`朗读服务拒绝连接（HTTP ${res.statusCode}）`));
      });
      req.on('error', (e) => finish(new Error('无法连接朗读服务：' + (e && e.message ? e.message : e))));
      req.end();
      timer = setTimeout(() => finish(new Error('朗读服务响应超时')), timeoutMs);
    } catch (e) {
      finish(e);
    }
  });
}

/** 浏览器环境回退：用 WebSocket API 直连（仅非桌面端使用；桌面端走 synthEdgeNode）。 */
function synthEdgeBrowser(text, { voice, rate = 1, pitch = 0, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let ws = null;
    let settled = false;
    let timer = null;
    const chunks = [];
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (ws && (ws.readyState === 0 || ws.readyState === 1)) ws.close();
      } catch (e) {
        /* ignore */
      }
      if (err) reject(err);
      else resolve(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    };
    try {
      const url = `${WSS_URL}&ConnectionId=${uuidNoDash()}&Sec-MS-GEC=${generateSecMsGecV2(Date.now() / 1000)}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
    } catch (e) {
      reject(new Error('无法创建语音连接：' + (e && e.message ? e.message : e)));
      return;
    }
    timer = setTimeout(() => finish(new Error('朗读服务响应超时')), timeoutMs);
    ws.onopen = () => {
      try {
        const cfg = JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
              },
            },
          },
        });
        ws.send(`X-Timestamp:${dateToString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${cfg}\r\n`);
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${toFullVoiceName(voice)}'><prosody pitch='${formatPitch(pitch)}' rate='${formatRate(rate)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
        ws.send(`X-RequestId:${uuidNoDash()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateToString()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
      } catch (e) {
        finish(e);
      }
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        const idx = ev.data.indexOf('\r\n\r\n');
        const head = idx >= 0 ? ev.data.slice(0, idx) : ev.data;
        const headers = {};
        for (const line of head.split('\r\n')) {
          const i = line.indexOf(':');
          if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
        if (headers.Path === 'turn.end') finish(null);
        return;
      }
      const handle = (buf) => {
        if (!buf || buf.byteLength < 2) return;
        const headerLen = new DataView(buf).getUint16(0);
        if (buf.byteLength > headerLen + 2) chunks.push(new Uint8Array(buf, headerLen + 2));
      };
      if (ev.data instanceof ArrayBuffer) handle(ev.data);
      else if (typeof Blob !== 'undefined' && ev.data instanceof Blob) ev.data.arrayBuffer().then(handle).catch(() => {});
      else if (ev.data && ev.data.buffer) handle(ev.data.buffer);
    };
    ws.onerror = () => finish(new Error('朗读服务连接失败（请检查网络，或稍后重试）'));
    ws.onclose = (ev) => {
      if (!settled && chunks.length === 0) finish(new Error(`朗读服务提前断开（${ev && ev.code ? ev.code : '无音频'}）`));
    };
  });
}

/** 合成一段文本 → MP3 字节；桌面端（有 Node https）优先用 synthEdgeNode，否则回退浏览器 WebSocket。 */
function synthEdge(text, opts = {}) {
  if (nodeHttps && nodeCrypto) return synthEdgeNode(text, opts);
  return synthEdgeBrowser(text, opts);
}

/**
 * ElevenLabs TTS：POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
 * v4/v3 支持音频标签（如 [softly] [whispers]）；v4 只用 stability / similarity_boost 两个声音参数。
 */
async function synthEleven(text, { apiKey, voiceId, model, stability, similarity } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('还没有填写 ElevenLabs API Key（设置 → 第三方插件 → Copilot Voice）');
  const vid = String(voiceId || '').trim();
  if (!vid) throw new Error('还没有填写 ElevenLabs 音色 ID（设置 → 第三方插件 → Copilot Voice）');
  const modelId = ELEVEN_MODELS.includes(model) ? model : 'eleven_v4';
  const body = { text: String(text), model_id: modelId };
  const vs = {};
  if (Number.isFinite(Number(stability))) vs.stability = Math.min(1, Math.max(0, Number(stability)));
  if (Number.isFinite(Number(similarity))) vs.similarity_boost = Math.min(1, Math.max(0, Number(similarity)));
  if (Object.keys(vs).length > 0) body.voice_settings = vs;
  const url = `${ELEVEN_BASE}/${encodeURIComponent(vid)}?output_format=mp3_44100_128`;
  let res;
  try {
    res = await requestUrl({
      url,
      method: 'POST',
      throw: false,
      headers: {
        'xi-api-key': key,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error('无法连接 ElevenLabs：' + (e && e.message ? e.message : e));
  }
  if (!res || res.status < 200 || res.status >= 300) {
    const status = res ? res.status : 0;
    let detail = '';
    try {
      const txt = res && res.text ? res.text : '';
      if (txt) {
        const j = JSON.parse(txt);
        const d = j && (j.detail || j.message || j.error);
        if (typeof d === 'string') detail = d;
        else if (d && d.message) detail = d.message;
        else if (d) detail = JSON.stringify(d);
      }
    } catch (e) {
      /* ignore */
    }
    if (status === 401) throw new Error('ElevenLabs API Key 无效（401），请检查设置里的 Key');
    if (status === 403) throw new Error('ElevenLabs 拒绝访问（403）' + (detail ? '：' + detail : ''));
    if (status === 404 || status === 422) throw new Error(`ElevenLabs 音色 ID 或参数有误（${status}）` + (detail ? '：' + detail : ''));
    if (status === 429) throw new Error('ElevenLabs 额度或频率受限（429），稍后再试或检查账号额度');
    throw new Error(`ElevenLabs 返回 HTTP ${status}` + (detail ? '：' + detail : ''));
  }
  let ab = res.arrayBuffer;
  if (typeof ab === 'function') ab = await ab();
  if (ab && !(ab instanceof ArrayBuffer) && ab.buffer) {
    ab = ab.buffer.slice(ab.byteOffset || 0, (ab.byteOffset || 0) + ab.byteLength);
  }
  if (!ab || ab.byteLength === 0) throw new Error('ElevenLabs 没有返回音频数据');
  return Buffer.from(new Uint8Array(ab));
}

// ============================================================================
// 三·五、语音输入（STT：说话给我听）——音频工具、ElevenLabs Scribe、本地 whisper.cpp
// ============================================================================

/** 把若干段 Float32 PCM 拼成一段。 */
function mergeAudioChunks(chunks) {
  const list = Array.isArray(chunks) ? chunks : [];
  let total = 0;
  for (const c of list) total += c ? c.length : 0;
  const out = new Float32Array(total);
  let off = 0;
  for (const c of list) {
    if (!c) continue;
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** 线性插值重采样（录音设备 48k/44.1k → whisper 要的 16k）。 */
function resampleLinear(samples, fromRate, toRate) {
  const src = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const from = Number(fromRate) || 16000;
  const to = Number(toRate) || 16000;
  if (from === to || src.length === 0) return src;
  const ratio = from / to;
  const outLen = Math.max(1, Math.round(src.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(src.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = src[i0] * (1 - frac) + src[i1] * frac;
  }
  return out;
}

/** Float32 (-1..1) → 16 位 PCM 单声道 WAV 文件字节（whisper.cpp 要求 16kHz）。 */
function encodeWav16(samples, sampleRate = 16000) {
  const src = samples || new Float32Array(0);
  const buf = Buffer.alloc(44 + src.length * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + src.length * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(src.length * 2, 40);
  for (let i = 0; i < src.length; i++) {
    let s = src[i];
    if (!Number.isFinite(s)) s = 0;
    s = Math.max(-1, Math.min(1, s));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}

/** 清理听写结果：去掉 [BLANK_AUDIO] / (music) 这类标记、压缩空白；纯标点视为没听清。 */
function cleanTranscript(text) {
  let s = String(text || '').replace(/\r/g, '\n');
  s = s.replace(/\[[^\]\n]{0,40}\]/g, ' ');
  s = s.replace(/\([^)\n]{0,30}(?:music|applause|laughter|silence|inaudible|blank)[^)\n]{0,30}\)/gi, ' ');
  s = s.replace(/[ \t\u00a0]+/g, ' ');
  s = s.replace(/ *\n[\s]*/g, '\n');
  s = s.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^[.\u3002\u2026\s\-—_~,，、?？!！:：;；'"]*$/.test(s)) return '';
  return s;
}

/** 解析 whisper-cli 的输出（带 -nt 时应为纯文本；这里也兼容带时间戳的输出）。 */
function parseWhisperOutput(stdout) {
  let s = String(stdout || '').replace(/\r/g, '');
  s = s.replace(/^\s*\[\d{2}:\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}\.\d{3}\]\s*/gm, '');
  s = s.replace(/^\s*\[\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}\.\d{3}\]\s*/gm, '');
  return s.split('\n').map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/** 本地 whisper.cpp 听写：wav(16k mono) → 文本。免费、离线、不消耗任何额度。 */
function transcribeWhisper(wavBuffer, { exe, model, language = 'auto', threads = 8, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!nodeChildProcess || !diagFs || !nodeOs || !nodePath) {
      reject(new Error('本地 whisper 只能在桌面版 Obsidian 里使用'));
      return;
    }
    const exePath = String(exe || '').trim();
    const modelPath = String(model || '').trim();
    if (!exePath || !diagFs.existsSync(exePath)) {
      reject(new Error('找不到 whisper-cli.exe：' + (exePath || '未填写') + '（到设置里改路径，或把听写引擎换成 ElevenLabs Scribe）'));
      return;
    }
    if (!modelPath || !diagFs.existsSync(modelPath)) {
      reject(new Error('找不到 whisper 模型文件：' + (modelPath || '未填写') + '（设置里改路径，或把听写引擎换成 ElevenLabs Scribe）'));
      return;
    }
    if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length <= 44) {
      reject(new Error('录音数据为空'));
      return;
    }
    const tmpDir = nodePath.join(nodeOs.tmpdir(), 'copilot-voice-stt');
    const wavPath = nodePath.join(tmpDir, `voice-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`);
    const cleanup = () => {
      try {
        diagFs.unlinkSync(wavPath);
      } catch (e) {
        /* ignore */
      }
    };
    try {
      diagFs.mkdirSync(tmpDir, { recursive: true });
      diagFs.writeFileSync(wavPath, wavBuffer);
    } catch (e) {
      reject(new Error('写入临时音频失败：' + (e && e.message ? e.message : e)));
      return;
    }
    const lang = ['auto', 'zh', 'en'].includes(language) ? language : 'auto';
    const nThreads = Math.max(1, Math.min(16, Math.round(Number(threads) || 8)));
    const args = ['-m', modelPath, '-f', wavPath, '-l', lang, '-nt', '-np', '-t', String(nThreads)];
    let child;
    try {
      child = nodeChildProcess.spawn(exePath, args, {
        cwd: nodePath.dirname(exePath),
        windowsHide: true,
      });
    } catch (e) {
      cleanup();
      reject(new Error('启动 whisper 失败：' + (e && e.message ? e.message : e)));
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try {
        child.kill();
      } catch (e) {
        /* ignore */
      }
      cleanup();
      reject(new Error('本地听写超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒）'));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error('启动 whisper 失败：' + (e && e.message ? e.message : e)));
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      const text = parseWhisperOutput(stdout);
      if (code !== 0 && !text) {
        const tail = stderr.trim().split('\n').slice(-2).join(' | ');
        reject(new Error('whisper 出错（退出码 ' + code + '）' + (tail ? '：' + tail : '')));
        return;
      }
      resolve(text);
    });
  });
}

/** 组装 ElevenLabs Scribe 的 multipart/form-data 请求体。 */
function buildScribeMultipart(wavBuffer, modelId = ELEVEN_STT_MODEL) {
  const boundary = '----copilotvoice' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model_id"\r\n\r\n${modelId}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([head, wavBuffer, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** ElevenLabs Scribe 听写：POST /v1/speech-to-text（multipart）。约 330 credits/分钟。 */
function transcribeScribe(wavBuffer, apiKey, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const key = String(apiKey || '').trim();
    if (!key) {
      reject(new Error('还没有填写 ElevenLabs API Key（设置 → 第三方插件 → Copilot Voice）'));
      return;
    }
    if (!nodeHttps) {
      reject(new Error('当前环境无法发起语音识别请求'));
      return;
    }
    if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length <= 44) {
      reject(new Error('录音数据为空'));
      return;
    }
    const { body, contentType } = buildScribeMultipart(wavBuffer);
    let done = false;
    const finish = (err, text) => {
      if (done) return;
      done = true;
      if (err) reject(err);
      else resolve(text);
    };
    const req = nodeHttps.request(
      {
        hostname: 'api.elevenlabs.io',
        path: '/v1/speech-to-text',
        method: 'POST',
        headers: {
          'xi-api-key': key,
          'Content-Type': contentType,
          'Content-Length': body.length,
          Accept: 'application/json',
        },
      },
      (res) => {
        const bufs = [];
        res.on('data', (d) => bufs.push(d));
        res.on('end', () => {
          const raw = Buffer.concat(bufs).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch (e) {
            json = null;
          }
          const status = res.statusCode || 0;
          if (status < 200 || status >= 300) {
            let detail = '';
            try {
              const d = json && (json.detail || json.message || json.error);
              if (typeof d === 'string') detail = d;
              else if (d && d.message) detail = d.message;
              else if (d) detail = JSON.stringify(d);
            } catch (e) {
              /* ignore */
            }
            if (status === 401) finish(new Error('ElevenLabs API Key 无效或没有语音识别权限（401）' + (detail ? '：' + detail : '')));
            else if (status === 403) finish(new Error('ElevenLabs 拒绝语音识别（403）' + (detail ? '：' + detail : '')));
            else if (status === 429) finish(new Error('ElevenLabs 额度或频率受限（429），稍后再试或检查账号额度'));
            else if (status === 400 || status === 422) finish(new Error(`ElevenLabs 语音识别参数有误（${status}）` + (detail ? '：' + detail : '')));
            else finish(new Error(`ElevenLabs 语音识别返回 HTTP ${status}` + (detail ? '：' + detail : '')));
            return;
          }
          finish(null, json && typeof json.text === 'string' ? json.text : '');
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      try {
        req.destroy(new Error('请求超时'));
      } catch (e) {
        /* ignore */
      }
    });
    req.on('error', (e) => {
      const msg = e && e.message ? e.message : String(e);
      finish(new Error(/超时/.test(msg) ? 'ElevenLabs 语音识别超时' : '无法连接 ElevenLabs 语音识别：' + msg));
    });
    req.write(body);
    req.end();
  });
}

/**
 * 麦克风录音 + 静音自动结束（VAD）。
 * 状态：idle | starting | recording | stopping | transcribing
 */
class VoiceRecorder {
  constructor(plugin) {
    this.plugin = plugin;
    this.state = 'idle';
    this.session = 0;
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.processor = null;
    this.chunks = [];
    this.sampleRate = 16000;
    this.elapsedMs = 0;
    this._bufMs = 128;
    this.speechStarted = false;
    this.silenceMs = 0;
    this.noiseFloor = 0.003;
  }

  get busy() {
    return this.state !== 'idle';
  }

  _cleanupAudio() {
    try {
      if (this.processor) this.processor.onaudioprocess = null;
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.source) this.source.disconnect();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.processor) this.processor.disconnect();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.ctx && this.ctx.state !== 'closed') this.ctx.close();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    } catch (e) {
      /* ignore */
    }
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
  }

  _setState(st) {
    this.state = st;
    try {
      this.plugin.updateMicButton();
    } catch (e) {
      /* ignore */
    }
  }

  cancel() {
    this.session++;
    this._cleanupAudio();
    this.chunks = [];
    this._setState('idle');
  }

  /** 手动结束录音并开始听写。 */
  stop() {
    if (this.state !== 'recording') return;
    this._finish(this.session, 'manual');
  }

  async start() {
    if (this.state !== 'idle') return;
    const plugin = this.plugin;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      new Notice('当前环境不支持麦克风录音（需要桌面版 Obsidian）');
      return;
    }
    const my = ++this.session;
    this._setState('starting');
    // 开始听之前先停掉正在朗读的回复，避免把回复又录进去
    try {
      plugin.speaker.stop();
    } catch (e) {
      /* ignore */
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      if (my === this.session) this._setState('idle');
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        new Notice('麦克风权限被拒绝：请在 Windows 设置 → 隐私和安全性 → 麦克风 里允许桌面应用使用麦克风，然后重试');
      } else if (name === 'NotFoundError') {
        new Notice('没有找到麦克风设备');
      } else {
        new Notice('无法打开麦克风：' + (e && e.message ? e.message : e));
      }
      return;
    }
    if (my !== this.session) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* ignore */
      }
      return;
    }
    let ctx = null;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
    } catch (e) {
      ctx = null;
    }
    if (!ctx) {
      try {
        ctx = new AudioContext();
      } catch (e) {
        ctx = null;
      }
    }
    if (!ctx) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* ignore */
      }
      this._setState('idle');
      new Notice('无法初始化音频采集');
      return;
    }
    try {
      if (ctx.state === 'suspended') await ctx.resume();
    } catch (e) {
      /* ignore */
    }
    if (my !== this.session) {
      try {
        ctx.close();
        stream.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* ignore */
      }
      return;
    }
    const sampleRate = Number(ctx.sampleRate) || 16000;
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
    this.chunks = [];
    this.sampleRate = sampleRate;
    this.elapsedMs = 0;
    this._bufMs = (1000 * 2048) / sampleRate;
    this.speechStarted = false;
    this.silenceMs = 0;
    this.noiseFloor = 0.003;
    const s = plugin.settings;
    const silenceLimit = Math.max(400, Number(s.voiceSilenceMs) || 1100);
    processor.onaudioprocess = (ev) => {
      if (my !== this.session || this.state !== 'recording') return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.chunks.push(copy);
      this.elapsedMs += this._bufMs;
      let sum = 0;
      for (let i = 0; i < input.length; i += 2) {
        const v = input[i];
        sum += v * v;
      }
      const rms = Math.sqrt(sum / Math.max(1, input.length / 2));
      const threshold = Math.max(0.008, this.noiseFloor * 2.5);
      if (rms > threshold) {
        this.speechStarted = true;
        this.silenceMs = 0;
      } else if (!this.speechStarted) {
        this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
      } else {
        this.silenceMs += this._bufMs;
      }
      if (s.voiceAutoStop && this.speechStarted && this.silenceMs >= silenceLimit) {
        this._finish(my, 'silence');
        return;
      }
      if (!this.speechStarted && this.elapsedMs >= 10000) {
        this._finish(my, 'nospeech');
        return;
      }
      if (this.elapsedMs >= 120000) this._finish(my, 'maxlen');
    };
    source.connect(processor);
    // Chromium 需要接到 destination 才会触发 onaudioprocess；processor 输出是静音，不会回放
    processor.connect(ctx.destination);
    this._setState('recording');
  }

  _finish(my, reason) {
    if (my !== this.session || this.state !== 'recording') return;
    const chunks = this.chunks;
    const sr = this.sampleRate;
    const durationMs = this.elapsedMs;
    this._cleanupAudio();
    this.chunks = [];
    if (reason === 'nospeech' || durationMs < 350) {
      this._setState('idle');
      new Notice(reason === 'nospeech' ? '没听到说话声，再试一次吧' : '说话时间太短了');
      return;
    }
    this._setState('transcribing');
    let wav;
    try {
      const merged = mergeAudioChunks(chunks);
      const pcm16k = resampleLinear(merged, sr, 16000);
      wav = encodeWav16(pcm16k, 16000);
    } catch (e) {
      this._setState('idle');
      new Notice('音频处理失败：' + (e && e.message ? e.message : e));
      return;
    }
    diagLog('STT_START', `reason=${reason}`, `sec=${(durationMs / 1000).toFixed(1)}`, `sr=${sr}`, `bytes=${wav.length}`);
    Promise.resolve()
      .then(() => this.plugin.handleVoiceAudio(wav))
      .catch((e) => {
        diagLog('STT_PIPE_ERR', e && e.message ? e.message : String(e));
        new Notice('语音处理出错：' + (e && e.message ? e.message : e));
      })
      .then(() => {
        if (my === this.session) this._setState('idle');
      });
  }
}

/**
 * 语音通话（通话模式）：一次打开麦克风，持续监听直到挂断。
 * 状态：idle | starting | listening（等你说话）| capturing（正在听你说）
 *       | transcribing（识别并发送）| waiting（等我回复 / 合成）| speaking（我在说话，可打断）
 * 与 VoiceRecorder 的区别：麦克风不关闭；回复读完后自动回到 listening；说话时留在同一会话里。
 */
class VoiceCallSession {
  constructor(plugin) {
    this.plugin = plugin;
    this.state = 'idle';
    this.session = 0;
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.processor = null;
    this.sampleRate = 16000;
    this._bufMs = 128;
    this.chunks = [];
    this.preRoll = [];
    this.ring = [];
    this.speechStarted = false;
    this.silenceMs = 0;
    this.elapsedMs = 0;
    this.noiseFloor = 0.003;
    this.bargeHits = 0;
    this._speakingSince = 0;
    this._idleSince = 0;
  }

  get active() {
    return this.state !== 'idle';
  }

  _setState(st) {
    this.state = st;
    diagLog('CALL_STATE', st);
    try {
      this.plugin.updateMicButton();
    } catch (e) {
      /* ignore */
    }
  }

  _cleanupAudio() {
    try {
      if (this.processor) this.processor.onaudioprocess = null;
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.source) this.source.disconnect();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.processor) this.processor.disconnect();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.ctx && this.ctx.state !== 'closed') this.ctx.close();
    } catch (e) {
      /* ignore */
    }
    try {
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    } catch (e) {
      /* ignore */
    }
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
  }

  hangup() {
    diagLog('CALL_HANGUP', `from=${this.state}`, `cb=${this._audioCallbacks || 0}`);
    this.session++;
    this._cleanupAudio();
    this.chunks = [];
    this.preRoll = [];
    this.ring = [];
    this.bargeHits = 0;
    this._setState('idle');
  }

  async start() {
    if (this.active) return;
    const plugin = this.plugin;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      diagLog('CALL_NO_MEDIA', `nav=${typeof navigator}`, `md=${!!(typeof navigator !== 'undefined' && navigator.mediaDevices)}`);
      new Notice('当前环境不支持麦克风录音（需要桌面版 Obsidian）');
      return;
    }
    if (!plugin.settings.autoRead) {
      new Notice('语音通话需要先在设置里开启「自动朗读新回复」');
      return;
    }
    diagLog('CALL_START', `autoRead=${plugin.settings.autoRead}`, `stt=${plugin.settings.sttProvider}`);
    const my = ++this.session;
    this._setState('starting');
    try {
      plugin.stopSpeakingOnly();
    } catch (e) {
      /* ignore */
    }
    // 先在用户点击的手势里把 AudioContext 建好并恢复运行：放到 await getUserMedia 之后可能被自动播放策略挂起
    let ctx = null;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
    } catch (e) {
      diagLog('CALL_CTX_ERR', '16k: ' + (e && e.message ? e.message : e));
      ctx = null;
    }
    if (!ctx) {
      try {
        ctx = new AudioContext();
      } catch (e) {
        diagLog('CALL_CTX_ERR', 'default: ' + (e && e.message ? e.message : e));
        ctx = null;
      }
    }
    if (ctx) {
      try {
        if (ctx.state === 'suspended') await ctx.resume();
      } catch (e) {
        diagLog('CALL_CTX_RESUME_ERR', e && e.message ? e.message : e);
      }
      diagLog('CALL_CTX_OK', `sr=${ctx.sampleRate}`, `state=${ctx.state}`);
      try {
        ctx.onstatechange = () => diagLog('CALL_CTX_STATE', ctx.state);
      } catch (e) {
        /* ignore */
      }
    }
    if (my !== this.session) {
      if (ctx) {
        try {
          ctx.close();
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    let stream;
    try {
      diagLog('CALL_GUM_WAIT');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      diagLog('CALL_GUM_OK');
    } catch (e) {
      diagLog('CALL_GUM_ERR', `${e && e.name}`, `${e && e.message ? e.message : e}`);
      if (ctx) {
        try {
          ctx.close();
        } catch (e2) {
          /* ignore */
        }
      }
      if (my === this.session) this._setState('idle');
      const name = e && e.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        new Notice('麦克风权限被拒绝：请在 Windows 设置 → 隐私和安全性 → 麦克风 里允许桌面应用使用麦克风，然后重试');
      } else if (name === 'NotFoundError') {
        new Notice('没有找到麦克风设备');
      } else {
        new Notice('无法打开麦克风：' + (e && e.message ? e.message : e));
      }
      return;
    }
    if (my !== this.session) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* ignore */
      }
      if (ctx) {
        try {
          ctx.close();
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    if (!ctx) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch (e) {
        /* ignore */
      }
      this._setState('idle');
      new Notice('无法初始化音频采集（AudioContext 创建失败）');
      return;
    }
    let trackMuted = false;
    try {
      const track = stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
      if (track) {
        const ts = track.getSettings ? track.getSettings() : {};
        trackMuted = !!track.muted;
        diagLog('CALL_TRACK', `ready=${track.readyState}`, `muted=${track.muted}`, `sr=${ts.sampleRate}`, `ch=${ts.channelCount}`, `ec=${ts.echoCancellation}`, `agc=${ts.autoGainControl}`);
      }
    } catch (e) {
      /* ignore */
    }
    if (trackMuted) {
      new Notice('检测到麦克风处于静音状态（系统没有给到任何声音）：请检查键盘上的麦克风静音键 / Fn 快捷键，或 设置 → 系统 → 声音 → 输入 里麦克风是否被静音、音量是否为 0。', 10000);
    }
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (e) {
        /* ignore */
      }
      diagLog('CALL_CTX_RETRY', `state=${ctx.state}`);
    }
    const sampleRate = Number(ctx.sampleRate) || 16000;
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
    this.sampleRate = sampleRate;
    this._bufMs = (1000 * 2048) / sampleRate;
    this.noiseFloor = 0.002;
    this._audioCallbacks = 0;
    this._lastLevelLog = 0;
    this._audioErrLogged = false;
    this._noSoundNoticed = false;
    this._zeroMs = 0;
    this._maxRms = 0;
    processor.onaudioprocess = (ev) => {
      if (my !== this.session) return;
      this._audioCallbacks++;
      if (this._audioCallbacks === 1) diagLog('CALL_AUDIO_FIRST', `sr=${this.sampleRate}`);
      try {
        this._onAudio(ev);
      } catch (err) {
        if (!this._audioErrLogged) {
          this._audioErrLogged = true;
          diagLog('CALL_AUDIO_ERR', err && err.stack ? String(err.stack).slice(0, 400) : String(err));
        }
      }
    };
    source.connect(processor);
    processor.connect(ctx.destination);
    this._resetListen();
    try {
      plugin.onCallStarted();
    } catch (e) {
      /* ignore */
    }
    this._setState('listening');
    diagLog('CALL_LISTENING', `ctx=${ctx.state}`, `sr=${sampleRate}`, `bufMs=${this._bufMs.toFixed(0)}`);
    new Notice('语音通话已开始：直接说话就行，再点 🎤 挂断');
  }

  _resetListen() {
    this.speechStarted = false;
    this.silenceMs = 0;
    this.elapsedMs = 0;
    this.chunks = [];
    this.preRoll = [];
    this.ring = [];
    this.bargeHits = 0;
    this._zeroMs = 0;
    this._maxRms = 0;
    this._idleSince = Date.now();
  }

  /** 正常听完我的回复后（或一轮被放弃后）回到聆听状态。 */
  resumeListening() {
    if (!this.active) return;
    this._resetListen();
    this._setState('listening');
  }

  onAssistantSpeaking() {
    if (this.state === 'waiting') {
      this._speakingSince = Date.now();
      this.ring = [];
      this.bargeHits = 0;
      this._setState('speaking');
    }
  }

  onAssistantFinished() {
    if (this.state === 'waiting' || this.state === 'speaking') this.resumeListening();
  }

  _onAudio(ev) {
    const s = this.plugin.settings;
    const input = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    let sum = 0;
    for (let i = 0; i < input.length; i += 2) {
      const v = input[i];
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, input.length / 2));
    const bufMs = this._bufMs;
    const st = this.state;
    const threshold = Math.max(0.005, this.noiseFloor * 2.2);
    const nowMs = Date.now();
    if (!this._lastLevelLog || nowMs - this._lastLevelLog >= 2000) {
      this._lastLevelLog = nowMs;
      diagLog('CALL_LEVEL', `st=${st}`, `rms=${rms.toFixed(4)}`, `thr=${threshold.toFixed(4)}`, `noise=${this.noiseFloor.toFixed(4)}`, `cb=${this._audioCallbacks || 0}`, `ctx=${this.ctx ? this.ctx.state : '?'}`);
    }
    if (rms > (this._maxRms || 0)) this._maxRms = rms;
    if (st === 'listening' && !this.speechStarted) {
      this._zeroMs = (this._zeroMs || 0) + bufMs;
      if (!this._noSoundNoticed && this._zeroMs > 5000 && (this._maxRms || 0) < 0.0005) {
        this._noSoundNoticed = true;
        diagLog('CALL_NO_SOUND', `ms=${Math.round(this._zeroMs)}`);
        new Notice('麦克风一直没有任何声音（全是静音）：请检查笔记本的麦克风静音键 / Fn 快捷键，或 设置 → 系统 → 声音 → 输入 里麦克风是否被静音、输入音量是否为 0。', 10000);
      }
    }
    if (st === 'listening') {
      if (rms > threshold) {
        diagLog('CALL_SPEECH', `rms=${rms.toFixed(4)}`, `thr=${threshold.toFixed(4)}`, `pre=${this.preRoll.length}`);
        this.chunks = this.preRoll.slice();
        this.preRoll = [];
        this.chunks.push(copy);
        this.speechStarted = true;
        this.silenceMs = 0;
        this.elapsedMs = this.chunks.length * bufMs;
        this._setState('capturing');
        return;
      }
      this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
      this.preRoll.push(copy);
      if (this.preRoll.length > 3) this.preRoll.shift();
      if (Date.now() - this._idleSince > 60000) {
        try {
          this.plugin.endVoiceCall('很久没有听到你说话，已挂断语音通话');
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    if (st === 'capturing') {
      this.chunks.push(copy);
      this.elapsedMs += bufMs;
      if (rms > threshold) this.silenceMs = 0;
      else this.silenceMs += bufMs;
      const limit = Math.max(400, Number(s.voiceSilenceMs) || 1100);
      if (this.silenceMs >= limit || this.elapsedMs >= 120000) this._finalizeTurn();
      return;
    }
    if (st === 'speaking' && s.voiceBargeIn) {
      // 开口打断：要连续几块较响的人声，且跳过刚开声的 300ms（等回声消除稳定）
      if (Date.now() - this._speakingSince < 300) {
        this.bargeHits = 0;
        return;
      }
      const bargeThreshold = Math.max(0.05, this.noiseFloor * 5);
      this.ring.push({ chunk: copy, loud: rms > bargeThreshold });
      if (this.ring.length > 8) this.ring.shift();
      if (rms > bargeThreshold) {
        this.bargeHits++;
        if (this.bargeHits >= 3) {
          const startIdx = this.ring.findIndex((x) => x.loud);
          const take = startIdx >= 0 ? this.ring.slice(startIdx) : this.ring.slice(-1);
          this.chunks = take.map((x) => x.chunk);
          this.ring = [];
          this.bargeHits = 0;
          this.speechStarted = true;
          this.silenceMs = 0;
          this.elapsedMs = this.chunks.length * bufMs;
          diagLog('CALL_BARGEIN');
          try {
            this.plugin.onCallBargeIn();
          } catch (e) {
            /* ignore */
          }
          this._setState('capturing');
        }
      } else {
        this.bargeHits = 0;
      }
      return;
    }
    // transcribing / waiting 等阶段：不收集
  }

  _finalizeTurn() {
    if (this.state !== 'capturing') return;
    const chunks = this.chunks;
    const sr = this.sampleRate;
    const durationMs = this.elapsedMs;
    this.chunks = [];
    this.preRoll = [];
    this.speechStarted = false;
    this._setState('transcribing');
    if (durationMs < 350) {
      diagLog('CALL_TURN_SKIP', `sec=${(durationMs / 1000).toFixed(2)}`);
      this.resumeListening();
      return;
    }
    let wav;
    try {
      const merged = mergeAudioChunks(chunks);
      const pcm16k = resampleLinear(merged, sr, 16000);
      wav = encodeWav16(pcm16k, 16000);
    } catch (e) {
      new Notice('音频处理失败：' + (e && e.message ? e.message : e));
      this.resumeListening();
      return;
    }
    diagLog('CALL_TURN', `sec=${(durationMs / 1000).toFixed(1)}`, `sr=${sr}`, `bytes=${wav.length}`);
    const my = this.session;
    Promise.resolve()
      .then(() => this.plugin.handleVoiceAudio(wav, { forceSend: true, fromCall: true }))
      .then((res) => {
        if (my !== this.session) return;
        if (res && res.sent) this._setState('waiting');
        else this.resumeListening();
      })
      .catch((e) => {
        if (my !== this.session) return;
        diagLog('CALL_TURN_ERR', e && e.message ? e.message : String(e));
        this.resumeListening();
      });
  }
}

/**
 * Copilot 对话区中央的大圆形声音可视化。
 * 仅在 loading / playing 时存在；Canvas 30fps 绘制 72 根声波线，空闲时不运行任何帧循环。
 */
class VoiceOrbVisualizer {
  constructor(plugin) {
    this.plugin = plugin;
    this.active = false;
    this.state = 'idle';
    this.messageId = null;
    this.host = null;
    this.stage = null;
    this.orb = null;
    this.canvas = null;
    this.label = null;
    this.modelName = null;
    this.voiceName = null;
    this.closeButton = null;
    this.ctx = null;
    this.size = 0;
    this.raf = 0;
    this.lastFrame = 0;
    this.showTimer = 0;
    this.hideTimer = 0;
    this.resizeObserver = null;
    this.positionHost = false;
    this.rayColor = '190, 204, 225';
    this.rayCount = 72;
    this.phases = Array.from({ length: this.rayCount }, (_, i) => ((i * 47) % this.rayCount) / this.rayCount * Math.PI * 2);
    this.particles = Array.from({ length: 7 }, (_, i) => ({
      angle: i * 2.399 + 0.4,
      radius: 0.36 + (i % 3) * 0.035,
      phase: i * 1.71,
      speed: 0.000018 + (i % 2) * 0.000009,
    }));
    this._requestFrame = window.requestAnimationFrame
      ? (cb) => window.requestAnimationFrame(cb)
      : (cb) => window.setTimeout(() => cb(Date.now()), 33);
    this._cancelFrame = window.cancelAnimationFrame
      ? (id) => window.cancelAnimationFrame(id)
      : (id) => window.clearTimeout(id);
    this._resizeHandler = () => this._resize();
    this._motionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this._motionHandler = () => {
      if (this.active) this._startAnimation();
    };
    if (this._motionQuery) {
      if (this._motionQuery.addEventListener) this._motionQuery.addEventListener('change', this._motionHandler);
      else if (this._motionQuery.addListener) this._motionQuery.addListener(this._motionHandler);
    }
    // motion-switch 通过注入 / 移除这个 style 控制全局动效。
    this._motionObserver = new MutationObserver(this._motionHandler);
    this._motionObserver.observe(document.head, { childList: true });
  }

  _findHost(messageId) {
    let leaf = null;
    if (messageId && messageId !== '__preview__') {
      const message = Array.from(document.querySelectorAll('[data-message-id]')).find(
        (el) => el.getAttribute('data-message-id') === messageId
      );
      if (message) leaf = message.closest('.workspace-leaf-content');
    }
    if (!leaf) {
      const leaves = Array.from(
        document.querySelectorAll(
          '.workspace-leaf-content[data-type="copilot-agent-chat-view"], .workspace-leaf-content[data-type="copilot-chat-view"]'
        )
      );
      leaf = leaves.find((el) => el.clientWidth > 0 && el.clientHeight > 0) || leaves[0] || null;
    }
    if (!leaf) return null;
    return leaf.querySelector('.view-content') || leaf;
  }

  setState(state, messageId) {
    if (state === 'idle' || !messageId) {
      this.hide();
      return;
    }
    this.active = true;
    this.state = state;
    this.messageId = messageId;
    const host = this._findHost(messageId);
    if (!host) return;
    if (this.host !== host) {
      this._removeStage();
      this.host = host;
    }
    if (!this.stage) this._createStage(host);
    if (!this.stage) return;
    if (this.hideTimer) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = 0;
    }
    this.stage.dataset.state = state;
    this.stage.setAttribute('aria-label', state === 'playing' ? '语音朗读播放界面' : '正在准备语音朗读');
    this.label.textContent = state === 'playing' ? 'PLAYING' : 'PREPARING';
    this.modelName.textContent = this._resolveCurrentModel(host);
    this.voiceName.textContent = `VOICE · ${this._voiceModelLabel()}`;
    this.orb.setAttribute('aria-label', state === 'playing' ? '正在朗读，点击停止' : '正在准备朗读，点击取消');
    this.orb.setAttribute('title', '点击停止朗读');
    this._resize();
    if (!this.stage.classList.contains('is-visible')) {
      if (this.showTimer) window.clearTimeout(this.showTimer);
      this.showTimer = window.setTimeout(() => {
        this.showTimer = 0;
        if (this.active && this.stage) {
          this.stage.classList.add('is-visible');
          try {
            this.stage.focus({ preventScroll: true });
          } catch (e) {
            /* ignore */
          }
        }
      }, 20);
    }
    this._startAnimation();
  }

  _createStage(host) {
    const doc = host.ownerDocument;
    if (doc.defaultView.getComputedStyle(host).position === 'static') {
      host.classList.add('cv-orb-host');
      this.positionHost = true;
    }
    const stage = doc.createElement('div');
    stage.className = 'cv-speaking-stage';
    stage.dataset.cvOrb = '1';
    stage.setAttribute('role', 'dialog');
    stage.setAttribute('aria-modal', 'true');
    stage.tabIndex = -1;

    const topbar = doc.createElement('div');
    topbar.className = 'cv-orb-topbar';
    const session = doc.createElement('div');
    session.className = 'cv-orb-session';
    session.textContent = '✦  VOICE SESSION';
    const closeButton = doc.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'cv-orb-close';
    closeButton.textContent = '×';
    closeButton.setAttribute('aria-label', '停止朗读并返回对话');
    closeButton.setAttribute('title', '停止朗读并返回对话（Esc）');
    topbar.appendChild(session);
    topbar.appendChild(closeButton);

    const content = doc.createElement('div');
    content.className = 'cv-orb-content';
    const orb = doc.createElement('button');
    orb.type = 'button';
    orb.className = 'cv-orb-disc';
    const canvas = doc.createElement('canvas');
    canvas.className = 'cv-orb-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('span');
    label.className = 'cv-orb-label';
    label.setAttribute('aria-hidden', 'true');
    orb.appendChild(canvas);
    orb.appendChild(label);

    const model = doc.createElement('div');
    model.className = 'cv-orb-model';
    const modelKicker = doc.createElement('div');
    modelKicker.className = 'cv-orb-model-kicker';
    modelKicker.textContent = 'CURRENT MODEL';
    const modelName = doc.createElement('div');
    modelName.className = 'cv-orb-model-name';
    const voiceName = doc.createElement('div');
    voiceName.className = 'cv-orb-voice-name';
    model.appendChild(modelKicker);
    model.appendChild(modelName);
    model.appendChild(voiceName);
    content.appendChild(orb);
    content.appendChild(model);

    const hint = doc.createElement('div');
    hint.className = 'cv-orb-hint';
    hint.textContent = 'CLICK THE CIRCLE TO STOP  ·  ESC TO RETURN';
    stage.appendChild(topbar);
    stage.appendChild(content);
    stage.appendChild(hint);
    host.appendChild(stage);
    this.stage = stage;
    this.orb = orb;
    this.canvas = canvas;
    this.label = label;
    this.modelName = modelName;
    this.voiceName = voiceName;
    this.closeButton = closeButton;
    try {
      this.ctx = canvas.getContext('2d');
    } catch (e) {
      this.ctx = null;
    }
    const stop = (e) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      this.plugin.stopSpeakingOnly();
      if (this.plugin.call && this.plugin.call.active && this.plugin.call.state === 'speaking') this.plugin.call.resumeListening();
    };
    orb.addEventListener('click', stop);
    closeButton.addEventListener('click', stop);
    stage.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') stop(e);
    });
    window.addEventListener('resize', this._resizeHandler);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this._resize());
      this.resizeObserver.observe(host);
    }
  }

  _voiceModelLabel() {
    const s = this.plugin.settings || {};
    if (s.provider === 'elevenlabs') return `ElevenLabs · ${s.elevenModel || 'eleven_v4'}`;
    return `Edge · ${s.voice || 'neural voice'}`;
  }

  _resolveCurrentModel(host) {
    const leaf = host.closest('.workspace-leaf-content') || host;
    let copilot = null;
    try {
      copilot = this.plugin.app && this.plugin.app.plugins && this.plugin.app.plugins.getPlugin
        ? this.plugin.app.plugins.getPlugin('copilot')
        : null;
    } catch (e) {
      copilot = null;
    }
    const settings = copilot && copilot.settings ? copilot.settings : {};
    const configured = Array.isArray(settings.configuredModels) ? settings.configuredModels : [];
    const options = configured.map((entry) => {
      const info = entry && entry.info ? entry.info : {};
      const name = String(info.displayName || info.name || info.id || '').replace(/^opencode\//, '');
      return { key: entry.configuredModelId || '', id: info.id || '', name, short: name.split('/').pop() };
    }).filter((entry) => entry.name || entry.id);
    const active = Array.isArray(settings.activeModels) ? settings.activeModels : [];
    for (const entry of active) {
      if (!entry || !entry.name) continue;
      options.push({ key: '', id: entry.name, name: String(entry.name).replace(/^opencode\//, ''), short: String(entry.name).split('/').pop() });
    }
    const fromRaw = (raw) => {
      const value = String(raw || '').trim();
      if (!value) return '';
      const found = options.find((entry) => [entry.key, entry.id, entry.name, entry.short].includes(value));
      return found ? found.name : value.replace(/^opencode\//, '');
    };

    // 明确的 data 属性优先；随后匹配当前 Copilot 面板里的模型选择按钮。
    const dataEls = leaf.querySelectorAll('[data-model-name], [data-current-model], [data-model-id]');
    for (const el of dataEls) {
      const raw = el.getAttribute('data-model-name') || el.getAttribute('data-current-model') || el.getAttribute('data-model-id');
      const name = fromRaw(raw);
      if (name) return name;
    }
    const candidates = leaf.querySelectorAll('button, [role="button"], [data-testid], [class*="model" i]');
    for (const el of candidates) {
      if (el.closest('.cv-speaking-stage') || el.closest('[hidden], [aria-hidden="true"]')) continue;
      const text = String(el.textContent || '').replace(/\s+/g, ' ').replace(/[▾▼⌄]+\s*$/u, '').trim();
      if (!text || text.length > 90) continue;
      const found = options.find((entry) => [entry.id, entry.name, entry.short].includes(text));
      if (found) return found.name;
    }

    // 兼容旧版 Copilot 的 ChainManager；agent 模式读不到时不会因此报错。
    const managers = [];
    if (copilot && copilot.chainManager) managers.push(copilot.chainManager);
    try {
      if (copilot && typeof copilot.getCurrentChainManager === 'function') managers.push(copilot.getCurrentChainManager());
    } catch (e) {
      /* ignore */
    }
    for (const manager of managers) {
      try {
        const model = manager && manager.chatModelManager && typeof manager.chatModelManager.getChatModel === 'function'
          ? manager.chatModelManager.getChatModel()
          : null;
        const name = fromRaw(model && (model.modelName || model.model || model.id));
        if (name) return name;
      } catch (e) {
        /* ignore */
      }
    }
    if (settings.defaultModelKey) {
      const found = options.find((entry) => entry.key === settings.defaultModelKey);
      if (found) return found.name;
    }
    return 'Copilot';
  }

  _resize() {
    if (!this.host || !this.orb || !this.canvas) return;
    const width = this.host.clientWidth || 420;
    const height = this.host.clientHeight || 760;
    // 大圆环：对话面板宽度的 84%，最大 460px；矮面板再按高度收缩。
    const diameter = Math.max(180, Math.round(Math.min(460, width * 0.84, height * 0.58)));
    this.size = diameter;
    this.orb.style.width = `${diameter}px`;
    this.orb.style.height = `${diameter}px`;
    this.label.style.fontSize = `${Math.max(11, Math.min(16, diameter * 0.038))}px`;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(diameter * dpr);
    this.canvas.height = Math.round(diameter * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const ray = window.getComputedStyle(this.orb).getPropertyValue('--cv-orb-ray').trim();
      if (ray) this.rayColor = ray;
    }
    this._draw(Date.now());
  }

  _reducedMotion() {
    return !!document.getElementById('motion-switch-off-style') || !!(this._motionQuery && this._motionQuery.matches);
  }

  _startAnimation() {
    if (this.raf) {
      this._cancelFrame(this.raf);
      this.raf = 0;
    }
    if (!this.active || !this.ctx) return;
    if (this._reducedMotion()) {
      this._draw(1400);
      return;
    }
    this.lastFrame = 0;
    const frame = (time) => {
      if (!this.active) return;
      if (time - this.lastFrame >= 33) {
        this.lastFrame = time;
        this._draw(time);
      }
      this.raf = this._requestFrame(frame);
    };
    this.raf = this._requestFrame(frame);
  }

  _draw(time) {
    const ctx = this.ctx;
    const size = this.size;
    if (!ctx || !size) return;
    ctx.clearRect(0, 0, size, size);
    const cx = size / 2;
    const cy = size / 2;
    const playing = this.state === 'playing';

    // 少量模糊卫星微粒，慢慢漂移；不使用大面积背景滤镜。
    for (const p of this.particles) {
      const angle = p.angle + time * p.speed;
      const radius = size * (p.radius + 0.025 * Math.sin(time * 0.0007 + p.phase));
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      const alpha = 0.08 + 0.09 * (0.5 + 0.5 * Math.sin(time * 0.0013 + p.phase));
      ctx.beginPath();
      ctx.fillStyle = `rgba(${this.rayColor}, ${alpha})`;
      ctx.shadowColor = `rgba(${this.rayColor}, ${alpha})`;
      ctx.shadowBlur = size * 0.025;
      ctx.arc(x, y, size * 0.007, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    // 细线圆环：一个缓慢移动的高能量扇区 + 每根线独立的平滑相位。
    ctx.lineCap = 'round';
    for (let i = 0; i < this.rayCount; i++) {
      const angle = i / this.rayCount * Math.PI * 2 - Math.PI / 2;
      const phase = this.phases[i];
      const carrier = 0.5 + 0.5 * Math.sin(time * 0.0048 + phase);
      const detail = 0.5 + 0.5 * Math.sin(time * 0.0091 + phase * 1.7);
      const hotspotAngle = -0.72 + Math.sin(time * 0.00023) * 0.55;
      const hotspot = Math.pow(Math.max(0, Math.cos(angle - hotspotAngle)), 5);
      const energy = playing
        ? Math.min(1, 0.12 + 0.26 * carrier + 0.12 * detail + 0.55 * hotspot * (0.35 + 0.65 * detail))
        : 0.10 + 0.10 * (0.5 + 0.5 * Math.sin(time * 0.002 + phase));
      const inner = size * (0.315 + 0.006 * Math.sin(phase * 2));
      const length = size * (0.048 + 0.11 * energy);
      const outer = inner + length;
      ctx.beginPath();
      ctx.strokeStyle = `rgba(${this.rayColor}, ${0.16 + energy * (playing ? 0.52 : 0.22)})`;
      ctx.lineWidth = Math.max(0.65, size * 0.0022);
      ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
      ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
      ctx.stroke();
    }
  }

  hide() {
    this.active = false;
    this.state = 'idle';
    this.messageId = null;
    if (this.raf) {
      this._cancelFrame(this.raf);
      this.raf = 0;
    }
    if (this.showTimer) {
      window.clearTimeout(this.showTimer);
      this.showTimer = 0;
    }
    if (!this.stage) return;
    this.stage.classList.remove('is-visible');
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this._removeStage(), 200);
  }

  _removeStage() {
    if (this.raf) {
      this._cancelFrame(this.raf);
      this.raf = 0;
    }
    if (this.showTimer) window.clearTimeout(this.showTimer);
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    this.showTimer = 0;
    this.hideTimer = 0;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this._resizeHandler);
    if (this.stage) this.stage.remove();
    if (this.host && this.positionHost) this.host.classList.remove('cv-orb-host');
    this.stage = null;
    this.orb = null;
    this.canvas = null;
    this.label = null;
    this.modelName = null;
    this.voiceName = null;
    this.closeButton = null;
    this.ctx = null;
    this.host = null;
    this.positionHost = false;
  }

  destroy() {
    this.active = false;
    if (this._motionObserver) this._motionObserver.disconnect();
    if (this._motionQuery) {
      if (this._motionQuery.removeEventListener) this._motionQuery.removeEventListener('change', this._motionHandler);
      else if (this._motionQuery.removeListener) this._motionQuery.removeListener(this._motionHandler);
    }
    this._removeStage();
  }
}

class VoiceSpeaker {
  constructor(plugin) {
    this.plugin = plugin;
    this.token = 0;
    this.audio = null;
    this.audioUrl = null;
    this._finishPlay = null;
    this._streamWake = null;
    this.activeMessageId = null;
    this.state = 'idle'; // idle | loading | playing
  }

  _emit(state, messageId) {
    this.state = state;
    this.plugin.onSpeakerState(state, messageId);
  }

  stop() {
    this.token++;
    const wake = this._streamWake;
    this._streamWake = null;
    if (wake) {
      try {
        wake();
      } catch (e) {
        /* ignore */
      }
    }
    const finish = this._finishPlay;
    this._finishPlay = null;
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.currentTime = 0;
      } catch (e) {
        /* ignore */
      }
    }
    if (this.audioUrl) {
      try {
        URL.revokeObjectURL(this.audioUrl);
      } catch (e) {
        /* ignore */
      }
    }
    this.audio = null;
    this.audioUrl = null;
    if (finish) {
      try {
        finish(false, new Error('aborted'));
      } catch (e) {
        /* ignore */
      }
    }
    if (this.activeMessageId !== null || this.state !== 'idle') {
      this.activeMessageId = null;
      this._emit('idle', null);
    }
  }

  async speak(text, { messageId = null } = {}) {
    this.stop();
    const my = ++this.token;
    const s = this.plugin.settings;
    const isEleven = s.provider === 'elevenlabs';
    // ElevenLabs 用更小的段（首句出声更快）；段与段之间靠预取衔接，不用等上一段放完才开始合下一段
    const chunks = splitSpeechText(text, isEleven ? ELEVEN_CHUNK_CHARS : CHUNK_CHARS);
    if (chunks.length === 0) {
      this._emit('idle', null);
      return;
    }
    const engineName = isEleven ? `elevenlabs:${s.elevenModel}:${s.elevenVoiceId}` : `edge:${s.voice}`;
    const stylePrefix = isEleven && s.elevenStylePrefix ? String(s.elevenStylePrefix).trim() : '';
    const synthChunk = isEleven
      ? (chunk) =>
          synthEleven(stylePrefix ? `${stylePrefix} ${chunk}` : chunk, {
            apiKey: s.elevenApiKey,
            voiceId: s.elevenVoiceId,
            model: s.elevenModel,
            stability: s.elevenStability,
            similarity: s.elevenSimilarity,
          })
      : (chunk) => synthEdge(chunk, { voice: s.voice, rate: s.rate, pitch: s.pitch });
    this.activeMessageId = messageId;
    this._emit('loading', messageId);
    diagLog('SPEAK_START', `msg=${messageId}`, `engine=${engineName}`, `chunks=${chunks.length}`, `chars=${String(text || '').length}`);
    // 预取：当前段在播放时，后面最多 2 段的合成已经开始（段小、预取 2 段就够衔接），
    // 这样长文本不会在段与段之间静默十几秒。
    const pending = new Map(); // index -> { promise, t0 }
    const prefetch = (i) => {
      if (i >= chunks.length || pending.has(i)) return;
      const t0 = Date.now();
      const promise = synthChunk(chunks[i]);
      promise.catch(() => {}); // 还没轮到 await 前先挂个空 catch，避免未处理拒绝告警；真正 await 时仍会抛错
      pending.set(i, { promise, t0 });
    };
    prefetch(0);
    prefetch(1);
    try {
      for (let i = 0; i < chunks.length; i++) {
        if (my !== this.token) return;
        const item = pending.get(i);
        let bytes;
        try {
          bytes = await item.promise;
        } catch (synthErr) {
          diagLog('SYNTH_ERR', `engine=${engineName}`, `chunk=${i + 1}/${chunks.length}`, `msg=${synthErr && synthErr.message ? synthErr.message : synthErr}`);
          throw synthErr;
        }
        pending.delete(i);
        diagLog('SYNTH_OK', `engine=${engineName}`, `chunk=${i + 1}/${chunks.length}`, `bytes=${bytes && bytes.length}`, `ms=${Date.now() - item.t0}`);
        if (my !== this.token) return;
        prefetch(i + 2);
        if (i === 0) this._emit('playing', messageId);
        await this.playBytes(bytes, my);
      }
      if (my === this.token) {
        this.activeMessageId = null;
        this._emit('idle', null);
      }
    } catch (e) {
      if (my !== this.token) return; // 被 stop() 打断
      this.activeMessageId = null;
      this._emit('idle', null);
      throw e;
    } finally {
      pending.clear();
    }
  }

  /**
   * 流式朗读：边生成边把句子喂进来（add），合成与播放自动衔接；end() 收尾。
   * 供通话模式的「边生成边读」使用；done 在正常读完时 resolve(true)，被打断 resolve(false)，合成/播放报错 reject。
   */
  startStream(messageId = null) {
    this.stop();
    const my = ++this.token;
    const s = this.plugin.settings;
    const isEleven = s.provider === 'elevenlabs';
    const engineName = isEleven
      ? `stream-elevenlabs:${s.elevenModel}:${s.elevenVoiceId}`
      : `stream-edge:${s.voice}`;
    const stylePrefix = isEleven && s.elevenStylePrefix ? String(s.elevenStylePrefix).trim() : '';
    const synthChunk = isEleven
      ? (chunk) =>
          synthEleven(stylePrefix ? `${stylePrefix} ${chunk}` : chunk, {
            apiKey: s.elevenApiKey,
            voiceId: s.elevenVoiceId,
            model: s.elevenModel,
            stability: s.elevenStability,
            similarity: s.elevenSimilarity,
          })
      : (chunk) => synthEdge(chunk, { voice: s.voice, rate: s.rate, pitch: s.pitch });
    this.activeMessageId = messageId;
    this._emit('loading', messageId);
    const items = [];
    let closed = false;
    let wake = null;
    const wakeFn = () => {
      if (wake) {
        const w = wake;
        wake = null;
        w();
      }
    };
    this._streamWake = wakeFn;
    const add = (text) => {
      if (closed || my !== this.token) return;
      const pieces = splitSpeechText(text, isEleven ? ELEVEN_CHUNK_CHARS : CHUNK_CHARS);
      for (const piece of pieces) {
        if (!piece) continue;
        const t0 = Date.now();
        const promise = synthChunk(piece);
        promise.catch(() => {});
        items.push({ text: piece, promise, t0 });
        diagLog('STREAM_ADD', `msg=${messageId}`, `chars=${piece.length}`);
      }
      if (items.length > 0) wakeFn();
    };
    const end = () => {
      closed = true;
      wakeFn();
    };
    const done = (async () => {
      let index = 0;
      let started = false;
      try {
        while (true) {
          if (my !== this.token) return false;
          if (index >= items.length) {
            if (closed) break;
            await new Promise((r) => {
              wake = r;
            });
            continue;
          }
          const item = items[index];
          let bytes;
          try {
            bytes = await item.promise;
          } catch (synthErr) {
            if (my !== this.token) return false;
            diagLog('SYNTH_ERR', `engine=${engineName}`, `msg=${synthErr && synthErr.message ? synthErr.message : synthErr}`);
            throw synthErr;
          }
          if (my !== this.token) return false;
          diagLog('SYNTH_OK', `engine=${engineName}`, `stream=${index + 1}`, `bytes=${bytes && bytes.length}`, `ms=${Date.now() - item.t0}`);
          index++;
          if (!started) {
            started = true;
            this._emit('playing', messageId);
          }
          await this.playBytes(bytes, my);
        }
        if (my === this.token) {
          this.activeMessageId = null;
          this._emit('idle', null);
          return true;
        }
        return false;
      } catch (e) {
        if (my !== this.token) return false;
        this.activeMessageId = null;
        this._emit('idle', null);
        throw e;
      } finally {
        if (this._streamWake === wakeFn) this._streamWake = null;
      }
    })();
    return { add, end, done, messageId };
  }

  playBytes(bytes, my) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([bytes], { type: 'audio/mpeg' });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      this.audio = audio;
      this.audioUrl = url;
      let settled = false;
      const finish = (ok, err) => {
        if (settled) return;
        settled = true;
        if (this._finishPlay === finish) this._finishPlay = null;
        try {
          audio.pause();
        } catch (e) {
          /* ignore */
        }
        try {
          URL.revokeObjectURL(url);
        } catch (e) {
          /* ignore */
        }
        if (this.audio === audio) {
          this.audio = null;
          this.audioUrl = null;
        }
        if (ok) resolve();
        else reject(err || new Error('aborted'));
      };
      this._finishPlay = finish;
      audio.onended = () => finish(true);
      audio.onerror = () => {
        diagLog('AUDIO_ERR', 'audio element error event');
        finish(false, new Error('音频播放失败'));
      };
      audio.play().then(
        () => {
          diagLog('AUDIO_PLAY', `bytes=${bytes && bytes.length}`);
          if (my !== this.token) finish(false, new Error('aborted'));
        },
        (err) => {
          diagLog('AUDIO_PLAY_ERR', `${err && err.name}`, `${err && err.message}`);
          finish(false, err);
        }
      );
    });
  }
}

// ============================================================================
// 四、音色列表
// ============================================================================

/** 把 ElevenLabs /v1/voices 的返回筛成"我的音色"列表（去掉官方预置 premade）。 */
function filterMyVoices(list) {
  return (Array.isArray(list) ? list : [])
    .filter((v) => v && v.voice_id && v.category !== 'premade')
    .map((v) => ({ id: v.voice_id, name: v.name || v.voice_id, category: v.category || '' }));
}

function buildVoiceOptions(voices) {
  const list = Array.isArray(voices) && voices.length > 0 ? voices.slice() : ZH_VOICES.slice();
  const zh = list.filter((v) => String(v.id).startsWith('zh-'));
  const rest = list.filter((v) => !String(v.id).startsWith('zh-'));
  zh.sort((a, b) => {
    const ia = ZH_ORDER.indexOf(a.id);
    const ib = ZH_ORDER.indexOf(b.id);
    const va = ia === -1 ? 100 : ia;
    const vb = ib === -1 ? 100 : ib;
    if (va !== vb) return va - vb;
    return String(a.id).localeCompare(String(b.id));
  });
  rest.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const opts = {};
  for (const v of zh.concat(rest)) {
    const gender = v.gender === 'Female' ? '女' : v.gender === 'Male' ? '男' : v.gender || '';
    const known = ZH_LABELS[v.id];
    opts[v.id] = known || `${v.id}${gender ? `（${gender}）` : ''}`;
  }
  return opts;
}

// ============================================================================
// 五、插件主体
// ============================================================================

module.exports = class CopilotVoicePlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    diagLog(
      'LOAD v1.6.0',
      `provider=${this.settings.provider}`,
      `voiceId=${this.settings.elevenVoiceId}`,
      `keySet=${!!this.settings.elevenApiKey}`,
      `model=${this.settings.elevenModel}`,
      `stability=${this.settings.elevenStability}`,
      `similarity=${this.settings.elevenSimilarity}`,
      `autoRead=${this.settings.autoRead}`,
      `stt=${this.settings.sttProvider}`,
      `autoSend=${this.settings.voiceAutoSend}`,
      `call=${this.settings.voiceContinuous}`,
      `streamRead=${this.settings.voiceStreamRead}`,
      `bargeIn=${this.settings.voiceBargeIn}`
    );
    this.voices = ZH_VOICES.slice();
    this._voicesLoaded = false;
    this._voicesPromise = null;
    this._seen = new Set();
    this._initialScanDone = false;
    this._scanTimer = 0;
    this._lastUserActivity = 0;
    this.myVoices = null; // ElevenLabs 账号里的"我的音色"缓存（null = 还没读）
    this._myVoicesPromise = null;
    this.speaker = new VoiceSpeaker(this);
    this.orbVisualizer = new VoiceOrbVisualizer(this);
    this.recorder = new VoiceRecorder(this);
    this.call = new VoiceCallSession(this);
    this._voiceTurnPending = 0; // 语音发出的消息时间戳（连续对话用）
    this._continuousTimer = 0;
    this.streamRead = null; // 通话中「边生成边读」的读取器
    this._streamReadIds = new Map(); // 已交给流式朗读的消息 id（防止回复完成后再整条重读）
    this._callBaselineIds = new Set(); // 进入通话时已存在的消息 id（历史消息不读）

    this.addSettingTab(new CopilotVoiceSettingTab(this.app, this));

    this.addCommand({
      id: 'read-last-reply',
      name: '朗读最近一条 Copilot 回复',
      callback: () => this.readLastReply(),
    });
    this.addCommand({
      id: 'stop-speaking',
      name: '停止朗读',
      callback: () => {
        this.stopSpeakingOnly();
        if (this.call && this.call.active && this.call.state === 'speaking') this.call.resumeListening();
      },
    });
    this.addCommand({
      id: 'toggle-auto-read',
      name: '切换自动朗读新回复（开 / 关）',
      callback: async () => {
        this.settings.autoRead = !this.settings.autoRead;
        await this.saveSettings();
        new Notice(`自动朗读新回复：${this.settings.autoRead ? '已开启' : '已关闭'}`);
      },
    });
    this.addCommand({
      id: 'toggle-voice-input',
      name: '语音对话：开始 / 结束语音输入',
      callback: () => this.toggleVoiceInput(),
    });

    // 记录“刚刚在 Copilot 里发过消息/操作过输入框”，用于判断新回复是否该自动朗读
    this.registerDomEvent(
      document,
      'keydown',
      (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        const t = e.target;
        if (t && t.closest && t.closest('[class*="@container/chat-input"]')) this._lastUserActivity = Date.now();
      },
      true
    );
    this.registerDomEvent(
      document,
      'pointerdown',
      (e) => {
        const t = e.target;
        if (t && t.closest && t.closest('[class*="@container/chat-input"]')) this._lastUserActivity = Date.now();
      },
      true
    );

    this.observer = new MutationObserver(() => this.scheduleScan());
    this.observer.observe(document.body, { childList: true, subtree: true });
    this.register(() => this.observer.disconnect());
    this.registerInterval(window.setInterval(() => this.scheduleScan(), 1500));

    this.loadVoices();
    this.scheduleScan();
  }

  onunload() {
    if (this._scanTimer) {
      window.clearTimeout(this._scanTimer);
      this._scanTimer = 0;
    }
    if (this._continuousTimer) {
      window.clearTimeout(this._continuousTimer);
      this._continuousTimer = 0;
    }
    if (this.observer) this.observer.disconnect();
    try {
      this.cancelStreamRead();
    } catch (e) {
      /* ignore */
    }
    if (this.call) this.call.hangup();
    if (this.recorder) this.recorder.cancel();
    if (this.speaker) this.speaker.stop();
    if (this.orbVisualizer) this.orbVisualizer.destroy();
    document.querySelectorAll('button[data-cv-speak]').forEach((el) => el.remove());
    document.querySelectorAll('button[data-cv-mic]').forEach((el) => el.remove());
    try {
      document.body.classList.remove('cv-call-active');
    } catch (e) {
      /* ignore */
    }
  }

  async loadSettings() {
    const saved = (await this.loadData()) || {};
    const s = Object.assign({}, DEFAULT_SETTINGS, saved);
    s.provider = s.provider === 'edge' ? 'edge' : 'elevenlabs';
    s.voice = typeof s.voice === 'string' && s.voice ? s.voice : DEFAULT_SETTINGS.voice;
    s.rate = Math.min(2, Math.max(0.5, Number(s.rate) || 1));
    s.pitch = Math.min(20, Math.max(-20, Math.round(Number(s.pitch) || 0)));
    s.autoRead = !!s.autoRead;
    s.elevenApiKey = typeof s.elevenApiKey === 'string' ? s.elevenApiKey.trim() : '';
    s.elevenVoiceId = typeof s.elevenVoiceId === 'string' ? s.elevenVoiceId.trim() : DEFAULT_SETTINGS.elevenVoiceId;
    s.elevenModel = ELEVEN_MODELS.includes(s.elevenModel) ? s.elevenModel : 'eleven_v4';
    s.elevenStability = Number.isFinite(Number(s.elevenStability))
      ? Math.min(1, Math.max(0, Number(s.elevenStability)))
      : DEFAULT_SETTINGS.elevenStability;
    s.elevenSimilarity = Number.isFinite(Number(s.elevenSimilarity))
      ? Math.min(1, Math.max(0, Number(s.elevenSimilarity)))
      : DEFAULT_SETTINGS.elevenSimilarity;
    s.elevenStylePrefix = typeof s.elevenStylePrefix === 'string' ? s.elevenStylePrefix.trim() : '';
    // 语音对话
    s.sttProvider = s.sttProvider === 'elevenlabs' ? 'elevenlabs' : 'local';
    s.sttLanguage = ['auto', 'zh', 'en'].includes(s.sttLanguage) ? s.sttLanguage : 'auto';
    s.voiceAutoSend = s.voiceAutoSend !== false;
    s.voiceAutoStop = s.voiceAutoStop !== false;
    s.voiceSilenceMs = Math.min(3000, Math.max(500, Number(s.voiceSilenceMs) || 1100));
    s.voiceContinuous = !!s.voiceContinuous;
    s.voiceStreamRead = s.voiceStreamRead !== false;
    s.voiceBargeIn = s.voiceBargeIn !== false;
    s.voiceCallHint = s.voiceCallHint !== false;
    s.voiceHideThinking = s.voiceHideThinking !== false;
    s.voiceCallHintText = typeof s.voiceCallHintText === 'string' && s.voiceCallHintText.trim() ? s.voiceCallHintText.trim() : VOICE_CALL_HINT_DEFAULT;
    s.whisperExe = typeof s.whisperExe === 'string' && s.whisperExe.trim() ? s.whisperExe.trim() : WHISPER_EXE_DEFAULT;
    s.whisperModel = typeof s.whisperModel === 'string' && s.whisperModel.trim() ? s.whisperModel.trim() : WHISPER_MODEL_DEFAULT;
    s.whisperThreads = Math.min(16, Math.max(1, Math.round(Number(s.whisperThreads) || 8)));
    this.settings = s;
  }

  async saveSettings() {
    await this.saveData(this.settings);
    diagLog(
      'SAVE',
      `provider=${this.settings.provider}`,
      `voiceId=${this.settings.elevenVoiceId}`,
      `keySet=${!!this.settings.elevenApiKey}`,
      `model=${this.settings.elevenModel}`,
      `autoRead=${this.settings.autoRead}`
    );
  }

  /** 读取 ElevenLabs 账号里的"我的音色"（自捏 / 克隆 / 音色库专业音色，不含官方预置）。 */
  async loadMyVoices(force = false) {
    if (!force && Array.isArray(this.myVoices)) return this.myVoices;
    if (!force && this._myVoicesPromise) return this._myVoicesPromise;
    const key = String((this.settings && this.settings.elevenApiKey) || '').trim();
    if (!key) {
      this.myVoices = [];
      return this.myVoices;
    }
    this._myVoicesPromise = (async () => {
      let list = [];
      try {
        const res = await requestUrl({
          url: 'https://api.elevenlabs.io/v1/voices',
          method: 'GET',
          throw: false,
          headers: { 'xi-api-key': key, Accept: 'application/json' },
        });
        let data = res && res.json;
        if (!data && res && res.text) {
          try {
            data = JSON.parse(res.text);
          } catch (e) {
            data = null;
          }
        }
        list = filterMyVoices(data && data.voices);
      } catch (e) {
        list = [];
      }
      this.myVoices = list;
      this._myVoicesPromise = null;
      return list;
    })();
    return this._myVoicesPromise;
  }

  async loadVoices() {
    if (this._voicesLoaded) return;
    if (this._voicesPromise) return this._voicesPromise;
    this._voicesPromise = (async () => {
      try {
        const res = await requestUrl({ url: VOICE_LIST_URL, method: 'GET', throw: false });
        let data = res && res.json;
        if (!data && res && res.text) {
          try {
            data = JSON.parse(res.text);
          } catch (e) {
            data = null;
          }
        }
        if (Array.isArray(data) && data.length > 0) {
          const mapped = data
            .map((v) => ({
              id: v.ShortName,
              gender: v.Gender,
              locale: v.Locale,
              friendly: v.FriendlyName || v.ShortName,
            }))
            .filter((v) => v.id);
          if (mapped.length > 0) {
            this.voices = mapped;
            this._voicesLoaded = true;
          }
        }
      } catch (e) {
        // 保留内置的 8 个中文音色
      }
    })();
    return this._voicesPromise;
  }

  // ---------- 扫描 Copilot 对话 DOM ----------

  scheduleScan() {
    if (this._scanTimer) return;
    this._scanTimer = window.setTimeout(() => {
      this._scanTimer = 0;
      this.scan();
    }, 200);
  }

  scan() {
    this.ensureMicButtons();
    const containers = document.querySelectorAll('[data-message-id]');
    const newlyCompleted = [];
    containers.forEach((container) => {
      if (!container.isConnected) return;
      if (!isAssistantContainer(container)) return;
      const actions = container.querySelector('[data-response-footer-actions]');
      if (!actions) return; // 还在流式输出 / 没有 footer
      const id = container.getAttribute('data-message-id') || '';
      if (!id) return;
      if (!this._seen.has(id)) {
        this._seen.add(id);
        if (this._initialScanDone) newlyCompleted.push({ container, id });
      }
      this.ensureSpeakButton(actions, id);
    });

    const firstScan = !this._initialScanDone;
    this._initialScanDone = true;
    if (firstScan) return; // 首次加载不自动读/不启动流式读

    // 通话中的「边生成边读」：回复还在流式输出时就开始逐句朗读
    this.startStreamReadIfNeeded(containers);

    if (newlyCompleted.length !== 1) return; // 一次冒出多条（切换会话/加载历史）不自动读
    const { container, id } = newlyCompleted[0];
    if (this._streamReadIds.has(id)) {
      // 这条回复已经在流式朗读（或已被说话打断），不要再整条重读
      this._streamReadIds.delete(id);
      if (this.streamRead && this.streamRead.id === id) this._tickStreamRead(this.streamRead, true);
      return;
    }
    if (!this.settings.autoRead) return;
    if (Date.now() - this._lastUserActivity > AUTO_READ_ACTIVE_WINDOW_MS) return;
    const text = collectAssistantText(container);
    if (!text) return;
    this.speakText(text, id);
  }

  ensureSpeakButton(actions, id) {
    if (!actions || actions.querySelector('button[data-cv-speak]')) return;
    const doc = actions.ownerDocument;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'cv-speak-btn';
    btn.dataset.cvSpeak = '1';
    // 注意：不能叫 data-message-id，否则 btn.closest('[data-message-id]') 会命中按钮自己
    btn.dataset.cvId = id;
    btn.setAttribute('aria-label', '朗读这条回复');
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const container = btn.closest('[data-message-id]');
      if (!container) return;
      const active = this.speaker.activeMessageId;
      if (active === id && (this.speaker.state === 'playing' || this.speaker.state === 'loading')) {
        this.speaker.stop();
      } else {
        this.speakMessage(container, id);
      }
    });
    try {
      setIcon(btn, 'volume-2');
    } catch (e) {
      btn.textContent = '🔊';
    }
    const inner = actions.firstElementChild;
    (inner || actions).appendChild(btn);
  }

  onSpeakerState(state, messageId) {
    const active = messageId !== null && state !== 'idle' ? messageId : null;
    const buttons = document.querySelectorAll('button[data-cv-speak]');
    buttons.forEach((btn) => {
      const isActive = active !== null && btn.dataset.cvId === active;
      btn.classList.toggle('is-playing', isActive && state === 'playing');
      btn.classList.toggle('is-loading', isActive && state === 'loading');
      try {
        setIcon(btn, isActive && state === 'playing' ? 'square' : 'volume-2');
      } catch (e) {
        /* ignore */
      }
      btn.setAttribute('aria-label', isActive ? '停止朗读' : '朗读这条回复');
    });
    if (this.orbVisualizer) this.orbVisualizer.setState(state, messageId);
    if (state === 'playing' && messageId && messageId !== '__preview__' && this.call && this.call.active) {
      this.call.onAssistantSpeaking();
    }
  }

  speakMessage(container, id) {
    const text = collectAssistantText(container);
    if (!text) {
      new Notice('这条回复里没有可朗读的文字');
      return;
    }
    this.speakText(text, id);
  }

  speakText(text, messageId) {
    let say = String(text || '').trim();
    if (!say) return;
    if (say.length > MAX_READ_CHARS) {
      say = say.slice(0, MAX_READ_CHARS);
      new Notice(`回复较长，只朗读前 ${MAX_READ_CHARS} 字`);
    }
    diagLog('SPEAK_TEXT', `msg=${messageId}`, `chars=${say.length}`);
    this.speaker.speak(say, { messageId }).then(
      () => this.onSpeakFinished(),
      (err) => {
        const rawMsg = err && err.message ? err.message : String(err);
        if (/^aborted$/i.test(rawMsg)) return; // 被手动停止，不是错误
        let msg = rawMsg;
        diagLog('SPEAK_FAIL', `msg=${messageId}`, `err=${msg}`);
        if (err && err.name === 'NotAllowedError') msg = '系统拦截了自动播放，请点一下回复下方的 🔊 按钮手动朗读';
        else if (/HTTP 403/.test(msg)) msg = '朗读服务拒绝（HTTP 403，可能是微软又改了鉴权，告诉我来更新插件）';
        new Notice('朗读失败：' + msg);
      }
    );
  }

  /** 一条回复读完 → 通话模式下自动回到聆听，等下一句。 */
  onSpeakFinished() {
    this._voiceTurnPending = 0;
    if (this.call && this.call.active) this.call.onAssistantFinished();
  }

  readLastReply() {
    const containers = Array.from(document.querySelectorAll('[data-message-id]')).filter(
      (c) => isAssistantContainer(c) && c.querySelector('[data-response-footer-actions]')
    );
    const last = containers[containers.length - 1];
    if (!last) {
      new Notice('Copilot 对话里还没有可朗读的回复');
      return;
    }
    const id = last.getAttribute('data-message-id') || `last-${Date.now()}`;
    this.speakMessage(last, id);
  }

  // ---------- 语音对话（麦克风输入） ----------

  ensureMicButtons() {
    const containers = document.querySelectorAll('[class*="@container/chat-input"]');
    containers.forEach((container) => {
      if (!container.isConnected) return;
      if (container.querySelector('button[data-cv-mic]')) return;
      this.injectMicButton(container);
    });
  }

  injectMicButton(container) {
    const doc = container.ownerDocument || document;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'cv-mic-btn';
    btn.dataset.cvMic = '1';
    btn.setAttribute('aria-label', '语音对话：点一下开始说话');
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      diagLog('MIC_CLICK', `call=${this.call ? this.call.state : '?'}`, `rec=${this.recorder ? this.recorder.state : '?'}`, `continuous=${this.settings.voiceContinuous}`);
      this.toggleVoiceInput();
    });
    try {
      setIcon(btn, 'mic');
    } catch (e) {
      btn.textContent = '🎤';
    }
    if (!btn.querySelector('svg')) btn.textContent = '🎤';
    const sendBtn = container.querySelector('button[aria-label="Send message"], button[aria-label="Send"]');
    if (sendBtn && sendBtn.parentElement) {
      sendBtn.parentElement.insertBefore(btn, sendBtn);
    } else {
      const bar = container.querySelector('.tw-flex.tw-h-7.tw-justify-between');
      if (bar && bar.lastElementChild) bar.lastElementChild.prepend(btn);
      else container.appendChild(btn);
    }
    this.updateMicButton();
  }

  /** 通话中给 body 加 cv-call-active（CSS 用来隐藏屏幕上的思考 / 工具过程）。 */
  syncCallBodyClass() {
    try {
      const on = !!(this.settings && this.settings.voiceHideThinking && this.call && this.call.active);
      if (document && document.body) document.body.classList.toggle('cv-call-active', on);
    } catch (e) {
      /* ignore */
    }
  }

  updateMicButton() {
    this.syncCallBodyClass();
    const callSt = this.call ? this.call.state : 'idle';
    if (callSt !== 'idle') {
      const isList = callSt === 'listening' || callSt === 'starting';
      const isCap = callSt === 'capturing';
      const isBusy = callSt === 'transcribing' || callSt === 'waiting';
      const isSpeak = callSt === 'speaking';
      document.querySelectorAll('button.cv-mic-btn').forEach((btn) => {
        btn.classList.toggle('is-listening', isList);
        btn.classList.toggle('is-recording', isCap);
        btn.classList.toggle('is-transcribing', isBusy);
        btn.classList.toggle('is-speaking', isSpeak);
        btn.dataset.cvState = 'call:' + callSt;
        const icon = callSt === 'starting' || isCap || isBusy ? (isCap ? 'square' : 'loader') : 'phone-off';
        try {
          setIcon(btn, icon);
        } catch (e) {
          /* ignore */
        }
        if (!btn.querySelector('svg')) btn.textContent = isCap ? '■' : isBusy || callSt === 'starting' ? '…' : '📞';
        let label = '语音通话中：直接说话（点一下挂断）';
        if (callSt === 'starting') label = '正在打开麦克风…（点一下取消）';
        else if (isCap) label = '正在听…（点一下挂断）';
        else if (callSt === 'transcribing') label = '正在识别…（点一下挂断）';
        else if (callSt === 'waiting') label = '正在思考…（点一下挂断）';
        else if (isSpeak) label = '正在回答…可以直接说话打断（点一下挂断）';
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
      });
      return;
    }
    const st = this.recorder ? this.recorder.state : 'idle';
    const listening = st === 'starting' || st === 'recording';
    const working = st === 'transcribing' || st === 'stopping';
    document.querySelectorAll('button.cv-mic-btn').forEach((btn) => {
      btn.classList.remove('is-listening', 'is-speaking');
      btn.classList.toggle('is-recording', listening);
      btn.classList.toggle('is-transcribing', working);
      btn.dataset.cvState = st;
      const icon = listening ? 'square' : working ? 'loader' : 'mic';
      try {
        setIcon(btn, icon);
      } catch (e) {
        /* ignore */
      }
      if (!btn.querySelector('svg')) btn.textContent = listening ? '■' : working ? '…' : '🎤';
      const label = listening ? '正在听…再点一下结束' : working ? '正在识别…' : '语音对话：点一下开始说话';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    });
  }

  toggleVoiceInput() {
    // 通话中：点一下挂断
    if (this.call && this.call.active) {
      this.endVoiceCall();
      return;
    }
    // 开了「通话模式（连续对话）」：点一下进入通话（免按键、自动接话、边生成边读）
    if (this.settings.voiceContinuous) {
      this._voiceTurnPending = 0;
      if (this._continuousTimer) {
        window.clearTimeout(this._continuousTimer);
        this._continuousTimer = 0;
      }
      this.call.start();
      return;
    }
    if (!this.recorder) return;
    const st = this.recorder.state;
    if (st === 'idle') {
      this._voiceTurnPending = 0;
      if (this._continuousTimer) {
        window.clearTimeout(this._continuousTimer);
        this._continuousTimer = 0;
      }
      this.recorder.start();
    } else if (st === 'recording') {
      this.recorder.stop();
    }
  }

  /** 挂断通话（也用于长时间没说话自动挂断）。 */
  endVoiceCall(message) {
    diagLog('CALL_END', message || 'manual');
    if (this._continuousTimer) {
      window.clearTimeout(this._continuousTimer);
      this._continuousTimer = 0;
    }
    this.stopSpeakingOnly();
    if (this.call && this.call.active) this.call.hangup();
    this._streamReadIds.clear();
    new Notice(message || '已结束语音通话');
  }

  /** 只停声音（不改变通话状态）。 */
  stopSpeakingOnly() {
    this.cancelStreamRead();
    try {
      this.speaker.stop();
    } catch (e) {
      /* ignore */
    }
  }

  /** 通话开始：记下当前已存在的消息 id（历史回复不参与流式读）。 */
  onCallStarted() {
    this._callBaselineIds = new Set();
    document.querySelectorAll('[data-message-id]').forEach((el) => {
      const id = el.getAttribute('data-message-id');
      if (id) this._callBaselineIds.add(id);
    });
    this._streamReadIds.clear();
  }

  /** 通话中开口打断：立刻停我的声音，并停掉 Copilot 正在生成的回复。 */
  onCallBargeIn() {
    this.stopSpeakingOnly();
    this.stopCopilotGeneration();
  }

  stopCopilotGeneration() {
    try {
      const list = Array.from(document.querySelectorAll('button[aria-label="Stop generating"]'));
      const btn = list.find((b) => b && b.offsetParent !== null) || list[0];
      if (btn) btn.click();
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- 通话模式：边生成边读（流式 TTS） ----------

  startStreamReadIfNeeded(containers) {
    if (!this.settings.autoRead || !this.settings.voiceContinuous || !this.settings.voiceStreamRead) return;
    if (!this.call || !this.call.active || this.call.state !== 'waiting') return;
    if (this.streamRead && !this.streamRead.ended) return; // 已经在读某条回复
    let candidate = null;
    containers.forEach((c) => {
      if (!c || !c.isConnected) return;
      if (!isAssistantContainer(c)) return;
      if (c.querySelector('[data-response-footer-actions]')) return; // 已输出完的走普通自动朗读
      const id = c.getAttribute('data-message-id') || '';
      if (!id) return;
      if (this._callBaselineIds && this._callBaselineIds.has(id)) return;
      if (this._streamReadIds.has(id)) return;
      if (!c.querySelector('.markdown-rendered')) return; // 还没开始渲染正文（可能只是运行状态占位）
      candidate = { container: c, id };
    });
    if (!candidate) return;
    const text = String(collectAssistantText(candidate.container) || '').trim();
    if (text.length < 2) return;
    this._beginStreamRead(candidate.container, candidate.id);
  }

  _beginStreamRead(container, id) {
    if (this.streamRead) this.cancelStreamRead();
    const reader = { id, container, full: '', spoken: '', stream: null, timer: 0, ended: false };
    this._streamReadIds.set(id, Date.now());
    let handle;
    try {
      handle = this.speaker.startStream(id);
    } catch (e) {
      diagLog('STREAM_START_ERR', `id=${id}`, `err=${e && e.message ? e.message : e}`);
      return;
    }
    reader.stream = handle;
    this.streamRead = reader;
    diagLog('STREAM_START', `id=${id}`);
    handle.done.then(
      (completed) => {
        if (this.streamRead === reader) this.streamRead = null;
        if (reader.timer) {
          window.clearInterval(reader.timer);
          reader.timer = 0;
        }
        diagLog('STREAM_DONE', `id=${id}`, `completed=${completed}`);
        if (completed) this.onSpeakFinished();
      },
      (err) => {
        if (this.streamRead === reader) this.streamRead = null;
        if (reader.timer) {
          window.clearInterval(reader.timer);
          reader.timer = 0;
        }
        const msg = err && err.message ? err.message : String(err);
        diagLog('STREAM_ERR', `id=${id}`, `err=${msg}`);
        if (!/^aborted$/i.test(msg)) {
          new Notice('朗读失败：' + msg);
          if (this.call && this.call.active) this.call.onAssistantFinished();
        }
      }
    );
    reader.timer = window.setInterval(() => this._tickStreamRead(reader), 160);
    this._tickStreamRead(reader);
  }

  cancelStreamRead() {
    const r = this.streamRead;
    if (!r) return;
    this.streamRead = null;
    if (r.timer) {
      window.clearInterval(r.timer);
      r.timer = 0;
    }
    r.ended = true;
    try {
      if (r.stream) r.stream.end();
    } catch (e) {
      /* ignore */
    }
  }

  _tickStreamRead(reader, forceComplete) {
    if (!reader || this.streamRead !== reader || reader.ended) return;
    const container = reader.container;
    if (!container || !container.isConnected) {
      reader.ended = true;
      if (reader.timer) {
        window.clearInterval(reader.timer);
        reader.timer = 0;
      }
      try {
        reader.stream.end();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    const completed = !!forceComplete || !!container.querySelector('[data-response-footer-actions]');
    let raw = '';
    try {
      raw = collectAssistantText(container);
    } catch (e) {
      raw = '';
    }
    reader.full = String(raw || '').replace(/\s+/g, ' ').trim();
    this._pumpStreamRead(reader, completed);
    if (completed) {
      reader.ended = true;
      if (reader.timer) {
        window.clearInterval(reader.timer);
        reader.timer = 0;
      }
      try {
        reader.stream.end();
      } catch (e) {
        /* ignore */
      }
    }
  }

  _pumpStreamRead(reader, completed) {
    const full = reader.full;
    const stream = reader.stream;
    if (!stream) return;
    if (full) {
      const spoken = reader.spoken;
      let start = 0;
      if (full.startsWith(spoken)) start = spoken.length;
      else {
        let k = 0;
        while (k < spoken.length && k < full.length && spoken[k] === full[k]) k++;
        if (k >= spoken.length - 8) start = Math.min(spoken.length, full.length);
        else {
          const anchor = spoken.slice(-16);
          const idx = anchor ? full.indexOf(anchor) : -1;
          start = idx >= 0 ? idx + anchor.length : Math.min(spoken.length, full.length);
        }
      }
      const rest = full.slice(start);
      const emit = (cutLen) => {
        if (cutLen <= 0) return;
        const piece = rest.slice(0, cutLen).trim();
        reader.spoken = full.slice(0, start + cutLen);
        if (piece && !/^[。！？!?；;…，,、.\s"'“”‘’()（）\[\]【】-]+$/.test(piece)) {
          try {
            stream.add(piece);
          } catch (e) {
            /* ignore */
          }
        }
      };
      if (rest) {
        if (completed) emit(rest.length);
        else {
          let cut = -1;
          const re = /[。！？!?；;…]|\.(?=\s|$)/g;
          let m;
          while ((m = re.exec(rest)) !== null) cut = m.index + m[0].length;
          if (cut > 0) emit(cut);
          else if (rest.length >= 180) {
            const idx = Math.max(rest.lastIndexOf('，'), rest.lastIndexOf(','), rest.lastIndexOf('、'), rest.lastIndexOf(' '));
            emit(idx > 20 ? idx + 1 : Math.min(rest.length, 160));
          }
        }
      }
    }
  }

  async transcribeVoice(wavBuffer) {
    if (this.settings.sttProvider === 'elevenlabs') {
      return transcribeScribe(wavBuffer, this.settings.elevenApiKey);
    }
    return transcribeWhisper(wavBuffer, {
      exe: this.settings.whisperExe,
      model: this.settings.whisperModel,
      language: this.settings.sttLanguage,
      threads: this.settings.whisperThreads,
    });
  }

  async handleVoiceAudio(wavBuffer, opts = {}) {
    const t0 = Date.now();
    let raw = '';
    try {
      raw = await this.transcribeVoice(wavBuffer);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      diagLog('STT_FAIL', `err=${msg}`);
      new Notice('听写失败：' + msg);
      return { ok: false, sent: false, reason: 'stt_error' };
    }
    const text = cleanTranscript(raw);
    diagLog('STT_OK', `ms=${Date.now() - t0}`, `chars=${text.length}`, `provider=${this.settings.sttProvider}`);
    if (!text) {
      new Notice('没听清，再说一次？');
      return { ok: false, sent: false, reason: 'empty' };
    }
    const res = await this.insertAndMaybeSend(text, opts);
    return res || { ok: false, sent: false };
  }

  findChatInputContainer() {
    const list = Array.from(document.querySelectorAll('[class*="@container/chat-input"]'));
    return list.find((el) => el && el.offsetParent !== null) || list[0] || null;
  }

  pickChatEditor(container) {
    const active = document.activeElement;
    if (active && active.isContentEditable && active.isConnected && container && container.contains(active)) return active;
    if (!container) return null;
    const list = Array.from(container.querySelectorAll('[contenteditable="true"]'));
    return list.find((el) => el.offsetParent !== null) || list[0] || null;
  }

  insertTextIntoEditor(editor, text) {
    try {
      editor.focus({ preventScroll: true });
    } catch (e) {
      try {
        editor.focus();
      } catch (e2) {
        /* ignore */
      }
    }
    const sel = window.getSelection && window.getSelection();
    let inside = false;
    if (sel && sel.rangeCount > 0) {
      try {
        inside = editor.contains(sel.getRangeAt(0).commonAncestorContainer);
      } catch (e) {
        inside = false;
      }
    }
    if (!inside && sel) {
      sel.removeAllRanges();
      const r = document.createRange();
      r.selectNodeContents(editor);
      r.collapse(false);
      sel.addRange(r);
    }
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch (e) {
      ok = false;
    }
    if (!ok) {
      // 回退：直接操作选区插入文本节点，并派发 input 事件让 Lexical 同步（与表情插件同一套做法）
      const s = window.getSelection && window.getSelection();
      if (s && s.rangeCount > 0) {
        try {
          const range = s.getRangeAt(0);
          range.deleteContents();
          const node = (editor.ownerDocument || document).createTextNode(text);
          range.insertNode(node);
          range.setStartAfter(node);
          range.collapse(true);
          s.removeAllRanges();
          s.addRange(range);
        } catch (e) {
          editor.textContent = (editor.textContent || '') + text;
        }
      } else {
        editor.textContent = (editor.textContent || '') + text;
      }
      try {
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      } catch (e) {
        /* ignore */
      }
    }
    return ok;
  }

  async insertAndMaybeSend(text, opts = {}) {
    const container = this.findChatInputContainer();
    if (!container) {
      new Notice('找不到 Copilot 对话输入框，请先打开 Copilot 对话面板');
      return { ok: false, sent: false };
    }
    const editor = this.pickChatEditor(container);
    if (!editor) {
      new Notice('找不到 Copilot 输入框');
      return { ok: false, sent: false };
    }
    const forceSend = !!(opts && opts.forceSend);
    const autoSend = forceSend || this.settings.voiceAutoSend;
    // 通话模式：附上“简短口语回答、不要工具、不要思考过程”的提示，减少等待时间
    const hint = opts && opts.fromCall && this.settings.voiceCallHint ? String(this.settings.voiceCallHintText || '').trim() : '';
    const outgoing = hint ? `${text}\n\n${hint}` : text;
    this.insertTextIntoEditor(editor, outgoing);
    this._lastUserActivity = Date.now();
    diagLog('VOICE_INSERT', `chars=${text.length}`, `hint=${!!hint}`, `autoSend=${autoSend}`);
    if (!autoSend) {
      new Notice('已填入输入框，确认后按 Enter 发送');
      return { ok: true, sent: false };
    }
    const ok = await this.trySendFromComposer(container, editor);
    if (ok) {
      this._lastUserActivity = Date.now();
      if (this.settings.voiceContinuous) this._voiceTurnPending = Date.now();
    } else {
      new Notice('已填入输入框，但没能自动发送，请手动按 Enter');
    }
    return { ok, sent: ok };
  }

  async trySendFromComposer(container, editor) {
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    const findSend = () => container.querySelector('button[aria-label="Send message"], button[aria-label="Send"]');
    const cleared = () => !editor || !editor.isConnected || !String(editor.textContent || '').trim();
    let btn = null;
    for (let i = 0; i < 25; i++) {
      const b = findSend();
      if (b && !b.disabled) {
        btn = b;
        break;
      }
      await delay(100);
    }
    if (btn) {
      try {
        btn.click();
      } catch (e) {
        /* ignore */
      }
      for (let i = 0; i < 12; i++) {
        if (cleared()) return true;
        const b = findSend();
        if (!b || b.disabled) return true;
        await delay(60);
      }
    }
    // 发送按钮没找到 / 没生效：向编辑器派发 Enter（Copilot 默认 Enter 发送）
    if (editor && editor.isConnected) {
      try {
        try {
          editor.focus();
        } catch (e) {
          /* ignore */
        }
        const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true });
        editor.dispatchEvent(ev);
      } catch (e) {
        /* ignore */
      }
      for (let i = 0; i < 12; i++) {
        if (cleared()) return true;
        await delay(60);
      }
    }
    return cleared();
  }

  previewVoice() {
    const s = this.settings;
    let text = PREVIEW_TEXT;
    if (s.provider === 'elevenlabs') {
      const tagsOk = /^eleven_v(3|4)/.test(String(s.elevenModel || ''));
      text = tagsOk ? PREVIEW_TEXT_ELEVEN_TAGGED : PREVIEW_TEXT_ELEVEN_PLAIN;
    }
    diagLog('PREVIEW_CLICK', `provider=${s.provider}`, `voiceId=${s.elevenVoiceId}`, `model=${s.elevenModel}`, `keySet=${!!s.elevenApiKey}`);
    this.speakText(text, '__preview__');
  }
};

// ============================================================================
// 六、设置页
// ============================================================================

class CopilotVoiceSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this._reloadGuard = false;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    containerEl.createEl('h2', { text: 'Copilot Voice · 语音朗读与语音通话（v1.6.0）' });
    containerEl.createEl('p', {
      cls: 'cv-settings-note',
      text: '把 Copilot 的回复读出来：每条回复底部会出现 🔊 按钮，也可自动朗读新回复。可选 ElevenLabs 专属音色（质量最好，按字符消耗你账号的额度，需填 API Key）或微软 Edge 免费神经音色。说话给我听：Copilot 输入框旁的 🎤 按钮（设置见下方「语音对话」）；开启「通话模式」后点 🎤 就像打电话——免按键连续对话、回复边生成边读、可以开口打断、再点 🎤 挂断。',
    });

    new Setting(containerEl)
      .setName('朗读引擎')
      .setDesc('切换后下方选项跟着变；改完点「试听」验证。')
      .addDropdown((dd) => {
        dd.addOptions({
          elevenlabs: 'ElevenLabs · 我的专属音色',
          edge: 'Edge TTS · 微软免费音色',
        });
        dd.setValue(s.provider);
        dd.onChange(async (value) => {
          s.provider = value === 'edge' ? 'edge' : 'elevenlabs';
          await this.plugin.saveSettings();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName('自动朗读新回复')
      .setDesc('开启后，你在 Copilot 里发出消息、回复完成时会自动用当前音色朗读。')
      .addToggle((tg) => {
        tg.setValue(s.autoRead);
        tg.onChange(async (value) => {
          s.autoRead = value;
          await this.plugin.saveSettings();
        });
      });

    // ---------- 语音对话（麦克风输入） ----------
    containerEl.createEl('h3', { text: '语音对话（说话给我听）' });
    containerEl.createEl('p', {
      cls: 'cv-settings-note',
      text: 'Copilot 输入框发送键旁会多一个 🎤 按钮：点一下开始说话（再点一下结束；开启「静音自动结束」后说完会自动停）。识别出的文字自动填进输入框并发送，回复用上面的音色读出来（需开着「自动朗读新回复」）。',
    });
    new Setting(containerEl)
      .setName('听写引擎')
      .setDesc('本地 whisper.cpp 免费、离线，不消耗任何额度（一句话约 4–6 秒出字）；ElevenLabs Scribe 用你 ElevenLabs 账号的额度（约 330 credits/分钟，约 5.5 credits/秒），识别更快（约 2 秒）且中英混说很准，追求通话流畅度可以选它。')
      .addDropdown((dd) => {
        dd.addOptions({
          local: '本地 whisper.cpp · 免费离线',
          elevenlabs: 'ElevenLabs Scribe · 扣 ElevenLabs 额度',
        });
        dd.setValue(s.sttProvider);
        dd.onChange(async (value) => {
          s.sttProvider = value === 'elevenlabs' ? 'elevenlabs' : 'local';
          await this.plugin.saveSettings();
          this.display();
        });
      });
    if (s.sttProvider === 'elevenlabs') {
      containerEl.createEl('p', {
        cls: 'cv-settings-note',
        text: 'Scribe 用上面填的 ElevenLabs API Key（同一个 Key 需有 Speech to Text 权限）。费用按录音时长计算，与朗读回复的字数费用分开。',
      });
    } else {
      const exeOk = !!(diagFs && diagFs.existsSync(s.whisperExe));
      const modelOk = !!(diagFs && diagFs.existsSync(s.whisperModel));
      new Setting(containerEl)
        .setName('whisper-cli.exe 路径')
        .setDesc(exeOk ? '已找到 ✓' : '✗ 没找到这个文件，请改成 whisper-cli.exe 的正确路径，或把听写引擎换成 ElevenLabs Scribe')
        .addText((t) => {
          t.setValue(s.whisperExe || '');
          t.onChange(async (v) => {
            s.whisperExe = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('whisper 模型路径')
        .setDesc(modelOk ? '已找到 ✓（多语言模型；ggml-base.bin 每句约 1–2 秒；ggml-small.bin 更准但约 4–5 秒）' : '✗ 没找到模型文件（从 whisper.cpp 项目下载 ggml-base.bin 约 141MB / ggml-small.bin 约 466MB），请填入正确路径或换 ElevenLabs Scribe')
        .addText((t) => {
          t.setValue(s.whisperModel || '');
          t.onChange(async (v) => {
            s.whisperModel = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('识别语言')
        .setDesc('auto = 自动判断（中英混说也选它）；zh = 普通话；en = 英语。')
        .addDropdown((dd) => {
          dd.addOptions({ auto: '自动（推荐）', zh: '中文', en: 'English' });
          dd.setValue(s.sttLanguage);
          dd.onChange(async (v) => {
            s.sttLanguage = ['auto', 'zh', 'en'].includes(v) ? v : 'auto';
            await this.plugin.saveSettings();
          });
        });
    }
    new Setting(containerEl)
      .setName('说完自动发送')
      .setDesc('开启：识别完直接把文字填进 Copilot 输入框并点发送；关闭：只填入输入框，你检查后再按 Enter。')
      .addToggle((tg) => {
        tg.setValue(s.voiceAutoSend);
        tg.onChange(async (v) => {
          s.voiceAutoSend = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('静音自动结束')
      .setDesc('开启：开口说完后停顿一小会儿就自动停止录音并开始识别（适合一轮一句）。关闭：全程录音，再点一下 🎤 才结束。')
      .addToggle((tg) => {
        tg.setValue(s.voiceAutoStop);
        tg.onChange(async (v) => {
          s.voiceAutoStop = v;
          await this.plugin.saveSettings();
        });
      });
    {
      const silence = Number(s.voiceSilenceMs) || 1100;
      new Setting(containerEl)
        .setName('静音多久算说完')
        .setDesc(`当前：${(silence / 1000).toFixed(1)} 秒（太短容易被打断，太长会显得迟钝）`)
        .addSlider((sl) => {
          sl.setLimits(0.5, 3, 0.1);
          sl.setValue(silence / 1000);
          sl.setDynamicTooltip();
          sl.onChange(async (v) => {
            s.voiceSilenceMs = Math.round(v * 1000);
            await this.plugin.saveSettings();
          });
        });
    }
    new Setting(containerEl)
      .setName('通话模式（连续对话）')
      .setDesc('开启后点 🎤 进入语音通话：直接说话即可、不用每句点按钮；我说完会接着听你说；点 🎤 或命令「语音对话：开始 / 结束语音输入」挂断。关闭：每说一句点一下 🎤（单次语音输入，说完自动发送）。')
      .addToggle((tg) => {
        tg.setValue(s.voiceContinuous);
        tg.onChange(async (v) => {
          s.voiceContinuous = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('边生成边读（通话时）')
      .setDesc('开启：我的回复还在生成时就按句子逐句合成朗读，第一句能早好几秒出声（更接近打电话）。关闭：等整条回复生成完再读。')
      .addToggle((tg) => {
        tg.setValue(s.voiceStreamRead);
        tg.onChange(async (v) => {
          s.voiceStreamRead = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('允许说话打断（通话时）')
      .setDesc('开启：我正在回答时你直接开口说话，会立刻停下我的声音并停止生成，转去听你的新问题（像打电话插话）。用外放且容易误触发时可以关掉；戴耳机最稳。')
      .addToggle((tg) => {
        tg.setValue(s.voiceBargeIn);
        tg.onChange(async (v) => {
          s.voiceBargeIn = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('通话时附加“简短口语”提示')
      .setDesc('开启：通话里你的每句话发给我时，末尾会自动附一句提示词，让我直接口语短答、不调用工具、不展开思考——回复会快很多（提示词会显示在你的消息里）。关闭：按普通消息处理。')
      .addToggle((tg) => {
        tg.setValue(s.voiceCallHint);
        tg.onChange(async (v) => {
          s.voiceCallHint = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName('通话提示词内容')
      .setDesc('上面开关开启时自动附在你说的话后面；想让我答得更短/更长可以改这句。')
      .addText((t) => {
        t.setPlaceholder(VOICE_CALL_HINT_DEFAULT)
          .setValue(s.voiceCallHintText || '')
          .onChange(async (v) => {
            s.voiceCallHintText = v.trim() || VOICE_CALL_HINT_DEFAULT;
            await this.plugin.saveSettings();
          });
        t.inputEl.style.width = '100%';
      });
    new Setting(containerEl)
      .setName('通话时隐藏思考 / 工具过程')
      .setDesc('开启：通话进行时，屏幕上会隐藏「思考中 / Reasoning / 工具调用」这些过程条目，只留最终回复正文；挂断后恢复正常显示。')
      .addToggle((tg) => {
        tg.setValue(s.voiceHideThinking);
        tg.onChange(async (v) => {
          s.voiceHideThinking = v;
          await this.plugin.saveSettings();
          this.plugin.updateMicButton();
        });
      });

    if (s.provider === 'elevenlabs') {
      containerEl.createEl('h3', { text: 'ElevenLabs 专属音色' });
      new Setting(containerEl)
        .setName('ElevenLabs API Key')
        .setDesc('只保存在本机插件数据里，不写进笔记。到 elevenlabs.io → Developers → API Keys 创建；生成语音按字符消耗你账号的额度。')
        .addText((t) => {
          t.inputEl.type = 'password';
          t.inputEl.autocomplete = 'off';
          t.setPlaceholder('xi-...')
            .setValue(s.elevenApiKey || '')
            .onChange(async (v) => {
              s.elevenApiKey = v.trim();
              this.plugin.myVoices = null; // Key 变了，音色列表下次重新读
              await this.plugin.saveSettings();
            });
        });
      {
        const mv = Array.isArray(this.plugin.myVoices) ? this.plugin.myVoices : null;
        new Setting(containerEl)
          .setName('我的音色')
          .setDesc(
            mv
              ? `从你的 ElevenLabs 账号读取（共 ${mv.length} 个，不含官方预置）。选一个就切换，下方「音色 ID」会跟着变。`
              : '正在从 ElevenLabs 账号读取你的音色列表…（需要已填 API Key）'
          )
          .addDropdown((dd) => {
            const opts = {};
            for (const v of mv || []) {
              const tag = v.category === 'generated' ? '自捏' : v.category === 'cloned' ? '克隆' : v.category === 'professional' ? '专业' : v.category || '其他';
              opts[v.id] = `${v.name}（${tag}）`;
            }
            if (s.elevenVoiceId && !opts[s.elevenVoiceId]) opts[s.elevenVoiceId] = `${s.elevenVoiceId}（当前）`;
            if (Object.keys(opts).length === 0) opts[''] = '（暂无可用音色）';
            dd.addOptions(opts);
            dd.setValue(s.elevenVoiceId || '');
            dd.onChange(async (value) => {
              if (!value) return;
              s.elevenVoiceId = value;
              await this.plugin.saveSettings();
              this.display();
            });
          })
          .addButton((btn) => {
            btn.setButtonText('刷新').onClick(async () => {
              this.plugin.myVoices = null;
              await this.plugin.loadMyVoices(true);
              this.display();
            });
          });
        if (mv === null && !this._mineLoading) {
          this._mineLoading = true;
          this.plugin.loadMyVoices().then(() => {
            this._mineLoading = false;
            if (this.containerEl && this.containerEl.isConnected) this.display();
          });
        }
      }
      new Setting(containerEl)
        .setName('音色 ID')
        .setDesc('已预填你保存的音色；想换别的音色替换这里即可。')
        .addText((t) => {
          t.setPlaceholder('voice_id')
            .setValue(s.elevenVoiceId || '')
            .onChange(async (v) => {
              s.elevenVoiceId = v.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName('模型')
        .setDesc('v4 最自然、支持 [softly] 这类语气标签；v3 标签表演更夸张；Multilingual v2 长文更稳但不认标签。')
        .addDropdown((dd) => {
          dd.addOptions({
            eleven_v4: 'Eleven v4（推荐 · 最自然，支持标签）',
            eleven_v3: 'Eleven v3（情绪 / 标签更夸张）',
            eleven_multilingual_v2: 'Multilingual v2（长文稳，不支持标签）',
            eleven_v4_turbo: 'Eleven v4 Turbo（低延迟）',
          });
          dd.setValue(s.elevenModel);
          dd.onChange(async (v) => {
            s.elevenModel = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('稳定度 Stability')
        .setDesc(`当前 ${Number(s.elevenStability).toFixed(2)}：低一点情绪更活、每次更有变化；高一点更稳但可能平。v4 常用 0.4–0.6。`)
        .addSlider((sl) => {
          sl.setLimits(0, 1, 0.05);
          sl.setValue(s.elevenStability);
          sl.setDynamicTooltip();
          sl.onChange(async (v) => {
            s.elevenStability = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('相似度 Similarity')
        .setDesc(`当前 ${Number(s.elevenSimilarity).toFixed(2)}：越高越贴近音色原样（默认 0.75）。`)
        .addSlider((sl) => {
          sl.setLimits(0, 1, 0.05);
          sl.setValue(s.elevenSimilarity);
          sl.setDynamicTooltip();
          sl.onChange(async (v) => {
            s.elevenSimilarity = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('语气前缀（可选）')
        .setDesc('每条朗读前自动加上的语气标签，例如 [softly] 或 [whispers]（v3 / v4 支持；留空 = 不加）。想找回 Voice Design 预览里那种气声，可以先试 [softly]。')
        .addText((t) => {
          t.setPlaceholder('例如 [softly] 或 [whispers]');
          t.setValue(s.elevenStylePrefix || '');
          t.onChange(async (v) => {
            s.elevenStylePrefix = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('试听 ElevenLabs 音色')
        .setDesc('用当前音色、模型和参数朗读一句中英混排样例。')
        .addButton((btn) => {
          btn.setButtonText('试听').setCta().onClick(() => this.plugin.previewVoice());
        });
    } else {
      containerEl.createEl('h3', { text: 'Edge TTS · 免费神经音色' });
      if (!this.plugin._voicesLoaded && !this._reloadGuard) {
        this._reloadGuard = true;
        this.plugin.loadVoices().then(() => {
          if (this.containerEl && this.containerEl.isConnected) this.display();
        });
      }
      const options = buildVoiceOptions(this.plugin.voices);
      const current = s.voice;
      if (!options[current]) options[current] = current;
      new Setting(containerEl)
        .setName('我的音色')
        .setDesc('朗读 Copilot 回复时使用的声音。前面 8 个是普通话 / 方言中文音色，后面是其他语言音色。')
        .addDropdown((dd) => {
          dd.addOptions(options);
          dd.setValue(current);
          dd.onChange(async (value) => {
            s.voice = value;
            await this.plugin.saveSettings();
          });
        })
        .addButton((btn) => {
          btn.setButtonText('试听').onClick(() => this.plugin.previewVoice());
        });
      new Setting(containerEl)
        .setName('语速')
        .setDesc(`当前：${Number(s.rate).toFixed(2)} 倍（1.00 为正常语速）`)
        .addSlider((sl) => {
          sl.setLimits(0.5, 2, 0.05);
          sl.setValue(s.rate);
          sl.setDynamicTooltip();
          sl.onChange(async (value) => {
            s.rate = value;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName('音调')
        .setDesc(`当前：${s.pitch >= 0 ? '+' : ''}${s.pitch} Hz（0 为原声）`)
        .addSlider((sl) => {
          sl.setLimits(-20, 20, 1);
          sl.setValue(s.pitch);
          sl.setDynamicTooltip();
          sl.onChange(async (value) => {
            s.pitch = Math.round(value);
            await this.plugin.saveSettings();
          });
        });
    }

    containerEl.createEl('p', {
      cls: 'cv-settings-note',
      text: '命令面板可用：「朗读最近一条 Copilot 回复」「停止朗读」「切换自动朗读新回复（开 / 关）」「语音对话：开始 / 结束语音输入」。朗读时会自动跳过代码块、表格和公式；单条回复最多朗读前 6000 字。',
    });
  }
}

// 供自动化测试使用（Obsidian 加载插件时不会用到）
module.exports._internals = {
  DEFAULT_SETTINGS,
  WSS_URL,
  VOICE_LIST_URL,
  SEC_MS_GEC_VERSION,
  ZH_VOICES,
  generateSecMsGecV2,
  toFullVoiceName,
  formatRate,
  formatPitch,
  cleanSpeechText,
  markdownElToText,
  isAssistantContainer,
  collectAssistantText,
  splitSpeechText,
  filterMyVoices,
  buildVoiceOptions,
  synthEdge,
  synthEleven,
  VoiceSpeaker,
  VoiceOrbVisualizer,
  ELEVEN_BASE,
  ELEVEN_MODELS,
  // 语音对话 / 听写
  ELEVEN_STT_URL,
  ELEVEN_STT_MODEL,
  mergeAudioChunks,
  resampleLinear,
  encodeWav16,
  cleanTranscript,
  parseWhisperOutput,
  transcribeWhisper,
  buildScribeMultipart,
  transcribeScribe,
  VoiceRecorder,
  VoiceCallSession,
  VOICE_CALL_HINT_DEFAULT,
};
