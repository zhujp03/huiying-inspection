// storage/content-type.js 契约测试：容器识别（AAC 先于 MP3、ID3v2 跳过、伪造文本拒绝）
// 与「声明类型 × 实际容器」严格匹配（可选第三参，两参调用行为不变）。
import { describe, expect, it } from "vitest";
import { detectEvidenceContent, isEvidenceContentValid } from "../../apps/api/src/storage/content-type.js";

const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 0x11)]);
const PNG_BYTES = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(32, 0x22)]);
// ADTS AAC 帧头（0xFFF1）：粗粒度 0xFFE0 掩码会误判成 mp3，必须优先识别为 aac。
const AAC_BYTES = Buffer.concat([Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc]), Buffer.alloc(16, 0x33)]);
// MPEG1 Layer III 帧头（0xFFFB）+ 负载。
const MPEG_FRAME = Buffer.from([0xff, 0xfb, 0x90, 0x64]);
const MP3_BYTES = Buffer.concat([MPEG_FRAME, Buffer.alloc(64, 0x44)]);
// ID3v2.3 头（大小 0，无 footer）+ 合法 MPEG 帧：正常带标签 MP3 不得误杀。
const ID3_HEADER = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const ID3_MP3_BYTES = Buffer.concat([ID3_HEADER, MPEG_FRAME, Buffer.alloc(64, 0x55)]);
// ID3 头声明 5 字节标签体（全零填充），帧同步在 10+5 之后。
const ID3_PADDED_MP3_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05]), Buffer.alloc(5, 0), MPEG_FRAME, Buffer.alloc(64, 0x66)]);
// ID3v2.2 头：规范与 v2.3/v2.4 一致，10 字节主标签头 + 字节 6-9 的 4 字节 syncsafe 大小（4）。
// 修复前的夹具按错误前提造了「9 字节头 + 3 字节普通大小」，会把正常 v2.2 录音误判为非 MP3。
const ID3V22_MP3_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04]), Buffer.alloc(4, 0x20), MPEG_FRAME, Buffer.alloc(64, 0x77)]);
// ID3v2.2 多字节 syncsafe 大小（0x00012A = 298 ≥ 128）：标签体跨字节后仍要落到帧同步。
const ID3V22_LARGE_TAG_MP3_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x02, 0x00, 0x00, 0x00, 0x00, 0x02, 0x2a]), Buffer.alloc(298, 0x30), MPEG_FRAME, Buffer.alloc(64, 0x99)]);
// ID3v2.2 头声明大小（0x00010000）远超 buffer：偏移越界后绝不能误判为 MP3。
const ID3V22_OVERSIZED_TAG_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x02, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00]), Buffer.alloc(16, 0x30), MPEG_FRAME]);
// ID3v2.3 flags 0x10：footer 只对 v2.4 有定义，v2.3 的该位不得额外跳过 10 字节。
const ID3V23_FLAG_0X10_MP3_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00]), MPEG_FRAME, Buffer.alloc(64, 0xaa)]);
// ID3v2.4 头（footer 标志 0x10，大小 0）+ 10 字节 footer + 合法帧：footer 不计入标签大小，需额外跳过。
const ID3V24_FOOTER_MP3_BYTES = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00]), Buffer.alloc(10, 0), MPEG_FRAME, Buffer.alloc(64, 0x88)]);
// ftyp 位于 offset 4：mp4/m4a 共用容器。
const MP4_BYTES = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom", "ascii"), Buffer.alloc(16, 0x77)]);
const WEBM_BYTES = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(48, 0x88)]);
const FAKE_ID3_TEXT = Buffer.concat([Buffer.from("ID3", "ascii"), Buffer.from("this is plain text with no mpeg frame sync", "ascii")]);
const UTF16_BOM_TEXT = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("ID3 text", "utf16le")]);

