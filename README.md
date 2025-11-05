# kubectl MCP Server

A Model Context Protocol (MCP) server that provides read-only access to Kubernetes clusters via `kubectl`, with explicit blocking of Secrets access.

## Features

- **Read-only operations**: Only safe, read-only kubectl verbs are allowed
- **Secrets blocked**: Explicit blocking of any access to Kubernetes Secrets
- **Shell-safe**: No shell metacharacters allowed, preventing command injection
- **Configurable**: Support for configuration files and environment variables
- **Graceful shutdown**: Properly handles SIGINT/SIGTERM signals

## Installation

```bash
npm install
```

## Usage

### As HTTP MCP Server

The server runs as an HTTP server and can be accessed over the network:

```bash
node index.js
```

By default, the server listens on `http://0.0.0.0:3005`

### Configuration

Configuration can be provided via:

1. **Configuration file** (checked in order):
   - Path specified in `KUBECTL_MCP_CONFIG` environment variable
   - `./kubectl-mcp.json` in current directory
   - `~/.kubectl-mcp.json` in home directory

2. **Environment variables**:
   - `KUBECTL_PATH` - Path to kubectl binary (default: `kubectl`)
   - `KUBECTL_MCP_LOG_LEVEL` - Log level: debug, info, warn, error, silent (default: `info`)
   - `KUBECTL_MCP_CONFIG` - Path to config file
   - `PORT` - HTTP server port (default: `3005`)
   - `HOST` - HTTP server host (default: `0.0.0.0`)

Example `kubectl-mcp.json`:

```json
{
  "kubectlPath": "kubectl",
  "logLevel": "info",
  "port": 3005,
  "host": "0.0.0.0",
  "additionalResources": [],
  "additionalFlags": []
}
```

### With MCP Clients (Network Access)

The server exposes the following HTTP endpoints:

- **POST `/mcp`** - Main MCP protocol endpoint
- **GET `/health`** - Health check endpoint
- **GET `/sse`** - Server-Sent Events endpoint for streaming

To connect from an MCP client over the network:

```javascript
// Example connection
const mcpEndpoint = 'http://your-server-ip:3005/mcp';

// To list tools
const response = await fetch(mcpEndpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: {}
  })
});

// To call kubectl tool
const response = await fetch(mcpEndpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'kubectl',
      arguments: {
        command: 'get pods -n default'
      }
    }
  })
});
```

## Available Tools

### `kubectl`

Execute read-only kubectl commands.

**Input:**
- `command` (string): The kubectl command as a string (e.g., `"get pods -n default"`)
- OR `args` (array): The kubectl command as an array (e.g., `["get", "pods", "-n", "default"]`)

**Example:**
```json
{
  "name": "kubectl",
  "arguments": {
    "command": "get pods -n kube-system"
  }
}
```

### `kubectl_status`

Get status information about the kubectl proxy server.

**Example:**
```json
{
  "name": "kubectl_status",
  "arguments": {}
}
```

## Security Policy

### Allowed Verbs

- `get` - Get resources
- `describe` - Describe resources
- `logs` - View container logs
- `top` - Show resource usage
- `api-resources` - List API resources
- `api-versions` - List API versions
- `cluster-info` - Display cluster information
- `version` - Show kubectl and Kubernetes version
- `config view` - View kubeconfig (only the view subcommand)

### Blocked Resources

- `secrets` / `secret` - Explicitly blocked
- Any resource containing "secret" in the name

### Allowed Resources

**Core Namespaced:**
- pods, deployments, statefulsets, daemonsets, jobs, cronjobs
- services, endpoints, replicasets, configmaps
- serviceaccounts, poddisruptionbudgets, networkpolicies
- leases, events, persistentvolumeclaims

**Core Cluster-scoped:**
- nodes, namespaces, componentstatuses

**Custom Resources (CRDs):**
- Traefik: ingressroutes, middlewares, serverstransports
- Cert-manager: certificates, issuers, clusterissuers, orders, challenges
- Calico: ippools, bgppeers, bgpconfigurations, felixconfigurations, blockaffinities
- Custom: endpointalias (extend as needed)

### Allowed Flags

Common read-only flags are allowed:
- Output: `-o`, `--output`
- Selectors: `-l`, `--selector`, `--field-selector`
- Namespace: `-n`, `--namespace`, `-A`, `--all-namespaces`
- Watch: `-w`, `--watch`
- Display: `--show-labels`, `--show-kind`, `--no-headers`
- Logs: `--tail`, `--since`, `--follow`, `-f`, `--previous`, `--timestamps`
- Container: `-c`, `--container`
- Other: `--context`, `--kubeconfig`, `--sort-by`, etc.

### Denied Flags

Any flags that could enable mutation or dangerous operations:
- `--force`, `--grace-period`, `--cascade`
- `--dry-run`, `--field-manager`, `--overwrite`
- `--patch`, `--prune`, `--filename`, `--from-file`
- `--save-config`, `--record`

### Additional Protections

- No shell metacharacters allowed (`|`, `;`, `&`, backticks, `>`, etc.)
- No glob patterns
- Commands are executed directly via spawn, not through a shell
- All commands execute from the launch directory with launch environment

## Example Commands

### Valid Commands

```bash
# Get all pods in default namespace
kubectl get pods

# Get deployments with labels
kubectl get deployments -l app=nginx -n production

# Describe a specific node
kubectl describe node worker-1

# View logs with tail
kubectl logs my-pod -n default --tail=100 -f

# Get resource usage
kubectl top nodes

# List API resources
kubectl api-resources

# View cluster info
kubectl cluster-info

# Get services across all namespaces
kubectl get svc -A

# Describe a certificate
kubectl describe certificate my-cert -n cert-manager
```

### Rejected Commands

```bash
# Blocked: mutation verb
kubectl delete pod my-pod

# Blocked: accessing secrets
kubectl get secrets

# Blocked: applying changes
kubectl apply -f config.yaml

# Blocked: shell metacharacters
kubectl get pods | grep nginx

# Blocked: dangerous flag
kubectl get pods --force
```

## Development

### Project Structure

```
cluster-info-mcp/
├── index.js           # Main MCP server
├── validator.js       # Command validation logic
├── executor.js        # kubectl command execution
├── config.js          # Configuration management
├── package.json       # Node.js dependencies
└── README.md         # This file
```

### Logging

Set log level via environment variable or config file:

```bash
KUBECTL_MCP_LOG_LEVEL=debug node index.js
```

Logs are written to stderr to avoid interfering with stdio protocol.

## Troubleshooting

### kubectl not found

Ensure kubectl is in your PATH or set the KUBECTL_PATH environment variable:

```bash
export KUBECTL_PATH=/usr/local/bin/kubectl
node index.js
```

### Permission denied

Ensure the script is executable:

```bash
chmod +x index.js
```

### Connection issues

Check that your kubeconfig is properly configured:

```bash
kubectl config view
kubectl cluster-info
```

## License

MIT

