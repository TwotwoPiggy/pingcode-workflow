import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  DevHubConfig,
  PingCodeWorkItem,
  AuthMode,
  PingCodeAttachment,
  DownloadAssetOptions,
} from './types.js';

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
}

/** PingCode 登录 API 响应体 */
interface PingCodeLoginResponse {
  code?: number;
  message?: string;
  value?: {
    access_token?: string;
    user?: any;
    login_token?: string;
    [key: string]: any;
  };
  [key: string]: any;
}


export class PingCodeClient {
  private config: DevHubConfig;
  private token: string | null = null;
  private refreshToken: string | null = null;
  private tokenExpiresAt: number = 0;
  private tokenPromise: Promise<string> | null = null;
  /** 用于存储登录态的 cookie（授权码模式需要） */
  private cookieJar: string | null = null;

  constructor(config: DevHubConfig) {
    this.config = config;
    // 如果配置中已有缓存的 token，则恢复
    if (config.api.accessToken) {
      this.token = config.api.accessToken;
    }
    if (config.api.refreshToken) {
      this.refreshToken = config.api.refreshToken;
    }
    if (config.api.tokenExpiresAt) {
      this.tokenExpiresAt = config.api.tokenExpiresAt;
    }
  }

  public updateConfig(newConfig: DevHubConfig) {
    this.config = newConfig;
    this.token = newConfig.api.accessToken || null;
    this.refreshToken = newConfig.api.refreshToken || null;
    this.tokenExpiresAt = newConfig.api.tokenExpiresAt || 0;
    this.tokenPromise = null;
    this.cookieJar = null;
  }

  /**
   * 获取或刷新 Access Token
   * 根据 authMode 自动选择「客户端凭据模式」或「授权码模式」
   * 引入 Promise 锁解决并发刷新惊群效应
   */
  public async getAccessToken(customConfig?: Partial<DevHubConfig>): Promise<string> {
    const cfg = customConfig
      ? { ...this.config, ...customConfig, api: { ...this.config.api, ...(customConfig.api || {}) } }
      : this.config;

    if (cfg.mockMode) {
      return 'mock-access-token-12345';
    }

    const authMode: AuthMode = cfg.api.authMode || 'client_credentials';

    const now = Date.now();
    if (!customConfig && this.token && this.tokenExpiresAt > now + 60000) {
      return this.token;
    }

    if (!customConfig && this.tokenPromise) {
      return this.tokenPromise;
    }

    // 授权码模式：优先尝试 refresh_token 刷新
    if (authMode === 'authorization_code') {
      const fetchTokenFn = async (): Promise<string> => {
        // 如果有 refresh_token，先尝试刷新
        if (this.refreshToken) {
          try {
            return await this.refreshAccessToken(cfg);
          } catch (refreshErr) {
            console.warn('[PingCodeClient] refresh_token 刷新失败，尝试重新走完整授权码流程:', (refreshErr as Error).message);
          }
        }
        // 没有可用的 refresh_token 或刷新失败，走完整授权码流程
        return await this.getAccessTokenViaAuthCode(cfg);
      };

      if (!customConfig) {
        this.tokenPromise = fetchTokenFn().finally(() => {
          this.tokenPromise = null;
        });
        return this.tokenPromise;
      }
      return fetchTokenFn();
    }

    // 客户端凭据模式 (原有逻辑)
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

  // ======================== 授权码模式 (Authorization Code) ========================

  /**
   * 对密码做 MD5 加密（PingCode 前端 JS 使用 MD5 加密密码）
   */
  private md5Hash(input: string): string {
    return crypto.createHash('md5').update(input, 'utf8').digest('hex');
  }

  /**
   * 从授权页面 HTML 中提取 CSRF Token
   */
  private async fetchCsrfToken(baseUrl: string, timeoutMs = 15000): Promise<{ csrfToken: string; cookies: string }> {
    const url = new URL('/oauth2/authorize', baseUrl);
    // 携带 client_id 参数（如果有），使页面进入授权流程
    const clientId = this.config.api.clientId;
    if (clientId) {
      url.searchParams.set('client_id', clientId);
    }
    url.searchParams.set('response_type', 'code');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        signal: controller.signal,
        redirect: 'follow',
      });

      const html = await resp.text();

      // 提取 CSRF Token - 页面 HTML 中有 URL 编码的 JSON，包含 csrf_token
      // 格式: decodeURIComponent('%7B%22csrf_token%22%3A%22<token>%22...')
      const csrfMatch = html.match(/csrf_token[^a-z0-9]([a-f0-9]{32})/);
      const csrfToken = csrfMatch ? csrfMatch[1] : '';

      // 提取 Set-Cookie header
      const setCookie = resp.headers.get('set-cookie') || resp.headers.get('Set-Cookie') || '';

      return { csrfToken, cookies: setCookie };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 尝试调用 bypass-captcha API，获取绕过验证码的标记
   * PingCode 后端通过 session/cookie 跟踪 bypass 状态
   */
  private async tryBypassCaptcha(baseUrl: string, csrfToken: string, timeoutMs = 15000): Promise<void> {
    const url = new URL('/api/typhon/passport/bypass-captcha?scope=signin', baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }
      if (this.cookieJar) {
        headers['Cookie'] = this.cookieJar;
      }

      const resp = await fetch(url.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      // 更新 cookie
      const setCookie = resp.headers.get('set-cookie') || resp.headers.get('Set-Cookie') || '';
      if (setCookie) {
        this.cookieJar = setCookie;
      }
    } catch {
      // 忽略 bypass-captcha 失败，不影响主流程
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 授权码模式 - 完整流程：
   * 1. 获取 CSRF Token + Cookie（访问授权页面）
   * 2. 登录（POST /api/typhon/team/signin，密码 MD5 加密）
   * 3. 登录成功后直接获取 access_token（PingCode 登录即返回 access_token）
   */
  private async getAccessTokenViaAuthCode(cfg: DevHubConfig): Promise<string> {
    const { username, password, teamDomain } = cfg.api;
    if (!username || !password) {
      throw new Error('授权码模式需要配置 PingCode 用户名和密码，请前往设置页面配置');
    }

    // 确定登录使用的域名：
    // 1. 如果配置了 teamDomain（如 your-team-domain），用 https://<teamDomain>.pingcode.com
    // 2. 如果 baseUrl 不是 open.pingcode.com（私有部署），直接用 baseUrl
    // 3. 兜底 www.pingcode.com（会报 team is not found）
    let loginBaseUrl: string;
    if (teamDomain && teamDomain.trim()) {
      const domain = teamDomain.trim().replace(/^https?:\/\//, '').replace(/\.pingcode\.com.*$/, '');
      loginBaseUrl = `https://${domain}.pingcode.com`;
    } else if (!cfg.api.baseUrl.includes('open.pingcode.com')) {
      loginBaseUrl = cfg.api.baseUrl;
    } else {
      loginBaseUrl = 'https://www.pingcode.com';
    }
    const { timeoutMs = 15000 } = cfg.api;

    // Step 1: 获取 CSRF Token + Cookie（访问团队域名的授权页面）
    const { csrfToken, cookies } = await this.fetchCsrfToken(loginBaseUrl, timeoutMs);
    this.cookieJar = cookies || null;

    // Step 1.5: 尝试调用 bypass-captcha API（绕过验证码）
    await this.tryBypassCaptcha(loginBaseUrl, csrfToken, timeoutMs);

    // 如果外部传入了验证码 cookie（从 /api/auth/captcha 获取），则合并到 cookieJar
    if (cfg.captchaCookie) {
      this.cookieJar = this.cookieJar ? `${this.cookieJar}; ${cfg.captchaCookie}` : cfg.captchaCookie;
    }

    // Step 2: 登录（POST /api/typhon/team/signin）
    const loginUrl = new URL('/api/typhon/team/signin', loginBaseUrl).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }
      if (this.cookieJar) {
        headers['Cookie'] = this.cookieJar;
      }

      const resp = await fetch(loginUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          signin_name: username,
          password: this.md5Hash(password),
          captcha_code: cfg.captchaCode || '',
          captcha_id: '',
        }),
        signal: controller.signal,
        redirect: 'manual',
      });

