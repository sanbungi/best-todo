// Voice input helpers, kept free of DOM so they can be tested with fakes.

// 'android' | 'web' | null, by what can run the microphone in this window.
export function voiceSupport(win = globalThis) {
  if (typeof win.AndroidApp?.startVoice === 'function')
    // The Web Speech API does not work inside the Android WebView.
    return win.AndroidApp.voiceAvailable?.() ? 'android' : null;
  // The Web Speech API does not actually work inside Electron.
  if (win.bestTodoDesktop) return null;
  if (win.SpeechRecognition || win.webkitSpeechRecognition) return 'web';
  return null;
}

// Starts recognition and returns a stop function.
// onText(text, final): the whole transcript so far; final once nothing is pending.
// onEnd(error): once, at the end; undefined on success, else an error string.
export function startVoice({ lang, onText, onEnd }, win = globalThis) {
  if (voiceSupport(win) === 'web') {
    const recognition = new (win.SpeechRecognition || win.webkitSpeechRecognition)();
    let error;
    let ended = false;
    recognition.lang = lang;
    recognition.interimResults = true;
    recognition.continuous = false;
    // event.results holds every segment of the session, so join them instead of appending.
    recognition.onresult = (event) => {
      const results = Array.from(event.results);
      onText(
        results.map((r) => r[0].transcript).join(''),
        results.every((r) => r.isFinal),
      );
    };
    recognition.onerror = (event) => {
      // 'aborted' and 'no-speech' are not failures.
      if (event.error !== 'aborted' && event.error !== 'no-speech') error = event.error;
    };
    recognition.onend = () => {
      if (ended) return;
      ended = true;
      onEnd(error);
    };
    try {
      recognition.start();
    } catch {
      ended = true;
      onEnd('start-failed');
      return () => {};
    }
    return () => recognition.stop();
  }
  if (voiceSupport(win) === 'android') {
    let stopped = false;
    // The dialog may still answer after stop; the late result is ignored.
    win.bestTodoVoiceResult = (result) => {
      if (stopped) return;
      delete win.bestTodoVoiceResult;
      if (result.text) onText(result.text, true);
      // Cancelling the dialog is not a failure.
      onEnd(result.error === 'aborted' ? undefined : result.error);
    };
    try {
      win.AndroidApp.startVoice(lang);
    } catch {
      delete win.bestTodoVoiceResult;
      onEnd('start-failed');
      return () => {};
    }
    // The OS owns the dialog, so stop only flags the session as done.
    return () => {
      stopped = true;
    };
  }
  onEnd('unsupported');
  return () => {};
}
