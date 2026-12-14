'use strict';

function makeAbortError() {
  const error = new Error('Resolver wait was cancelled');
  error.code = 'REQUEST_ABORTED';
  return error;
}

function createBoundedLimiter(options = {}) {
  const maxActive = Math.max(1, Math.min(100, Number(options.maxActive) || 10));
  const maxQueued = Math.max(0, Math.min(500, Number(options.maxQueued) || 50));
  let active = 0;
  const waiters = [];

  function makeRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      dispatch();
    };
  }

  function dispatch() {
    while (active < maxActive && waiters.length) {
      const waiter = waiters.shift();
      if (waiter.signal && waiter.signal.aborted) {
        if (waiter.abortHandler) waiter.signal.removeEventListener('abort', waiter.abortHandler);
        waiter.reject(makeAbortError());
        continue;
      }
      if (waiter.signal && waiter.abortHandler) {
        waiter.signal.removeEventListener('abort', waiter.abortHandler);
      }
      active += 1;
      waiter.resolve(makeRelease());
    }
  }

  function acquire(signal) {
    if (signal && signal.aborted) return Promise.reject(makeAbortError());
    if (active < maxActive) {
      active += 1;
      return Promise.resolve(makeRelease());
    }
    if (waiters.length >= maxQueued) {
      const error = new Error('The resolver queue is full');
      error.code = 'QUEUE_FULL';
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, abortHandler: null };
      if (signal) {
        waiter.abortHandler = () => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          signal.removeEventListener('abort', waiter.abortHandler);
          reject(makeAbortError());
        };
        signal.addEventListener('abort', waiter.abortHandler, { once: true });
      }
      waiters.push(waiter);
      if (signal && signal.aborted) waiter.abortHandler();
    });
  }

  async function run(task, runOptions = {}) {
    if (typeof task !== 'function') throw new TypeError('Resolver task must be a function');
    const release = await acquire(runOptions.signal);
    try {
      if (runOptions.signal && runOptions.signal.aborted) throw makeAbortError();
      return await task();
    } finally {
      release();
    }
  }

  function getStats() {
    return {
      active,
      queued: waiters.length,
      maxActive,
      maxQueued,
    };
  }

  return { acquire, run, getStats };
}

module.exports = { createBoundedLimiter };
