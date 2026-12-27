const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'google-oauth-test-secret-that-is-only-used-in-tests';
process.env.TURSO_DATABASE_URL = 'file::memory:';
process.env.TURSO_AUTH_TOKEN = '';
process.env.TURSO_DB_URL = '';
process.env.TURSO_DB_AUTH_TOKEN = '';
process.env.APP_BASE_URL = 'https://frontend.example.test';
process.env.GOOGLE_CLIENT_ID = 'google-client-id.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret-for-tests';
process.env.GOOGLE_CALLBACK_URL =
  'https://frontend.example.test/api/auth/google/callback';

const app = require('../server');
const { initDb } = require('../config/db');
const User = require('../models/User');
const googleOAuth = require('../utils/googleOAuth');
const { verifyToken } = require('../utils/jwt');

async function startServer(t) {
  await initDb();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function beginGoogleAuth(origin) {
  const response = await fetch(`${origin}/api/auth/google`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const stateCookie = response.headers.get('set-cookie').split(';', 1)[0];
  const stateToken = stateCookie.slice('google_oauth_state='.length);
  const claims = verifyToken(stateToken);
  const authorizationUrl = new URL(response.headers.get('location'));

  assert.equal(authorizationUrl.origin, 'https://accounts.google.com');
  assert.equal(authorizationUrl.searchParams.get('response_type'), 'code');
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), process.env.GOOGLE_CALLBACK_URL);
  assert.equal(authorizationUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorizationUrl.searchParams.has('client_secret'), false);
  assert.ok(authorizationUrl.searchParams.get('code_challenge'));
  assert.equal(authorizationUrl.searchParams.get('state'), claims.state);
  assert.equal(authorizationUrl.searchParams.get('nonce'), claims.nonce);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/i);

  return { claims, stateCookie };
}

async function completeGoogleCallback(origin, oauth, identity, code = 'test-code') {
  const previousExchange = googleOAuth.exchangeCode;
  googleOAuth.exchangeCode = oauth || (async () => identity);
  try {
    const callback = new URL(`${origin}/api/auth/google/callback`);
    callback.searchParams.set('state', identity.state);
    callback.searchParams.set('code', code);
    return await fetch(callback, {
      headers: { Cookie: identity.stateCookie },
      redirect: 'manual',
    });
  } finally {
    googleOAuth.exchangeCode = previousExchange;
  }
}

function cookieValue(response, name) {
  const cookies = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  const cookie = cookies.find((value) => value.startsWith(`${name}=`));
  return cookie ? cookie.slice(name.length + 1).split(';', 1)[0] : null;
}

