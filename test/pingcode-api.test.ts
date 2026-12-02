import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PingCodeClient } from '../src/core/pingcode-api.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';

describe('PingCodeClient', () => {
  it('should return mock access token in mock mode', async () => {
    const client = new PingCodeClient({ ...DEFAULT_CONFIG, mockMode: true });
    const token = await client.getAccessToken();
    expect(token).toBe('mock-access-token-12345');
  });

  it('should retrieve mock work items with filtering', async () => {
    const client = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      filter: {
        ...DEFAULT_CONFIG.filter,
        types: ['bug'],
      },
    });

    const items = await client.searchWorkItems();
    expect(items.length).toBe(1);
    expect(items[0].type).toBe('bug');
    expect(items[0].identifier).toBe('DEV-101');
  });

  it('should fetch single mock work item detail', async () => {
    const client = new PingCodeClient({ ...DEFAULT_CONFIG, mockMode: true });
    const item = await client.getWorkItemDetail('DEV-102');
    expect(item).toBeDefined();
    expect(item.identifier).toBe('DEV-102');
    expect(item.title).toContain('订单中心');
  });

  it('should update mock work item state safely', async () => {
    const client = new PingCodeClient({ ...DEFAULT_CONFIG, mockMode: true });
    const success = await client.updateWorkItemState('DEV-101', '待部署');
    expect(success).toBe(true);
  });

  it('should succeed connection test in mock mode', async () => {
    const client = new PingCodeClient({ ...DEFAULT_CONFIG, mockMode: true });
    const result = await client.testConnection();
    expect(result.success).toBe(true);
    expect(result.message).toContain('Mock 模式连接正常');
  });

  // 授权码模式相关测试
  it('should succeed loginWithAuthCode in mock mode', async () => {
    const client = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      api: {
        ...DEFAULT_CONFIG.api,
        authMode: 'authorization_code',
        username: 'testuser',
        password: 'testpass',
      },
    });
    const result = await client.loginWithAuthCode();
    expect(result.success).toBe(true);
    expect(result.tokenPreview).toBe('mock-***');
  });

  it('should return cached tokens after loginWithAuthCode in mock mode', async () => {
    const client = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      api: {
        ...DEFAULT_CONFIG.api,
        authMode: 'authorization_code',
      },
    });
    await client.loginWithAuthCode();
    const cached = client.getCachedTokens();
    expect(cached.accessToken).toBe('mock-access-token-12345');
    expect(cached.tokenExpiresAt).toBeGreaterThan(0);
  });

  it('should fail loginWithAuthCode without username/password in non-mock mode', async () => {
    const client = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: false,
      api: {
        ...DEFAULT_CONFIG.api,
        authMode: 'authorization_code',
        username: '',
        password: '',
      },
    });
    const result = await client.loginWithAuthCode();
    expect(result.success).toBe(false);
    expect(result.message).toContain('用户名');
  });

  it('should use client_credentials mode by default when authMode is not set', async () => {
    const client = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      api: {
        ...DEFAULT_CONFIG.api,
        authMode: undefined as any,
      },
    });
    // 在 mock 模式下两种模式都返回 mock token
    const token = await client.getAccessToken();
    expect(token).toBe('mock-access-token-12345');
  });

  it('should filter work items by projectName or project prefix', async () => {
    const clientByName = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      filter: {
        ...DEFAULT_CONFIG.filter,
        projectIds: ['核心系统研发'],
      },
    });
    const matchedByName = await clientByName.searchWorkItems();
    expect(matchedByName.length).toBe(3);

    const clientByPrefix = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      filter: {
        ...DEFAULT_CONFIG.filter,
        projectIds: ['DEV'],
      },
    });
    const matchedByPrefix = await clientByPrefix.searchWorkItems();
    expect(matchedByPrefix.length).toBe(3);

    const clientUnmatched = new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: true,
      filter: {
        ...DEFAULT_CONFIG.filter,
        projectIds: ['不存在的项目'],
      },
    });
    const unmatched = await clientUnmatched.searchWorkItems();
    expect(unmatched.length).toBe(0);
  });
});

