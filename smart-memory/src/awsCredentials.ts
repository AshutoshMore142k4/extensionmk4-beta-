/**
 * AWS Credentials Manager — stores Bedrock credentials securely
 * in VS Code SecretStorage (encrypted, never in plain text).
 *
 * Credentials are loaded into process.env on startup so both the
 * extension host and the MCP server child process can use them.
 */

import * as vscode from 'vscode';

const SECRET_KEY_ID = 'smart-memory.aws.accessKeyId';
const SECRET_KEY_SEC = 'smart-memory.aws.secretAccessKey';

/**
 * Prompt user for AWS Access Key ID and Secret, store in SecretStorage.
 */
export async function promptAndStoreAwsCredentials(
  context: vscode.ExtensionContext
): Promise<boolean> {
  const keyId = await vscode.window.showInputBox({
    prompt: 'AWS Access Key ID',
    placeHolder: 'AKIA...',
    ignoreFocusOut: true,
    password: false,
  });
  if (!keyId) return false;

  const secret = await vscode.window.showInputBox({
    prompt: 'AWS Secret Access Key',
    placeHolder: 'wJalr...',
    ignoreFocusOut: true,
    password: true,
  });
  if (!secret) return false;

  await context.secrets.store(SECRET_KEY_ID, keyId);
  await context.secrets.store(SECRET_KEY_SEC, secret);

  // Inject into process.env immediately
  process.env.AWS_ACCESS_KEY_ID = keyId;
  process.env.AWS_SECRET_ACCESS_KEY = secret;

  // Read region from settings
  const region = vscode.workspace.getConfiguration('smart-memory').get<string>('aws.region', 'us-east-1');
  process.env.AWS_REGION = region;

  vscode.window.showInformationMessage(
    `Smart Memory: AWS credentials saved. Region: ${region}. Set "smart-memory.embeddings.provider" to "bedrock" to use Titan embeddings.`
  );
  return true;
}

/**
 * Load AWS credentials from SecretStorage into process.env (call on activation).
 */
export async function loadAwsCredentials(
  context: vscode.ExtensionContext
): Promise<void> {
  const keyId = await context.secrets.get(SECRET_KEY_ID);
  const secret = await context.secrets.get(SECRET_KEY_SEC);

  if (keyId && secret) {
    process.env.AWS_ACCESS_KEY_ID = keyId;
    process.env.AWS_SECRET_ACCESS_KEY = secret;
    console.log('Smart Memory: AWS credentials loaded from SecretStorage');
  }

  // Always set region from settings
  const region = vscode.workspace.getConfiguration('smart-memory').get<string>('aws.region', 'us-east-1');
  process.env.AWS_REGION = region;
}

/**
 * Check if AWS credentials are configured.
 */
export function hasAwsCredentials(): boolean {
  return !!(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);
}
