export const MIN_PASSWORD_LENGTH = 8;

const HISTORICAL_SHARED_PASSWORD = "12345678";

/** New credentials must never reuse the password published by legacy releases. */
export function isAcceptableNewPassword(password: string): boolean {
  return password.length >= MIN_PASSWORD_LENGTH && password !== HISTORICAL_SHARED_PASSWORD;
}
