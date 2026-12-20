'use strict';

function createHealthHandler({
  getDb = () => require('../database/mongo').connectDB(),
} = {}) {
  return async function handleHealth(_req, res) {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    try {
      const db = await getDb();
      await db.command({ ping: 1 });
      const [pending, processing] = await Promise.all([
        db.collection('queue').countDocuments({ status: 'pending' }),
        db.collection('queue').countDocuments({ status: 'processing' }),
      ]);
      res.statusCode = 200;
      res.end(JSON.stringify({
        status: 'ok',
        service: 'xloop-telegrambot',
        mode: 'vercel',
        queue: { pending, processing },
      }));
    } catch (error) {
      res.statusCode = 503;
      res.end(JSON.stringify({
        status: 'degraded',
        service: 'xloop-telegrambot',
        error: error.message,
      }));
    }
  };
}

module.exports = createHealthHandler();
module.exports.createHealthHandler = createHealthHandler;
