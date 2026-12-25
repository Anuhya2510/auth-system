const { db } = require('../config/db');

const PENDING_SIGNUP_TTL_MINUTES = 30;

const PendingSignup = {
  async upsert({
    username,
    email,
    mobile = '',
    passwordHash,
    googleId = null,
    profilePictureUrl = null,
  }) {
    const expiresAt = new Date(
      Date.now() + PENDING_SIGNUP_TTL_MINUTES * 60 * 1000
    ).toISOString();

    const result = await db.execute({
      sql: `INSERT INTO pending_signups
        (username, email, mobile, password_hash, google_id, profile_picture_url, email_verified, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(email) DO UPDATE SET
         username = excluded.username,
         mobile = excluded.mobile,
         password_hash = excluded.password_hash,
         google_id = excluded.google_id,
         profile_picture_url = excluded.profile_picture_url,
         email_verified = 0,
         expires_at = excluded.expires_at
       WHERE pending_signups.google_id IS excluded.google_id`,
      args: [
        username,
        email.toLowerCase(),
        mobile || '',
        passwordHash,
        googleId,
        profilePictureUrl,
        expiresAt,
      ],
    });
    return result.rowsAffected > 0;
  },

  async findByEmail(email) {
    const result = await db.execute({ sql: 'SELECT * FROM pending_signups WHERE email = ?', args: [email.toLowerCase()] });
    const record = result.rows[0];
    if (!record) return null;
    if (new Date(record.expires_at).getTime() < Date.now()) {
      await PendingSignup.deleteByEmail(email);
      return null;
    }
    return record;
  },

  async updateEmail(currentEmail, newEmail) {
    const expiresAt = new Date(
      Date.now() + PENDING_SIGNUP_TTL_MINUTES * 60 * 1000
    ).toISOString();

    const result = await db.execute({
      sql: `UPDATE pending_signups
        SET email = ?, email_verified = 0, expires_at = ?
        WHERE email = ?`,
      args: [newEmail.toLowerCase(), expiresAt, currentEmail.toLowerCase()],
    });
    return result.rowsAffected > 0;
  },

  async markEmailVerified(email) {
    await db.execute({ sql: 'UPDATE pending_signups SET email_verified = 1 WHERE email = ?', args: [email.toLowerCase()] });
  },

  async deleteByEmail(email) {
    await db.execute({ sql: 'DELETE FROM pending_signups WHERE email = ?', args: [email.toLowerCase()] });
  },
};

module.exports = PendingSignup;
