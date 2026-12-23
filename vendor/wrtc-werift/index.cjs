'use strict';

/**
 * Pure-JS stand-in for @roamhq/wrtc backed by werift.
 *
 * zapo's VoIP media layer only needs a standard RTCPeerConnection: it dials
 * the WhatsApp relay over an SCTP data channel (`wa-web-call`), rewrites the
 * SDP for the relay endpoint and then exchanges WARP packets. werift
 * implements ICE, DTLS, SCTP data channels and RTP in TypeScript, so it runs
 * on platforms where @roamhq/wrtc has no native prebuild (e.g. Android arm64).
 */
const werift = require('werift');

module.exports = {
  RTCPeerConnection: werift.RTCPeerConnection,
  RTCSessionDescription: werift.RTCSessionDescription,
  RTCIceCandidate: werift.RTCIceCandidate,
  MediaStream: werift.MediaStream,
  MediaStreamTrack: werift.MediaStreamTrack,
};