      // 更新 cookie
      const setCookie = resp.headers.get('set-cookie') || resp.headers.get('Set-Cookie') || '';
      if (setCookie) {
        this.cookieJar = setCookie;
      }

      // 解析响应
      const text = await resp.text();
      let raw: any;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error(`PingCode 登录失败 [${resp.status}]: 响应解析失败 (${text.substring(0, 200)})`);
      }

      // PingCode 响应可能有两种结构：
      // 1. 直接: { code: 200, value: { access_token, ... } }
      // 2. 嵌套: { oid, code: 200, data: { value: { code: 4000005, message: "..." } } }
      //    或成功: { oid, code: 200, data: { value: { access_token, ... } } }
      const innerValue = raw?.data?.value ?? raw?.value ?? raw;
      const innerCode = raw?.data?.value?.code ?? raw?.value?.code ?? raw?.code;
      const innerMessage = raw?.data?.value?.message ?? raw?.value?.message ?? raw?.message;

      // 检查业务错误（innerCode 非 200/undefined 表示有错误）
      if (innerCode && innerCode !== 200) {
        throw new Error(`PingCode 登录失败 [${innerCode}]: ${innerMessage || text.substring(0, 200)}`);
      }

      // 提取 access_token
      const accessToken = innerValue?.access_token;
      if (!accessToken) {
        // 可能需要两步验证
        if (innerValue?.login_token) {
          throw new Error('PingCode 登录需要两步验证，暂不支持自动验证，请使用客户端凭据模式');
        }
        throw new Error(`PingCode 登录失败: ${innerMessage || '响应中缺少 access_token'} (${text.substring(0, 200)})`);
      }

      this.token = accessToken;
      this.tokenExpiresAt = Date.now() + 7200 * 1000; // 默认 2 小时过期
      // 授权码模式没有 refresh_token
      this.refreshToken = null;

      return accessToken;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 刷新 access_token（授权码模式：重新登录）
   */
  private async refreshAccessToken(cfg: DevHubConfig): Promise<string> {
    // 授权码模式没有 refresh_token，直接重新登录
    return await this.getAccessTokenViaAuthCode(cfg);
  }

  // ======================== 授权码模式 - 公开方法 ========================

  /**
   * 授权码模式：手动触发登录流程（供前端 /api/auth/login 调用）
   * 返回是否成功及 token 预览
   */
  public async loginWithAuthCode(customConfig?: Partial<DevHubConfig>): Promise<{ success: boolean; message: string; tokenPreview?: string }> {
    const cfg = customConfig
      ? { ...this.config, ...customConfig, api: { ...this.config.api, ...(customConfig.api || {}) } }
      : this.config;

    if (cfg.mockMode) {
      this.token = 'mock-access-token-12345';
      this.tokenExpiresAt = Date.now() + 7200 * 1000;
      return { success: true, message: 'Mock 模式登录成功', tokenPreview: 'mock-***' };
    }

    // 授权码模式登录只需用户名和密码
    const { username, password } = cfg.api;
    if (!username || !password) {
      return { success: false, message: '授权码模式需要配置 PingCode 用户名和密码' };
    }

    try {
      // 强制走完整授权码流程
      this.token = null;
      this.refreshToken = null;
      this.tokenExpiresAt = 0;
      this.cookieJar = null;

      const token = await this.getAccessTokenViaAuthCode(cfg);
      return {
        success: true,
        message: '授权码模式登录成功，已获取用户令牌',
        tokenPreview: token.substring(0, 6) + '***',
      };
    } catch (err) {
      return {
        success: false,
        message: (err as Error).message,
      };
    }
  }

  /**
   * 获取当前缓存的令牌信息（用于持久化到配置文件）
   */
  public getCachedTokens(): { accessToken: string | null; refreshToken: string | null; tokenExpiresAt: number } {
    return {
      accessToken: this.token,
      refreshToken: this.refreshToken,
      tokenExpiresAt: this.tokenExpiresAt,
    };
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
    let authCodeLoginBaseUrl = '';
    let authCodeToken = '';
    const timeoutMs = cfg.api.timeoutMs || 15000;
    const authMode = cfg.api.authMode || 'client_credentials';

    // 区分 24 位 Hex 项目 ID 与按项目名称(projectName)/前缀(identifier)过滤的条件
    const cleanProjectFilters = (projectIds || []).map(p => p.trim()).filter(Boolean);
    const hexProjectIds = cleanProjectFilters.filter(p => /^[a-f0-9]{24}$/i.test(p));
    const hasNameOrPrefixFilter = cleanProjectFilters.length > hexProjectIds.length;

    if (cfg.mockMode) {
      allItems.push(...this.getMockWorkItems());
    } else {
      const token = await this.getAccessToken(customConfig);
      authCodeToken = token;
      const { baseUrl } = cfg.api;

      // 授权码模式：使用团队域名的内部 API (/api/agile/work-items)
      // 客户端凭据模式：使用 OpenAPI (/v1/pjm/workitems/search)
      if (authMode === 'authorization_code') {
        const loginBaseUrl = this.getTeamBaseUrl(cfg);
        authCodeLoginBaseUrl = loginBaseUrl;

        // 团队内部 API 的 URL 查询参数 project_id 仅支持单个 24 位 Hex ID；
        // 若配置中包含项目名称(projectName)或编号前缀(如 PROJ)，则拉取全量并在本地按项目名/前缀过滤
        const targetProjects: (string | null)[] =
          cleanProjectFilters.length === 0 || hasNameOrPrefixFilter
            ? [null]
            : hexProjectIds;
        const pageSize = 50;
        const maxPages = 20;
        const seenIds = new Set<string>();

        for (const projectId of targetProjects) {
          let pageIndex = 0;
          while (pageIndex < maxPages) {
            const searchPayload = {
              page_size: pageSize,
              page_index: pageIndex,
              include_deleted: false,
              include_archived: false,
            };

            const url = new URL('/api/agile/work-items', loginBaseUrl);
            if (projectId) {
              url.searchParams.set('project_id', projectId);
            }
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
              const rawItems = result?.data?.value || result?.value || [];
              const refs = result?.data?.references || result?.references || {};
              // 映射团队内部 API 数据结构为统一的 PingCodeWorkItem 格式
              const pageItems: PingCodeWorkItem[] = rawItems.map((item: any) => this.mapTeamWorkItem(item, refs));
              for (const mapped of pageItems) {
                if (mapped.id && !seenIds.has(mapped.id)) {
                  seenIds.add(mapped.id);
                  allItems.push(mapped);
                }
              }

              const totalCount = result?.data?.count ?? result?.count ?? 0;
              if (pageItems.length < pageSize || (totalCount > 0 && (pageIndex + 1) * pageSize >= totalCount)) {
                break;
              }
              pageIndex++;
            } finally {
              clearTimeout(timer);
            }
          }
        }
      } else {
        // 客户端凭据模式：使用 OpenAPI
        const filterObj: Record<string, any> = {};

        // 仅当全部配置项均为 24 位项目 ID 时才下推到服务端 filterObj，若含项目名/前缀则拉取后在本地过滤
        if (hexProjectIds.length > 0 && !hasNameOrPrefixFilter) {
          filterObj['project.id'] = { in: hexProjectIds };
        }

        if (assignee && assignee.trim() !== '') {
          filterObj['assignee.id'] = { in: [assignee.trim()] };
        }

        const pageSize = 50;
        let pageIndex = 0;
        const maxPages = 20;
        let searchPath = '/v1/pjm/workitems/search';

        while (pageIndex < maxPages) {
          const searchPayload = {
            mode: 'query',
            payload: {
              filter: Object.keys(filterObj).length > 0 ? filterObj : undefined,
              include_public_image_token: true,
              include_deleted: false,
              include_archived: false,
              page_size: pageSize,
              page_index: pageIndex,
            },
          };

          const buildSearchUrl = (endpointPath: string) => {
            const u = new URL(endpointPath, baseUrl);
            u.searchParams.set('include_public_image_token', 'true');
            return u.toString();
          };

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);

          try {
            let resp = await fetch(buildSearchUrl(searchPath), {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                'Accept': 'application/json',
              },
              body: JSON.stringify(searchPayload),
              signal: controller.signal,
            });

            if (resp.status === 404 && searchPath === '/v1/pjm/workitems/search') {
              searchPath = '/v1/pjm/work_items/search';
              resp = await fetch(buildSearchUrl(searchPath), {
                method: 'POST',
                headers: {
                  'Authorization': `Bearer ${token}`,
                  'Content-Type': 'application/json',
                  'Accept': 'application/json',
                },
                body: JSON.stringify(searchPayload),
                signal: controller.signal,
              });
            }

            if (!resp.ok) {
              const err = await resp.text();
              throw new Error(`获取 PingCode 任务失败 [${resp.status}]: ${err}`);
            }

            const result = await resp.json() as any;
            const topLevelImageToken = typeof result?.public_image_token === 'string'
              ? result.public_image_token
              : (typeof result?.data?.public_image_token === 'string' ? result.data.public_image_token : undefined);
            const rawValues: any[] = result.values || result.data?.values || [];
            const pageItems: PingCodeWorkItem[] = rawValues.map((item: any) => ({
              ...item,
              public_image_token: item.public_image_token || topLevelImageToken,
              attachments: Array.isArray(item.attachments)
                ? item.attachments.map((att: any) => this.normalizeAttachment(att, baseUrl)).filter(Boolean) as PingCodeAttachment[]
                : undefined,
            }));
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
    }

    let items = allItems;

    // 本地基于项目过滤（兼容 24 位 project.id、项目代号 project.identifier、任务编号前缀、以及中文项目名称 project.name）
    if (cleanProjectFilters.length > 0) {
      const targetProjectsLower = cleanProjectFilters.map(p => p.toLowerCase());
      items = items.filter(item => {
        const pid = (item.project?.id || '').trim().toLowerCase();
        const pIdent = (item.project?.identifier || '').trim().toLowerCase();
        const pName = (item.project?.name || '').trim().toLowerCase();
        const itemPrefix = (item.identifier || '').split('-')[0]?.trim().toLowerCase() || '';
        return targetProjectsLower.some(target =>
          pid === target ||
          pIdent === target ||
          itemPrefix === target ||
          pName === target ||
          (pName && pName.includes(target))
        );
      });
    }

    // 本地基于 assignee 过滤（团队内部 API 不支持服务端 assignee 过滤）
    if (assignee && assignee.trim() !== '') {
      const targetAssigneeId = assignee.trim();
      items = items.filter(item => {
        // assignee.id 对应工作项的 assignee 字段（uid）
        return item.assignee?.id === targetAssigneeId;
      });
    }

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

    // 团队内部 API 列表接口不返回完整 description，在完成全部过滤后仅对命中的任务并发补充详情描述
    if (!cfg.mockMode && authMode === 'authorization_code' && authCodeLoginBaseUrl && items.length > 0) {
      await this.enrichDescriptions(items, authCodeLoginBaseUrl, authCodeToken, timeoutMs);
    }

    // 企业令牌模式下，若列表接口返回值中含 <img> 但未携带 public_image_token，通过详情接口限流补齐
    if (!cfg.mockMode && authMode === 'client_credentials' && items.length > 0) {
      await this.enrichOpenApiImageTokens(items, customConfig, authCodeToken);
    }

    return items;
  }

  /**
   * OpenAPI 企业令牌模式下，为缺少 public_image_token 且含内嵌图片的命中任务补查详情
   */
  private async enrichOpenApiImageTokens(
    items: PingCodeWorkItem[],
    customConfig?: Partial<DevHubConfig>,
    tokenOverride?: string
  ): Promise<void> {
    const candidates = items.filter(
      item => !item.public_image_token && typeof item.description === 'string' && /<img\b/i.test(item.description)
    );
    if (candidates.length === 0) return;

    console.log(`[PingCodeClient] enrichOpenApiImageTokens: 为 ${candidates.length} 个含图任务补齐 public_image_token...`);
    const CONCURRENCY = 5;
    for (let i = 0; i < candidates.length; i += CONCURRENCY) {
      const batch = candidates.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (item) => {
          try {
            const detail = await this.getWorkItemDetail(item.id, customConfig, tokenOverride);
            if (detail.public_image_token) {
              item.public_image_token = detail.public_image_token;
            }
            if (detail.description && detail.description.trim()) {
              item.description = detail.description.trim();
            }
            if (detail.attachments && detail.attachments.length > 0 && !item.attachments) {
              item.attachments = detail.attachments;
            }
          } catch (err) {
            console.warn(`[PingCodeClient] 补齐任务 ${item.identifier} 图片令牌失败:`, (err as Error).message);
          }
        })
      );
    }
  }

   /**
    * 批量补充任务的 description 与关联附件（团队内部 API 列表接口不返回完整描述）
    * 使用并发控制，避免同时请求过多导致限流
    */
   private async enrichDescriptions(
     items: PingCodeWorkItem[],
     baseUrl: string,
     token: string,
     timeoutMs: number
   ): Promise<void> {
     if (!items.length) return;
     console.log(`[PingCodeClient] enrichDescriptions: 开始补充 ${items.length} 个任务的描述...`);

     const CONCURRENCY = 5; // 最大并发数
     const descMap = new Map<string, string>();
     const attMap = new Map<string, PingCodeAttachment[]>();

     // 分批并发请求详情接口
     for (let i = 0; i < items.length; i += CONCURRENCY) {
       const batch = items.slice(i, i + CONCURRENCY);
       await Promise.all(
         batch.map(async (item) => {
           try {
             const url = `${baseUrl}/api/agile/work-items/${item.id}`;
             const controller = new AbortController();
             const timer = setTimeout(() => controller.abort(), timeoutMs);

             const resp = await fetch(url, {
               method: 'GET',
               headers: {
                 'Authorization': `Bearer ${token}`,
                 'Accept': 'application/json',
               },
               signal: controller.signal,
             });
             clearTimeout(timer);

             if (resp.ok) {
               const result = await resp.json() as any;
               const detail = result?.data?.value || result?.value || {};
               const refs = result?.data?.references || result?.references || {};
               if (detail.description && typeof detail.description === 'string' && detail.description.trim()) {
                 descMap.set(item.id, detail.description.trim());
               }
               const extractedAtts = this.extractTeamAttachments(detail, refs, baseUrl);
               if (extractedAtts.length > 0) {
                 attMap.set(item.id, extractedAtts);
               }
             }
           } catch (err) {
             // 单个任务描述获取失败不影响整体流程
             console.warn(`[PingCodeClient] 获取任务 ${item.identifier} 描述失败:`, (err as Error).message);
           }
         })
       );
     }

     // 将获取到的 description 与 attachments 回填到 items 中
     for (const item of items) {
       const desc = descMap.get(item.id);
       if (desc) {
         item.description = desc;
       }
       const atts = attMap.get(item.id);
       if (atts) {
         item.attachments = atts;
       }
     }
   }

   /**
    * 将团队内部 API 的工作项数据结构映射为统一的 PingCodeWorkItem 格式
   * @param item 工作项原始数据
   * @param refs references 对象（从 API 响应的 data.references 中提取）
   * 团队 API 字段: _id, whole_identifier, title, type/type_id, state_id, state_type,
   *               assignee, project_id, priority, created_at, updated_at, description, tags
   * references 是数组结构，每项有 _id 字段，需要通过 findById 查找
   */
  private mapTeamWorkItem(item: any, refs: any = {}): PingCodeWorkItem {
    // 辅助函数：从数组中按 _id 或 uid 查找
    const findById = (arr: any[] | undefined, id: string, idField: string = '_id'): any => {
      if (!Array.isArray(arr) || !id) return undefined;
      return arr.find((x: any) => x[idField] === id || x._id === id || x.uid === id);
    };

    // 映射工作项类型：优先从 references.work_item_types 中按 type_id 查找 key
    const wit = findById(refs.work_item_types, item.type_id || '', '_id') ||
                findById(refs.work_item_types, item.type_id || '', 'type_id');
    const type = wit?.key || wit?.real_group || `type_${item.type}`;

    // 映射状态类型 (state_type 数字 -> 字符串)
    const stateTypeMap: Record<number, string> = { 1: 'in_progress', 2: 'completed', 3: 'pending' };
    const stateType = stateTypeMap[item.state_type] || '';

    // 从 references.states 数组中查找状态
    const stateRef = findById(refs.states, item.state_id || '');

    // 构建状态信息
    const state = {
      id: item.state_id || '',
      name: stateRef?.name || '',
      type: stateType,
      color: stateRef?.color || '',
    };

    // 从 references.members 数组中查找负责人（member 的 ID 字段是 uid）
    const memberRef = findById(refs.members, item.assignee || '', 'uid');
    const assignee = item.assignee ? {
      id: item.assignee,
      name: memberRef?.name || '',
      display_name: memberRef?.display_name || '',
      avatar: memberRef?.avatar || '',
    } : undefined;

    // 从 references.projects 数组中查找项目
    const projectRef = findById(refs.projects, item.project_id || '');
    const project = item.project_id ? {
      id: item.project_id,
      identifier: projectRef?.identifier || '',
      name: projectRef?.name || '',
    } : undefined;

    // 构建优先级信息
    // PingCode priority 使用全局标准 ID，references 中不包含映射，需用静态映射表
    const PRIORITY_MAP: Record<string, string> = {
      '5cb9466afda1ce4ca0090005': '最高',
      '5cb9466afda1ce4ca0090004': '较高',
      '5cb9466afda1ce4ca0090003': '普通',
      '5cb9466afda1ce4ca0090002': '较低',
      '5cb9466afda1ce4ca0090001': '最低',
    };
    const priorityRef = findById(refs.lookups || refs.priorities, item.priority || '');
    const priority = item.priority ? {
      id: item.priority,
      name: priorityRef?.name || PRIORITY_MAP[item.priority] || '普通',
    } : undefined;

    // 构建标签
    const tags = (item.tags || []).map((tagId: string) => {
      const tagRef = findById(refs.tags, tagId);
      return {
        id: tagId,
        name: tagRef?.name || tagId,
      };
    });

    // 构造 PingCode 工作项 URL（团队域名下的 Web 直达链接）
    const teamDomain = (this.config.api.teamDomain || '').trim().replace(/^https?:\/\//, '').replace(/\.pingcode\.com.*$/, '');
    const htmlUrl = (item.whole_identifier || item.identifier || '') && teamDomain
      ? `https://${teamDomain}.pingcode.com/pjm/workitems/${encodeURIComponent(item.whole_identifier || item.identifier)}`
      : '';

    return {
      id: item._id || item.id || '',
      identifier: item.whole_identifier || item.identifier || '',
      title: item.title || '',
      type,
      description: item.description || '',
      html_url: htmlUrl,
      state,
      priority,
      assignee,
      project,
      created_at: item.created_at,
      updated_at: item.updated_at,
      start_at: item.start?.date ? new Date(item.start.date).getTime() / 1000 : undefined,
      end_at: item.due?.date ? new Date(item.due.date).getTime() / 1000 : undefined,
      tags,
      properties: item.properties,
    };
  }

  /**
   * 获取团队域名基础 URL（授权码模式内部 API 使用）
   */
  private getTeamBaseUrl(cfg: DevHubConfig = this.config): string {
    const { teamDomain, baseUrl } = cfg.api;
    if (teamDomain && teamDomain.trim()) {
      const domain = teamDomain.trim().replace(/^https?:\/\//, '').replace(/\.pingcode\.com.*$/, '');
      return `https://${domain}.pingcode.com`;
    }
    if (baseUrl && !baseUrl.includes('open.pingcode.com')) {
      return baseUrl;
    }
    return 'https://www.pingcode.com';
  }

  /**
   * 获取单个任务详情
   */
  public async getWorkItemDetail(
    workItemId: string,
    customConfig?: Partial<DevHubConfig>,
    tokenOverride?: string
  ): Promise<PingCodeWorkItem> {
    const cfg = customConfig
      ? { ...this.config, ...customConfig, api: { ...this.config.api, ...(customConfig.api || {}) } }
      : this.config;

    if (cfg.mockMode) {
      const mockItems = this.getMockWorkItems();
      const found = mockItems.find(i => i.id === workItemId || i.identifier === workItemId);
      if (found) return found;
      throw new Error(`Mock 任务 ${workItemId} 不存在`);
    }

    const token = tokenOverride || await this.getAccessToken(customConfig);
    const { baseUrl, timeoutMs = 15000, authMode = 'client_credentials' } = cfg.api;

    if (authMode === 'authorization_code') {
      const loginBaseUrl = this.getTeamBaseUrl(cfg);
      const url = new URL(`/api/agile/work-items/${encodeURIComponent(workItemId)}`, loginBaseUrl);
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

        const result = await resp.json() as any;
        const detail = result?.data?.value || result?.value || result;
        const refs = result?.data?.references || result?.references || {};
        const mapped = this.mapTeamWorkItem(detail, refs);
        const extractedAtts = this.extractTeamAttachments(detail, refs, loginBaseUrl);
        if (extractedAtts.length > 0) {
          mapped.attachments = extractedAtts;
        }
        return mapped;
      } finally {
        clearTimeout(timer);
      }
    }

    const detailCandidates = [
      `/v1/pjm/workitems/${encodeURIComponent(workItemId)}`,
      `/v1/project/work_items/${encodeURIComponent(workItemId)}`,
    ];

    let lastStatus = 0;
    let lastErrText = '';
    for (let idx = 0; idx < detailCandidates.length; idx++) {
      const url = new URL(detailCandidates[idx], baseUrl);
      url.searchParams.set('include_public_image_token', 'true');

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

        if (resp.status === 404 && idx < detailCandidates.length - 1) {
          lastStatus = resp.status;
          lastErrText = await resp.text();
          continue;
        }

        if (!resp.ok) {
          const errText = await resp.text();
          throw new Error(`获取任务 ${workItemId} 详情失败 [${resp.status}]: ${errText}`);
        }

        const raw = await resp.json() as any;
        const detail = (!raw?.id && (raw?.value || raw?.data)) ? (raw.value || raw.data) : raw;
        const publicImageToken = detail?.public_image_token || raw?.public_image_token;
        const attachments = Array.isArray(detail?.attachments)
          ? detail.attachments.map((att: any) => this.normalizeAttachment(att, baseUrl)).filter(Boolean) as PingCodeAttachment[]
          : undefined;
        return {
          ...detail,
          ...(publicImageToken ? { public_image_token: publicImageToken } : {}),
          ...(attachments ? { attachments } : {}),
        } as PingCodeWorkItem;
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Error(`获取任务 ${workItemId} 详情失败 [${lastStatus}]: ${lastErrText}`);
  }

  /**
   * 获取工作项关联附件列表（方案二核心接口，失败时优雅降级返回空数组）
   */
  public async getWorkItemAttachments(workItemId: string): Promise<PingCodeAttachment[]> {
    const res = await this.getWorkItemAttachmentsResult(workItemId);
    return res.attachments;
  }

  /**
   * 获取工作项关联附件列表并附带是否成功完成查询的状态标记（供 TaskStore 决定是否持久化自愈标记）
   */
  public async getWorkItemAttachmentsResult(workItemId: string): Promise<{ attachments: PingCodeAttachment[]; ok: boolean }> {
    if (!workItemId) return { attachments: [], ok: true };

    if (this.config.mockMode) {
      if (workItemId === 'mock-item-001' || workItemId === 'DEV-101') {
        return {
          ok: true,
          attachments: [
            {
              id: 'mock-att-001',
              name: 'oauth-timeout-screenshot.png',
              title: 'oauth-timeout-screenshot.png',
              size: 184320,
              contentType: 'image/png',
              downloadUrl: 'mock://attachments/DEV-101/oauth-timeout-screenshot.png',
            },
            {
              id: 'mock-att-002',
              name: 'reproduce-trace.json',
              title: 'reproduce-trace.json',
              size: 2048,
              contentType: 'application/json',
              downloadUrl: 'mock://attachments/DEV-101/reproduce-trace.json',
            },
          ],
        };
      }
      return { attachments: [], ok: true };
    }

    const { baseUrl, timeoutMs = 15000, authMode = 'client_credentials' } = this.config.api;

    try {
      const token = await this.getAccessToken();

      if (authMode === 'authorization_code') {
        const loginBaseUrl = this.getTeamBaseUrl();
        const detailUrl = new URL(`/api/agile/work-items/${encodeURIComponent(workItemId)}`, loginBaseUrl);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const resp = await fetch(detailUrl.toString(), {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${token}`,
              ...(this.cookieJar ? { 'Cookie': this.cookieJar } : {}),
              'Accept': 'application/json',
            },
            signal: controller.signal,
          });
          if (resp.ok) {
            const result = await resp.json() as any;
            const detail = result?.data?.value || result?.value || {};
            const refs = result?.data?.references || result?.references || {};
            const extracted = this.extractTeamAttachments(detail, refs, loginBaseUrl);
            if (extracted.length > 0) {
              return { attachments: extracted, ok: true };
            }
            // 详情里没有附件字段时，再探测子路由（404 视为无附件）
            const subUrl = new URL(`/api/agile/work-items/${encodeURIComponent(workItemId)}/attachments`, loginBaseUrl);
            const subResp = await fetch(subUrl.toString(), {
              method: 'GET',
              headers: {
                'Authorization': `Bearer ${token}`,
                ...(this.cookieJar ? { 'Cookie': this.cookieJar } : {}),
                'Accept': 'application/json',
              },
              signal: controller.signal,
            });
            if (subResp.ok) {
              const subJson = await subResp.json() as any;
              const rawList = subJson?.data?.value || subJson?.value || subJson?.values || [];
              const mapped = Array.isArray(rawList)
                ? rawList.map((att: any) => this.normalizeAttachment(att, loginBaseUrl)).filter(Boolean) as PingCodeAttachment[]
                : [];
              return { attachments: mapped, ok: true };
            }
            if (subResp.status === 404) {
              return { attachments: [], ok: true };
            }
            return { attachments: [], ok: false };
          }
          return { attachments: [], ok: false };
        } finally {
          clearTimeout(timer);
        }
      }

      // OpenAPI 企业令牌模式：优先通用附件接口，404 时自动探测项目工作项子资源接口
      const candidateBuilders = [
        (pageIndex: number, pageSize: number) => {
          const u = new URL('/v1/attachments', baseUrl);
          u.searchParams.set('principal_type', 'work_item');
          u.searchParams.set('principal_id', workItemId);
          u.searchParams.set('page_size', String(pageSize));
          u.searchParams.set('page_index', String(pageIndex));
          return u.toString();
        },
        (pageIndex: number, pageSize: number) => {
          const u = new URL(`/v1/project/work_items/${encodeURIComponent(workItemId)}/attachments`, baseUrl);
          u.searchParams.set('page_size', String(pageSize));
          u.searchParams.set('page_index', String(pageIndex));
          return u.toString();
        },
        (pageIndex: number, pageSize: number) => {
          const u = new URL(`/v1/pjm/workitems/${encodeURIComponent(workItemId)}/attachments`, baseUrl);
          u.searchParams.set('page_size', String(pageSize));
          u.searchParams.set('page_index', String(pageIndex));
          return u.toString();
        },
      ];

      const pageSize = 100;
      const maxPages = 10;

      for (const buildUrl of candidateBuilders) {
        const collected: PingCodeAttachment[] = [];
        let fallbackNextEndpoint = false;
        let pageIndex = 0;

        while (pageIndex < maxPages) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const resp = await fetch(buildUrl(pageIndex, pageSize), {
              method: 'GET',
              headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json',
              },
              signal: controller.signal,
            });

            if (resp.status === 404) {
              fallbackNextEndpoint = true;
              break;
            }

            if (resp.status === 401 || resp.status === 403) {
              console.warn(
                `[PingCodeClient] 获取工作项 ${workItemId} 附件权限不足 [${resp.status}]，请在 PingCode 管理后台「开发集成 -> REST API」为企业凭据勾选「附件」只读权限`
              );
              return { attachments: [], ok: false };
            }

            if (!resp.ok) {
              const errText = await resp.text();
              console.warn(`[PingCodeClient] 获取工作项 ${workItemId} 附件失败 [${resp.status}]: ${errText.substring(0, 150)}`);
              return { attachments: [], ok: false };
            }

            const result = await resp.json() as any;
            const rawList = result?.values || result?.data?.values || result?.data?.value || result?.value || result?.data || [];
            const pageMapped = Array.isArray(rawList)
              ? rawList.map((att: any) => this.normalizeAttachment(att, baseUrl)).filter(Boolean) as PingCodeAttachment[]
              : [];

            collected.push(...pageMapped);

            const total = typeof result?.total === 'number' ? result.total : undefined;
            if (pageMapped.length < pageSize || (total !== undefined && collected.length >= total)) {
              break;
            }
            pageIndex++;
          } finally {
            clearTimeout(timer);
          }
        }

        if (!fallbackNextEndpoint) {
          // 若列表项中部分附件缺少明确 downloadUrl，通过单附件详情补全
          for (const att of collected) {
            if (!att.downloadUrl && att.id) {
              att.downloadUrl = await this.resolveAttachmentDownloadUrl(att.id, baseUrl, token, timeoutMs);
            }
          }
          return { attachments: collected.filter(a => !!a.downloadUrl), ok: true };
        }
      }

      return { attachments: [], ok: true };
    } catch (err) {
      console.warn(`[PingCodeClient] 获取工作项 ${workItemId} 附件异常: ${(err as Error).message}`);
      return { attachments: [], ok: false };
    }
  }

  /**
   * 补查单个附件的 download_url
   */
  private async resolveAttachmentDownloadUrl(
    attachmentId: string,
    baseUrl: string,
    token: string,
    timeoutMs: number
  ): Promise<string> {
    const detailUrl = new URL(`/v1/attachments/${encodeURIComponent(attachmentId)}`, baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(detailUrl.toString(), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
        },
        signal: controller.signal,
      });
      if (resp.ok) {
        const json = await resp.json() as any;
        const data = json?.data || json?.value || json;
        const resolved = data?.download_url || data?.downloadUrl || data?.file_url;
        if (typeof resolved === 'string' && resolved.trim()) {
          return resolved.startsWith('/') ? new URL(resolved, baseUrl).toString() : resolved;
        }
      }
    } catch {
      // 忽略详情补全失败，走标准下载端点兜底
    } finally {
      clearTimeout(timer);
    }
    return new URL(`/v1/attachments/${encodeURIComponent(attachmentId)}/download`, baseUrl).toString();
  }

  /**
   * 将不同接口形态的附件对象归一化为 PingCodeAttachment
   */
  private normalizeAttachment(raw: any, baseUrl: string): PingCodeAttachment | null {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || raw._id || '').trim();
    const rawDownload = raw.download_url || raw.downloadUrl || raw.file_url || '';
    const rawUrl = raw.url || '';

    let downloadUrl = typeof rawDownload === 'string' ? rawDownload.trim() : '';
    if (!downloadUrl && typeof rawUrl === 'string' && rawUrl.trim()) {
      // 如果 url 本身看起来像直接下载或文件流路径，则先沿用，否则仅在没有 id 时兜底
      if (/\/(download|files?\/)/i.test(rawUrl) || !id) {
        downloadUrl = rawUrl.trim();
      }
    }

    if (downloadUrl && downloadUrl.startsWith('/')) {
      downloadUrl = new URL(downloadUrl, baseUrl).toString();
    }

    const name = String(raw.name || raw.title || raw.file_name || raw.filename || (id ? `attachment_${id}` : 'attachment')).trim();
    const contentType = typeof (raw.content_type || raw.mime_type || raw.contentType) === 'string'
      ? (raw.content_type || raw.mime_type || raw.contentType)
      : undefined;
    const size = typeof raw.size === 'number'
      ? raw.size
      : (typeof raw.file_size === 'number' ? raw.file_size : undefined);

    if (!id && !downloadUrl) return null;

    return {
      id: id || downloadUrl,
      name,
      title: raw.title || name,
      size,
      contentType,
      url: rawUrl || undefined,
      downloadUrl,
      createdAt: typeof raw.created_at === 'number' ? raw.created_at : undefined,
    };
  }

  /**
   * 从团队内部 API (/api/agile/work-items/:id) 响应中提取关联附件
   */
  private extractTeamAttachments(detail: any, refs: any, baseUrl: string): PingCodeAttachment[] {
    const rawList = Array.isArray(detail?.attachments) ? detail.attachments : [];
    const refAttachments: any[] = Array.isArray(refs?.attachments) ? refs.attachments : [];
    if (rawList.length === 0 && refAttachments.length === 0) return [];

    const results: PingCodeAttachment[] = [];
    const seen = new Set<string>();

    const sourceList = rawList.length > 0 ? rawList : refAttachments;
    for (const entry of sourceList) {
      let resolvedObj = entry;
      if (typeof entry === 'string') {
        resolvedObj = refAttachments.find((r: any) => r._id === entry || r.id === entry) || { _id: entry };
      } else if (entry && typeof entry === 'object' && !entry.download_url && !entry.url && (entry._id || entry.id)) {
        const refMatch = refAttachments.find((r: any) => r._id === (entry._id || entry.id) || r.id === (entry._id || entry.id));
        if (refMatch) resolvedObj = { ...refMatch, ...entry };
      }

      const normalized = this.normalizeAttachment(resolvedObj, baseUrl);
      if (normalized) {
        if (!normalized.downloadUrl && normalized.id) {
          normalized.downloadUrl = new URL(`/api/typhon/secret/file/${encodeURIComponent(normalized.id)}/download`, baseUrl).toString();
        }
        if (normalized.downloadUrl && !seen.has(normalized.id)) {
          seen.add(normalized.id);
          results.push(normalized);
        }
      }
    }

    return results;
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
      const { baseUrl, timeoutMs = 15000, authMode = 'client_credentials' } = this.config.api;

      if (authMode === 'authorization_code') {
        const loginBaseUrl = this.getTeamBaseUrl();
        const itemUrl = new URL(`/api/agile/work-items/${encodeURIComponent(workItemId)}`, loginBaseUrl).toString();
        let targetStateId = targetStateIdOrName.trim();

        // 若传入的是状态名称（如“待部署”）而非 24 位 hex ID，先从工作项详情的 references.states 中解析对应的 state_id
        if (!/^[a-f0-9]{24}$/i.test(targetStateId)) {
          const detailController = new AbortController();
          const detailTimer = setTimeout(() => detailController.abort(), timeoutMs);
          try {
            const detailResp = await fetch(itemUrl, {
              method: 'GET',
              headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json',
              },
              signal: detailController.signal,
            });
            if (detailResp.ok) {
              const detailData = await detailResp.json();
              const states: any[] = detailData?.data?.references?.states || detailData?.references?.states || [];
              const matched = states.find(
                s => s._id === targetStateId || (s.name && s.name.trim().toLowerCase() === targetStateId.toLowerCase())
              );
              if (matched?._id) {
                targetStateId = matched._id;
              }
            }
          } catch {
            // 忽略解析异常，继续尝试直接提交
          } finally {
            clearTimeout(detailTimer);
          }
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const headers: Record<string, string> = {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (this.cookieJar) {
            headers['Cookie'] = this.cookieJar;
          }

          let resp = await fetch(itemUrl, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ state_id: targetStateId }),
            signal: controller.signal,
          });

          if (resp.status === 404 || resp.status === 405) {
            resp = await fetch(itemUrl, {
              method: 'PATCH',
              headers,
              body: JSON.stringify({ state_id: targetStateId }),
              signal: controller.signal,
            });
          }

          if (!resp.ok) {
            const err = await resp.text();
            console.warn(`[PingCodeClient] 授权码模式回写工作项状态失败 [${resp.status}]: ${err}`);
            return false;
          }
          return true;
        } finally {
          clearTimeout(timer);
        }
      }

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
   * 判断 URL 是否为 PingCode 公开图床/文件服务资源
   */
  private isAtlasOrPublicFileUrl(url: string): boolean {
    return url.includes('atlas.pingcode.com') || /\/files\/public\//i.test(url);
  }

  /**
   * 判断 URL 是否已携带对象存储预签名参数（避免叠加 Authorization 头冲突）
   */
  private hasPresignedQuery(urlStr: string): boolean {
    try {
      const parsed = new URL(urlStr, 'http://localhost');
      const keys = Array.from(parsed.searchParams.keys()).map(k => k.toLowerCase());
      return keys.some(k =>
        k === 'signature' ||
        k === 'x-amz-signature' ||
        k === 'ossaccesskeyid' ||
        k === 'q-signature'
      );
    } catch {
      return false;
    }
  }

  /**
   * 判断目标资源是否期望为图片
   */
  private isExpectedImageAsset(urlOrPath: string, expectedContentType?: string): boolean {
    if (expectedContentType) {
      return expectedContentType.toLowerCase().startsWith('image/');
    }
    try {
      const pathname = new URL(urlOrPath, 'http://localhost').pathname;
      const ext = path.extname(pathname).toLowerCase();
      if (!ext) return true; // 无扩展名通常是图床 /files/public/<id>
      return /^\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(ext);
    } catch {
      return true;
    }
  }

  /**
   * 带跨域保护的重定向请求（防止跳往 OSS/S3 预签名地址时透传 Authorization 导致 400 冲突）
   */
  private async fetchWithSafeRedirect(
    initialUrl: string,
    initialHeaders: Record<string, string>,
    signal: AbortSignal,
    maxRedirects = 5
  ): Promise<Response> {
    let currentUrl = initialUrl;
    let currentHeaders: Record<string, string> = { ...initialHeaders };

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const resp = await fetch(currentUrl, {
        headers: currentHeaders,
        signal,
        redirect: 'manual',
      });

      if (![301, 302, 303, 307, 308].includes(resp.status)) {
        return resp;
      }

      const location = resp.headers.get('location');
      if (!location) {
        return resp;
      }

      const prevOrigin = new URL(currentUrl).origin;
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.origin !== prevOrigin) {
        // 跨域跳转到对象存储/CDN，移除敏感鉴权头避免双认证冲突
        delete currentHeaders['Authorization'];
        delete currentHeaders['authorization'];
        delete currentHeaders['Cookie'];
        delete currentHeaders['cookie'];
        delete currentHeaders['X-Requested-With'];
      }
      currentUrl = nextUrl.toString();
    }

    throw new Error(`资源下载重定向次数过多 (>${maxRedirects}): ${initialUrl}`);
  }

  /**
   * 校验下载响应体是否有效（防止把鉴权 JSON/HTML 错误页落盘为损坏文件）
   */
  private isValidAssetResponse(
    resp: Response,
    buffer: Buffer,
    expectImage: boolean,
    targetExt: string
  ): { valid: boolean; reason?: string } {
    if (!resp.ok) {
      return { valid: false, reason: `HTTP ${resp.status}` };
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();

    if (expectImage) {
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        return { valid: false, reason: `非图片响应 (${contentType})` };
      }
      if (buffer.length === 0) {
        return { valid: false, reason: '空响应体' };
      }
      if (buffer.length < 512) {
        const preview = buffer.toString('utf-8').trim().toLowerCase();
        if (preview.startsWith('{') || preview.startsWith('<!doctype') || preview.startsWith('<html')) {
          return { valid: false, reason: `疑似错误文本响应: ${preview.substring(0, 60)}` };
        }
      }
      return { valid: true };
    }

    // 非图片独立附件：允许合法 .json / .txt / .html 等业务文件，仅拦截明显的 API 错误响应
    if (targetExt !== '.json' && contentType.includes('application/json') && buffer.length < 4096) {
      try {
        const parsed = JSON.parse(buffer.toString('utf-8'));
        if (parsed && (parsed.error || (typeof parsed.code === 'number' && parsed.code !== 200))) {
          return { valid: false, reason: 'API 返回错误 JSON' };
        }
      } catch {
        // 非 JSON 忽略
      }
    }

    if (targetExt !== '.html' && targetExt !== '.htm' && contentType.includes('text/html') && buffer.length < 4096) {
      const preview = buffer.toString('utf-8').trim().toLowerCase();
      if (preview.includes('signin') || preview.includes('login') || preview.includes('401') || preview.includes('403')) {
        return { valid: false, reason: '疑似重定向至登录/错误 HTML 页面' };
      }
    }

    return { valid: true };
  }

  /**
   * 为 atlas.pingcode.com / /files/public/ 解析图片访问令牌并构造候选 URL 列表
   */
  private async buildAtlasCandidateUrls(
    rawUrl: string,
    baseUrl: string,
    options?: DownloadAssetOptions
  ): Promise<string[]> {
    const resolvedBase = baseUrl || 'https://open.pingcode.com';
    const normalizedUrl = rawUrl.startsWith('/') ? new URL(rawUrl, resolvedBase).toString() : rawUrl;
    const candidates: string[] = [];
    const pushUnique = (u: string) => {
      if (u && !candidates.includes(u)) candidates.push(u);
    };

    const withQueryParam = (urlStr: string, key: string, value: string): string => {
      const u = new URL(urlStr);
      u.searchParams.set(key, value);
      return u.toString();
    };

    if (options?.publicImageToken) {
      // 方案一 OpenAPI 标准参数格式 ?token=xxx 优先，兼容降级 ?access_token=xxx
      pushUnique(withQueryParam(normalizedUrl, 'token', options.publicImageToken));
      pushUnique(withQueryParam(normalizedUrl, 'access_token', options.publicImageToken));
      pushUnique(normalizedUrl);
      return candidates;
    }

    // 未直接提供 publicImageToken 时：仅在授权码模式或存在 Cookie 会话时尝试调用网页内部令牌接口
    const authMode = this.config.api.authMode || 'client_credentials';
    if (authMode === 'authorization_code' || this.cookieJar) {
      try {
        const token = await this.getAccessToken();
        const loginBaseUrl = this.getTeamBaseUrl();
        const tokenUrl = `${loginBaseUrl}/api/typhon/secret/file/public-image-token`;
        const tokenResp = await fetch(tokenUrl, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Cookie': this.cookieJar || '',
            'Accept': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (tokenResp.ok) {
          const tokenData = await tokenResp.json() as any;
          const imageToken = tokenData?.data?.value || tokenData?.value;
          if (imageToken) {
            pushUnique(withQueryParam(normalizedUrl, 'access_token', imageToken));
            pushUnique(withQueryParam(normalizedUrl, 'token', imageToken));
          }
        }
      } catch {
        // 忽略换取失败，回退原 URL
      }
    }

    pushUnique(normalizedUrl);
    return candidates;
  }

  /**
   * 拉取远程图片或附件的二进制内容（供离线下载与 Web 代理端点共享）
   */
  public async fetchAsset(
    url: string,
    options?: DownloadAssetOptions & { targetPathHint?: string }
  ): Promise<{ buffer: Buffer; contentType: string; status: number } | null> {
    if (!url || typeof url !== 'string') return null;

    if (this.config.mockMode) {
      const hint = options?.targetPathHint || url;
      const isJson = path.extname(hint).toLowerCase() === '.json' || options?.expectedContentType === 'application/json';
      const content = isJson
        ? Buffer.from(JSON.stringify({ mock: true, source: url }, null, 2), 'utf-8')
        : Buffer.from('/* mock image placeholder */', 'utf-8');
      return {
        buffer: content,
        contentType: isJson ? 'application/json' : 'image/png',
        status: 200,
      };
    }

    const { baseUrl = 'https://open.pingcode.com', timeoutMs = 15000 } = this.config.api;
    const isAtlas = this.isAtlasOrPublicFileUrl(url);
    const expectImage = this.isExpectedImageAsset(options?.targetPathHint || url, options?.expectedContentType);
    const targetExt = path.extname((options?.targetPathHint || url).split('?')[0]).toLowerCase();

    const candidateUrls = isAtlas
      ? await this.buildAtlasCandidateUrls(url, baseUrl, options)
      : [url.startsWith('/') ? new URL(url, baseUrl).toString() : url];

    const isPingCodeHost = url.startsWith('/') || (!!baseUrl && url.startsWith(baseUrl)) || url.includes('pingcode.com');

    for (const candidateUrl of candidateUrls) {
      const headers: Record<string, string> = {
        'Accept': expectImage ? 'image/*,*/*;q=0.8' : '*/*',
      };

      const hasTokenQuery = /[?&](token|access_token)=/i.test(candidateUrl);
      if (!url.includes('atlas.pingcode.com') && isPingCodeHost && !this.hasPresignedQuery(candidateUrl) && !hasTokenQuery) {
        const token = await this.getAccessToken();
        headers['Authorization'] = `Bearer ${token}`;
        if (this.cookieJar) {
          headers['Cookie'] = this.cookieJar;
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const resp = await this.fetchWithSafeRedirect(candidateUrl, headers, controller.signal);
        if (!resp.ok) {
          console.warn(`[PingCodeClient] 下载资源失败 [${resp.status}]: ${candidateUrl}`);
          continue;
        }

        const arrayBuffer = await resp.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const validation = this.isValidAssetResponse(resp, buffer, expectImage, targetExt);
        if (!validation.valid) {
          console.warn(`[PingCodeClient] 下载资源内容校验未通过 (${validation.reason}): ${candidateUrl}`);
          continue;
        }

        return {
          buffer,
          contentType: resp.headers.get('content-type') || 'application/octet-stream',
          status: resp.status,
        };
      } catch (err) {
        console.warn(`[PingCodeClient] 下载资源异常 ${candidateUrl}: ${(err as Error).message}`);
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  }

  /**
   * 下载富文本中的图片/附件并保存到本地指定路径
   */
  public async downloadAsset(url: string, targetPath: string, options?: DownloadAssetOptions): Promise<boolean> {
    if (!url || typeof url !== 'string') return false;

    try {
      const fetched = await this.fetchAsset(url, { ...options, targetPathHint: targetPath });
      if (!fetched) {
        return false;
      }

      const dir = path.dirname(targetPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(targetPath, fetched.buffer);
      return true;
    } catch (err) {
      console.warn(`[PingCodeClient] 保存资源异常 ${url}: ${(err as Error).message}`);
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
