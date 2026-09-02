import fs from 'fs';
import path from 'path';
import { DevHubConfig, PingCodeWorkItem } from './types.js';

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}


export class PingCodeClient {
  private config: DevHubConfig;
  private token: string | null = null;
  private tokenExpiresAt: number = 0;
  private tokenPromise: Promise<string> | null = null;

  constructor(config: DevHubConfig) {
    this.config = config;
  }

  public updateConfig(newConfig: DevHubConfig) {
    this.config = newConfig;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.tokenPromise = null;
  }

  /**
   * 获取或刷新 Access Token (Client Credentials 模式)
   * 采用 POST 请求体传递凭据 (RFC 6749)，并引入 Promise 锁解决并发刷新惊群效应
   */
  public async getAccessToken(customConfig?: Partial<DevHubConfig>): Promise<string> {
    const cfg = customConfig
      ? { ...this.config, ...customConfig, api: { ...this.config.api, ...(customConfig.api || {}) } }
      : this.config;

    if (cfg.mockMode) {
      return 'mock-access-token-12345';
    }

    const now = Date.now();
    if (!customConfig && this.token && this.tokenExpiresAt > now + 60000) {
      return this.token;
    }

    if (!customConfig && this.tokenPromise) {
      return this.tokenPromise;
    }

    const fetchTokenFn = async (): Promise<string> => {
      const { baseUrl, clientId, clientSecret, timeoutMs = 15000 } = cfg.api;
      if (!clientId || !clientSecret) {
        throw new Error('未配置 PingCode Client ID 或 Client Secret，请前往设置页面配置');
      }

      const url = new URL('/v1/auth/token', baseUrl);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await fetch(url.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json',
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: clientSecret,
          }),
          signal: controller.signal,
        });

        if (!resp.ok) {
          const errorText = await resp.text();
          throw new Error(`PingCode 鉴权失败 [${resp.status}]: ${errorText}`);
        }

        const data = (await resp.json()) as TokenResponse;
        if (!customConfig) {
          this.token = data.access_token;
          this.tokenExpiresAt = now + (data.expires_in || 7200) * 1000;
        }
        return data.access_token;
      } finally {
        clearTimeout(timer);
      }
    };

    if (!customConfig) {
      this.tokenPromise = fetchTokenFn().finally(() => {
        this.tokenPromise = null;
      });
      return this.tokenPromise;
    }

    return fetchTokenFn();
  }

  /**
   * 搜索并获取分配给当前用户/符合筛选条件的任务清单 (带全量分页拉取)
   */
  public async searchWorkItems(customConfig?: Partial<DevHubConfig>): Promise<PingCodeWorkItem[]> {
    const cfg = customConfig
      ? {
          ...this.config,
          ...customConfig,
          api: { ...this.config.api, ...(customConfig.api || {}) },
          filter: { ...this.config.filter, ...(customConfig.filter || {}) },
        }
      : this.config;

    const { projectIds, assignee, fetchStatuses, types } = cfg.filter;
    const allItems: PingCodeWorkItem[] = [];

    if (cfg.mockMode) {
      allItems.push(...this.getMockWorkItems());
    } else {
      const token = await this.getAccessToken(customConfig);
      const { baseUrl, timeoutMs = 15000 } = cfg.api;

      const filterObj: Record<string, any> = {};


      if (projectIds && projectIds.length > 0) {
        filterObj['project.id'] = { in: projectIds };
      }

      if (assignee && assignee.trim() !== '') {
        filterObj['assignee.id'] = { in: [assignee.trim()] };
      }

      const pageSize = 50;
      let pageIndex = 0;
      const maxPages = 20; // 最多拉取 1000 条

      while (pageIndex < maxPages) {
        const searchPayload = {
          mode: 'query',
          payload: {
            filter: Object.keys(filterObj).length > 0 ? filterObj : undefined,
            include_deleted: false,
            include_archived: false,
            page_size: pageSize,
            page_index: pageIndex,
          },
        };

        const url = new URL('/v1/pjm/workitems/search', baseUrl);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const resp = await fetch(url.toString(), {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${token}`,
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: JSON.stringify(searchPayload),
            signal: controller.signal,
          });

          if (!resp.ok) {
            const err = await resp.text();
            throw new Error(`获取 PingCode 任务失败 [${resp.status}]: ${err}`);
          }

          const result = await resp.json();
          const pageItems: PingCodeWorkItem[] = (result.values || []) as PingCodeWorkItem[];
          allItems.push(...pageItems);

          if (pageItems.length < pageSize || (result.total !== undefined && allItems.length >= result.total)) {
            break;
          }
          pageIndex++;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    let items = allItems;


    // 本地基于状态和类型做进一步过滤
    if (fetchStatuses && fetchStatuses.length > 0) {
      const allowedStatuses = new Set(fetchStatuses.map(s => s.trim().toLowerCase()));
      items = items.filter(item => {
        const stateName = item.state?.name?.trim().toLowerCase() || '';
        return allowedStatuses.has(stateName) || allowedStatuses.has(item.state?.type?.toLowerCase() || '');
      });
    }

    if (types && types.length > 0) {
      const allowedTypes = new Set(types.map(t => t.trim().toLowerCase()));
      items = items.filter(item => allowedTypes.has(item.type?.toLowerCase() || ''));
    }

    return items;
  }

  /**
   * 获取单个任务详情
   */
  public async getWorkItemDetail(workItemId: string): Promise<PingCodeWorkItem> {
    if (this.config.mockMode) {
      const mockItems = this.getMockWorkItems();
      const found = mockItems.find(i => i.id === workItemId || i.identifier === workItemId);
      if (found) return found;
      throw new Error(`Mock 任务 ${workItemId} 不存在`);
    }

    const token = await this.getAccessToken();
    const { baseUrl, timeoutMs = 15000 } = this.config.api;
    const url = new URL(`/v1/pjm/workitems/${encodeURIComponent(workItemId)}`, baseUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
        },
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`获取任务 ${workItemId} 详情失败 [${resp.status}]: ${errText}`);
      }

      return (await resp.json()) as PingCodeWorkItem;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 更新 PingCode 工作项状态 (例如回写为“待部署”)
   */
  public async updateWorkItemState(workItemId: string, targetStateIdOrName: string): Promise<boolean> {
    if (this.config.mockMode) {
      console.log(`[Mock Mode] 工作项 ${workItemId} 状态已更新为: ${targetStateIdOrName}`);
      return true;
    }

    try {
      const token = await this.getAccessToken();
      const { baseUrl, timeoutMs = 15000 } = this.config.api;
      const url = new URL(`/v1/pjm/workitems/${encodeURIComponent(workItemId)}`, baseUrl);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await fetch(url.toString(), {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: JSON.stringify({
            state: { id: targetStateIdOrName },
          }),
          signal: controller.signal,
        });

        if (!resp.ok) {
          const err = await resp.text();
          console.warn(`[PingCodeClient] 回写工作项状态失败 [${resp.status}]: ${err}`);
          return false;
        }
        return true;
      } finally {
        clearTimeout(timer);
      }
    } catch (netErr) {
      console.warn(`[PingCodeClient] 回写工作项网络异常: ${(netErr as Error).message}`);
      return false;
    }
  }

  /**
   * 测试连接与鉴权 (支持临时表单配置测试)
   */
  public async testConnection(customConfig?: Partial<DevHubConfig>): Promise<{ success: boolean; message: string; data?: any }> {
    const isMock = customConfig?.mockMode ?? this.config.mockMode;
    if (isMock) {
      return { success: true, message: 'Mock 模式连接正常（预置 4 条敏捷开发工作项与缺陷）' };
    }

    try {
      const token = await this.getAccessToken(customConfig);
      const items = await this.searchWorkItems(customConfig);
      return {
        success: true,
        message: `连接成功！已授权并成功检索到 ${items.length} 条待办工作项`,
        data: { tokenPreview: token.substring(0, 6) + '***', count: items.length },
      };
    } catch (err) {
      return {
        success: false,
        message: (err as Error).message,
      };
    }
  }

  /**
   * 下载富文本中的图片/附件并保存到本地指定路径
   */
  public async downloadAsset(url: string, targetPath: string): Promise<boolean> {
    if (!url || typeof url !== 'string') return false;

    if (this.config.mockMode) {
      try {
        const dir = path.dirname(targetPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(targetPath, Buffer.from('/* mock image placeholder */'), 'utf-8');
        return true;
      } catch {
        return false;
      }
    }

    try {
      const headers: Record<string, string> = { 'Accept': '*/*' };
      const { baseUrl, timeoutMs = 15000 } = this.config.api;

      // 如果属于 PingCode 内部资源，自动携带 Bearer Token
      if (url.startsWith('/') || (baseUrl && url.startsWith(baseUrl)) || url.includes('pingcode.com')) {
        const token = await this.getAccessToken();
        headers['Authorization'] = `Bearer ${token}`;
      }

      const fullUrl = url.startsWith('/') ? new URL(url, baseUrl).toString() : url;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await fetch(fullUrl, { headers, signal: controller.signal });
        if (!resp.ok) {
          console.warn(`[PingCodeClient] 下载资源失败 [${resp.status}]: ${url}`);
          return false;
        }

        const arrayBuffer = await resp.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const dir = path.dirname(targetPath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(targetPath, buffer);
        return true;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      console.warn(`[PingCodeClient] 下载资源异常 ${url}: ${(err as Error).message}`);
      return false;
    }
  }



  /**
   * 提供给开发测试与离线演示的 Mock 数据集
   */
  private getMockWorkItems(): PingCodeWorkItem[] {
    return [
      {
        id: 'mock-item-001',
        identifier: 'DEV-101',
        title: '【用户认证】修复 OAuth2 回调中 Token 刷新偶发超时问题',
        type: 'bug',
        html_url: 'https://pingcode.example.com/pjm/workitems/DEV-101',
        description: `<h3>【缺陷背景】</h3><p>在弱网环境下，客户端调用 <code>/v1/auth/token?grant_type=refresh_token</code> 时，因没有设置合理的重试与熔断机制，容易导致页面长时间白屏。</p><h3>【复现步骤】</h3><ol><li>模拟 3G 弱网或延迟 3000ms；</li><li>触发 Access Token 过期重试；</li><li>观察网络控制台请求超时异常。</li></ol><h3>【验收标准】</h3><ul><li>重试次数不超过 2 次，单次超时设为 5000ms；</li><li>失败时必须优雅捕获并抛出标准 <code>AuthRefreshError</code>；</li><li>编写针对性的单元测试并保持 100% 通过。</li></ul>`,
        state: { id: 'state-pending', name: '未开始', type: 'pending', color: '#ff4d4f' },
        priority: { id: 'p1', name: '高' },
        assignee: { id: 'user-01', name: 'developer', display_name: '系统开发工程师' },
        project: { id: 'proj-01', identifier: 'DEV', name: '核心系统研发' },
        created_at: Date.now() - 3600000 * 5,
        updated_at: Date.now() - 3600000 * 2,
      },
      {
        id: 'mock-item-002',
        identifier: 'DEV-102',
        title: '【订单中心】支持根据自定义状态聚合查询订单列表',
        type: 'story',
        html_url: 'https://pingcode.example.com/pjm/workitems/DEV-102',
        description: `<h3>【需求描述】</h3><p>为了配合运营端状态看板，需在 <code>OrderQueryService</code> 中扩展 <code>statusList</code> 多选查询参数。</p><h3>【技术要求】</h3><ul><li>入参支持 <code>string[]</code>，并做 SQL 防注入参数化绑定；</li><li>新增分页响应元数据 <code>{ total, pageIndex, pageSize }</code>；</li><li>补全 Swagger API Schema 与单测。</li></ul>`,
        state: { id: 'state-pending', name: '待办', type: 'pending', color: '#faad14' },
        priority: { id: 'p2', name: '中' },
        assignee: { id: 'user-01', name: 'developer', display_name: '系统开发工程师' },
        project: { id: 'proj-01', identifier: 'DEV', name: '核心系统研发' },
        created_at: Date.now() - 3600000 * 12,
        updated_at: Date.now() - 3600000 * 4,
      },
      {
        id: 'mock-item-003',
        identifier: 'DEV-103',
        title: '【性能优化】提升 Markdown 批量转换处理吞吐量',
        type: 'task',
        html_url: 'https://pingcode.example.com/pjm/workitems/DEV-103',
        description: `<p>引入缓存机制并优化 Turndown 规则解析耗时，压测转换耗时降低 30% 以上。</p>`,
        state: { id: 'state-in-progress', name: '进行中', type: 'in_progress', color: '#1890ff' },
        priority: { id: 'p3', name: '普通' },
        assignee: { id: 'user-01', name: 'developer', display_name: '系统开发工程师' },
        project: { id: 'proj-01', identifier: 'DEV', name: '核心系统研发' },
        created_at: Date.now() - 3600000 * 24,
        updated_at: Date.now() - 3600000 * 1,
      },
      {
        id: 'mock-item-004',
        identifier: 'DEV-099',
        title: '【日志监控】接入结构化链路追踪 TraceID 拦截器',
        type: 'task',
        html_url: 'https://pingcode.example.com/pjm/workitems/DEV-099',
        description: `<p>已完成全链路 TraceID 注入与日志格式标准化改造，等待发布至 UAT 验证环境。</p>`,
        state: { id: 'state-completed', name: '待部署', type: 'completed', color: '#52c41a' },
        priority: { id: 'p2', name: '中' },
        assignee: { id: 'user-01', name: 'developer', display_name: '系统开发工程师' },
        project: { id: 'proj-01', identifier: 'DEV', name: '核心系统研发' },
        created_at: Date.now() - 3600000 * 48,
        updated_at: Date.now() - 3600000 * 6,
      },
    ];
  }
}
