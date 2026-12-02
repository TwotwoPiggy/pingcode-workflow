import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { ConfigManager, DEFAULT_CONFIG } from '../src/core/config.js';

describe('ConfigManager', () => {
  const testConfigPath = path.resolve(process.cwd(), './.test_config_' + Date.now() + '.json');

  afterEach(() => {
    if (fs.existsSync(testConfigPath)) {
      try {
        fs.unlinkSync(testConfigPath);
      } catch {}
    }
  });

  it('should load default config and save it if file does not exist', () => {
    const manager = new ConfigManager(testConfigPath);
    const config = manager.getConfig();

    expect(config.port).toBe(3780);
    expect(config.workflow.completedTargetStatus).toBe('待部署');
    expect(config.workflow.maxAttachmentSizeMB).toBe(20);
    expect(config.api.authMode).toBe('client_credentials');
    expect(fs.existsSync(testConfigPath)).toBe(true);
  });

  it('should deep clone config and not mutate DEFAULT_CONFIG', () => {
    const manager = new ConfigManager(testConfigPath);
    const config = manager.getConfig();

    // Mutate nested object
    config.filter.projectIds.push('test-proj-1');
    config.workflow.completedTargetStatus = '自定义状态';

    // Verify DEFAULT_CONFIG remains untouched
    expect(DEFAULT_CONFIG.filter.projectIds.length).toBe(0);
    expect(DEFAULT_CONFIG.workflow.completedTargetStatus).toBe('待部署');

    // Verify a fresh getConfig call is also protected
    const freshConfig = manager.getConfig();
    expect(freshConfig.filter.projectIds.length).toBe(0);
  });

  it('should save and reload modified configuration', () => {
    const manager = new ConfigManager(testConfigPath);
    manager.saveConfig({
      port: 8080,
      mockMode: true,
      workflow: {
        taskDir: './custom_tasks',
        completedTargetStatus: '已交付',
        autoStatusTransition: true,
        openInVsCodeOnStart: false,
      },
    });

    const reloaded = manager.loadConfig();
    expect(reloaded.port).toBe(8080);
    expect(reloaded.mockMode).toBe(true);
    expect(reloaded.workflow.completedTargetStatus).toBe('已交付');
  });

  it('should clamp invalid port numbers', () => {
    const manager = new ConfigManager(testConfigPath);
    manager.saveConfig({ port: 999999 });
    const config = manager.getConfig();
    expect(config.port).toBe(3780);
  });

  it('should save and restore authorization_code auth mode', () => {
    const manager = new ConfigManager(testConfigPath);
    manager.saveConfig({
      api: {
        authMode: 'authorization_code',
        username: 'testuser',
        password: 'testpass',
      },
    });

    const config = manager.getConfig();
    expect(config.api.authMode).toBe('authorization_code');
    expect(config.api.username).toBe('testuser');
    expect(config.api.password).toBe('testpass');
  });
});
