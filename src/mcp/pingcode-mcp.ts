#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import fs from 'fs';
import { ConfigManager } from '../core/config.js';
import { PingCodeClient } from '../core/pingcode-api.js';
import { TaskStore } from '../core/task-store.js';
import { MarkdownEngine } from '../core/markdown-engine.js';
import { ReleaseNotesGenerator } from '../core/release-notes.js';
import { TaskWorkflowStatus } from '../core/types.js';

const configManager = new ConfigManager();
const config = configManager.getConfig();
const client = new PingCodeClient(config);
const markdownEngine = new MarkdownEngine();
const taskStore = new TaskStore(config, markdownEngine);
const releaseGen = new ReleaseNotesGenerator(taskStore);

const server = new Server(
  {
    name: 'pingcode-devhub-mcp',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// 注册工具列表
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
    ],
  };
});

// 处理工具调用
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {
    switch (name) {
      case 'pingcode_sync': {
        const items = await client.searchWorkItems();
        const { created, skipped } = taskStore.saveIncomingWorkItems(items);
        return {
          content: [
            {
              type: 'text',
              text: `✅ 同步成功！从 PingCode 共检索到 ${items.length} 项，新建本地待办 ${created} 项，保留已有任务 ${skipped} 项。`,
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

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[PingCode MCP Server] 运行中 (stdio)');
}

main().catch(err => {
  console.error('[PingCode MCP Server Error]', err);
  process.exit(1);
});
