import { LocalTask, PingCodeWorkItem } from './types.js';

export interface GitInfo {
  branchType: string;
  branchName: string;
  commitType: string;
  scope: string;
  commitMessage: string;
  checkoutCommand: string;
  commitCommand: string;
}

export class GitHelper {
  /**
   * 生成规范的 slug
   */
  public static generateSlug(title: string): string {
    if (!title) return 'task';
    const clean = title
      .replace(/[【】\[\]（）()、，。！？:：_]/g, ' ')
      .trim();

    const tokens = clean.split(/\s+/).filter(Boolean);
    const slug = tokens
      .slice(0, 4)
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, '')
      .replace(/-+/g, '-');

    return slug || 'task';
  }

  /**
   * 生成 Git 分支名与 Conventional Commit 信息
   */
  public static getGitInfo(task: PingCodeWorkItem | LocalTask): GitInfo {
    const rawType = (task.type || 'task').toLowerCase();
    const identifier = task.identifier || 'DEV-TASK';
    const title = task.title || identifier;

    let branchType = 'feat';
    let commitType = 'feat';

    if (rawType.includes('bug') || rawType.includes('defect') || rawType.includes('缺陷')) {
      branchType = 'fix';
      commitType = 'fix';
    } else if (rawType.includes('story') || rawType.includes('需求') || rawType.includes('feature')) {
      branchType = 'feat';
      commitType = 'feat';
    } else if (rawType.includes('refactor') || rawType.includes('重构')) {
      branchType = 'refactor';
      commitType = 'refactor';
    } else {
      branchType = 'chore';
      commitType = 'chore';
    }

    let scope = 'core';
    const projName = ('projectName' in task ? task.projectName : task.project?.name) || '';
    const tagMatch = title.match(/[【\[]([^】\]]+)[】\]]/);
    if (tagMatch && tagMatch[1]) {
      const parsedScope = tagMatch[1].trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]/g, '');
      if (parsedScope) scope = parsedScope;
    } else if (projName) {
      const parsedScope = projName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]/g, '');
      if (parsedScope) scope = parsedScope;
    }



    const cleanTitle = title.replace(/^[【\[][^】\]]+[】\]]\s*/, '').trim();
    const slug = this.generateSlug(cleanTitle);
    const branchName = `${branchType}/${identifier}-${slug}`;

    const commitMessage = `${commitType}(${scope}): [${identifier}] ${cleanTitle}`;
    const checkoutCommand = `git checkout -b ${branchName}`;
    const commitCommand = `git commit -m "${commitMessage.replace(/"/g, '\\"')}"`;

    return {
      branchType,
      branchName,
      commitType,
      scope,
      commitMessage,
      checkoutCommand,
      commitCommand,
    };
  }
}