describe("detectEvidenceContent", () => {
  it("识别 ADTS AAC（先于 MP3 同步掩码判定）", () => {
    expect(detectEvidenceContent(AAC_BYTES)).toBe("aac");
  });

  it("识别裸 MPEG Layer III 帧与带 ID3v2 标签的 MP3", () => {
    expect(detectEvidenceContent(MP3_BYTES)).toBe("mp3");
    expect(detectEvidenceContent(ID3_MP3_BYTES)).toBe("mp3");
    expect(detectEvidenceContent(ID3_PADDED_MP3_BYTES)).toBe("mp3");
    expect(detectEvidenceContent(ID3V24_FOOTER_MP3_BYTES)).toBe("mp3");
  });

  it("按规范解析 ID3v2.2 标签（10 字节头 + 4 字节 syncsafe 大小）后仍识别为 mp3", () => {
    expect(detectEvidenceContent(ID3V22_MP3_BYTES)).toBe("mp3");
  });

  it("识别 ID3v2.2 的 syncsafe 多字节大小（标签体 ≥128 字节）", () => {
    expect(detectEvidenceContent(ID3V22_LARGE_TAG_MP3_BYTES)).toBe("mp3");
  });

  it("ID3v2.2 头声明大小超出 buffer 时不误判为 mp3", () => {
    expect(detectEvidenceContent(ID3V22_OVERSIZED_TAG_BYTES)).toBeNull();
  });

  it("footer 只对 ID3v2.4 生效：v2.3 的 flags 0x10 不得额外跳过 10 字节", () => {
    expect(detectEvidenceContent(ID3V23_FLAG_0X10_MP3_BYTES)).toBe("mp3");
  });

  it("拒绝 ID3 开头但没有合法帧同步的伪造文本", () => {
    expect(detectEvidenceContent(FAKE_ID3_TEXT)).toBeNull();
  });

  it("拒绝 UTF-16 BOM 文本（0xFFFE 不是 MPEG 帧同步）", () => {
    expect(detectEvidenceContent(UTF16_BOM_TEXT)).toBeNull();
  });

  it("识别 jpeg/png/mp4/webm 容器且短 buffer 返回 null", () => {
    expect(detectEvidenceContent(JPEG_BYTES)).toBe("jpeg");
    expect(detectEvidenceContent(PNG_BYTES)).toBe("png");
    expect(detectEvidenceContent(MP4_BYTES)).toBe("mp4");
    expect(detectEvidenceContent(WEBM_BYTES)).toBe("webm");
    expect(detectEvidenceContent(Buffer.from([0xff, 0xfb]))).toBeNull();
    expect(detectEvidenceContent(Buffer.alloc(0))).toBeNull();
    expect(detectEvidenceContent("not a buffer")).toBeNull();
  });
});

describe("isEvidenceContentValid（两参兼容 + 声明类型严格匹配）", () => {
  it("两参调用行为不变：image/audio 粗粒度判定", () => {
    expect(isEvidenceContentValid("image", JPEG_BYTES)).toBe(true);
    expect(isEvidenceContentValid("image", PNG_BYTES)).toBe(true);
    expect(isEvidenceContentValid("audio", MP3_BYTES)).toBe(true);
    expect(isEvidenceContentValid("audio", AAC_BYTES)).toBe(true);
    expect(isEvidenceContentValid("audio", MP4_BYTES)).toBe(true);
    expect(isEvidenceContentValid("audio", WEBM_BYTES)).toBe(true);
    expect(isEvidenceContentValid("image", MP3_BYTES)).toBe(false);
    expect(isEvidenceContentValid("audio", JPEG_BYTES)).toBe(false);
    expect(isEvidenceContentValid("video", JPEG_BYTES)).toBe(false);
    expect(isEvidenceContentValid("image", Buffer.alloc(64, 0x5a))).toBe(false);
  });

  it("空声明类型等同未声明，不启用严格匹配", () => {
    expect(isEvidenceContentValid("image", JPEG_BYTES, "")).toBe(true);
    expect(isEvidenceContentValid("image", JPEG_BYTES, "   ")).toBe(true);
    expect(isEvidenceContentValid("image", JPEG_BYTES, null)).toBe(true);
  });

  it("双端合法「声明类型 × 实际容器」组合全部通过", () => {
    const legal = [
      ["image/jpeg", JPEG_BYTES],
      ["image/png", PNG_BYTES],
      ["audio/mpeg", MP3_BYTES],
      ["audio/mpeg", ID3_MP3_BYTES],
      ["audio/mpeg", ID3V22_MP3_BYTES],
      ["audio/aac", AAC_BYTES],
      ["audio/mp4", MP4_BYTES],
      ["audio/x-m4a", MP4_BYTES],
      ["audio/webm", WEBM_BYTES],
      ["audio/webm;codecs=opus", WEBM_BYTES],
      ["audio/mp4;codecs=mp4a.40.2", MP4_BYTES],
    ];
    for (const [mime, bytes] of legal) {
      const type = mime.startsWith("image/") ? "image" : "audio";
      expect(isEvidenceContentValid(type, bytes, mime), `${mime} 应通过`).toBe(true);
    }
  });

  it("声明类型与容器错配一律拒绝", () => {
    const mismatches = [
      ["audio/mpeg", AAC_BYTES],
      ["audio/aac", MP3_BYTES],
      ["audio/mpeg", WEBM_BYTES],
      ["audio/webm", MP4_BYTES],
      ["audio/mp4", WEBM_BYTES],
      ["image/png", JPEG_BYTES],
      ["image/jpeg", PNG_BYTES],
      ["audio/mpeg", JPEG_BYTES],
      ["text/html", JPEG_BYTES],
    ];
    for (const [mime, bytes] of mismatches) {
      const type = mime.startsWith("image/") ? "image" : "audio";
      expect(isEvidenceContentValid(type, bytes, mime), `${mime} 应拒绝`).toBe(false);
    }
  });

  it("严格匹配不放行伪造内容", () => {
    expect(isEvidenceContentValid("audio", FAKE_ID3_TEXT, "audio/mpeg")).toBe(false);
    expect(isEvidenceContentValid("audio", UTF16_BOM_TEXT, "audio/mpeg")).toBe(false);
  });
});
