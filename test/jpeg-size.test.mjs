import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jpegSize } from '../runtime/pipeline/frames.js';

/**
 * peek_frame / crop_region now read the dimensions of the image actually served instead of
 * reusing the stored keyframe's width/height. These pin the tiny SOF parser they rely on.
 */

function fakeJpeg(width, height, marker = 0xC0) {
  const soi = Buffer.from([0xFF, 0xD8]);
  const app0 = Buffer.from([0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.alloc(13);
  sof[0] = 0xFF; sof[1] = marker;
  sof.writeUInt16BE(11, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  return Buffer.concat([soi, app0, sof, Buffer.from([0xFF, 0xD9])]);
}

test('jpegSize reads width and height from SOF0', () => {
  assert.deepEqual(jpegSize(fakeJpeg(854, 478)), { width: 854, height: 478 });
});

test('jpegSize skips APPn segments and finds the SOF marker', () => {
  assert.deepEqual(jpegSize(fakeJpeg(1024, 576, 0xC2)), { width: 1024, height: 576 });
});

test('jpegSize returns null for bytes that are not a JPEG', () => {
  assert.equal(jpegSize(Buffer.from('not a jpeg')), null);
});
