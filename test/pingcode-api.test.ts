import { describe, it, expect } from 'vitest';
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
});
