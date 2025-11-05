/**
 * Validation policy for kubectl commands
 */

// Allowed kubectl verbs (read-only operations)
const ALLOWED_VERBS = new Set([
  'get',
  'describe',
  'logs',
  'top',
  'api-resources',
  'api-versions',
  'cluster-info',
  'version',
  'config'
]);

// Allowed resource types (including short names)
const ALLOWED_RESOURCES = new Set([
  // Core namespaced resources
  'pods', 'po', 'pod',
  'pods/log',
  'deployments', 'deploy',
  'statefulsets', 'sts',
  'daemonsets', 'ds',
  'jobs',
  'cronjobs', 'cj',
  'services', 'svc',
  'endpoints', 'ep',
  'replicasets', 'rs',
  'configmaps', 'cm',
  'serviceaccounts', 'sa',
  'poddisruptionbudgets', 'pdb',
  'networkpolicies', 'netpol',
  'leases',
  'events', 'ev',
  'persistentvolumeclaims', 'pvc',
  
  // Core cluster-scoped
  'nodes', 'no',
  'namespaces', 'ns',
  'componentstatuses', 'cs',
  
  // Traefik CRDs
  'ingressroutes.traefik.containo.us', 'ingressroute',
  'middlewares.traefik.containo.us', 'middleware',
  'serverstransports.traefik.containo.us',
  
  // Cert-manager CRDs
  'certificates.cert-manager.io', 'cert', 'certificate',
  'issuers.cert-manager.io', 'issuer',
  'clusterissuers.cert-manager.io', 'clusterissuer',
  'orders.acme.cert-manager.io', 'order',
  'challenges.acme.cert-manager.io', 'challenge',
  
  // Calico CRDs
  'ippools.crd.projectcalico.org', 'ippool',
  'bgppeers.crd.projectcalico.org', 'bgppeer',
  'bgpconfigurations.crd.projectcalico.org', 'bgpconfig',
  'felixconfigurations.crd.projectcalico.org', 'felixconfig',
  'blockaffinities.crd.projectcalico.org',
  
  // Crafting-specific CRDs (extend as needed)
  'endpointalias',
  
  // Special cases
  'all' // For kubectl get all
]);

// Explicitly blocked resources
const BLOCKED_RESOURCES = new Set([
  'secrets', 'secret'
]);

// Allowed flags (benign read flags)
const ALLOWED_FLAG_PATTERNS = [
  /^-o$/i, /^--output$/i, /^--output=.+$/i,
  /^-l$/i, /^--selector$/i, /^--selector=.+$/i,
  /^--field-selector$/i, /^--field-selector=.+$/i,
  /^-n$/i, /^--namespace$/i, /^--namespace=.+$/i,
  /^-A$/i, /^--all-namespaces$/i,
  /^-w$/i, /^--watch$/i, /^--watch=.+$/i,
  /^--show-managed-fields$/i,
  /^--sort-by$/i, /^--sort-by=.+$/i,
  /^--show-labels$/i,
  /^--show-kind$/i,
  /^--no-headers$/i,
  /^--chunk-size$/i, /^--chunk-size=.+$/i,
  /^--context$/i, /^--context=.+$/i,
  /^--kubeconfig$/i, /^--kubeconfig=.+$/i,
  /^--request-timeout$/i, /^--request-timeout=.+$/i,
  /^--as$/i, /^--as=.+$/i,
  /^--as-group$/i, /^--as-group=.+$/i,
  /^--insecure-skip-tls-verify$/i,
  /^--limit$/i, /^--limit=.+$/i,
  /^--previous$/i,
  /^--since$/i, /^--since=.+$/i,
  /^--since-time$/i, /^--since-time=.+$/i,
  /^--tail$/i, /^--tail=.+$/i,
  /^--timestamps$/i,
  /^-f$/i, /^--follow$/i,
  /^-c$/i, /^--container$/i, /^--container=.+$/i,
  /^--prefix$/i,
  /^--all-containers$/i,
  /^-v$/i, /^--v=\d+$/i,
  /^--ignore-not-found$/i
];

// Denied flags (mutation or dangerous flags)
const DENIED_FLAG_PATTERNS = [
  /^--force$/i,
  /^--grace-period$/i, /^--grace-period=.+$/i,
  /^--cascade$/i, /^--cascade=.+$/i,
  /^--timeout=0s$/i,
  /^--dry-run$/i, /^--dry-run=.+$/i,
  /^--field-manager$/i, /^--field-manager=.+$/i,
  /^--overwrite$/i,
  /^--patch$/i,
  /^--prune$/i,
  /^-f$/i, /^--filename$/i, /^--filename=.+$/i,
  /^--from-file$/i, /^--from-file=.+$/i,
  /^--save-config$/i,
  /^--record$/i
];

