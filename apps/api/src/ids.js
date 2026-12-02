import { randomBytes } from "node:crypto";

// rand_a（12 位）在同毫秒内单调自增：进程内 ID 严格递增，数据库排序/游标不依赖随机位。
let lastTimestamp = -1;
let sequence = 0;

export function uuidv7(now = Date.now()) {
  if (now <= lastTimestamp) {
    // 同一毫秒（以及时钟回拨）沿用上一个逻辑时间戳自增，进程内严格单调。
    now = lastTimestamp;
    sequence += 1;
    // 单毫秒 4096 个 ID 的极端情况：推进时间戳而不是回绕，保证仍然严格递增。
    if (sequence > 0xfff) {
      now = lastTimestamp + 1;
      sequence = 0;
    }
  } else {
    sequence = randomBytes(2).readUInt16BE(0) & 0xfff; // 跨毫秒重新随机，降低可预测性
  }
  lastTimestamp = now;
  const bytes = randomBytes(16);
  bytes[0] = Math.floor(now / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(now / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(now / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(now / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(now / 2 ** 8) & 0xff;
  bytes[5] = now & 0xff;
  bytes[6] = 0x70 | ((sequence >> 8) & 0x0f);
  bytes[7] = sequence & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
