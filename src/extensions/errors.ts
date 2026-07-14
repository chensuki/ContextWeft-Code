export interface ExtensionConfigErrorInput {
  readonly source: string;
  readonly path: string;
  readonly reason: string;
}

/** Reports a redacted extension configuration failure with an actionable field path. */
export class ExtensionConfigError extends Error {
  readonly source: string;
  readonly path: string;
  readonly reason: string;

  constructor(input: ExtensionConfigErrorInput) {
    super(`Invalid extension config from ${input.source} at ${input.path}: ${input.reason}`);
    this.name = 'ExtensionConfigError';
    this.source = input.source;
    this.path = input.path;
    this.reason = input.reason;
  }
}
