export async function camera(signal, hd, onError) {
  const { default: Engine, AliRtcVideoTrack, AliRtcLogLevel } = await import('./vendor/tryon-artc.js');
  Engine.setLogLevel(AliRtcLogLevel.NONE);
  if (!(await Engine.isSupported('sendrecv')).support) throw Error('unsupported');
  signal.throwIfAborted();
  const engine = Engine.createInstance();
  const cam = AliRtcVideoTrack.AliRtcVideoTrackCamera;
  let target, local;
  const track = (userId) => engine.getVideoTrack({ userId, streamType: 0 });
  const stop = async () => {
    local?.stop();
    if (target)
      try {
        engine.subscribeRemoteMediaStream(target, cam, false, false);
      } catch {}
    for (const action of [
      () => engine.publishLocalVideoStream(false),
      () => engine.stopPreview(),
      () => engine.leaveChannel(),
      () => engine.destroy(),
    ]) {
      try {
        await action();
      } catch {}
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  await engine.publishLocalAudioStream(false);
  engine.setDefaultSubscribeAllRemoteAudioStreams(false);
  engine.setDefaultSubscribeAllRemoteVideoStreams(false);
  await engine.setCameraCapturerConfiguration({
    cameraDirection: 1,
    width: hd ? 1280 : 960,
    height: hd ? 720 : 540,
    frameRate: 24,
  });
  signal.throwIfAborted();
  // Pass the exact consented video track to ARTC. Avoid a second device request on join.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'user' },
      width: { ideal: hd ? 1280 : 960 },
      height: { ideal: hd ? 720 : 540 },
      frameRate: { ideal: 24, max: 30 },
    },
  });
  local = stream.getVideoTracks()[0];
  if (signal.aborted) {
    local?.stop();
    throw Error('closed');
  }
  let bound = false;
  async function bind() {
    if (!bound) await engine.switchCamera(undefined, local);
    signal.throwIfAborted();
    if ((await track())?.id !== local.id || local.readyState !== 'live') throw Error('camera');
    bound = true;
  }
  if (!local || local.readyState !== 'live') throw Error('camera');
  engine.on('occurError', (error) => {
    if (signal.aborted) return;
    if (error.code === 17039622) {
      // Device changes and orientation changes can temporarily mute a valid track.
      const interrupted = local;
      const timer = setTimeout(() => {
        if (!signal.aborted && local === interrupted && (local.muted || local.readyState !== 'live')) {
          onError('camera');
        }
      }, 1500);
      signal.addEventListener('abort', () => clearTimeout(timer), {once: true});
    } else if (error.code >= 17039620 && error.code <= 17039623) onError('camera');
    else if (target) onError('connection');
  });
  return {
    local,
    bind,
    async flip() {
      await bind();
      await engine.switchCamera();
      local = await track();
      if (signal.aborted) local?.stop();
      return local;
    },
    async publish({ rtc, render_uid }, render) {
      target = String(render_uid);
      const subscribe = (uid) => {
        if (!signal.aborted && String(uid) === target)
          engine.subscribeRemoteMediaStream(target, cam, true, false);
      };
      engine.on('remoteTrackAvailableNotify', (uid, a, v) => {
        if (v & cam) subscribe(uid);
      });
      engine.on('videoSubscribeStateChanged', async (uid, old, state) => {
        if (String(uid) !== target || state !== 3 || signal.aborted) return;
        try {
          const video = await track(target);
          if (video && !signal.aborted) await render(video);
        } catch {
          if (!signal.aborted) onError('connection');
        }
      });
      await engine.joinChannel(rtc.token, String(rtc.user_id));
      if (signal.aborted) {
        await stop();
        return;
      }
      await engine.publishLocalVideoStream(true);
    },
  };
}
