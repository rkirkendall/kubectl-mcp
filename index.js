#!/usr/bin/env node

/**
 * MCP Kubectl Proxy Server (HTTP)
 * Read-only kubectl access with secrets blocked
 */

import express from 'express';
import cors from 'cors';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { normalizeArgs, validateCommand } from './validator.js';
import { executeKubectl, checkKubectlAvailable } from './executor.js';
import { loadConfig, getLogLevel } from './config.js';

// Capture launch directory
const launchDir = process.cwd();

// Load configuration
const config = loadConfig();
const logLevel = getLogLevel(config.logLevel);

// Server state
let lastCommandResult = null;
let runningCommands = new Set();
let isShuttingDown = false;

/**
 * Logger
 */
function log(level, ...args) {
  const levels = { debug: 4, info: 3, warn: 2, error: 1 };
  if (levels[level] <= logLevel) {
    console.error(`[${level.toUpperCase()}]`, ...args);
  }
}

/**
 * Create and configure MCP server
 */
const mcpServer = new Server(
  {
    name: 'kubectl-mcp-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

/**
 * List available tools
 */
mcpServer.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'kubectl',
        description: 'Execute read-only kubectl commands. Secrets access is blocked. Supported verbs: get, describe, logs, top, api-resources, api-versions, cluster-info, version, config view.',
        inputSchema: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
              description: 'The kubectl command to execute (e.g., "get pods -n default")',
            },
            args: {
              type: 'array',
              items: { type: 'string' },
              description: 'Alternative: provide command as array of arguments (e.g., ["get", "pods", "-n", "default"])',
            },
          },
          oneOf: [
            { required: ['command'] },
            { required: ['args'] },
          ],
        },
      },
      {
        name: 'kubectl_status',
        description: 'Get status information about the kubectl proxy server, including the last command result.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
    ],
  };
});

/**
 * Handle tool execution
 */
mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  
  try {
    if (name === 'kubectl_status') {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              launchDir,
              kubectlPath: config.kubectlPath,
              lastCommand: lastCommandResult,
              runningCommands: runningCommands.size,
              isShuttingDown,
            }, null, 2),
          },
        ],
      };
    }
    
    if (name === 'kubectl') {
      if (isShuttingDown) {
        throw new Error('Server is shutting down, not accepting new commands');
      }
      
      // Get command input
      let commandInput;
      if (args.command) {
        commandInput = args.command;
      } else if (args.args) {
        commandInput = args.args;
      } else {
        throw new Error('Either "command" or "args" must be provided');
      }
      
      // Normalize arguments
      log('debug', 'Raw command input:', commandInput);
      const normalizedArgs = normalizeArgs(commandInput);
      log('debug', 'Normalized args:', normalizedArgs);
      
      // Validate command
      const validation = validateCommand(normalizedArgs);
      if (!validation.valid) {
        log('warn', 'Command validation failed:', validation.error);
        return {
          content: [
            {
              type: 'text',
              text: `Command rejected: ${validation.error}`,
            },
          ],
          isError: true,
        };
      }
      
      log('info', 'Executing kubectl command:', normalizedArgs.join(' '));
      
      // Track running command
      const commandId = Date.now();
      runningCommands.add(commandId);
      
      try {
        // Execute command
        const result = await executeKubectl(normalizedArgs, launchDir, config.kubectlPath);
        
        // Store last result
        lastCommandResult = {
          command: normalizedArgs.join(' '),
          timestamp: new Date().toISOString(),
          exitCode: result.exitCode,
          success: result.exitCode === 0,
        };
        
        log('info', 'Command completed with exit code:', result.exitCode);
        
        // Return result
        const output = result.stdout || result.stderr;
        return {
          content: [
            {
              type: 'text',
              text: output || '(no output)',
            },
          ],
          isError: result.exitCode !== 0,
        };
      } finally {
        runningCommands.delete(commandId);
      }
    }
    
    throw new Error(`Unknown tool: ${name}`);
  } catch (error) {
    log('error', 'Error executing tool:', error.message);
    return {
      content: [
        {
          type: 'text',
          text: `Error: ${error.message}`,
        },
      ],
      isError: true,
    };
  }
});

/**
 * Create Express HTTP server
 */
const app = express();

// Enable CORS for network access
app.use(cors());

// Parse JSON bodies
app.use(express.json());

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    launchDir,
    isShuttingDown,
    runningCommands: runningCommands.size,
  });
});

