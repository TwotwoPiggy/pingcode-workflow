import fs from 'fs';
import path from 'path';

export type FileChangeCallback = (event: { eventType: string; filename: string | null; fullPath: string }) => void;

export class TaskFileWatcher {
  private baseDir: string;
  private isWatching = false;
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: NodeJS.Timeout | null = null;
  private debounceMs: number;
  private onChangeCallbacks: FileChangeCallback[] = [];

  constructor(baseDir: string = './.tasks', debounceMs: number = 300) {
    this.baseDir = path.resolve(process.cwd(), baseDir);
    this.debounceMs = debounceMs;
  }

  public onChange(cb: FileChangeCallback) {
    this.onChangeCallbacks.push(cb);
  }

  public isActive(): boolean {
    return this.isWatching;
  }

  public updateBaseDir(newDir: string) {
    const wasActive = this.isWatching;
    this.stop();
    this.baseDir = path.resolve(process.cwd(), newDir);
    if (wasActive) {
      this.start();
    }
  }

  public start() {
    if (this.isWatching) return;

    if (!fs.existsSync(this.baseDir)) {
      try {
        fs.mkdirSync(this.baseDir, { recursive: true });
      } catch (err) {
        console.warn(`[TaskFileWatcher] 创建监听根目录失败: ${(err as Error).message}`);
      }
    }

    const subDirs = ['pending', 'in_progress', 'completed', 'archived'];
    const watchPaths = [this.baseDir];

    for (const sub of subDirs) {
      const subPath = path.join(this.baseDir, sub);
      if (!fs.existsSync(subPath)) {
        try {
          fs.mkdirSync(subPath, { recursive: true });
        } catch {}
      }
      if (fs.existsSync(subPath)) {
        watchPaths.push(subPath);
      }
    }

    for (const targetPath of watchPaths) {
      try {
        const watcher = fs.watch(targetPath, (eventType, filename) => {
          this.handleFileChange(eventType, filename, targetPath);
        });
        watcher.on('error', (err) => {
          console.warn(`[TaskFileWatcher] 监听异常 ${targetPath}:`, err.message);
        });
        this.watchers.push(watcher);
      } catch (err) {
        console.warn(`[TaskFileWatcher] 启动监听失败 ${targetPath}:`, (err as Error).message);
      }
    }

    this.isWatching = this.watchers.length > 0;
    if (this.isWatching) {
      console.log(`[TaskFileWatcher] 已开启本地任务目录实时监听: ${this.baseDir}`);
    }
  }

  public stop() {
    if (!this.isWatching) return;
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {}
    }
    this.watchers = [];
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.isWatching = false;
    console.log(`[TaskFileWatcher] 本地任务目录监听已停止`);
  }

  private handleFileChange(eventType: string, filename: string | null, watchDir: string) {
    if (filename && filename.startsWith('.')) return; // 忽略隐藏文件与临时文件
    if (filename && filename.includes('node_modules')) return;

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      const fullPath = filename ? path.join(watchDir, filename) : watchDir;
      for (const cb of this.onChangeCallbacks) {
        try {
          cb({ eventType, filename, fullPath });
        } catch (err) {
          console.warn(`[TaskFileWatcher] 回调执行异常:`, err);
        }
      }
    }, this.debounceMs);
  }
}
