import { execFile } from 'node:child_process';

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export class ProbeCommandError extends Error {
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, stdout: string, stderr: string) {
    super(message);
    this.name = 'ProbeCommandError';
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export function runCommand(
  command: string,
  args: string[],
  options: { timeout: number; cwd?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeout,
        cwd: options.cwd,
        env: options.env,
        maxBuffer: options.maxBuffer ?? 20 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new ProbeCommandError(error.message, stdout ?? '', stderr ?? ''));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

export function describeCommandError(error: unknown): string {
  if (error instanceof ProbeCommandError) {
    const tail = `${error.stderr}\n${error.stdout}`.trim().slice(-1200);
    return tail.length > 0 ? `${error.message}\n${tail}` : error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
