async function trackUser(ctx, db) {
  const user = ctx.from;
  if (!user || user.is_bot) return;

  const now = new Date();

  await db.collection('users').updateOne(
    { telegramId: user.id },
    {
      $set: {
        username: user.username || null,
        firstName: user.first_name || null,
        lastName: user.last_name || null,
        languageCode: user.language_code || null,
        lastSeenAt: now,
        isActive: true
      },
      $setOnInsert: {
        joinedAt: now,
        preferences: { notifications: true }
      }
    },
    { upsert: true }
  );
}

module.exports = { trackUser };
