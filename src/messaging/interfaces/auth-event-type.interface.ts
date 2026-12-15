export type AuthEventType =
  | 'auth.role.changed'
  | 'auth.staffPermissions.changed'
  | 'auth.session.revoked'
  | 'auth.credential.created'
  | 'auth.credential.destroyed'
  | 'auth.secret.changed'
  | 'auth.clientAccess.given'
  | 'auth.clientAccess.withdrawn';
