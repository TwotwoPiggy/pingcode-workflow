#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import fs from 'fs';
import { ConfigManager } from '../core/config.js';
import { PingCodeClient } from '../core/pingcode-api.js';
import { TaskStore } from '../core/task-store.js';
import { MarkdownEngine } from '../core/markdown-engine.js';
import { ReleaseNotesGenerator } from '../core/release-notes.js';
import { TaskWorkflowStatus } from '../core/types.js';
import { GitHelper } from '../core/git-helper.js';


export function createMcpServer(customConfigManager?: ConfigManager) {
  const cfgManager = customConfigManager || new ConfigManager();

  function getContext() {
    const config = cfgManager.loadConfig();
    const client = new PingCodeClient(config);
    const markdownEngine = new MarkdownEngine();
    const taskStore = new TaskStore(config, markdownEngine);
    const releaseGen = new ReleaseNotesGenerator(taskStore);
    return { config, client, markdownEngine, taskStore, releaseGen };
  }

  const server = new Server(
    {
      name: 'pingcode-devhub-mcp',
      version: '1.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  );


  // ==================== 1. 注册 Tools 工具列表 ====================
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: 'pingcode_sync',
          description: '从 PingCode OpenAPI 拉取最新分配的工作项与缺陷，并自动转换为结构化 Markdown 存入本地 pending 任务池',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
        {
          name: 'pingcode_list_tasks',
          description: '获取本地所有任务列表，可按状态筛选 (pending:待开发, in_progress:进行中, completed:待部署/已交付, archived:已发布归档)',
          inputSchema: {
            type: 'object',
            properties: {
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed', 'archived', 'all'],
                description: '任务状态过滤，默认为 all',
              },
            },
          },
        },
        {
          name: 'pingcode_get_task_detail',
          description: '获取指定任务的详细 Markdown 内容、背景描述、验收标准与自测 Checklist',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                description: '任务编号或ID (如 DEV-101)',
              },
            },
            required: ['taskId'],
          },
        },
        {
          name: 'pingcode_start_task',
          description: '领取并开始开发指定任务：将任务状态从 pending 流转为 in_progress，并返回完整需求与验收目标',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                description: '任务编号或ID (如 DEV-101)',
              },
            },
            required: ['taskId'],
          },
        },
        {
          name: 'pingcode_complete_task',
          description: '完成任务开发并交付：将任务从 in_progress 流转为 completed (待部署)，并可选自动回写 PingCode 平台状态',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                description: '任务编号或ID (如 DEV-101)',
              },
              syncToPingCode: {
                type: 'boolean',
                description: '是否同步回写状态至 PingCode 平台 (默认为 true)',
              },
            },
            required: ['taskId'],
          },
        },
        {
          name: 'pingcode_rollback_task',
          description: '回滚/退回任务状态：例如从 completed 退回 in_progress，或从 in_progress 退回 pending',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                description: '任务编号或ID (如 DEV-101)',
              },
              targetStatus: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed'],
                description: '可选指定回退的目标状态，若不填则自动回退到上一个阶段',
              },
            },
            required: ['taskId'],
          },
        },
        {
          name: 'pingcode_generate_release_notes',
          description: '汇总当前所有 completed 状态的任务，生成标准 Release Notes 发版日志，并可选择一键归档',
          inputSchema: {
            type: 'object',
            properties: {
              version: {
                type: 'string',
                description: '版本号，例如 v1.1.0',
              },
              archive: {
                type: 'boolean',
                description: '是否在生成后将任务一键归档至 archived 目录 (默认为 false)',
              },
            },
          },
        },
        {
          name: 'pingcode_get_git_info',
          description: '获取指定任务推荐的 Git 分支名称 (如 fix/DEV-101-xxx) 与 Conventional Commit 规范化提交说明',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: {
                type: 'string',
                description: '任务编号或ID (如 DEV-101)',
              },
            },
            required: ['taskId'],
          },
        },
      ],
    };
  });


  // 处理工具调用
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const { config, client, taskStore, releaseGen } = getContext();

    try {
      switch (name) {
        case 'pingcode_sync': {
          const items = await client.searchWorkItems();
          const { created, skipped, updated } = await taskStore.saveIncomingWorkItems(items, client);
          return {
            content: [
              {
                type: 'text',
                text: `✅ 同步成功！从 PingCode 共检索到 ${items.length} 项，新建本地待办 ${created} 项，更新 ${updated} 项，保留已有任务 ${skipped} 项。`,
              },
            ],
          };
        }

        case 'pingcode_list_tasks': {
          const statusFilter = (args.status as string) || 'all';
          let tasks = taskStore.getAllTasks();
          if (statusFilter !== 'all') {
            tasks = tasks.filter(t => t.status === statusFilter);
          }

          const summary = tasks.map(t => ({
            identifier: t.identifier,
            title: t.title,
            type: t.type,
            status: t.status,
            priority: t.priority,
            pingcodeState: t.pingcodeStateName,
            filePath: t.relativePath,
          }));

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(summary, null, 2),
              },
            ],
          };
        }

        case 'pingcode_get_task_detail': {
          const taskId = args.taskId as string;
          const found = taskStore.findTask(taskId);
          if (!found) {
            throw new Error(`未找到任务: ${taskId}`);
          }
          const content = fs.readFileSync(found.fullPath, 'utf-8');
          return {
            content: [
              {
                type: 'text',
                text: content,
              },
            ],
          };
        }

        case 'pingcode_start_task': {
          const taskId = args.taskId as string;
          const updated = taskStore.transitionTask(taskId, 'in_progress');
          const content = fs.readFileSync(updated.filePath, 'utf-8');
          return {
            content: [
              {
                type: 'text',
                text: `🚀 任务 [${updated.identifier}] 已成功流转为【进行中 (in_progress)】！\n文件路径: ${updated.relativePath}\n\n=== 任务需求与验收要求 ===\n${content}`,
              },
            ],
          };
        }

        case 'pingcode_complete_task': {
          const taskId = args.taskId as string;
          const syncToPingCode = args.syncToPingCode !== false;
          const updated = taskStore.transitionTask(taskId, 'completed');

          let pingcodeMsg = '';
          if (syncToPingCode || config.workflow.autoStatusTransition) {
            const targetState = config.workflow.completedTargetStatus || '待部署';
            const ok = await client.updateWorkItemState(updated.id, targetState);
            pingcodeMsg = ok ? `\n📡 PingCode 状态已同步更新为: 【${targetState}】` : `\n⚠️ PingCode 状态回写失败`;
          }

          return {
            content: [
              {
                type: 'text',
                text: `🎉 任务 [${updated.identifier}] 已成功交付并流转为【已完成/待部署 (completed)】！${pingcodeMsg}`,
              },
            ],
          };
        }

        case 'pingcode_rollback_task': {
          const taskId = args.taskId as string;
          const targetStatus = args.targetStatus as TaskWorkflowStatus | undefined;

          const found = taskStore.findTask(taskId);
          if (!found) throw new Error(`未找到任务: ${taskId}`);

          const rollbackMap: Record<TaskWorkflowStatus, TaskWorkflowStatus> = {
            in_progress: 'pending',
            completed: 'in_progress',
            archived: 'completed',
            pending: 'pending',
          };

          const target = targetStatus || rollbackMap[found.task.status];
          const updated = taskStore.transitionTask(taskId, target);

          return {
            content: [
              {
                type: 'text',
                text: `↩️ 任务 [${updated.identifier}] 已成功回退至【${target}】状态！`,
              },
            ],
          };
        }

        case 'pingcode_generate_release_notes': {
          const version = (args.version as string) || 'v1.0.0';
          const archive = !!args.archive;
          const draft = releaseGen.generateDraft(version);

          let archiveMsg = '';
          if (archive) {
            const res = releaseGen.archiveCompletedTasks();
            archiveMsg = `\n📦 已同时将 ${res.archivedCount} 项任务归档至 archived 目录。`;
          }

          return {
            content: [
              {
                type: 'text',
                text: `${draft.markdownContent}${archiveMsg}`,
              },
            ],
          };
        }

        case 'pingcode_get_git_info': {
          const taskId = args.taskId as string;
          const found = taskStore.findTask(taskId);
          if (!found) {
            throw new Error(`未找到任务: ${taskId}`);
          }
          const gitInfo = GitHelper.getGitInfo(found.task);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(gitInfo, null, 2),
              },
            ],
          };
        }

        default:
          throw new Error(`未知工具: ${name}`);

      }
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `执行失败: ${(err as Error).message}`,
          },
        ],
      };
    }
  });

  // ==================== 2. 注册 Resources 资源流 ====================
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: 'pingcode://tasks/pending',
          name: '待开发任务列表 (Pending Tasks)',
          description: '所有已同步到本地但尚未开始开发的任务 Markdown 概览',
          mimeType: 'text/markdown',
        },
        {
          uri: 'pingcode://tasks/in_progress',
          name: '开发中任务列表 (In Progress Tasks)',
          description: '当前正在本地开发进行中的任务 Markdown 概览',
          mimeType: 'text/markdown',
        },
        {
          uri: 'pingcode://tasks/completed',
          name: '待部署已交付任务列表 (Completed Tasks)',
          description: '当前已完成编码并等待发版上线的任务清单',
          mimeType: 'text/markdown',
        },
        {
          uri: 'pingcode://tasks/all',
          name: '全部本地任务汇总 (All Local Tasks)',
          description: '本地任务池所有状态的任务全景概览',
          mimeType: 'application/json',
        },
      ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params;
    const { taskStore } = getContext();

    if (uri === 'pingcode://tasks/all') {
      const tasks = taskStore.getAllTasks();
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(tasks, null, 2),
          },
        ],
      };
    }

    const matchStatus = uri.match(/^pingcode:\/\/tasks\/(pending|in_progress|completed|archived)$/);
    if (matchStatus) {
      const status = matchStatus[1] as TaskWorkflowStatus;
      const tasks = taskStore.getAllTasks().filter(t => t.status === status);
      const text = tasks.length === 0
        ? `（当前没有处于 ${status} 状态的任务）`
        : tasks.map(t => `- **[${t.identifier}] ${t.title}** (${t.type}, 优先级: ${t.priority})\n  文件: \`${t.relativePath}\``).join('\n\n');

      return {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: `# PingCode 任务列表 [${status}]\n\n${text}`,
          },
        ],
      };
    }

    // 匹配单个任务 pingcode://tasks/{id}
    const matchTask = uri.match(/^pingcode:\/\/tasks\/(.+)$/);
    if (matchTask) {
      const taskId = matchTask[1];
      const found = taskStore.findTask(taskId);
      if (found) {
        const content = fs.readFileSync(found.fullPath, 'utf-8');
        return {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: content,
            },
          ],
        };
      }
    }

    throw new Error(`未找到资源: ${uri}`);
  });

  // ==================== 3. 注册 Prompts 智能体工作流模版 ====================
  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
      prompts: [
        {
          name: 'pingcode_dev_workflow',
          description: '针对指定 PingCode 任务启动 5 步自驱研发循环 (分析 -> 编码 -> 测试 -> 验证 -> 交付)',
          arguments: [
            {
              name: 'taskId',
              description: 'PingCode 任务 Identifier (例如 DEV-101)',
              required: true,
            },
          ],
        },
        {
          name: 'pingcode_release_summary',
          description: '汇总当前全部待部署任务，起草并生成结构化 Release Notes 发版说明',
          arguments: [
            {
              name: 'version',
              description: '待发版的版本号 (默认 v1.0.0)',
              required: false,
            },
          ],
        },
      ],
    };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const { taskStore, releaseGen } = getContext();

    if (name === 'pingcode_dev_workflow') {
      const taskId = (args.taskId as string) || '';
      const found = taskId ? taskStore.findTask(taskId) : null;
      const taskDetail = found ? fs.readFileSync(found.fullPath, 'utf-8') : `（请自行使用 pingcode_get_task_detail 获取 ${taskId}）`;

      return {
        description: `PingCode 任务 [${taskId || '未指定'}] 5 步自驱研发提示词`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `你是一名具备高工程素养的资深全栈研发工程师。请针对以下 PingCode 任务自主开展研发与交付闭环：

=== 任务详情与背景 ===
${taskDetail}

=== 你的执行规范 (5 步自驱研发法) ===
1. 【深入分析】: 首先阅读相关业务代码与调用链，明确最小侵入修改方案；
2. 【领取任务】: 使用工具 \`pingcode_start_task\` 将任务标记为进行中；
3. 【精准实现】: 严格遵从既有代码规范与 TypeScript 类型约定，编写整洁、健壮的代码；
4. 【单元测试】: 编写单元测试覆盖核心路径与异常分支，并本地运行测试，确保 100% 绿灯通过；
5. 【验证交付】: 验证无误后调用 \`pingcode_complete_task\` 交付任务并同步回写平台。

现在，请开始第 1 步并向我汇报你的分析结论！`,
            },
          },
        ],
      };
    }

    if (name === 'pingcode_release_summary') {
      const version = (args.version as string) || 'v1.0.0';
      const draft = releaseGen.generateDraft(version);

      return {
        description: `PingCode 版本 [${version}] 发版日志总结`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `请审阅并优化以下根据本地待部署任务自动生成的 Release Notes 发版草案：

${draft.markdownContent}

请检查：
1. 需求与缺陷分类是否清晰恰当；
2. 是否有漏掉的重大变更；
3. 语言是否简洁专业、适合团队发版周知。`,
            },
          },
        ],
      };
    }

    throw new Error(`未找到 Prompt: ${name}`);
  });

  return server;
}

// 独立 CLI 启动入口
async function main() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[PingCode MCP Server] 运行中 (stdio: Tools, Resources, Prompts 已就绪)');
}

if (process.argv[1] && process.argv[1].endsWith('pingcode-mcp.js')) {
  main().catch(err => {
    console.error('[PingCode MCP Server Error]', err);
    process.exit(1);
  });
}
