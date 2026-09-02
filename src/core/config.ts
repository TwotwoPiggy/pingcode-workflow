import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { DevHubConfig } from './types.js';

dotenv.config();

export const DEFAULT_CONFIG_FILE = 'pingcode.config.json';

export const DEFAULT_CONFIG: DevHubConfig = {
  api: {
    baseUrl: process.env.PINGCODE_BASE_URL || 'https://open.pingcode.com',
    clientId: process.env.PINGCODE_CLIENT_ID || '',
    clientSecret: process.env.PINGCODE_CLIENT_SECRET || '',
    timeoutMs: 15000,
  },
  filter: {
    projectIds: [],
    assignee: '', // 为空时自动匹配当前授权用户或全部已分配
    fetchStatuses: ['未开始', '待办', 'To Do', '待处理', '进行中', 'In Progress'],
    types: ['story', 'task', 'bug'],
  },
  workflow: {
    taskDir: './.tasks',
    completedTargetStatus: '待部署',
    autoStatusTransition: false,
    openInVsCodeOnStart: true,
  },
  pollIntervalMinutes: 5,
  port: 3780,
  mockMode: false,
};

export class ConfigManager {
  private configPath: string;
  private currentConfig: DevHubConfig;

  constructor(customConfigPath?: string) {
    // 优先从 CLI 参数解析 --config
    const args = process.argv.slice(2);
    const configArgIdx = args.indexOf('--config');
    let cliConfigPath = customConfigPath;
    if (!cliConfigPath && configArgIdx !== -1 && args[configArgIdx + 1]) {
      cliConfigPath = args[configArgIdx + 1];
    }

    this.configPath = cliConfigPath 
      ? path.resolve(cliConfigPath) 
      : path.resolve(process.cwd(), DEFAULT_CONFIG_FILE);
    this.currentConfig = this.loadConfig();

    // 解析 --task-dir 参数覆盖
    const taskDirIdx = args.indexOf('--task-dir');
    if (taskDirIdx !== -1 && args[taskDirIdx + 1]) {
      this.currentConfig.workflow.taskDir = args[taskDirIdx + 1];
    }

    // 解析 --port 参数覆盖
    const portIdx = args.indexOf('--port');
    if (portIdx !== -1 && args[portIdx + 1]) {
      this.currentConfig.port = parseInt(args[portIdx + 1], 10) || this.currentConfig.port;
    }
  }

  public getConfig(): DevHubConfig {
    return { ...this.currentConfig };
  }

  public getConfigPath(): string {
    return this.configPath;
  }

  public loadConfig(): DevHubConfig {
    if (fs.existsSync(this.configPath)) {
      try {
        const raw = fs.readFileSync(this.configPath, 'utf-8');
        const parsed = JSON.parse(raw);
        this.currentConfig = this.mergeConfig(DEFAULT_CONFIG, parsed);
      } catch (err) {
        console.warn(`[ConfigManager] 读取配置文件失败，使用默认配置: ${(err as Error).message}`);
        this.currentConfig = { ...DEFAULT_CONFIG };
      }
    } else {
      this.currentConfig = { ...DEFAULT_CONFIG };
      this.saveConfig(this.currentConfig);
    }
    return this.currentConfig;
  }

  public saveConfig(newConfig: Partial<DevHubConfig>): DevHubConfig {
    const merged = this.mergeConfig(this.currentConfig, newConfig);
    const dir = path.dirname(this.configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2), 'utf-8');
    this.currentConfig = merged;
    return this.currentConfig;
  }

  private mergeConfig(base: DevHubConfig, incoming: any): DevHubConfig {
    return {
      ...base,
      ...incoming,
      api: { ...base.api, ...(incoming?.api || {}) },
      filter: { ...base.filter, ...(incoming?.filter || {}) },
      workflow: { ...base.workflow, ...(incoming?.workflow || {}) },
    };
  }
}