test('new Google account starts username and OTP signup after verified OIDC callback', async (t) => {
  const origin = await startServer(t);
  const flow = await beginGoogleAuth(origin);
  const identity = {
    googleId: 'google-oauth-new-user',
    email: 'google-oauth-new@example.com',
    emailVerified: true,
    picture: 'https://lh3.googleusercontent.com/a/test-photo',
  };
  const response = await completeGoogleCallback(origin, async (input) => {
    assert.equal(input.code, 'test-code');
    assert.equal(input.expectedNonce, flow.claims.nonce);
    assert.equal(input.codeVerifier, flow.claims.codeVerifier);
    return identity;
  }, {
    ...flow,
    ...identity,
    state: flow.claims.state,
    stateCookie: flow.stateCookie,
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://frontend.example.test/google-signup.html');
  assert.equal(await User.emailExists(identity.email), false);
  const signupToken = cookieValue(response, 'google_signup_token');
  assert.ok(signupToken);
  assert.equal(verifyToken(signupToken).picture, identity.picture);
});

test('existing Google account requires OTP before a login session is issued', async (t) => {
  const origin = await startServer(t);
  const email = 'google-oauth-existing@example.com';
  const existing = await User.createGoogleUser({
    username: 'google_oauth_existing',
    email,
    googleId: 'google-oauth-existing-id',
    passwordHash: await bcrypt.hash('test-only-password', 4),
    profilePictureUrl: 'https://lh3.googleusercontent.com/a/old-photo',
  });
  const flow = await beginGoogleAuth(origin);
  const response = await completeGoogleCallback(origin, null, {
    ...flow,
    state: flow.claims.state,
    stateCookie: flow.stateCookie,
    googleId: 'google-oauth-existing-id',
    email,
    emailVerified: true,
    picture: 'https://lh3.googleusercontent.com/a/new-photo',
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://frontend.example.test/google-login-verify.html');
  assert.ok(cookieValue(response, 'google_login_token'));
  assert.equal(cookieValue(response, 'auth_token'), '');
  const updated = await User.findById(existing.id);
  assert.equal(updated.profile_picture_url, 'https://lh3.googleusercontent.com/a/new-photo');
});

test('verified Google email links an existing password account without replacing its details', async (t) => {
  const origin = await startServer(t);
  const passwordHash = await bcrypt.hash('ExistingPassword9!', 4);
  const existing = await User.create({
    username: 'google_link_existing',
    email: 'google-link-existing@example.com',
    mobile: '1234567890',
    passwordHash,
  });
  const flow = await beginGoogleAuth(origin);
  const response = await completeGoogleCallback(origin, null, {
    ...flow,
    state: flow.claims.state,
    stateCookie: flow.stateCookie,
    googleId: 'google-link-existing-id',
    email: existing.email,
    emailVerified: true,
    picture: 'https://lh3.googleusercontent.com/a/link-photo',
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://frontend.example.test/google-login-verify.html');
  const linked = await User.findByEmailWithSecret(existing.email);
  assert.equal(linked.id, existing.id);
  assert.equal(linked.username, 'google_link_existing');
  assert.equal(linked.mobile, '1234567890');
  assert.equal(linked.password_hash, passwordHash);
  assert.equal(linked.google_id, 'google-link-existing-id');
  assert.equal(linked.is_email_verified, 1);
  const passwordLogin = await fetch(`${origin}/api/auth/login/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: existing.email,
      password: 'ExistingPassword9!',
    }),
  });
  assert.equal(passwordLogin.status, 200);
});

test('unverified email, invalid or expired ID tokens cannot create or link accounts', async (t) => {
  const origin = await startServer(t);
  const email = 'google-oauth-unverified@example.com';
  const existing = await User.create({
    username: 'google_unverified_existing',
    email,
    passwordHash: await bcrypt.hash('ExistingPassword9!', 4),
  });
  const flow = await beginGoogleAuth(origin);
  const response = await completeGoogleCallback(origin, null, {
    ...flow,
    state: flow.claims.state,
    stateCookie: flow.stateCookie,
    googleId: 'google-oauth-unverified-id',
    email,
    emailVerified: false,
  });

  assert.equal(response.status, 302);
  assert.match(response.headers.get('location'), /error=google_auth_failed/);
  assert.equal((await User.findByEmailWithSecret(email)).google_id, null);
  assert.equal((await User.findById(existing.id)).profile_picture_url, null);

  const invalidTokenFlow = await beginGoogleAuth(origin);
  const invalidTokenResponse = await completeGoogleCallback(origin, async () => {
    const error = new Error('test invalid token');
    error.code = 'GOOGLE_INVALID_ID_TOKEN';
    throw error;
  }, {
    ...invalidTokenFlow,
    state: invalidTokenFlow.claims.state,
    stateCookie: invalidTokenFlow.stateCookie,
    googleId: 'google-oauth-invalid-id',
    email: 'google-oauth-invalid@example.com',
    emailVerified: true,
  });
  assert.match(invalidTokenResponse.headers.get('location'), /error=google_auth_failed/);
  assert.equal(await User.emailExists('google-oauth-invalid@example.com'), false);

  const expiredPayload = {
    sub: 'expired-google-id',
    email: 'expired@example.com',
    email_verified: true,
    nonce: 'expected-nonce',
    iss: 'https://accounts.google.com',
    exp: Math.floor(Date.now() / 1000) - 1,
  };
  assert.throws(
    () => googleOAuth.validateIdentityPayload(expiredPayload, 'expected-nonce'),
    { code: 'GOOGLE_INVALID_ID_TOKEN' }
  );
  assert.throws(
    () => googleOAuth.validateIdentityPayload({
      ...expiredPayload,
      exp: Math.floor(Date.now() / 1000) + 60,
    }, 'different-nonce'),
    { code: 'GOOGLE_INVALID_ID_TOKEN' }
  );
});

test('callback rejects a mismatched OAuth state before exchanging its code', async (t) => {
  const origin = await startServer(t);
  const flow = await beginGoogleAuth(origin);
  const response = await completeGoogleCallback(origin, async () => {
    assert.fail('The OAuth code must not be exchanged for a mismatched state.');
  }, {
    ...flow,
    state: 'attacker-controlled-state',
    stateCookie: flow.stateCookie,
    googleId: 'google-oauth-state-mismatch',
    email: 'google-oauth-state-mismatch@example.com',
    emailVerified: true,
  });

  assert.match(response.headers.get('location'), /error=google_auth_failed/);
  assert.equal(await User.emailExists('google-oauth-state-mismatch@example.com'), false);
});

test('Google cancellation redirects with a readable message and clears OAuth state', async (t) => {
  const origin = await startServer(t);
  const flow = await beginGoogleAuth(origin);
  const callback = new URL(`${origin}/api/auth/google/callback`);
  callback.searchParams.set('error', 'access_denied');
  callback.searchParams.set('state', flow.claims.state);
  const response = await fetch(callback, {
    headers: { Cookie: flow.stateCookie },
    redirect: 'manual',
  });

  assert.equal(response.status, 302);
  assert.equal(
    response.headers.get('location'),
    'https://frontend.example.test/login.html?error=google_cancelled'
  );
  assert.match(response.headers.get('set-cookie'), /google_oauth_state=;/);
});

test('Google callback URL falls back to the configured application origin', () => {
  const previousCallbackUrl = process.env.GOOGLE_CALLBACK_URL;
  delete process.env.GOOGLE_CALLBACK_URL;
  try {
    const authorizationUrl = new URL(googleOAuth.createAuthorizationUrl({
      state: 'fallback-state',
      nonce: 'fallback-nonce',
      codeChallenge: 'fallback-challenge',
    }));
    assert.equal(
      authorizationUrl.searchParams.get('redirect_uri'),
      'https://frontend.example.test/api/auth/google/callback'
    );
  } finally {
    process.env.GOOGLE_CALLBACK_URL = previousCallbackUrl;
  }
});
