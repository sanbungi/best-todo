import test from 'node:test';
import assert from 'node:assert/strict';
import { voiceSupport, startVoice } from '../public/voice.js';

test('voiceSupport prefers the Android bridge and skips Electron', () => {
  assert.equal(
    voiceSupport({ AndroidApp: { startVoice() {}, voiceAvailable: () => true } }),
    'android',
  );
  assert.equal(voiceSupport({ bestTodoDesktop: {}, webkitSpeechRecognition: class {} }), null);
  assert.equal(voiceSupport({ webkitSpeechRecognition: class {} }), 'web');
  assert.equal(voiceSupport({}), null);
});

test('voiceSupport needs a real recognizer behind the Android bridge', () => {
  assert.equal(
    voiceSupport({ AndroidApp: { startVoice() {}, voiceAvailable: () => false } }),
    null,
  );
  assert.equal(
    voiceSupport({ AndroidApp: { startVoice() {} }, webkitSpeechRecognition: class {} }),
    null,
  );
});

function fakeWebSpeech(win) {
  const instances = [];
  win.webkitSpeechRecognition = function FakeRecognition() {
    this.lang = '';
    this.interimResults = false;
    this.continuous = true;
    this.stopCalls = 0;
    this.stop = () => this.stopCalls++;
    this.start = () => (this.started = true);
    instances.push(this);
  };
  return instances;
}

test('web startVoice streams interim then final text and ends once', () => {
  const win = {};
  const instances = fakeWebSpeech(win);
  const text = [];
  const ends = [];
  const stop = startVoice(
    { lang: 'ja-JP', onText: (t, final) => text.push([t, final]), onEnd: (e) => ends.push(e) },
    win,
  );
  const recognition = instances[0];
  assert.equal(recognition.lang, 'ja-JP');
  assert.equal(recognition.interimResults, true);
  assert.equal(recognition.continuous, false);
  assert.equal(recognition.started, true);
  recognition.onresult({ results: [{ isFinal: false, 0: { transcript: 'hello' } }] });
  recognition.onresult({
    results: [
      { isFinal: true, 0: { transcript: 'hello world' } },
      { isFinal: false, 0: { transcript: 'and more' } },
    ],
  });
  recognition.onresult({
    results: [
      { isFinal: true, 0: { transcript: 'hello world' } },
      { isFinal: true, 0: { transcript: ' and more' } },
    ],
  });
  // Each event carries the whole session, so the text is joined rather than appended.
  assert.deepEqual(text, [
    ['hello', false],
    ['hello worldand more', false],
    ['hello world and more', true],
  ]);
  recognition.onend();
  recognition.onend(); // The end callback fires only once.
  assert.deepEqual(ends, [undefined]);
  stop();
  assert.equal(recognition.stopCalls, 1);
});

test('web startVoice keeps permission errors and drops no-speech', () => {
  for (const [error, expected] of [
    ['not-allowed', ['not-allowed']],
    ['service-not-allowed', ['service-not-allowed']],
    ['no-speech', [undefined]],
    ['aborted', [undefined]],
  ]) {
    const win = {};
    const instances = fakeWebSpeech(win);
    const ends = [];
    startVoice({ lang: 'en-US', onText() {}, onEnd: (e) => ends.push(e) }, win);
    const recognition = instances[0];
    recognition.onerror({ error });
    recognition.onend();
    assert.deepEqual(ends, expected, error);
  }
});

test('android startVoice delivers the dialog result and clears the hook', () => {
  const win = {
    lang: null,
    AndroidApp: { startVoice: (l) => (win.lang = l), voiceAvailable: () => true },
  };
  const text = [];
  const ends = [];
  const stop = startVoice(
    { lang: 'ja-JP', onText: (t, final) => text.push([t, final]), onEnd: (e) => ends.push(e) },
    win,
  );
  assert.equal(win.lang, 'ja-JP');
  assert.equal(typeof win.bestTodoVoiceResult, 'function');
  win.bestTodoVoiceResult({ text: 'abc' });
  assert.deepEqual(text, [['abc', true]]);
  assert.deepEqual(ends, [undefined]);
  assert.ok(!('bestTodoVoiceResult' in win));
  stop();
});

test('android startVoice reports dialog errors without text', () => {
  const win = { AndroidApp: { startVoice() {}, voiceAvailable: () => true } };
  const text = [];
  const ends = [];
  startVoice(
    { lang: 'ja-JP', onText: (t, f) => text.push([t, f]), onEnd: (e) => ends.push(e) },
    win,
  );
  win.bestTodoVoiceResult({ error: 'x' });
  assert.deepEqual(text, []);
  assert.deepEqual(ends, ['x']);
});

test('android startVoice drops aborted and keeps other dialog errors', () => {
  for (const [error, expected] of [
    ['aborted', [undefined]],
    ['no-match', ['no-match']],
  ]) {
    const win = { AndroidApp: { startVoice() {}, voiceAvailable: () => true } };
    const ends = [];
    startVoice({ lang: 'ja-JP', onText() {}, onEnd: (e) => ends.push(e) }, win);
    win.bestTodoVoiceResult({ error });
    assert.deepEqual(ends, expected, error);
  }
});

test('android startVoice reports a failed start once and clears the hook', () => {
  const win = {
    AndroidApp: {
      startVoice() {
        throw new Error('no dialog');
      },
      voiceAvailable: () => true,
    },
  };
  const ends = [];
  const stop = startVoice({ lang: 'ja-JP', onText() {}, onEnd: (e) => ends.push(e) }, win);
  assert.deepEqual(ends, ['start-failed']);
  assert.ok(!('bestTodoVoiceResult' in win));
  stop();
  assert.deepEqual(ends, ['start-failed']);
});

test('android startVoice ignores a result that arrives after stop', () => {
  const win = { AndroidApp: { startVoice() {}, voiceAvailable: () => true } };
  const text = [];
  const ends = [];
  const stop = startVoice(
    { lang: 'ja-JP', onText: (t, f) => text.push([t, f]), onEnd: (e) => ends.push(e) },
    win,
  );
  stop();
  win.bestTodoVoiceResult({ text: 'late' });
  assert.deepEqual(text, []);
  assert.deepEqual(ends, []);
});

test('unsupported startVoice ends immediately with a no-op stop', () => {
  const ends = [];
  const stop = startVoice({ lang: 'ja-JP', onText() {}, onEnd: (e) => ends.push(e) }, {});
  assert.deepEqual(ends, ['unsupported']);
  stop();
  assert.deepEqual(ends, ['unsupported']);
});
