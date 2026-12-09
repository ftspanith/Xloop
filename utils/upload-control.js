'use strict';

const mongoose = require('mongoose');

const UPLOAD_CONTROL_KEY = '_scrape_upload_control';
let connectPromise = null;

async function ensureMongoConnection() {
  if (mongoose.connection.readyState === 1) return;

  if (!connectPromise) {
    connectPromise = mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      family: 4,
    }).finally(() => {
      connectPromise = null;
    });
  }

  await connectPromise;
}

async function getPipelineCacheModel() {
  await ensureMongoConnection();
  return require('../models/PipelineCache');
}

async function getUploadGeneration() {
  const PipelineCache = await getPipelineCacheModel();
  const state = await PipelineCache.findOne({ key: UPLOAD_CONTROL_KEY })
    .select('count')
    .lean();
  const generation = Number(state && state.count);
  return Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

async function abortUploads() {
  const PipelineCache = await getPipelineCacheModel();

  try {
    const state = await PipelineCache.findOneAndUpdate(
      { key: UPLOAD_CONTROL_KEY },
      { $inc: { count: 1 }, $set: { updatedAt: new Date() } },
      { upsert: true, new: true, setDefaultsOnInsert: false }
    ).select('count').lean();

    return Number(state && state.count) || 0;
  } catch (err) {
    // Concurrent first-time Stop/Wipe requests can race on the unique key.
    if (!err || err.code !== 11000) throw err;

    const state = await PipelineCache.findOneAndUpdate(
      { key: UPLOAD_CONTROL_KEY },
      { $inc: { count: 1 }, $set: { updatedAt: new Date() } },
      { new: true }
    ).select('count').lean();

    if (!state) throw err;
    return Number(state.count) || 0;
  }
}

function isUploadGenerationCurrent(uploadGeneration, currentGeneration) {
  if (uploadGeneration === null || uploadGeneration === undefined || uploadGeneration === '') {
    return false;
  }

  const incoming = Number(uploadGeneration);
  const current = Number(currentGeneration);

  return Number.isSafeInteger(incoming)
    && Number.isSafeInteger(current)
    && incoming === current;
}

module.exports = {
  UPLOAD_CONTROL_KEY,
  getUploadGeneration,
  abortUploads,
  isUploadGenerationCurrent,
};
