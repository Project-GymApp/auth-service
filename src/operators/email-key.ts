/** What makes an address one operator's (`operators.email_key`). */
export const emailKey = (email: string): string => email.trim().toLowerCase();
