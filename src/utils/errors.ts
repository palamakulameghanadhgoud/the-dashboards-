export class AppError extends Error {
  constructor(
    message: string,
    readonly userMessage: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'forbidden', userMessage = "You don't have permission to do that.") {
    super(message, userMessage);
  }
}

export class NotFoundError extends AppError {
  constructor(entity: string, id: string | number) {
    super(`${entity} ${id} not found`, `That ${entity} no longer exists.`);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, userMessage = message) {
    super(message, userMessage);
  }
}

export class NotLinkedError extends AppError {
  constructor() {
    super('telegram account not linked', 'Your Telegram account is not linked yet. Send /start to link it.');
  }
}

export class ConflictError extends AppError {
  constructor(message: string, userMessage = 'Someone else already handled this. Refresh to see the latest.') {
    super(message, userMessage);
  }
}
