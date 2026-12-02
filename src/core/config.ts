import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { DevHubConfig } from './types.js';

// 加载 .env 环境变量（如果存在）
dotenv.config();

export const DEFAULT_CONFIG_FILE = 'pingcode.config.json';

/**
 * 从环境变量读取敏感配置，优先级最高
 * 这样真实凭证可以放在 .env 文件中，不进入代码仓库
 */
function getEnvApiConfig() {
  // 测试环境下跳过环境变量读取，避免干扰单元测试
  if (process.env.NODE_ENV === 'test') {
    return {};
  }
  return {
    baseUrl: process.env.PINGCODE_BASE_URL || undefined,
    clientId: process.env.PINGCODE_CLIENT_ID || undefined,
    clientSecret: process.env.PINGCODE_CLIENT_SECRET || undefined,
    authMode: (process.env.PINGCODE_AUTH_MODE as 'client_credentials' | 'authorization_code') || undefined,
    username: process.env.PINGCODE_USERNAME || undefined,
    password: process.env.PINGCODE_PASSWORD || undefined,
    teamDomain: process.env.PINGCODE_TEAM_DOMAIN || undefined,
  };
}

function getEnvFilterConfig() {
  // 测试环境下跳过环境变量读取，避免干扰单元测试
  if (process.env.NODE_ENV === 'test') {
    return {};
  }
  const projectIdsRaw = process.env.PINGCODE_PROJECT_IDS;
  const assignee = process.env.PINGCODE_ASSIGNEE;
  return {
    projectIds: projectIdsRaw ? projectIdsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined,
    assignee: assignee || undefined,
  };
}

export const DEFAULT_CONFIG: DevHubConfig = {
  api: {
    baseUrl: 'https://open.pingcode.com',
    clientId: '',
    clientSecret: '',
    timeoutMs: 15000,
    authMode: 'client_credentials',
    username: '',
    password: '',
    accessToken: '',
    refreshToken: '',
    tokenExpiresAt: 0,
    teamDomain: '',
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
    maxAttachmentSizeMB: 20,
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
      const merged = this.mergeConfig(this.currentConfig, newConfig, true);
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

  private mergeConfig(base: DevHubConfig, incoming: any, isRuntimeUpdate = false): DevHubConfig {
    const baseCopy = deepClone(base);

    // 环境变量作为默认兜底（不强行覆盖用户在 Web 设置界面或配置文件中显式设置的值）
    const envApi = getEnvApiConfig();
    const envFilter = getEnvFilterConfig();

    const mergedApi = {
      ...baseCopy.api,
      ...(envApi.baseUrl !== undefined && !baseCopy.api.baseUrl && { baseUrl: envApi.baseUrl }),
      ...(envApi.clientId !== undefined && !baseCopy.api.clientId && { clientId: envApi.clientId }),
      ...(envApi.clientSecret !== undefined && !baseCopy.api.clientSecret && { clientSecret: envApi.clientSecret }),
      ...(envApi.authMode !== undefined && { authMode: envApi.authMode }),
      ...(envApi.username !== undefined && !baseCopy.api.username && { username: envApi.username }),
      ...(envApi.password !== undefined && !baseCopy.api.password && { password: envApi.password }),
      ...(envApi.teamDomain !== undefined && !baseCopy.api.teamDomain && { teamDomain: envApi.teamDomain }),
      ...(incoming?.api || {}),
    };

    // 如果 incoming 中对应字段为空字符串，而 envApi 中有值，则用 envApi 兜底（保护敏感凭证免写明文到 json）
    if (!mergedApi.clientId && envApi.clientId) mergedApi.clientId = envApi.clientId;
    if (!mergedApi.clientSecret && envApi.clientSecret) mergedApi.clientSecret = envApi.clientSecret;
    if (!mergedApi.username && envApi.username) mergedApi.username = envApi.username;
    if (!mergedApi.password && envApi.password) mergedApi.password = envApi.password;
    if (!mergedApi.teamDomain && envApi.teamDomain) mergedApi.teamDomain = envApi.teamDomain;

    // 对 authMode 做白名单校验
    const rawAuthMode = incoming?.api?.authMode || envApi.authMode || baseCopy.api.authMode;
    mergedApi.authMode = rawAuthMode === 'authorization_code' || rawAuthMode === 'client_credentials'
      ? rawAuthMode
      : 'client_credentials';

    // 项目列表优先级：
    // 1. 运行时保存设置（如在 Web 界面修改/清空项目）直接使用 incoming.filter.projectIds
    // 2. 配置文件中有非空 projectIds 时优先使用配置文件的值
    // 3. 否则使用环境变量 PINGCODE_PROJECT_IDS 或 baseCopy 兜底
    let resolvedProjectIds: string[];
    const baseProjectIds = baseCopy.filter.projectIds || [];
    if (Array.isArray(incoming?.filter?.projectIds)) {
      if (isRuntimeUpdate || incoming.filter.projectIds.length > 0) {
        resolvedProjectIds = [...incoming.filter.projectIds];
      } else {
        resolvedProjectIds = envFilter.projectIds ? [...envFilter.projectIds] : [...baseProjectIds];
      }
    } else {
      resolvedProjectIds = baseProjectIds.length > 0
        ? [...baseProjectIds]
        : (envFilter.projectIds ? [...envFilter.projectIds] : []);
    }

    const resolvedAssignee = (incoming?.filter?.assignee !== undefined && (isRuntimeUpdate || incoming.filter.assignee !== ''))
      ? incoming.filter.assignee
      : (baseCopy.filter.assignee || envFilter.assignee || '');

    const result: DevHubConfig = {
      ...baseCopy,
      ...incoming,
      api: mergedApi,
      filter: {
        ...baseCopy.filter,
        ...(incoming?.filter || {}),
        projectIds: resolvedProjectIds,
        assignee: resolvedAssignee,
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