describe('PingCodeClient 企业令牌图片与附件扩展测试', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createEnterpriseClient() {
    return new PingCodeClient({
      ...DEFAULT_CONFIG,
      mockMode: false,
      api: {
        ...DEFAULT_CONFIG.api,
        baseUrl: 'https://open.pingcode.com',
        authMode: 'client_credentials',
        clientId: 'cid-test',
        clientSecret: 'csec-test',
        accessToken: 'enterprise-token-xyz',
        tokenExpiresAt: Date.now() + 3600_000,
      },
      filter: {
        projectIds: [],
        assignee: '',
        fetchStatuses: ['未开始'],
        types: ['bug'],
      },
    });
  }

  it('searchWorkItems 应在企业令牌模式下携带 include_public_image_token 并自动通过详情补齐缺失令牌', async () => {
    const client = createEnterpriseClient();
    const calls: Array<{ url: string; body?: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.includes('/v1/pjm/workitems/search')) {
        return new Response(
          JSON.stringify({
            total: 1,
            values: [
              {
                id: 'wi-001',
                identifier: 'DEV-301',
                title: '含内嵌图片但列表漏返令牌的缺陷',
                type: 'bug',
                description: '<p>截图：<img src="https://atlas.pingcode.com/files/public/65f100000000000000000001" /></p>',
                state: { id: 's1', name: '未开始', type: 'pending' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/v1/pjm/workitems/wi-001')) {
        return new Response(
          JSON.stringify({
            id: 'wi-001',
            identifier: 'DEV-301',
            title: '含内嵌图片但列表漏返令牌的缺陷',
            type: 'bug',
            description: '<p>截图：<img src="https://atlas.pingcode.com/files/public/65f100000000000000000001" /></p>',
            public_image_token: 'pit-detail-token-999',
            state: { id: 's1', name: '未开始', type: 'pending' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const items = await client.searchWorkItems();
    expect(items.length).toBe(1);
    expect(items[0].public_image_token).toBe('pit-detail-token-999');

    const searchCall = calls.find(c => c.url.includes('/v1/pjm/workitems/search'));
    expect(searchCall?.url).toContain('include_public_image_token=true');
    expect(JSON.parse(searchCall!.body!).payload.include_public_image_token).toBe(true);

    const detailCall = calls.find(c => c.url.includes('/v1/pjm/workitems/wi-001'));
    expect(detailCall?.url).toContain('include_public_image_token=true');
  });

  it('downloadAsset 访问 atlas.pingcode.com 时应优先用 ?token= 且不带 Bearer 头，失败时自动降级 ?access_token=', async () => {
    const client = createEnterpriseClient();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-atlas-'));
    tempDirs.push(dir);
    const targetFile = path.join(dir, 'img_1.png');

    const requestedUrls: Array<{ url: string; authHeader: string | null }> = [];
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      requestedUrls.push({ url, authHeader: headers.get('authorization') });

      if (url.includes('?token=pit-123')) {
        // 模拟首参数格式返回 401，验证是否能降级到 ?access_token=
        return new Response(JSON.stringify({ code: 401, message: 'invalid token param' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('?access_token=pit-123')) {
        return new Response(pngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      return new Response('Forbidden', { status: 403 });
    });

    const ok = await client.downloadAsset(
      'https://atlas.pingcode.com/files/public/65f100000000000000000002',
      targetFile,
      { publicImageToken: 'pit-123' }
    );

    expect(ok).toBe(true);
    expect(fs.existsSync(targetFile)).toBe(true);
    expect(fs.readFileSync(targetFile)).toEqual(pngBytes);
    expect(requestedUrls[0].url).toContain('?token=pit-123');
    expect(requestedUrls[0].authHeader).toBeNull();
    expect(requestedUrls[1].url).toContain('?access_token=pit-123');
    expect(requestedUrls[1].authHeader).toBeNull();
  });

  it('getWorkItemAttachments 应支持主路由、404 子路由回退、缺失 download_url 补查及 403 优雅降级', async () => {
    const client = createEnterpriseClient();

    // 场景 1: 主路由 404 -> 回退子路由并补查 download_url
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/attachments?principal_type=work_item')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('/v1/project/work_items/wi-att-1/attachments')) {
        return new Response(
          JSON.stringify({
            total: 1,
            values: [
              {
                id: 'att-01',
                name: 'crash-ui.png',
                size: 12345,
                content_type: 'image/png',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/attachments/att-01')) {
        return new Response(
          JSON.stringify({
            id: 'att-01',
            download_url: 'https://open.pingcode.com/v1/attachments/att-01/download',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const attachments = await client.getWorkItemAttachments('wi-att-1');
    expect(attachments.length).toBe(1);
    expect(attachments[0].name).toBe('crash-ui.png');
    expect(attachments[0].downloadUrl).toBe('https://open.pingcode.com/v1/attachments/att-01/download');

    // 场景 2: 403 权限不足不抛异常，返回空数组并标记 ok=false
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 })
    );
    const forbiddenRes = await client.getWorkItemAttachmentsResult('wi-att-2');
    expect(forbiddenRes.ok).toBe(false);
    expect(forbiddenRes.attachments).toEqual([]);
  });

  it('downloadAsset 遇到 302 跨域重定向至 OSS 预签名链接时应剥离 Authorization 头，并放行合法 JSON 附件', async () => {
    const client = createEnterpriseClient();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-att-'));
    tempDirs.push(dir);

    const pngTarget = path.join(dir, 'att_1_shot.png');
    const jsonTarget = path.join(dir, 'att_2_trace.json');
    const ossHeadersObserved: Array<string | null> = [];
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);

      if (url === 'https://open.pingcode.com/v1/attachments/att-1/download') {
        expect(headers.get('authorization')).toBe('Bearer enterprise-token-xyz');
        return new Response(null, {
          status: 302,
          headers: {
            Location: 'https://oss-cn-hangzhou.aliyuncs.com/bucket/att-1.png?OSSAccessKeyId=ak&Signature=sig',
          },
        });
      }

      if (url.startsWith('https://oss-cn-hangzhou.aliyuncs.com/')) {
        ossHeadersObserved.push(headers.get('authorization'));
        return new Response(pngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      if (url === 'https://open.pingcode.com/v1/attachments/att-2/download') {
        return new Response(JSON.stringify({ traceId: 'abc-123', error: 'timeout' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    });

    const okPng = await client.downloadAsset('https://open.pingcode.com/v1/attachments/att-1/download', pngTarget, {
      expectedContentType: 'image/png',
    });
    expect(okPng).toBe(true);
    expect(ossHeadersObserved).toEqual([null]);
    expect(fs.readFileSync(pngTarget)).toEqual(pngBytes);

    const okJson = await client.downloadAsset('https://open.pingcode.com/v1/attachments/att-2/download', jsonTarget, {
      expectedContentType: 'application/json',
    });
    expect(okJson).toBe(true);
    expect(JSON.parse(fs.readFileSync(jsonTarget, 'utf-8'))).toEqual({ traceId: 'abc-123', error: 'timeout' });
  });
});
