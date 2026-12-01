# Auth Service — operations

## The ten-minute bound

An access token lives **10 minutes** (`ACCESS_TOKEN_TTL_SECONDS=600`). It cannot be revoked before
it expires (FR-038): every service verifies it locally from the published keys and never asks this
service. So this one number is three bounds at once (FR-032, 001 `tokens.md`):

| What | Bound |
|---|---|
| A permission removed from an employee | still usable for up to 10 minutes, until their next renewal |
| A suspended gym | its staff keep acting for up to 10 minutes |
| A deactivated employee | keeps acting for up to 10 minutes |

What takes effect immediately is the **renewal** side. Suspension and deactivation retire every
refresh token at once, so no new access token is issued and the last one runs out within ten
minutes. Shortening the window means lowering `ACCESS_TOKEN_TTL_SECONDS`, which makes every
session renew more often. It is a trade-off, not a fix.

A refresh token lives **12 hours from sign-in** (`REFRESH_TOKEN_TTL_HOURS=12`): one shift. Renewing
does not extend it.

## Rotating the signing key

The keys are PEM files in `AUTH_SIGNING_KEYS_DIR`, each named `<kid>.pem` and at least 3072-bit
RSA. Every key in the directory is published at `/internal/v1/.well-known/jwks.json`. The one named
by `AUTH_SIGNING_KID` signs. Rotation is **three configuration deploys and no code** (FR-041,
research R-005):

1. **Add the new key.** Put `<new-kid>.pem` in the directory and restart. It is published but does
   not sign. **Wait at least the JWKS cache lifetime, 5 minutes** (`Cache-Control: max-age=300`),
   so every verifier has fetched it.
2. **Make it the signer.** Set `AUTH_SIGNING_KID=<new-kid>` and restart. Tokens signed by the old
   key still verify, because it is still published. **Wait at least one access-token lifetime,
   10 minutes**, so every token the old key signed has expired.
3. **Remove the old key.** Delete `<old-kid>.pem` and restart.

Skipping either wait can produce failed verifications. Skipping the first fails new tokens at any
verifier still holding a cached key set without the new key. Skipping the second fails live tokens
signed by the removed key. `tests/integration/key-rotation.spec.ts` runs the procedure with a live
session and asserts zero failures.

Generate a key:

```bash
AUTH_SIGNING_KEYS_DIR=/path/to/keys pnpm dev:keys <new-kid>
```

The service refuses to start if the signing key is missing, is not RSA, or is under 3072 bits. The
error names the file, never its content.

**A leaked private key mints sessions for every gym.** Rotate at once, and do step 3 straight away.
Do not wait out the 10 minutes: tokens signed by the leaked key must stop verifying now. That
signs out everyone whose access token came from the old key; their next renewal gets a new one.
Where keys are kept is still open (constitution, open decision 12).

## Registering and rotating a calling service's key (001 C21)

A service that calls another's internal contract proves who it is with a JWT signed by its own
RS256 key (3072 bits or more). This service holds only the public half, as
`AUTH_SERVICE_CLIENTS_DIR/<client-id>.<kid>.pem` - for example `organization.2026-12.pem`. What
that client may then obtain is C21's table, not anything in the file.

Rotation is three deploys and no code, like the signing key's:

1. **Add** `<client-id>.<new-kid>.pem` here and restart. Both keys are accepted.
2. **Switch** the caller to sign with the new key and `kid`.
3. **Remove** the old file here and restart.

Removing a client's every file stops it obtaining tokens at once; tokens already issued keep working
until they expire, at most five minutes later.

**What depends on this service now.** Other services' **outbound** internal calls need a token from
here once their cached one expires (R-018, accepted). A caller that cannot reach this service keeps its
token for up to five minutes, then its internal calls fail closed. **Incoming** requests are still
verified locally everywhere; nothing calls this service to authorize a request.

## Verifying sessions in another service

Point the service at the JWKS URL and accept only `RS256` from issuer `virtue-auth`. A staff
session has no `token_use`; a service token (C21) has `token_use: service`, `typ: svc+jwt`, an `aud`
and a `scope`, and is verified against the same JWKS - see C21, *Verifying it*. Never accept one where
the other is expected. Organization
and People do this through `virtue.security.jwt.jwks-uri`, with no code change (002 R-004).
Nothing else is needed: no call to this service, and verification keeps working while it is down
(SC-016).
