const { ADMIN_IDS } = require('../../config/env');

async function isAdmin(ctx, db) {
  const id = ctx.from?.id;
  if (!id) return false;

  if (ADMIN_IDS.includes(id)) return true;

  const record = await db.collection('admins').findOne({
    telegramId: id,
    active: { $ne: false }
  });

  return Boolean(record);
}

module.exports = { isAdmin };
