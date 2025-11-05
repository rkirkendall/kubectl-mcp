/**
 * Configuration management
 */

import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const DEFAULT_CONFIG = {
  kubectlPath: 'kubectl',
  logLevel: 'info',
  port: 3005,
  host: '0.0.0.0',
  additionalResources: [],
  additionalFlags: []
};

/**
 * Load configuration from file and environment
 * @returns {Object} merged configuration
 */
export function loadConfig() {
  let config = { ...DEFAULT_CONFIG };
  
  // Try to load from config file
  const configPaths = [
    process.env.KUBECTL_MCP_CONFIG,
    join(process.cwd(), 'kubectl-mcp.json'),
    join(process.env.HOME || '', '.kubectl-mcp.json')
  ].filter(Boolean);
  
  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const fileConfig = JSON.parse(readFileSync(configPath, 'utf-8'));
        config = { ...config, ...fileConfig };
        break;
      } catch (error) {
        console.error(`Failed to load config from ${configPath}:`, error.message);
      }
    }
  }
  
  // Override with environment variables
  if (process.env.KUBECTL_PATH) {
    config.kubectlPath = process.env.KUBECTL_PATH;
  }
  
  if (process.env.KUBECTL_MCP_LOG_LEVEL) {
    config.logLevel = process.env.KUBECTL_MCP_LOG_LEVEL;
  }
  
  if (process.env.PORT) {
    config.port = parseInt(process.env.PORT, 10);
  }
  
  if (process.env.HOST) {
    config.host = process.env.HOST;
  }
  
  return config;
}

/**
 * Get log level
 * @param {string} level - configured log level
 * @returns {number} numeric log level
 */
export function getLogLevel(level) {
  const levels = {
    debug: 4,
    info: 3,
    warn: 2,
    error: 1,
    silent: 0
  };
  
  return levels[level] || levels.info;
}

