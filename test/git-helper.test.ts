import { describe, it, expect } from 'vitest';
import { GitHelper } from '../src/core/git-helper.js';
import { PingCodeWorkItem } from '../src/core/types.js';

describe('GitHelper 智能 Git 分支与 Commit 规范生成测试', () => {
  it('应该为 Bug 类型任务生成 fix/ 分支与 fix() commit 消息', () => {
    const bugTask: PingCodeWorkItem = {
      id: 'b1',
      identifier: 'DEV-101',
      title: '【用户认证】修复 OAuth2 回调中 Token 刷新偶发超时问题',
      type: 'bug',
      state: { id: 's1', name: '待办' },
    };

    const gitInfo = GitHelper.getGitInfo(bugTask);
    expect(gitInfo.branchType).toBe('fix');
    expect(gitInfo.commitType).toBe('fix');
    expect(gitInfo.branchName).toContain('fix/DEV-101-');
    expect(gitInfo.scope).toBe('用户认证');
    expect(gitInfo.commitMessage).toBe('fix(用户认证): [DEV-101] 修复 OAuth2 回调中 Token 刷新偶发超时问题');
    expect(gitInfo.checkoutCommand).toContain('git checkout -b fix/DEV-101-');
    expect(gitInfo.commitCommand).toBe('git commit -m "fix(用户认证): [DEV-101] 修复 OAuth2 回调中 Token 刷新偶发超时问题"');
  });

  it('应该为 Story 类型任务生成 feat/ 分支与 feat() commit 消息', () => {
    const storyTask: PingCodeWorkItem = {
      id: 's1',
      identifier: 'DEV-102',
      title: '【订单中心】支持根据自定义状态聚合查询订单列表',
      type: 'story',
      state: { id: 's1', name: '待办' },
    };

    const gitInfo = GitHelper.getGitInfo(storyTask);
    expect(gitInfo.branchType).toBe('feat');
    expect(gitInfo.commitType).toBe('feat');
    expect(gitInfo.branchName).toContain('feat/DEV-102-');
    expect(gitInfo.scope).toBe('订单中心');
    expect(gitInfo.commitMessage).toContain('feat(订单中心): [DEV-102]');
  });

  it('应该为普通 Task 类型生成 chore/ 分支', () => {
    const task: PingCodeWorkItem = {
      id: 't1',
      identifier: 'DEV-103',
      title: '升级项目依赖至最新稳定版',
      type: 'task',
      projectName: 'DevOps',
      state: { id: 's1', name: '待办' },
    };

    const gitInfo = GitHelper.getGitInfo(task);
    expect(gitInfo.branchType).toBe('chore');
    expect(gitInfo.commitType).toBe('chore');
    expect(gitInfo.scope).toBe('devops');
  });
});
