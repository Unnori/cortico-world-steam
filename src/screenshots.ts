/**
 * Steam 本地截图库读取与新增截图轮询检测。
 *
 * 目录：`<steamPath>/userdata/<accountId>/760/remote/<appid>/screenshots/*.{jpg,jpeg,png}`
 * 自动跳过 `thumbnails/` 子目录；轮询启动时先记基线，绝不重播历史截图。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

export interface ScreenshotEntry {
  appid: string;
  filename: string;
  path: string;
  mtimeMs: number;
  size: number;
  mime: 'image/jpeg' | 'image/png';
}

export const MAX_BLOB_BYTES = 6 * 1024 * 1024;

function mimeOf(filename: string): 'image/jpeg' | 'image/png' | null {
  const ext = extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  return null;
}

/** 扫描本地 Steam 截图库，按时间从新到旧排序。 */
export function listScreenshots(
  steamPath: string,
  accountId: string,
  opts: { appid?: string; limit?: number } = {},
): ScreenshotEntry[] {
  if (!steamPath || !accountId) return [];
  const remote = join(steamPath, 'userdata', accountId, '760', 'remote');
  if (!existsSync(remote)) return [];

  let appDirs: string[];
  if (opts.appid && /^\d+$/.test(opts.appid)) {
    appDirs = [opts.appid];
  } else {
    try {
      appDirs = readdirSync(remote).filter((name) => /^\d+$/.test(name));
    } catch {
      return [];
    }
  }

  const out: ScreenshotEntry[] = [];
  for (const appid of appDirs) {
    const dir = join(remote, appid, 'screenshots');
    if (!existsSync(dir)) continue;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const filename of names) {
      const mime = mimeOf(filename);
      if (!mime) continue;
      const full = join(dir, filename);
      try {
        const st = statSync(full);
        if (!st.isFile() || st.size <= 0) continue;
        out.push({ appid, filename, path: full, mtimeMs: st.mtimeMs, size: st.size, mime });
      } catch {
        // 跳过正在写入或不可读的文件
      }
    }
  }

  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const limit = opts.limit && opts.limit > 0 ? opts.limit : out.length;
  return out.slice(0, limit);
}

/** 读取截图原始字节（超过上限返回 null，防止撑爆模型上下文）。 */
export function readScreenshotBytes(entry: ScreenshotEntry, maxBytes = MAX_BLOB_BYTES): Uint8Array | null {
  if (entry.size <= 0 || entry.size > maxBytes) return null;
  try {
    const buf = readFileSync(entry.path);
    if (buf.length <= 0 || buf.length > maxBytes) return null;
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

/**
 * 增量新增截图检测器。
 * 首次 seed() 只建基线不推送；后续 poll() 等待文件大小稳定后输出新截图，每张只推一次。
 */
export class ScreenshotWatcher {
  private known = new Set<string>();
  private seededKey = '';
  private pending = new Map<string, { size: number; firstSeenAt: number }>();

  /** 建基线：把现有截图路径记进 known，避免把老图当成刚截的。 */
  seed(steamPath: string, accountId: string): void {
    const key = `${steamPath.toLowerCase()}|${accountId}`;
    this.known.clear();
    this.pending.clear();
    this.seededKey = key;
    if (!steamPath || !accountId) return;
    for (const item of listScreenshots(steamPath, accountId)) {
      this.known.add(item.path.toLowerCase());
    }
  }

  /** 扫一次截图目录；返回新出现且写入稳定的截图列表（按时间升序）。 */
  poll(steamPath: string, accountId: string, now = Date.now(), settleMs = 400): ScreenshotEntry[] {
    if (!steamPath || !accountId) return [];
    const key = `${steamPath.toLowerCase()}|${accountId}`;
    if (this.seededKey !== key) {
      this.seed(steamPath, accountId);
      return [];
    }

    const entries = listScreenshots(steamPath, accountId);
    const ready: ScreenshotEntry[] = [];
    const alivePending = new Set<string>();

    for (const entry of entries) {
      const norm = entry.path.toLowerCase();
      if (this.known.has(norm)) continue;
      alivePending.add(norm);

      const prev = this.pending.get(norm);
      // 如果文件已经静置足够久且大小稳定，就确认写入完毕
      const fileAge = now - entry.mtimeMs;
      if (prev && prev.size === entry.size && now - prev.firstSeenAt >= settleMs) {
        this.pending.delete(norm);
        this.known.add(norm);
        ready.push(entry);
      } else if (!prev && fileAge >= settleMs * 2) {
        // 两次轮询之间已完整写完且超过稳定时长
        this.known.add(norm);
        ready.push(entry);
      } else {
        this.pending.set(norm, { size: entry.size, firstSeenAt: prev?.size === entry.size ? prev.firstSeenAt : now });
      }
    }

    for (const p of this.pending.keys()) {
      if (!alivePending.has(p)) this.pending.delete(p);
    }

    return ready.sort((a, b) => a.mtimeMs - b.mtimeMs);
  }
}
