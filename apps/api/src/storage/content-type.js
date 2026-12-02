// 附件内容魔数闸：上传完成后按声明类型做真实内容校验，本地磁盘与 COS 共用同一份判定，
// 保证 local/cloud 校验口径一致（不做格式重标定：内容与声明类型不符即拒绝）。
// 识别范围与上传白名单（batch3/batch4 init）一致：
//   image/jpeg、image/png；audio/mpeg、audio/aac、audio/mp4(x-m4a)、audio/webm。
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// MPEG Layer III 帧头校验：版本/层/码率/采样率保留值一律拒绝。只认 Layer III（.mp3 的真实层），
// 因此 UTF-16 BOM 0xFFFE 之类“看似同步”的文本无法冒充 MP3。
const isMpegLayer3Frame = (body, offset) => {
  if (offset < 0 || offset + 4 > body.length) return false;
  if (body[offset] !== 0xff || (body[offset + 1] & 0xe0) !== 0xe0) return false;
  const version = (body[offset + 1] >> 3) & 0x03;
  const layer = (body[offset + 1] >> 1) & 0x03;
  const bitrate = (body[offset + 2] >> 4) & 0x0f;
  const sampleRate = (body[offset + 2] >> 2) & 0x03;
  return version !== 0x01 && layer === 0x01 && bitrate !== 0x0f && sampleRate !== 0x03;
};

// ID3v2：v2.2 是 9 字节头 + 3 字节普通大端大小；v2.3/v2.4 是 10 字节头 + 4 字节 syncsafe 大小
// （v2.4 flags 0x10 表示 10 字节 footer）。跳过标签与零填充后必须落到真实帧同步——
// “ID3” + 纯文本不再冒充 MP3，带标签的正常录音不受影响。
const isId3TaggedMp3 = (body) => {
  if (body.length < 10) return false;
  let offset;
  if (body[3] === 0x02) {
    offset = 9 + ((body[6] << 16) | (body[7] << 8) | body[8]);
  } else {
    let tagSize = 0;
    for (let index = 6; index <= 9; index += 1) {
      if (body[index] >= 0x80) return false;
      tagSize = (tagSize << 7) | body[index];
    }
    offset = 10 + tagSize + (body[5] & 0x10 ? 10 : 0);
  }
  while (offset < body.length && body[offset] === 0) offset += 1;
  return isMpegLayer3Frame(body, offset);
};

// 返回实际内容的容器类别；无法识别时返回 null（调用方决定是否放行）。
export function detectEvidenceContent(body) {
  if (!Buffer.isBuffer(body) || body.length < 4) return null;
  const isJpeg = body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  if (isJpeg) return "jpeg";
  if (body.length >= 8 && body.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  // ADTS AAC（0xFFF1/0xFFF9）必须先于 MP3 的 0xFFE0 掩码判定，否则会被吞成 mp3。
  const isAac = body[0] === 0xff && (body[1] & 0xf6) === 0xf0;
  if (isAac) return "aac";
  const isMp3 = body.subarray(0, 3).toString("ascii") === "ID3" ? isId3TaggedMp3(body) : isMpegLayer3Frame(body, 0);
  if (isMp3) return "mp3";
  const isMp4 = body.length >= 12 && body.subarray(4, 8).toString("ascii") === "ftyp";
  if (isMp4) return "mp4";
  // WebM/Matroska EBML 魔数（Chrome/Android MediaRecorder 默认容器，batch3 白名单内）。
  const isWebm = body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3;
  if (isWebm) return "webm";
  return null;
}

const IMAGE_KINDS = new Set(["jpeg", "png"]);
const AUDIO_KINDS = new Set(["mp3", "aac", "mp4", "webm"]);
// 声明 MIME → 允许的容器。只覆盖上传白名单里的具体类型；未知声明在严格模式下失败关闭。
const DECLARED_KIND = new Map([
  ["image/jpeg", "jpeg"], ["image/png", "png"],
  ["audio/mpeg", "mp3"], ["audio/aac", "aac"],
  ["audio/mp4", "mp4"], ["audio/x-m4a", "mp4"], ["audio/webm", "webm"],
]);

// 内容与声明类型是否相符；type 非法一律拒绝。可选第三参 declaredContentType（非空时）额外要求
// 容器与具体声明一致；两参调用保持原粗粒度口径不变。
export function isEvidenceContentValid(type, body, declaredContentType) {
  const kind = detectEvidenceContent(body);
  const categoryValid = type === "image" ? IMAGE_KINDS.has(kind) : type === "audio" && AUDIO_KINDS.has(kind);
  if (!categoryValid) return false;
  if (declaredContentType === undefined || declaredContentType === null) return true;
  const declared = String(declaredContentType).split(";")[0].trim().toLowerCase();
  if (!declared) return true;
  return DECLARED_KIND.get(declared) === kind;
}
