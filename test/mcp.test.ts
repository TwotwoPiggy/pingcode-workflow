import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createMcpServer } from '../src/mcp/pingcode-mcp.js';
import { ConfigManager } from '../src/core/config.js';
import { TaskStore } from '../src/core/task-store.js';
import { MarkdownEngine } from '../src/core/markdown-engine.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

describe('MCP Server 协议全面测试', () => {
  const testConfigPath = path.resolve(process.cwd(), './.test_mcp_config_' + Date.now() + '.json');
  const testTaskDir = path.resolve(process.cwd(), './.test_mcp_tasks_' + Date.now());

  let server: any;

  beforeEach(async () => {
    const configManager = new ConfigManager(testConfigPath);
    configManager.saveConfig({
      mockMode: true,
      workflow: {
        taskDir: testTaskDir,
        completedTargetStatus: '待部署',
        autoStatusTransition: false,
      },
    });

    const markdownEngine = new MarkdownEngine();
    const taskStore = new TaskStore(configManager.getConfig(), markdownEngine);
    await taskStore.saveIncomingWorkItems([
      {
        id: 'mcp-1',
        identifier: 'DEV-901',
        title: 'MCP 测试任务',
        type: 'task',
        state: { id: 's1', name: '待办' },
        description: '<p>任务详情说明</p>',
      },
    ]);

    server = createMcpServer(configManager);
  });


  afterEach(() => {
    if (fs.existsSync(testTaskDir)) {
      try {
        fs.rmSync(testTaskDir, { recursive: true, force: true });
      } catch {}
    }
    if (fs.existsSync(testConfigPath)) {
      try {
        fs.unlinkSync(testConfigPath);
      } catch {}
    }
  });

  it('应该支持 ListTools 列举所有 8 个核心工具', async () => {
    const listHandler = server._requestHandlers.get(ListToolsRequestSchema.shape.method.value);
    expect(listHandler).toBeDefined();

    const result = await listHandler({ method: 'tools/list' });
    expect(result.tools.length).toBe(8);
    const names = result.tools.map((t: any) => t.name);
    expect(names).toContain('pingcode_sync');
    expect(names).toContain('pingcode_list_tasks');
    expect(names).toContain('pingcode_get_task_detail');
    expect(names).toContain('pingcode_start_task');
    expect(names).toContain('pingcode_complete_task');
    expect(names).toContain('pingcode_rollback_task');
    expect(names).toContain('pingcode_generate_release_notes');
    expect(names).toContain('pingcode_get_git_info');
  });

  it('应该支持 CallTool 调用 pingcode_get_git_info 获取分支与提交规范', async () => {
    const callHandler = server._requestHandlers.get(CallToolRequestSchema.shape.method.value);
    expect(callHandler).toBeDefined();

    const result = await callHandler({
      method: 'tools/call',
      params: {
        name: 'pingcode_get_git_info',
        arguments: { taskId: 'DEV-901' },
      },
    });

    expect(result.content[0].text).toContain('checkoutCommand');
    expect(result.content[0].text).toContain('DEV-901');
  });


  it('应该支持 ListResources 列举标准资源流', async () => {
    const resHandler = server._requestHandlers.get(ListResourcesRequestSchema.shape.method.value);
    expect(resHandler).toBeDefined();

    const result = await resHandler({ method: 'resources/list' });
    expect(result.resources.length).toBeGreaterThanOrEqual(4);
    const uris = result.resources.map((r: any) => r.uri);
    expect(uris).toContain('pingcode://tasks/pending');
    expect(uris).toContain('pingcode://tasks/all');
  });

  it('应该支持 ReadResource 读取具体资源或全部任务', async () => {
    const readHandler = server._requestHandlers.get(ReadResourceRequestSchema.shape.method.value);
    expect(readHandler).toBeDefined();

    const result = await readHandler({
      method: 'resources/read',
      params: { uri: 'pingcode://tasks/all' },
    });

    expect(result.contents[0].mimeType).toBe('application/json');
    expect(result.contents[0].text).toContain('DEV-901');
  });

  it('应该支持 ListPrompts 和 GetPrompt 渲染 5 步自驱研发提示词', async () => {
    const listPrompts = server._requestHandlers.get(ListPromptsRequestSchema.shape.method.value);
    const getPrompt = server._requestHandlers.get(GetPromptRequestSchema.shape.method.value);

    const listRes = await listPrompts({ method: 'prompts/list' });
    expect(listRes.prompts.some((p: any) => p.name === 'pingcode_dev_workflow')).toBe(true);

    const promptRes = await getPrompt({
      method: 'prompts/get',
      params: { name: 'pingcode_dev_workflow', arguments: { taskId: 'DEV-901' } },
    });

    expect(promptRes.messages[0].content.text).toContain('5 步自驱研发法');
    expect(promptRes.messages[0].content.text).toContain('DEV-901');
  });
});