// Shell metacharacters to block
const SHELL_METACHARACTERS = /[|;&`<>$(){}[\]\\*?~]/;

/**
 * Normalize input into an argument array
 * @param {string|Array} input - kubectl command as string or array
 * @returns {Array} normalized arguments
 */
export function normalizeArgs(input) {
  if (Array.isArray(input)) {
    return input.map(arg => arg.trim()).filter(arg => arg.length > 0);
  }
  
  if (typeof input !== 'string') {
    throw new Error('Input must be a string or array');
  }
  
  // Simple quote-aware splitting
  const args = [];
  let current = '';
  let inQuote = null;
  
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    
    if ((char === '"' || char === "'") && inQuote === null) {
      inQuote = char;
    } else if (char === inQuote) {
      inQuote = null;
    } else if (char === ' ' && inQuote === null) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  
  if (current) {
    args.push(current);
  }
  
  return args.filter(arg => arg.length > 0);
}

/**
 * Validate kubectl command arguments
 * @param {Array} args - normalized argument array
 * @returns {Object} { valid: boolean, error: string|null }
 */
export function validateCommand(args) {
  if (!args || args.length === 0) {
    return { valid: false, error: 'No arguments provided' };
  }
  
  // Check for shell metacharacters
  for (const arg of args) {
    if (SHELL_METACHARACTERS.test(arg)) {
      return { valid: false, error: `Shell metacharacters not allowed: ${arg}` };
    }
  }
  
  // First argument should be a verb or 'config'
  const verb = args[0].toLowerCase();
  
  // Special case for 'config view'
  if (verb === 'config') {
    if (args[1] && args[1].toLowerCase() !== 'view') {
      return { valid: false, error: 'Only "config view" is allowed' };
    }
    return { valid: true, error: null };
  }
  
  // Check if verb is allowed
  if (!ALLOWED_VERBS.has(verb)) {
    return { valid: false, error: `Verb not allowed: ${verb}` };
  }
  
  // For commands that don't require resources (version, cluster-info, api-resources, etc.)
  const noResourceVerbs = ['version', 'cluster-info', 'api-resources', 'api-versions'];
  if (noResourceVerbs.includes(verb)) {
    // Check flags only
    return validateFlags(args.slice(1));
  }
  
  // Find resource type (first non-flag argument after verb)
  let resourceIdx = -1;
  for (let i = 1; i < args.length; i++) {
    if (!args[i].startsWith('-')) {
      resourceIdx = i;
      break;
    }
  }
  
  // Some commands like 'get' can work with resources or flags only
  if (resourceIdx === -1) {
    // No resource specified, might be valid for some verbs
    if (verb === 'top' || verb === 'get' || verb === 'describe') {
      // Check if there's a --help flag or similar
      return validateFlags(args.slice(1));
    }
    return { valid: false, error: 'No resource type specified' };
  }
  
  const resource = args[resourceIdx].toLowerCase();
  
  // Check if resource is blocked
  if (BLOCKED_RESOURCES.has(resource) || resource.includes('secret')) {
    return { valid: false, error: `Access to secrets is blocked: ${resource}` };
  }
  
  // Check if resource is allowed
  const resourceAllowed = ALLOWED_RESOURCES.has(resource) || 
                          resource.includes('.') || // Allow CRDs with dots
                          resource.match(/^[a-z0-9-]+$/); // Allow other potential resources
  
  if (!resourceAllowed) {
    return { valid: false, error: `Resource type not recognized: ${resource}` };
  }
  
  // Validate flags
  const flagsResult = validateFlags(args.slice(resourceIdx + 1));
  if (!flagsResult.valid) {
    return flagsResult;
  }
  
  return { valid: true, error: null };
}

/**
 * Validate command flags
 * @param {Array} flags - array of flag arguments
 * @returns {Object} { valid: boolean, error: string|null }
 */
function validateFlags(flags) {
  for (const flag of flags) {
    if (!flag.startsWith('-')) {
      continue; // Not a flag, might be a value
    }
    
    // Check against denied patterns first
    const denied = DENIED_FLAG_PATTERNS.some(pattern => pattern.test(flag));
    if (denied) {
      return { valid: false, error: `Flag not allowed: ${flag}` };
    }
    
    // Check against allowed patterns
    const allowed = ALLOWED_FLAG_PATTERNS.some(pattern => pattern.test(flag));
    if (!allowed && flag !== '--help' && flag !== '-h') {
      // Allow --help and -h by default
      return { valid: false, error: `Unknown or disallowed flag: ${flag}` };
    }
  }
  
  return { valid: true, error: null };
}

