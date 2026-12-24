(function () {
  "use strict";

  var API = "https://babylog.chaeson.link";
  var AUTH_DOMAIN = "";
  var CLIENT_ID = "";
  var REDIRECT_URI = "";
  var REFRESH_KEY = "babylog:legacy:refresh";
  var SESSION_KEY = "babylog:legacy:session";
  var PENDING_KEY = "babylog:legacy:oauth";
  var $ = function (id) { return document.getElementById(id); };
  var familyId = "";
  var cameraId = "";
  var stream = null;
  var participantId = "";
  var cursor = "";
  var peers = {};
  var pendingCandidates = {};
  var idToken = "";
  var tokenExpiresAt = 0;
  var stopped = false;
  var iceServers = [];

  function show(id) { $(id).className = $(id).className.replace(/\s*hidden/g, ""); }
  function hide(id) { if (($(id).className + " ").indexOf("hidden ") < 0) $(id).className += " hidden"; }
  function setStatus(message) {
    $("loading-status").textContent = message;
    $("camera-status").textContent = message;
  }
  function setError(message) {
    hide("loading-card"); hide("camera-card"); hide("start-card"); hide("login-card");
    $("error-message").textContent = message || "요청을 처리하지 못했어요.";
    show("error-card");
  }
  function base64url(bytes) {
    var binary = ""; var i;
    for (i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function randomValue(size) {
    var bytes = new Uint8Array(size); window.crypto.getRandomValues(bytes); return base64url(bytes);
  }
  function queryValue(name) {
    var pairs = window.location.search.replace(/^\?/, "").split("&"); var i; var pair;
    for (i = 0; i < pairs.length; i += 1) { pair = pairs[i].split("="); if (decodeURIComponent(pair[0] || "") === name) return decodeURIComponent((pair[1] || "").replace(/\+/g, " ")); }
    return "";
  }
  function parseJson(response) {
    return response.text().then(function (text) {
      var data = {}; try { data = text ? JSON.parse(text) : {}; } catch (ignore) {}
      if (!response.ok) throw new Error(data.detail || data.message || "서버 요청에 실패했어요. (" + response.status + ")");
      return data;
    });
  }
  function api(path, options, authenticated) {
    options = options || {};
    var headers = { "Accept": "application/json" };
    if (options.body) headers["Content-Type"] = "application/json";
    if (authenticated && validToken()) headers.Authorization = "Bearer " + idToken;
    var config = { method: options.method || "GET", headers: headers, cache: "no-store" };
    if (options.body) config.body = JSON.stringify(options.body);
    return window.fetch(API + "/api/v1" + path, config).then(parseJson);
  }
  function validToken() { return !!idToken && Date.now() < tokenExpiresAt; }
  function saveToken(data) {
    idToken = data.idToken; tokenExpiresAt = Date.now() + data.expiresIn * 1000;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ idToken: idToken, expiresAt: tokenExpiresAt })); } catch (ignore) {}
    if (data.refreshToken) try { localStorage.setItem(REFRESH_KEY, data.refreshToken); } catch (ignore2) {}
  }
  function restoreToken() {
    var saved; var refresh;
    try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null"); } catch (ignore) { saved = null; }
    if (saved && saved.idToken && saved.expiresAt > Date.now()) { idToken = saved.idToken; tokenExpiresAt = saved.expiresAt; return Promise.resolve(true); }
    try { refresh = localStorage.getItem(REFRESH_KEY); } catch (ignore2) { refresh = ""; }
    if (!refresh) return Promise.resolve(false);
    return api("/auth/refresh", { method: "POST", body: { refreshToken: refresh } }, false).then(function (data) {
      saveToken(data); return true;
    }).catch(function () {
      idToken = ""; tokenExpiresAt = 0;
      try { localStorage.removeItem(REFRESH_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (ignore3) {}
      return false;
    });
  }
  function finishCallback() {
    var code = queryValue("code"); var returnedState = queryValue("state"); var pending;
    if (!code) return Promise.resolve(false);
    try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null"); } catch (ignore) { pending = null; }
    if (!pending || pending.state !== returnedState || Date.now() - pending.createdAt > 600000) return Promise.reject(new Error("로그인 연결이 만료됐어요. 다시 로그인해 주세요."));
    try { sessionStorage.removeItem(PENDING_KEY); window.history.replaceState({}, document.title, REDIRECT_URI); } catch (ignore2) {}
    return api("/auth/token", { method: "POST", body: { code: code, codeVerifier: pending.verifier, redirectUri: REDIRECT_URI } }, false).then(function (data) {
      saveToken(data); return true;
    });
  }
  function prepareLogin() {
    if (!window.crypto || !window.crypto.subtle || !window.crypto.getRandomValues) return Promise.reject(new Error("이 Safari에서 안전한 로그인을 지원하지 않아요. iOS를 업데이트해 주세요."));
    var verifier = randomValue(32); var state = randomValue(24);
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier: verifier, state: state, createdAt: Date.now() })); }
    catch (error) { return Promise.reject(new Error("Safari의 개인정보 보호 설정에서 세션 저장을 허용해 주세요.")); }
    return window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then(function (digest) {
      var params = "client_id=" + encodeURIComponent(CLIENT_ID) + "&redirect_uri=" + encodeURIComponent(REDIRECT_URI) + "&response_type=code&scope=" + encodeURIComponent("openid email") + "&state=" + encodeURIComponent(state) + "&code_challenge=" + encodeURIComponent(base64url(new Uint8Array(digest))) + "&code_challenge_method=S256";
      return AUTH_DOMAIN + "/oauth2/authorize?" + params;
    });
  }
  function beginLogin() {
    setStatus("안전한 로그인 연결을 준비하고 있어요…");
    prepareLogin().then(function (url) { hide("loading-card"); hide("error-card"); show("login-card"); $("login-button").onclick = function () { window.location.href = url; }; })
      .catch(function (error) { setError(error.message); });
  }
  function connectFamily() {
    setStatus("가족 연결을 확인하고 있어요…");
    api("/session", { method: "POST" }, true).then(function (session) {
      if (!session.familyId) throw new Error("먼저 최신 휴대폰에서 가족과 아이 프로필을 등록해 주세요.");
      familyId = session.familyId; hide("loading-card"); hide("login-card"); hide("error-card"); show("start-card");
    }).catch(function (error) { setError(error.message); });
  }
  function initialize() {
    setStatus("로그인 상태를 확인하고 있어요…");
    var config = window.fetch(API + "/api/v1/session/config", { cache: "no-store" }).then(parseJson);
    config.then(function (settings) {
      AUTH_DOMAIN = settings.authDomain || ""; CLIENT_ID = settings.authClientId || ""; REDIRECT_URI = settings.legacyAuthRedirectUri || "";
      if (!AUTH_DOMAIN || !CLIENT_ID || !REDIRECT_URI) throw new Error("구형 홈캠 로그인 설정을 확인하지 못했어요.");
      if (!settings.authenticationRequired) { setError("이 홈캠은 가족 로그인 설정이 필요합니다."); return; }
      finishCallback().then(function () { return restoreToken(); }).then(function (ok) { if (ok) connectFamily(); else beginLogin(); });
    }).catch(function (error) { beginLogin(); setStatus("로그인 서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요."); window.console.error(error); });
  }
  function participant() { return randomValue(18); }
  function sendSignal(viewerId, type, payload) {
    return api("/families/" + encodeURIComponent(familyId) + "/cameras/" + encodeURIComponent(cameraId), { method: "POST", body: { side: "CAMERA", viewerId: viewerId, participantId: participantId, signalType: type, payload: payload } }, true);
  }
  function peerFor(viewerId) {
    var Peer = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    var pc = peers[viewerId]; var localStream = stream;
    if (pc) return pc;
    if (!Peer) throw new Error("이 Safari는 WebRTC 연결을 지원하지 않아요.");
    pc = new Peer({ iceServers: iceServers }); peers[viewerId] = pc;
    if (localStream) localStream.getTracks().forEach(function (track) { pc.addTrack(track, localStream); });
    pc.onicecandidate = function (event) {
      if (!event.candidate) return;
      var candidate = event.candidate;
      sendSignal(viewerId, "candidate", { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex }).catch(function (error) { window.console.error(error); });
    };
    pc.oniceconnectionstatechange = function () { if (pc.iceConnectionState === "failed") setStatus("영상 연결에 실패했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."); };
    return pc;
  }
  function handleSignal(signal) {
    var pc = peerFor(signal.viewerId); var queue = pendingCandidates[signal.viewerId] || [];
    if (signal.signalType === "candidate") {
      if (pc.remoteDescription) return pc.addIceCandidate(new RTCIceCandidate(signal.payload));
      queue.push(signal.payload); pendingCandidates[signal.viewerId] = queue; return Promise.resolve();
    }
    if (signal.signalType !== "offer") return Promise.resolve();
    return pc.setRemoteDescription(new RTCSessionDescription(signal.payload)).then(function () {
      var pending = pendingCandidates[signal.viewerId] || []; pendingCandidates[signal.viewerId] = [];
      return pending.reduce(function (chain, candidate) { return chain.then(function () { return pc.addIceCandidate(new RTCIceCandidate(candidate)); }); }, Promise.resolve());
    }).then(function () { return pc.createAnswer(); }).then(function (answer) { return pc.setLocalDescription(answer); })
      .then(function () { return sendSignal(signal.viewerId, "answer", pc.localDescription); });
  }
  function poll() {
    if (stopped) return;
    var query = "?side=CAMERA&participantId=" + encodeURIComponent(participantId) + "&after=" + encodeURIComponent(cursor);
    api("/families/" + encodeURIComponent(familyId) + "/cameras/" + encodeURIComponent(cameraId) + query, {}, true)
      .then(function (result) {
        if (result.status === "ENDED") { stopLocal(); setStatus("홈캠이 종료됐어요."); return; }
        var active = {}; (result.viewers || []).forEach(function (id) { active[id] = true; });
        Object.keys(peers).forEach(function (id) { if (!active[id]) { peers[id].close(); delete peers[id]; delete pendingCandidates[id]; } });
        $("viewer-count").textContent = result.viewers && result.viewers.length ? "현재 가족 기기 " + result.viewers.length + "대가 시청 중입니다." : "가족 홈캠 선택 목록에 표시 중입니다.";
        return (result.messages || []).reduce(function (chain, signal) {
          return chain.then(function () { cursor = signal.cursor; return handleSignal(signal); });
        }, Promise.resolve()).then(function () { if (!stopped) window.setTimeout(poll, 1000); });
      }).catch(function (error) { setStatus(error.message || "가족 기기 연결을 확인하고 있어요…"); if (!stopped) window.setTimeout(poll, 2000); });
  }
  var previewTimer;
  var previewAttempt = 0;
  function previewBlocked() {
    if (!$("preview-button")) return;
    if (!stream || stopped) return;
    $("camera-badge").textContent = "미리보기 확인 필요";
    $("preview-note").textContent = "미리보기가 멈췄어요. 가족 기기에는 계속 송출될 수 있습니다. 다시 재생해도 보이지 않으면 홈캠을 종료하고 다시 시작해 주세요.";
    show("preview-button");
  }
  function playPreview() {
    if (!stream || stopped) return;
    var video = $("local-video");
    var track = stream.getVideoTracks()[0];
    var attempt = ++previewAttempt;
    window.clearTimeout(previewTimer);
    if (!track || track.readyState === "ended") { previewBlocked(); return; }
    video.muted = true;
    video.playsInline = true;
    // Keep microphone audio on the outgoing stream only.
    var preview = stream;
    try { preview = new MediaStream([track]); } catch (ignore) {}
    video.srcObject = preview;
    if ($("preview-note")) $("preview-note").textContent = "카메라 영상을 확인하고 있어요…";
    if ($("preview-button")) hide("preview-button");
    var startTime = video.currentTime;
    function blocked() { if (attempt === previewAttempt) previewBlocked(); }
    function checkFrame() {
      if (attempt !== previewAttempt || !stream || stopped) return;
      if (video.paused || !video.videoWidth || video.readyState < 2 || track.muted || video.currentTime === startTime) return;
      window.clearTimeout(previewTimer);
      if ($("camera-badge")) $("camera-badge").textContent = "카메라 작동 중";
      if ($("preview-note")) $("preview-note").textContent = "";
      if ($("preview-button")) hide("preview-button");
    }
    video.ontimeupdate = checkFrame;
    video.onpause = function () { if (video.paused && !document.hidden) blocked(); };
    video.onerror = blocked;
    track.onmute = track.onended = blocked;
    track.onunmute = playPreview;
    previewTimer = window.setTimeout(blocked, 5000);
    try {
      var playback = video.play();
      if (playback && playback.catch) playback.catch(blocked);
    } catch (error) { blocked(); }
  }
  if ($("preview-button")) $("preview-button").onclick = playPreview;
  $("local-video").onclick = playPreview;
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && stream) playPreview();
  });
  function stopLocal() {
    ++previewAttempt;
    window.clearTimeout(previewTimer);
    $("local-video").srcObject = null;
    if ($("preview-note")) $("preview-note").textContent = "";
    if ($("preview-button")) hide("preview-button");
    if ($("camera-badge")) $("camera-badge").textContent = "준비 중";
    stopped = true;
    $("start-button").disabled = false;
    Object.keys(peers).forEach(function (id) { peers[id].close(); }); peers = {};
    if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
    stream = null;
  }
  function startCamera() {
    $("start-button").disabled = true;
    stopped = false; cursor = ""; participantId = participant(); peers = {}; pendingCandidates = {};
    api("/families/" + encodeURIComponent(familyId) + "/cameras", { method: "POST", body: { deviceName: "iPhone 6 홈캠" } }, true)
      .then(function (session) {
        cameraId = session.sessionId;
        hide("start-card"); hide("error-card"); show("camera-card"); setStatus("카메라 권한을 요청하고 있어요.");
        return api("/families/" + encodeURIComponent(familyId) + "/cameras/" + encodeURIComponent(cameraId) + "/ice-config", {}, true).then(function (config) {
          iceServers = config.iceServers || [];
          var constraints = { video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 360 }, aspectRatio: { ideal: 16 / 9 }, frameRate: { ideal: 15 } }, audio: true };
          var getMedia = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices) : null;
          if (!getMedia) throw new Error("이 Safari에서 카메라 API를 찾지 못했어요. 홈 화면 바로가기가 아닌 Safari에서 열어 주세요.");
          return getMedia(constraints).catch(function () { return getMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 360 }, aspectRatio: { ideal: 16 / 9 } }, audio: false }); });
        });
      }).then(function (media) {
        if (stopped) { media.getTracks().forEach(function (track) { track.stop(); }); return; }
        stream = media; playPreview();
        try { if (window.screen.orientation && window.screen.orientation.lock) window.screen.orientation.lock("landscape").catch(function () {}); } catch (ignore) {}
        setStatus("휴대폰을 가로로 돌려 주세요."); poll();
      }).catch(function (error) {
        if (cameraId) api("/families/" + encodeURIComponent(familyId) + "/cameras/" + encodeURIComponent(cameraId), { method: "DELETE" }, true).catch(function () {});
        stopLocal(); setError(error.message || "카메라를 시작하지 못했어요.");
      });
  }
  function endCamera() {
    if (!cameraId) return;
    api("/families/" + encodeURIComponent(familyId) + "/cameras/" + encodeURIComponent(cameraId), { method: "DELETE" }, true)
      .catch(function () {}).then(function () { stopLocal(); cameraId = ""; hide("camera-card"); show("start-card"); });
  }

  $("start-button").onclick = startCamera;
  $("end-button").onclick = endCamera;
  $("retry-button").onclick = initialize;
  $("logout-button").onclick = function () {
    try { localStorage.removeItem(REFRESH_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (ignore) {}
    idToken = ""; tokenExpiresAt = 0;
    var logout = AUTH_DOMAIN + "/logout?client_id=" + encodeURIComponent(CLIENT_ID) + "&logout_uri=" + encodeURIComponent(REDIRECT_URI);
    window.location.href = logout;
  };
  window.addEventListener("pagehide", stopLocal);
  initialize();
}());
