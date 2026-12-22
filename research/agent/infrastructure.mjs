// Messages must be controlled strings, never provider bodies or child process output.
export class InfrastructureError extends Error {
  constructor(reason, retries = []) {
    super(reason + ' Fix the environment and rerun the same command with the same output directory.');
    this.name = 'InfrastructureError';
    this.retries = retries;
  }
}
