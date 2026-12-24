'use strict';
// Capturing a screen: used by the host window, and by the small window that
// each further screen gets.
const QUALITY = {
  smooth: { hint: 'motion', rate: 2.5e6, scale: 1.5, fps: 30 },
  balanced: { hint: 'motion', rate: 8e6, scale: 1, fps: 30 },
  sharp: { hint: 'detail', rate: 16e6, scale: 1, fps: 30 },
};

async function tuneSender(sender, quality, active = true) {
  const q = QUALITY[quality];
  if (sender.track) sender.track.contentHint = q.hint;
  const p = sender.getParameters();
  if (!p.encodings?.length) return;
  Object.assign(p.encodings[0], { active, maxBitrate: q.rate, maxFramerate: q.fps, scaleResolutionDownBy: q.scale });
  p.degradationPreference = quality === 'smooth' ? 'maintain-framerate' : 'maintain-resolution';
  await sender.setParameters(p);
}

// Needs a user gesture, which the program provides after its own approval step
async function grabScreen(withSound) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor', frameRate: { ideal: 30, max: 30 } }, audio: withSound && { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: withSound ? 'include' : 'exclude' });
  const [track] = stream.getVideoTracks();
  const [noise] = stream.getAudioTracks();
  const s = track.getSettings();
  if ((s.displaySurface || 'monitor') !== 'monitor') { track.stop(); noise?.stop(); throw new Error('not a screen'); }
  await desk.call('capture:source', s.deviceId || '', s.width || 0, s.height || 0);
  return { track, noise };
}
