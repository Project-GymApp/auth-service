export type LoginIdentity =
  | {
      found: true;
      userId: string;
      staffId: string | null;
      staffStatus: string | null;
      clientId: string | null;
      clientStatus: string | null;
    }
  | { found: false };
