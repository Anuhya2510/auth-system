const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');

function getGoogleConfig() {
  const {
    GOOGLE_CLIENT_ID: clientId,
    GOOGLE_CLIENT_SECRET: clientSecret,
    GOOGLE_CALLBACK_URL,
    APP_BASE_URL,
    RENDER_EXTERNAL_URL,
  } = process.env;
  const appBaseUrl = GOOGLE_CALLBACK_URL
    ? null
    : (APP_BASE_URL || RENDER_EXTERNAL_URL);
  let callbackUrl = GOOGLE_CALLBACK_URL;

  if (!callbackUrl && appBaseUrl) {
    try {
      callbackUrl = new URL('/api/auth/google/callback', appBaseUrl).toString();
    } catch {
      callbackUrl = null;
    }
  }

  if (!clientId || !clientSecret || !callbackUrl) {
    const error = new Error('Google OAuth is not configured.');
    error.code = 'GOOGLE_OAUTH_NOT_CONFIGURED';
    throw error;
  }

  return { clientId, clientSecret, callbackUrl };
}

function createAuthorizationUrl({ state, nonce, codeChallenge }) {
  const { clientId, callbackUrl } = getGoogleConfig();
  const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorizationUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();

  return authorizationUrl.toString();
}

function invalidGoogleToken() {
  const error = new Error('Google returned an invalid identity token.');
  error.code = 'GOOGLE_INVALID_ID_TOKEN';
  return error;
}

function verifiedPictureUrl(picture) {
  if (typeof picture !== 'string') return null;

  try {
    const parsed = new URL(picture);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'googleusercontent.com' ||
        parsed.hostname.endsWith('.googleusercontent.com'))
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }

  return null;
}

function validateIdentityPayload(payload, expectedNonce) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !payload ||
    typeof payload.sub !== 'string' ||
    typeof payload.email !== 'string' ||
    payload.email_verified !== true ||
    payload.nonce !== expectedNonce ||
    !['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= nowSeconds
  ) {
    throw invalidGoogleToken();
  }

  return {
    googleId: payload.sub,
    email: payload.email.toLowerCase(),
    emailVerified: true,
    picture: verifiedPictureUrl(payload.picture),
  };
}

async function exchangeCode({ code, codeVerifier, expectedNonce }) {
  const { clientId, clientSecret, callbackUrl } = getGoogleConfig();
  const client = new OAuth2Client(clientId, clientSecret, callbackUrl);

  let tokens;
  try {
    ({ tokens } = await client.getToken({ code, codeVerifier }));
  } catch {
    const error = new Error('Google authorization code exchange failed.');
    error.code = 'GOOGLE_TOKEN_EXCHANGE_FAILED';
    throw error;
  }

  if (!tokens.id_token) throw invalidGoogleToken();

  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: clientId,
    });
    payload = ticket.getPayload();
  } catch {
    throw invalidGoogleToken();
  }

  return validateIdentityPayload(payload, expectedNonce);
}

function createCodeVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}

function createCodeChallenge(codeVerifier) {
  return crypto.createHash('sha256').update(codeVerifier).digest('base64url');
}

module.exports = {
  createAuthorizationUrl,
  createCodeChallenge,
  createCodeVerifier,
  exchangeCode,
  validateIdentityPayload,
};
