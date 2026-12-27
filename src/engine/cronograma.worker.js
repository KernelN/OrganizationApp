import { computeSchedule } from './scheduler.js';
import { generateULID } from '../utils/ulid.js';

// The app owns the clock: it decides when to recompute and what `now` is.
self.onmessage = function (e) {
  const { type, payload } = e.data || {};

  switch (type) {
    case 'COMPUTE':
      runScheduleComputation(payload);
      break;

    default:
      break;
  }
};

function runScheduleComputation(payload) {
  try {
    self.postMessage({ type: 'STATUS', payload: { state: 'computing', lastRun: new Date().toISOString() } });

    const { tasks = [], tags = [], dependencies = [], settings = {}, now = new Date().toISOString(), live = {} } = payload;
    const schedule = computeSchedule(tasks, tags, dependencies, settings, now, () => generateULID(), live);
    schedule.request_id = payload.request_id;

    self.postMessage({ type: 'SCHEDULE', payload: schedule });
    self.postMessage({ type: 'STATUS', payload: { state: 'idle', lastRun: new Date().toISOString() } });
  } catch (err) {
    self.postMessage({
      type: 'ERROR',
      payload: {
        message: err.message || 'Worker execution failed',
        stack: err.stack || ''
      }
    });
    self.postMessage({ type: 'STATUS', payload: { state: 'idle', lastRun: new Date().toISOString() } });
  }
}
