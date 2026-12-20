/** An error caused by the request itself; its message is safe to show the user. */
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}
