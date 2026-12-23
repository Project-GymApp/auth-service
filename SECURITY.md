# Security notes

This file records what this service cannot provide for itself, and the weaknesses it accepts on
purpose. Each item exists so an obligation does not lapse between the specification and the runbook.

## Key custody belongs to open decision 12

Two keys sit outside the database, and their custody is the deployment's job (constitution, open
decision 12):

- **The signing keys** (`AUTH_SIGNING_KEYS_DIR`). A leaked private key mints sessions for **every
  gym**. Rotation is three configuration deploys (`docs/operations.md`). After a leak, do the third
  deploy at once rather than waiting out the 10 minutes. Mount the directory read-only, readable by
  this service alone.
- **The operators' phone key** (`AUTH_OPERATOR_TOTP_KEY`). It seals the key each operator of Virtue linked to
  their phone. **Losing or changing it unlinks every phone:** restart each operator's access afterwards
  (`pnpm operator:restart --email …`, run where the service runs). Never the same value as the outbox key.
- **The outbox key** (`AUTH_OUTBOX_KEY`). It decrypts the delivery requests waiting in
  `delivery_outbox`, and so the addresses and capabilities they carry. A deleted row survives in WAL
  and backups, where it is inert without this key. **Changing the key strands every pending
  request:** the relay cannot open them, and they expire unsent. Change it only once the table is
  empty.

The signing keys now also sign **service tokens** (001 C21): a leaked private key mints credentials
for every internal contract, not only sessions. The same rotation answers both.

`AUTH_SERVICE_CLIENTS_DIR` is **not** secret: it holds calling services' public keys only, so a leaked
copy impersonates nobody. Its integrity matters instead - whoever can add a file there can register a
key under a client id C21's table grants. Mount it read-only, like the signing keys.

## A registration link belongs to People

Whoever registers on a gym's page (017) gets a link that People issued. This service passes it to People to
learn whose it is and to spend it, keeps neither the link nor the address, and logs neither
(`tests/secrets/`). Someone who already has a password is never asked for a new one: the link of a registration
cannot change a password.

`payments` is a client in the grants table for the part that will collect money. It has no key until the
deployment adds one, and without one it can obtain nothing.

## Password hashing

Passwords are hashed with **Argon2id at OWASP's minimum: 19 MiB memory, 2 iterations, 1 lane**
(`src/crypto/password.service.ts`). The stored value is the self-describing PHC string,
`$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`, so raising the parameters later needs no new column.
Input is NFKC-normalised; Argon2 does not truncate, so every one of the up to 128 characters counts.

- **No rehash on sign-in.** Only activation or recovery redemption and the self-service change write
  a stored hash. Raising the parameters takes effect for each person at their next change.
- **The decoy.** When there is no credential, no secret yet, a lock, or a stored value that cannot be
  parsed, the password is verified against a decoy hashed from 32 random bytes at start, then
  refused - one Argon2
  verification either way, so the work done does not reveal whether the account exists.
- **The 200 ms floor.** One Argon2 verification takes about 20 ms, too little to hide the lookups and
  the failure count a wrong password costs. Every sign-in refusal is therefore held until 200 ms after
  the request began. A refusal path slower than that (a dependency near its timeout) is not hidden;
  `tests/enumeration` bounds the difference at 20%.
- **Memory.** Each concurrent verification takes 19 MiB; size the instance for the sign-in
  concurrency it must absorb.

## Internal calls depend on this service

Since C21, a service with no cached token cannot call another's internal contract without this one.
That dependency is on **outbound** calls only and was accepted in 001 R-018; incoming requests are
verified locally everywhere. A caller that cannot reach this service keeps its token five minutes, then
fails closed.

## A lockout can be triggered by anyone who knows an address

Five wrong passwords against a gym's short code and an employee's address lock that credential for
15 minutes. That lets anyone deny a known employee sign-in for that long. The specification accepts
this (FR-008, research R-006). Recovery is unaffected and clears the lock. Both numbers are
configuration.

## The operator port

An operator can suspend any gym, so their entrance asks for more than a gym's: a second factor, always. What
the deployment must keep:

- **Port 9083 is never published.** The console's origin forwards `/auth/operator/v1/` to it and removes any
  `X-Operator-Credential` a browser sends; the gyms' origin does not reach it at all.
- **The static credential is the server's.** It names no one, so nothing it does can be traced to a person. A
  request with it and an `Authorization` is refused.
- **A code serves once**, for its own 30 seconds and the next. Every refusal of the entrance is the same
  answer after the same time, whatever failed.
- **An access token outlives its session by 45 seconds at most** in the other two services. Here, changing
  operators checks the person again inside the transaction.

## The per-origin recovery limit is per instance

20 requests per origin per hour is counted in memory. It is per instance and lost on restart. The origin is
the address the socket reports or, when that is one of `TRUSTED_PROXIES`, the one it forwards. Name only the
deployment's own proxies there: whoever is believed chooses the address counted. It is revisited
with the gateway (open decision 11). The limit that protects a person is the durable one: 3 per
credential per hour, counted from `secret_capabilities`.

## A capability is readable in the broker while queued

A delivery request for `ACTIVATION` or `PASSWORD_RECOVERY` carries a capability in clear text once
it reaches RabbitMQ. That is Notification's input, and its `SECURITY.md` records the trade. This
service sets the broker expiry no later than the capability's own (FR-009c). The deployment must
treat broker access, encryption at rest and the management interface as a security boundary.

## Accepted, not built

- **Refresh-token reuse detection.** Revoking a whole chain when a rotated token reappears would also
  sign out the legitimate loser of a concurrent renewal from two tabs (R-007).
- **A breached-password blocklist.** No source list has been chosen (R-004).
- **Revoking an access token before it expires** (FR-038). The 10-minute lifetime is the bound.
  Suspension and deactivation stop renewal at once.
- **A suspension read late** ends only the sessions opened before it: whoever entered after the gym opened
  again stays. Someone who entered in the instant before the suspension cannot renew while it lasts.
- **Recalling a queued email.** A recovery requested shortly before an employee is deactivated may
  still be delivered. Its link no longer works, because the capability was destroyed with the
  credential.
