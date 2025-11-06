#!/usr/bin/env node

/**
 * MCP Kubectl Proxy Server (HTTP)
 * Read-only kubectl access with secrets blocked
 */

import express from 'express';
import cors from 'cors';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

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

// Store transports by session ID
const transports = {};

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
const mcpServer = new McpServer({
  name: 'kubectl-mcp-server',
  version: '1.0.0',
}, {
  capabilities: {
    tools: {},
  },
});

/**
 * kubectl tool - execute read-only kubectl commands
 */
mcpServer.tool(
  'kubectl',
  'Execute read-only kubectl commands. Secrets access is blocked. Supported verbs: get, describe, logs, top, api-resources, api-versions, cluster-info, version, config view.',
  {
    command: {
      type: 'string',
      description: 'The kubectl command to execute (e.g., "get pods -n default")',
      optional: true,
    },
    args: {
      type: 'array',
      items: { type: 'string' },
      description: 'Alternative: provide command as array of arguments (e.g., ["get", "pods", "-n", "default"])',
      optional: true,
    },
  },
  async (params) => {
    try {
      log('info', 'kubectl tool called with params:', JSON.stringify(params));
      
      if (isShuttingDown) {
        throw new Error('Server is shutting down, not accepting new commands');
      }
      
      // Get command input
      let commandInput;
      if (params.command) {
        commandInput = params.command;
        log('debug', 'Using command parameter:', commandInput);
      } else if (params.args) {
        commandInput = params.args;
        log('debug', 'Using args parameter:', commandInput);
      } else {
        log('error', 'No command or args provided. Params received:', JSON.stringify(params));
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
        const errorResponse = {
          content: [
            {
              type: 'text',
              text: `Command rejected: ${validation.error}`,
            },
          ],
          isError: true,
        };
        log('info', 'Returning validation error response');
        return errorResponse;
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
        log('debug', 'Command output length:', output ? output.length : 0);
        
        const response = {
          content: [
            {
              type: 'text',
              text: output || '(no output)',
            },
          ],
          isError: result.exitCode !== 0,
        };
        
        log('info', 'Returning response with isError:', response.isError);
        return response;
      } finally {
        runningCommands.delete(commandId);
      }
    } catch (error) {
      log('error', 'Unhandled error in kubectl tool:', error.message, error.stack);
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
  }
);

/**
 * kubectl_status tool - get server status
 */
mcpServer.tool(
  'kubectl_status',
  'Get status information about the kubectl proxy server, including the last command result.',
  {},
  async () => {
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
);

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

// MCP endpoint - handles both POST (StreamableHTTP) and GET (SSE fallback)
app.post('/sse', async (req, res) => {
  log('info', 'Received POST request to /sse');
  
  try {
    // Check for existing session ID
    const sessionId = req.headers['mcp-session-id'];
    let transport;
    
    if (sessionId && transports[sessionId]) {
      // Reuse existing transport
      log('debug', `Reusing existing transport for session ${sessionId}`);
      transport = transports[sessionId];
    } else if (!sessionId && isInitializeRequest(req.body)) {
      // New initialization request
      log('info', 'Creating new transport for initialization request');
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: sessionId => {
          log('info', `Session initialized with ID: ${sessionId}`);
          transports[sessionId] = transport;
        }
      });
      
      // Connect the transport to the MCP server
      await mcpServer.connect(transport);
      
      // Handle the request - the onsessioninitialized callback will store the transport
      await transport.handleRequest(req, res, req.body);
      return;
    } else {
      // Invalid request - no session ID or not initialization request
      log('error', 'Invalid request: no valid session ID or not initialization request');
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: No valid session ID provided'
        },
        id: null
      });
      return;
    }
    
    // Handle the request with existing transport
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    log('error', 'Error handling MCP request:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: 'Internal server error'
        },
        id: null
      });
    }
  }
});

// GET endpoint for SSE streams (fallback)
app.get('/sse', async (req, res) => {
  log('info', 'Received GET request to /sse (SSE stream)');
  
  const sessionId = req.headers['mcp-session-id'];
  if (!sessionId || !transports[sessionId]) {
    log('error', 'Invalid or missing session ID for SSE stream');
    res.status(400).send('Invalid or missing session ID');
    return;
  }
  
  log('info', `Establishing SSE stream for session ${sessionId}`);
  const transport = transports[sessionId];
  await transport.handleRequest(req, res);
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
  
  // Close all active transports
  for (const sessionId in transports) {
    try {
      log('info', `Closing transport for session ${sessionId}`);
      delete transports[sessionId];
    } catch (error) {
      log('error', `Error closing transport for session ${sessionId}:`, error);
    }
  }
  
  // Close the MCP server
  try {
    await mcpServer.close();
  } catch (error) {
    log('error', 'Error closing MCP server:', error);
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
    log('info', `MCP endpoint (POST/GET): http://${config.host}:${config.port}/sse`);
    log('info', `Health check: http://${config.host}:${config.port}/health`);
    log('info', 'Server is ready to accept MCP connections');
  });
}

main().catch((error) => {
  log('error', 'Fatal error:', error);
  process.exit(1);
});
