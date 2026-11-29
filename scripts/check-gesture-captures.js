#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/check-gesture-captures.js captures.json');
  process.exit(2);
}
const traceIndex = Number(process.argv.find((arg) => arg.startsWith('--trace='))?.split('=')[1]);

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const classifierSource = fs.readFileSync(path.join(__dirname, '../website/gesture-classifier.js'), 'utf8');
const postureSource = fs.readFileSync(path.join(__dirname, '../website/posture-classifier.js'), 'utf8');
const expectedAction = {
  next: ['focus:next'],
  previous: ['focus:previous'],
  back: ['back'],
  forward: ['forward'],
  select: ['select'],
  menu: ['menu'],
  neutral: [],
  'scroll-down': [],
  'scroll-up': [],
  'dictation-cycle': ['dictation:start', 'dictation:stop'],
};

function createClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { id, at: now + Number(delay || 0), callback });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    advanceTo(target) {
      while (true) {
        const next = [...timers.values()].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > target) break;
        timers.delete(next.id);
        now = next.at;
        next.callback();
      }
      now = target;
    },
  };
}

function replay(recording, index) {
  const clock = createClock();
  const context = { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
  context.globalThis = context;
  vm.runInNewContext(classifierSource, context, { filename: 'gesture-classifier.js' });
  vm.runInNewContext(postureSource, context, { filename: 'posture-classifier.js' });
  const actions = [];
  const classifier = new context.MotionBridgeGestureClassifier(({ type, direction }) => {
    actions.push(direction ? `${type}:${direction}` : type);
  });
  const posture = new context.MotionBridgeDictationPosture();
  const scrolling = recording.label.startsWith('scroll-');
  const orientationSamples = (recording.samples || []).filter((sample) => Number.isFinite(sample.orientation?.gamma));
  const gammaBaseline = orientationSamples[0]?.orientation.gamma;
  for (const sample of recording.samples || []) {
    clock.advanceTo(sample.t);
    const postureState = posture.update(sample.gravity, sample.t);
    if (Number.isFinite(sample.orientation?.gamma)) {
      const label = classifier.updateRoll(sample.orientation.gamma - gammaBaseline, {
        now: sample.t,
        enabled: !scrolling && !postureState.sideways && !postureState.candidate,
      });
      if (traceIndex === index + 1 && label) console.log(`  ${sample.t}ms ${label}`);
    }
    if (recording.label === 'dictation-cycle') {
      if (postureState.started) actions.push('dictation:start');
      if (postureState.stopped) actions.push('dictation:stop');
    }
    if (!postureState.sideways) {
      const label = classifier.update(sample.x, sample.y, sample.z, {
        now: sample.t,
        scrolling,
        dictationCandidate: postureState.candidate,
      });
      if (traceIndex === index + 1 && label) console.log(`  ${sample.t}ms ${label}`);
    }
  }
  const samples = recording.samples || [];
  const lastTime = samples.length ? samples[samples.length - 1].t : 0;
  clock.advanceTo(lastTime + 1000);
  return actions;
}

if (!Array.isArray(data.recordings) || !data.recordings.length) {
  console.error('No recordings found in the capture file.');
  process.exit(2);
}

let passed = 0;
let checked = 0;
let stale = 0;
for (const [index, recording] of data.recordings.entries()) {
  const expected = expectedAction[recording.label];
  if (!expected) {
    console.log(`SKIP ${index + 1}: unknown label “${recording.label}”`);
    continue;
  }
  if (['next', 'previous'].includes(recording.label) &&
      !(recording.samples || []).some((sample) => Number.isFinite(sample.orientation?.gamma))) {
    stale += 1;
    console.log(`STALE ${index + 1} ${recording.label}: no orientation data; re-record with the updated recorder`);
    continue;
  }
  checked += 1;
  const actual = replay(recording, index);
  const ok = expected.join(',') === actual.join(',');
  if (ok) passed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${index + 1} ${recording.label}: expected [${expected.join(', ')}], got [${actual.join(', ')}]`);
}

console.log(`\n${passed}/${checked} current recordings matched; ${stale} need re-recording for orientation data.`);
if (passed !== checked) process.exitCode = 1;
