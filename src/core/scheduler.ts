import { ConfigManager } from './config.js';
import { PingCodeClient } from './pingcode-api.js';
import { TaskStore } from './task-store.js';

export interface SyncStatus {
  isPolling: boolean;
  intervalMinutes: number;
  lastSyncTime: string | null;
  nextSyncTime: string | null;
  lastResult: {
    success: boolean;
    created: number;
    updated?: number;
    skipped: number;
    totalFetched: number;
    error?: string;
  } | null;
}

export class TaskScheduler {
  private configManager: ConfigManager;
  private client: PingCodeClient;
  private taskStore: TaskStore;
  private timer: NodeJS.Timeout | null = null;
  private isSyncing = false;

  private status: SyncStatus = {
    isPolling: false,
    intervalMinutes: 10,
    lastSyncTime: null,
    nextSyncTime: null,
    lastResult: null,
  };

  constructor(configManager: ConfigManager, client: PingCodeClient, taskStore: TaskStore) {
    this.configManager = configManager;
    this.client = client;
    this.taskStore = taskStore;
    this.status.intervalMinutes = configManager.getConfig().pollIntervalMinutes || 10;
  }

  public getStatus(): SyncStatus {
    return { ...this.status };
  }

  /**
   * 手动立即执行一次同步
   */
  public async syncNow(): Promise<SyncStatus['lastResult']> {
    if (this.isSyncing) {
      return this.status.lastResult;
    }

    this.isSyncing = true;
    try {
      const items = await this.client.searchWorkItems();
      const { created, skipped, updated } = await this.taskStore.saveIncomingWorkItems(items, this.client);


      const result = {
        success: true,
        created,
        updated,
        skipped,
        totalFetched: items.length,
      };

      this.status.lastSyncTime = new Date().toISOString();
      this.status.lastResult = result;
      this.updateNextSyncTime();

      console.log(`[TaskScheduler] 同步完成: 拉取 ${items.length} 项，新建本地 ${created} 项，更新/自愈 ${updated} 项，跳过/保留 ${skipped} 项`);
      return result;
    } catch (err) {
      const errorMsg = (err as Error).message;
      const result = {
        success: false,
        created: 0,
        updated: 0,
        skipped: 0,
        totalFetched: 0,
        error: errorMsg,
      };
      this.status.lastSyncTime = new Date().toISOString();
      this.status.lastResult = result;
      console.warn(`[TaskScheduler] 同步失败: ${errorMsg}`);
      return result;
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * 启动后台定时轮询
   */
  public startPolling(intervalMinutes?: number) {
    this.stopPolling();
    const config = this.configManager.getConfig();
    let interval = intervalMinutes ?? config.pollIntervalMinutes ?? 10;

    if (isNaN(interval) || interval <= 0) {
      this.status.isPolling = false;
      this.status.nextSyncTime = null;
      return;
    }

    // 限制轮询间隔在 1 分钟到 1440 分钟（24小时）之间，防止整型溢出
    interval = Math.min(Math.max(Math.round(interval), 1), 1440);

    this.status.intervalMinutes = interval;
    this.status.isPolling = true;
    this.updateNextSyncTime();

    // 立即执行首次同步
    this.syncNow().catch(err => {
      console.warn('[TaskScheduler] 首次轮询执行异常:', (err as Error).message);
    });

    const intervalMs = interval * 60 * 1000;
    this.timer = setInterval(() => {
      this.syncNow().catch(err => {
        console.warn('[TaskScheduler] 定时轮询执行异常:', (err as Error).message);
      });
    }, intervalMs);

    console.log(`[TaskScheduler] 后台定时轮询已启动，每 ${interval} 分钟执行一次`);
  }

  /**
   * 停止后台定时轮询
   */
  public stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.status.isPolling = false;
    this.status.nextSyncTime = null;
  }

  private updateNextSyncTime() {
    if (this.status.isPolling && this.status.intervalMinutes > 0) {
      const next = new Date(Date.now() + this.status.intervalMinutes * 60 * 1000);
      this.status.nextSyncTime = next.toISOString();
    } else {
      this.status.nextSyncTime = null;
    }
  }
}

