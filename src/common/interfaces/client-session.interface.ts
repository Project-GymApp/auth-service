export interface ClientSession {
  readonly tenantId: string;
  readonly userId: string;
  readonly clientId: string;
}

export type ClientRequest = import('express').Request & { client: ClientSession };
