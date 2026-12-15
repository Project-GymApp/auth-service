/** A verified client session (013): the client, and no permission. */
export interface ClientSession {
  readonly tenantId: string;
  readonly userId: string;
  readonly clientId: string;
}

export type ClientRequest = import('express').Request & { client: ClientSession };
