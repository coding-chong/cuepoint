import { test } from 'node:test';
import assert from 'node:assert/strict';
const DIST = 'file:///' + process.env.APPDATA.replace(/\\/g, '/') + '/npm/node_modules/@smallthinkingmachines/video-context-mcp/dist';
const { loadConfig } = await import(DIST + '/config.js');

/**
 * OCR is a separate concern from keyframes and must default to off.
 *
 * peek_frame hands the image itself to a vision model, which reads it better than any
 * OCR pass, so frames are the essential output and OCR only adds a keyword index over
 * on-screen text. On a Chinese video the bundled wasm path fell back to the English
 * model without saying so: 126 OCR blocks of pure noise, minutes of ingest time, and no
 * error anywhere.
 */
test('OCR is disabled unless explicitly enabled', () => {
  const saved = process.env.VCM_OCR;
  try {
    delete process.env.VCM_OCR;
    assert.equal(loadConfig().ocrEnabled, false, 'default must be off');

    process.env.VCM_OCR = 'on';
    assert.equal(loadConfig().ocrEnabled, true, 'VCM_OCR=on must enable it');

    process.env.VCM_OCR = 'whatever';
    assert.equal(loadConfig().ocrEnabled, false, 'only the literal "on" enables it');
  } finally {
    if (saved === undefined) delete process.env.VCM_OCR;
    else process.env.VCM_OCR = saved;
  }
});