export class TwiggyError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly nextAction: string;
  public readonly details?: Record<string, unknown>;

  constructor(params: {
    code: string;
    message: string;
    status?: number;
    nextAction?: string;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'TwiggyError';
    this.code = params.code;
    this.status = params.status ?? 400;
    this.nextAction = params.nextAction ?? 'Adjust your request and try again.';
    this.details = params.details;
  }

  toJSON() {
    return {
      error: this.code,
      message: this.message,
      next_action: this.nextAction,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function isTwiggyError(err: unknown): err is TwiggyError {
  return err instanceof TwiggyError;
}
