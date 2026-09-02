export type TaskWorkflowStatus = 'pending' | 'in_progress' | 'completed' | 'archived';

export type WorkItemType = 'story' | 'task' | 'bug' | 'epic' | 'feature' | string;

export interface PingCodeApiConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
}

export interface PingCodeFilterConfig {
  projectIds?: string[];
  assignee?: string; // 用户 ID 或名称，为空表示当前授权用户
  fetchStatuses?: string[]; // 抓取的目标状态列表，如 ["未开始", "待办", "To Do", "进行中", "In Progress"]
  types?: WorkItemType[]; // 抓取的类型，如 ["story", "task", "bug"]
}

export interface PingCodeWorkflowConfig {
  taskDir: string; // 默认 .tasks
  completedTargetStatus: string; // 完成时对应的 PingCode 目标状态，如 "待部署" 或 "待测试"
  autoStatusTransition: boolean; // 是否在完成时自动回写 PingCode 状态
  openInVsCodeOnStart?: boolean; // 流转为 in_progress 时是否自动在 VSCode 打开
  enableFileWatcher?: boolean; // 是否开启本地文件变动实时监听与推流 (默认 true)
  downloadAssets?: boolean; // 是否自动下载富文本图片与附件到本地 assets/ 目录 (默认 true)
}


export interface DevHubConfig {
  api: PingCodeApiConfig;
  filter: PingCodeFilterConfig;
  workflow: PingCodeWorkflowConfig;
  pollIntervalMinutes: number; // 定时轮询间隔 (分钟)，0 表示关闭自动轮询
  port: number; // 本地 Web 服务端口，默认 3780
  mockMode?: boolean; // 是否启用 Mock 数据模式 (便于离线或免配置体验)
}

export interface PingCodeWorkItem {
  id: string;
  identifier: string; // 如 PROJ-101
  title: string;
  type: WorkItemType;
  description?: string;
  html_url?: string;
  state: {
    id: string;
    name: string;
    type?: string;
    color?: string;
  };
  priority?: {
    id: string;
    name: string;
  };
  assignee?: {
    id: string;
    name: string;
    display_name?: string;
    avatar?: string;
  };
  project?: {
    id: string;
    identifier?: string;
    name: string;
  };
  created_at?: number;
  updated_at?: number;
  start_at?: number;
  end_at?: number;
  tags?: Array<{ id: string; name: string }>;
  properties?: Record<string, any>;
}

export interface LocalTask {
  id: string;
  identifier: string;
  title: string;
  type: WorkItemType;
  status: TaskWorkflowStatus;
  priority: string;
  assignee: string;
  projectName: string;
  projectId: string;
  pingcodeUrl: string;
  filePath: string;
  relativePath: string;
  createdAt: number;
  updatedAt: number;
  pingcodeStateName: string;
  descriptionSnippet?: string;
}

export interface ReleaseNoteItem {
  identifier: string;
  title: string;
  type: WorkItemType;
  pingcodeUrl?: string;
  completedAt?: string;
}

export interface ReleaseNoteDraft {
  version: string;
  generatedAt: string;
  summary: string;
  features: ReleaseNoteItem[];
  bugfixes: ReleaseNoteItem[];
  tasks: ReleaseNoteItem[];
  markdownContent: string;
}
