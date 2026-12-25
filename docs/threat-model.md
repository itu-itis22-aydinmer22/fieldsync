# Threat model

What is protected: guest and room details in tasks, notes, photos, and the ability to act as a member of staff.

| Threat | What the app does | What remains |
|---|---|---|
| A phone is lost or stolen | The database, photos included, is encrypted with SQLCipher. The random 256-bit key and the tokens are in the Keychain / Keystore. The app refuses to run if encryption is missing. | Someone who can unlock the phone can use the app. There is no app PIN or remote wipe. |
| A refresh token is copied | Tokens rotate on every use and are stored hashed. When a cancelled or superseded token is used, the whole chain is revoked. | An access token stays valid for up to 15 minutes. A superseded token replayed within one minute is refused without revoking the chain, because delayed duplicates look the same. |
| A user reads or changes another site's data | The site comes from the signed token, never from the request. Every query filters on it. | Everyone at one site sees all of its tasks. |
| Requests are replayed or altered | Operation ids are unique, bound to their author and compared with the original content. Photos are checked against a SHA-256 hash. | TLS must be provided by the host in front of the API. |
| Passwords are guessed | scrypt hashes, 10 sign-in attempts per minute per address, equal work for unknown users. | No lockout per account and no second factor. |
| Oversized input | Every body is validated and size-limited. | No storage quota per user. |

The browser build is only for the demo. It has no encryption and keeps tokens in `localStorage`.
