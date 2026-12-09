import type { Request } from 'express';
import type { Session } from './session.interface';

export type AuthenticatedRequest = Request & { auth: Session };
