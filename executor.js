/**
 * kubectl command executor
 */

import { spawn } from 'child_process';

/**
 * Execute kubectl command
 * @param {Array} args - validated kubectl arguments
 * @param {string} launchDir - directory to execute from
 * @param {string} kubectlPath - path to kubectl binary
 * @returns {Promise<Object>} { stdout, stderr, exitCode }
 */
export function executeKubectl(args, launchDir, kubectlPath = 'kubectl') {
  return new Promise((resolve, reject) => {
    const childProcess = spawn(kubectlPath, args, {
      cwd: launchDir,
      env: process.env,
      stdio: 'pipe'
    });
    
    let stdout = '';
    let stderr = '';
    
    childProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    childProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    childProcess.on('error', (error) => {
      reject(new Error(`Failed to execute kubectl: ${error.message}`));
    });
    
    childProcess.on('close', (exitCode) => {
      resolve({
        stdout: stdout,
        stderr: stderr,
        exitCode: exitCode || 0
      });
    });
  });
}

/**
 * Check if kubectl is available
 * @param {string} kubectlPath - path to kubectl binary
 * @returns {Promise<boolean>}
 */
export async function checkKubectlAvailable(kubectlPath = 'kubectl') {
  try {
    const result = await executeKubectl(['version', '--client'], process.cwd(), kubectlPath);
    return result.exitCode === 0;
  } catch (error) {
    return false;
  }
}

