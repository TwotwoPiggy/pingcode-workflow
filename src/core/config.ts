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
    enableFileWatcher: true,
    downloadAssets: true,
  },

  pollIntervalMinutes: 5,
  port: 3780,
  mockMode: false,
};

function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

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
      const parsedPort = parseInt(args[portIdx + 1], 10);
      if (parsedPort > 0 && parsedPort <= 65535) {
        this.currentConfig.port = parsedPort;
      }
    }
  }

  public getConfig(): DevHubConfig {
    return deepClone(this.currentConfig);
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
        this.currentConfig = deepClone(DEFAULT_CONFIG);
      }
    } else {
      this.currentConfig = deepClone(DEFAULT_CONFIG);
      try {
        this.saveConfig(this.currentConfig);
      } catch (saveErr) {
        console.warn(`[ConfigManager] 自动生成默认配置文件警告: ${(saveErr as Error).message}`);
      }
    }
    return deepClone(this.currentConfig);
  }

  public saveConfig(newConfig: Partial<DevHubConfig>): DevHubConfig {
    try {
      const merged = this.mergeConfig(this.currentConfig, newConfig);
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2), 'utf-8');
      this.currentConfig = merged;
      return deepClone(this.currentConfig);
    } catch (err) {
      throw new Error(`保存配置文件失败 (${this.configPath}): ${(err as Error).message}`);
    }
  }

  private mergeConfig(base: DevHubConfig, incoming: any): DevHubConfig {
    const baseCopy = deepClone(base);
    const result: DevHubConfig = {
      ...baseCopy,
      ...incoming,
      api: { ...baseCopy.api, ...(incoming?.api || {}) },
      filter: {
        ...baseCopy.filter,
        ...(incoming?.filter || {}),
        projectIds: incoming?.filter?.projectIds ? [...incoming.filter.projectIds] : baseCopy.filter.projectIds,
        fetchStatuses: incoming?.filter?.fetchStatuses ? [...incoming.filter.fetchStatuses] : baseCopy.filter.fetchStatuses,
        types: incoming?.filter?.types ? [...incoming.filter.types] : baseCopy.filter.types,
      },
      workflow: { ...baseCopy.workflow, ...(incoming?.workflow || {}) },
    };

    if (result.port && (result.port < 1 || result.port > 65535)) {
      result.port = 3780;
    }
    return result;
  }
}

