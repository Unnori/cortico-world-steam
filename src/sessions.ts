/**
 * 单次游玩会话追踪与持久化（`<dataDir>/steam-sessions.json`）。
 *
 * 记录每次开玩/退游的完整会话：游戏名、起止时间、单次时长、局内副状态与本局新解锁成就。
 * 退游后短窗内刷回的成就也会自动归档到刚结束的会话里。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SessionAchievement {
  id: string;
  name: string;
  rarity: number;
}

export interface ActiveSession {
  appid: string;
  name: string;
  startedAt: number;
  richPresence?: string;
  achievements: SessionAchievement[];
}

export interface PlaySession {
  appid: string;
  name: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  richPresence?: string;
  achievements: SessionAchievement[];
}

interface SessionStoreFile {
  version: 1;
  active: ActiveSession | null;
  history: PlaySession[];
}

const MAX_HISTORY = 100;
const POST_EXIT_ACH_WINDOW_MS = 15 * 60_000;

export class SessionStore {
  private data: SessionStoreFile | null = null;

  constructor(private readonly file: string) {}

  static inDir(dataDir: string): SessionStore {
    return new SessionStore(dataDir ? join(dataDir, 'steam-sessions.json') : '');
  }

  get path(): string {
    return this.file;
  }

  private load(): SessionStoreFile {
    if (this.data) return this.data;
    this.data = { version: 1, active: null, history: [] };
    if (!this.file || !existsSync(this.file)) return this.data;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as SessionStoreFile;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.history)) {
        this.data = {
          version: 1,
          active: parsed.active ?? null,
          history: parsed.history,
        };
      }
    } catch {
      // 文件损坏时退回空记录
    }
    return this.data;
  }

  private flush(): void {
    if (!this.file || !this.data) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`, 'utf8');
      renameSync(tmp, this.file);
    } catch {
      // 落盘失败不阻断运行
    }
  }

  active(): ActiveSession | null {
    const cur = this.load().active;
    return cur ? { ...cur, achievements: [...cur.achievements] } : null;
  }

  recent(limit = 10): PlaySession[] {
    const hist = this.load().history;
    return hist.slice(-Math.max(1, limit)).reverse();
  }

  /** 开始一段新游玩会话（若已在玩同一款则保留原开始时间）。 */
  start(appid: string, name: string, startedAt: number): ActiveSession {
    const data = this.load();
    if (data.active && data.active.appid === appid) {
      if (name && !data.active.name) {
        data.active.name = name;
        this.flush();
      }
      return data.active;
    }
    if (data.active) {
      this.finish(startedAt);
    }
    data.active = { appid, name, startedAt, achievements: [] };
    this.flush();
    return data.active;
  }

  /** 更新当前局内副状态（Rich Presence）。 */
  setRichPresence(appid: string, rpText: string): void {
    const data = this.load();
    if (!data.active || data.active.appid !== appid || !rpText) return;
    if (data.active.richPresence === rpText) return;
    data.active.richPresence = rpText;
    this.flush();
  }

  /** 结束当前活跃会话并归档。 */
  finish(endedAt: number): PlaySession | null {
    const data = this.load();
    const cur = data.active;
    if (!cur) return null;
    data.active = null;
    const durationMs = Math.max(0, endedAt - cur.startedAt);
    const session: PlaySession = {
      appid: cur.appid,
      name: cur.name,
      startedAt: cur.startedAt,
      endedAt,
      durationMs,
      ...(cur.richPresence ? { richPresence: cur.richPresence } : {}),
      achievements: [...cur.achievements],
    };
    data.history.push(session);
    if (data.history.length > MAX_HISTORY) {
      data.history.splice(0, data.history.length - MAX_HISTORY);
    }
    this.flush();
    return session;
  }

  /** 把本局新解锁的成就记入活跃会话或刚结束的对应会话（防重）。 */
  recordAchievements(appid: string, unlocked: readonly SessionAchievement[], now = Date.now()): void {
    if (unlocked.length === 0) return;
    const data = this.load();
    let target: { achievements: SessionAchievement[] } | null = null;
    if (data.active && data.active.appid === appid) {
      target = data.active;
    } else {
      for (let i = data.history.length - 1; i >= 0; i -= 1) {
        const s = data.history[i];
        if (s.appid === appid && now - s.endedAt <= POST_EXIT_ACH_WINDOW_MS) {
          target = s;
          break;
        }
      }
    }
    if (!target) return;
    const seen = new Set(target.achievements.map((a) => a.id));
    let changed = false;
    for (const item of unlocked) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      target.achievements.push({ id: item.id, name: item.name, rarity: item.rarity });
      changed = true;
    }
    if (changed) this.flush();
  }

  stat(): string {
    const data = this.load();
    const activeText = data.active ? `进行中 1 场，` : '';
    return `${activeText}已记录 ${data.history.length} 场游玩会话`;
  }

  clear(): string {
    this.data = { version: 1, active: null, history: [] };
    if (this.file && existsSync(this.file)) {
      try {
        rmSync(this.file, { force: true });
      } catch {
        this.flush();
      }
    }
    return '已清空游玩会话记录';
  }
}

/** 格式化单次会话时长（短文本）。 */
export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 1) return '不到 1 分钟';
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}
