require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');

const authRoutes = require('./routes/auth');
const galleryRoutes = require('./routes/gallery');
const requireAuth = require('./middleware/requireAuth');
const User = require('./models/User');
const { initDb } = require('./config/db');

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
if (process.env.VERCEL) app.set('trust proxy', 1);

const allowedOrigins = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://rohith-solutions.onrender.com',
]);

for (const configuredOrigin of [process.env.APP_BASE_URL, process.env.RENDER_EXTERNAL_URL]) {
  if (!configuredOrigin) continue;
  try {
    allowedOrigins.add(new URL(configuredOrigin).origin);
  } catch {
    throw new Error('APP_BASE_URL and RENDER_EXTERNAL_URL must be valid URLs');
  }
}

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);

  if (!['GET', 'HEAD'].includes(req.method)) {
    if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && !allowedOrigins.has(origin))) {
      return res.status(403).json({ success: false, message: 'Request origin is not allowed.' });
    }

    const hasCookieAuth = [
      'auth_token',
      'google_signup_token',
      'google_login_token',
    ].some((name) => req.cookies && req.cookies[name]);
    if (process.env.NODE_ENV === 'production' && hasCookieAuth && !origin) {
      return res.status(403).json({ success: false, message: 'Request origin is required.' });
    }
  }

  next();
});

app.get('/health', async (req, res, next) => {
  try {
    await initDb();
    res.json({ status: 'ok' });
  } catch (err) {
    next(err);
  }
});

if (!process.env.VERCEL) {
  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });
}

// API routes
app.use('/api', async (req, res, next) => {
  try {
    await initDb();
    next();
  } catch (err) {
    next(err);
  }
});
app.use('/api/auth', authRoutes);
app.use('/api/gallery', galleryRoutes.router);

// Example protected endpoint — proves the session cookie works.
app.get('/api/me', requireAuth, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    const authMethod = req.user.authMethod || await User.authenticationMethodForId(user.id);
    res.json({ success: true, user, authMethod });
  } catch (err) {
    next(err);
  }
});

// Static frontend (signup, login, forgot/reset password pages)
app.use(express.static(path.join(__dirname, 'public')));

// Centralized error handler — never leak internals to the client.
app.use((err, req, res, next) => {
  console.error(err); // server-side log only

  if (err.code === 'SMTP_NOT_CONFIGURED') {
    return res.status(503).json({
      success: false,
      message: 'Email delivery is not configured. Please try again later.',
    });
  }

  if (err.code === 'GOOGLE_OAUTH_NOT_CONFIGURED') {
    return res.status(503).json({
      success: false,
      message: 'Google sign-in is not configured. Please try again later.',
    });
  }

  if (err.code === 'SMS_NOT_CONFIGURED') {
    return res.status(503).json({
      success: false,
      message: 'Phone verification is not configured. Please try again later.',
    });
  }

  if (err.code === 'EMAIL_SEND_FAILED') {
    return res.status(503).json({
      success: false,
      message: 'Could not send the email. Please try again later.',
    });
  }

  if (err.code === 'GALLERY_STORAGE_NOT_CONFIGURED') {
    return res.status(503).json({
      success: false,
      message: 'Gallery storage is not configured. Please try again later.',
    });
  }

  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Auth server running on http://localhost:${PORT}`);
    galleryRoutes.startGalleryCleanup();
  });
}

module.exports = app;
