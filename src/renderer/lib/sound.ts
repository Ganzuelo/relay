let context: AudioContext | null = null;

/** Relay's notification chime: two soft rising notes, synthesized so no audio file ships with the app. */
export function playChime() {
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume();
    const start = context.currentTime + 0.02;
    [[880, 0], [1318.5, 0.12]].forEach(([freq, delay]) => {
      const osc = context!.createOscillator(), gain = context!.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = start + delay;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.18, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      osc.connect(gain).connect(context!.destination);
      osc.start(t);
      osc.stop(t + 0.5);
    });
  } catch { /* No audio device: the notification still shows. */ }
}
