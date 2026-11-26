/**
 * Vercel Serverless Function: api/audio.js
 * Endpoint chuyên dụng cho truyền giọng nói bộ đàm (PTT Walkie-Talkie 8kHz 8-bit PCM)
 * Ủy quyền lưu trữ về api/status.js để đồng bộ hoàn toàn với hàng đợi lệnh ESP32.
 */

import statusHandler from './status.js';

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const patchedReq = {
      ...req,
      query: { ...(req.query || {}), audio: '1' }
    };
    return statusHandler(patchedReq, res);
  }
  return statusHandler(req, res);
}

