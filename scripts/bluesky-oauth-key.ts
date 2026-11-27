// Prints a new private key for Bluesky OAuth (ES256 JWK). Put the output in .env as
// BLUESKY_OAUTH_PRIVATE_KEY='<output>' (single quotes) and keep it secret. Changing
// it later just means Bluesky accounts connected with OAuth reconnect once.
//
//   npm run bluesky:oauth-key

import { generateBlueskyOAuthKey } from "../src/lib/adapters/bluesky-oauth";

generateBlueskyOAuthKey().then((jwk) => console.log(jwk));
