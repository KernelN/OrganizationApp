/**
 * Two soft notes for the end of a meal, break or interruption. Browsers may block
 * sound until the page has been clicked; the on-screen message still shows.
 */
export function playChime() {
  try {
    const context = new AudioContext();
    [660, 880].forEach((frequency, i) => {
      const at = context.currentTime + i * 0.25;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.15, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.6);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.6);
    });
    setTimeout(() => context.close(), 1200);
  } catch {
    // No audio available
  }
}