// MCP endpoint - handles MCP protocol over HTTP
app.post('/mcp', async (req, res) => {
  try {
    const request = req.body;
    
    // Route to appropriate handler based on request method
    if (request.method === 'tools/list') {
      const result = {
        tools: [
          {
            name: 'kubectl',
            description: 'Execute read-only kubectl commands. Secrets access is blocked. Supported verbs: get, describe, logs, top, api-resources, api-versions, cluster-info, version, config view.',
            inputSchema: {
              type: 'object',
              properties: {
                command: {
                  type: 'string',
                  description: 'The kubectl command to execute (e.g., "get pods -n default")',
                },
                args: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Alternative: provide command as array of arguments (e.g., ["get", "pods", "-n", "default"])',
                },
              },
            },
          },
          {
            name: 'kubectl_status',
            description: 'Get status information about the kubectl proxy server, including the last command result.',
            inputSchema: {
              type: 'object',
              properties: {},
            },
          },
        ],
      };
      res.json(result);
    } else if (request.method === 'tools/call') {
      const { name, arguments: args } = request.params;
      
      if (name === 'kubectl_status') {
        res.json({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                launchDir,
                kubectlPath: config.kubectlPath,
                lastCommand: lastCommandResult,
                runningCommands: runningCommands.size,
                isShuttingDown,
              }, null, 2),
            },
          ],
        });
      } else if (name === 'kubectl') {
        if (isShuttingDown) {
          throw new Error('Server is shutting down, not accepting new commands');
        }
        
        // Get command input
        let commandInput;
        if (args.command) {
          commandInput = args.command;
        } else if (args.args) {
          commandInput = args.args;
        } else {
          throw new Error('Either "command" or "args" must be provided');
        }
        
        // Normalize arguments
        log('debug', 'Raw command input:', commandInput);
        const normalizedArgs = normalizeArgs(commandInput);
        log('debug', 'Normalized args:', normalizedArgs);
        
        // Validate command
        const validation = validateCommand(normalizedArgs);
        if (!validation.valid) {
          log('warn', 'Command validation failed:', validation.error);
          res.json({
            content: [
              {
                type: 'text',
                text: `Command rejected: ${validation.error}`,
              },
            ],
            isError: true,
          });
          return;
        }
        
        log('info', 'Executing kubectl command:', normalizedArgs.join(' '));
        
        // Track running command
        const commandId = Date.now();
        runningCommands.add(commandId);
        
        try {
          // Execute command
          const result = await executeKubectl(normalizedArgs, launchDir, config.kubectlPath);
          
          // Store last result
          lastCommandResult = {
            command: normalizedArgs.join(' '),
            timestamp: new Date().toISOString(),
            exitCode: result.exitCode,
            success: result.exitCode === 0,
          };
          
          log('info', 'Command completed with exit code:', result.exitCode);
          
          // Return result
          const output = result.stdout || result.stderr;
          res.json({
            content: [
              {
                type: 'text',
                text: output || '(no output)',
              },
            ],
            isError: result.exitCode !== 0,
          });
        } finally {
          runningCommands.delete(commandId);
        }
      } else {
        throw new Error(`Unknown tool: ${name}`);
      }
    } else {
      res.status(400).json({
        error: 'Unknown method',
        method: request.method,
      });
    }
  } catch (error) {
    log('error', 'Error handling MCP request:', error.message);
    res.status(500).json({
      error: error.message,
    });
  }
});

// SSE endpoint for streaming (MCP protocol support)
app.get('/sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  
  // Send initial connection message
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
  
  // Keep connection alive
  const keepAlive = setInterval(() => {
    res.write(`: keepalive\n\n`);
  }, 30000);
  
  req.on('close', () => {
    clearInterval(keepAlive);
  });
});

/**
 * Graceful shutdown handler
 */
async function shutdown(signal) {
  log('info', `Received ${signal}, shutting down gracefully...`);
  isShuttingDown = true;
  
  // Wait for running commands to complete (with timeout)
  const maxWait = 30000; // 30 seconds
  const startTime = Date.now();
  
  while (runningCommands.size > 0 && (Date.now() - startTime) < maxWait) {
    log('info', `Waiting for ${runningCommands.size} running command(s) to complete...`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  
  if (runningCommands.size > 0) {
    log('warn', `Forcing shutdown with ${runningCommands.size} command(s) still running`);
  }
  
  log('info', 'Shutdown complete');
  process.exit(0);
}

// Register signal handlers
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

/**
 * Start server
 */
async function main() {
  log('info', 'Starting kubectl MCP HTTP server...');
  log('info', 'Launch directory:', launchDir);
  log('info', 'kubectl path:', config.kubectlPath);
  
  // Check kubectl availability
  const kubectlAvailable = await checkKubectlAvailable(config.kubectlPath);
  if (!kubectlAvailable) {
    log('error', 'kubectl is not available or not accessible at:', config.kubectlPath);
    log('error', 'Please ensure kubectl is installed and in PATH, or set KUBECTL_PATH environment variable');
    process.exit(1);
  }
  
  log('info', 'kubectl is available');
  
  // Start HTTP server
  app.listen(config.port, config.host, () => {
    log('info', `Server listening on http://${config.host}:${config.port}`);
    log('info', `MCP endpoint: http://${config.host}:${config.port}/mcp`);
    log('info', `Health check: http://${config.host}:${config.port}/health`);
    log('info', 'Server is ready to accept connections');
  });
}

main().catch((error) => {
  log('error', 'Fatal error:', error);
  process.exit(1);
});
