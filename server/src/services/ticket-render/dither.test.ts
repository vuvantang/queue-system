import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { toOneBitPng } from './dither.js';

function solid(w: number, h: number, v: number, a = 255): Uint8Array {
  const b = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) b.set([v, v, v, a], i * 4);
  return b;
}

function blackRatio(png: PNG): number {
  let black = 0;
  for (let i = 0; i < png.width * png.height; i++) if (png.data[i * 4] === 0) black++;
  return black / (png.width * png.height);
}

test('all-white stays white, all-black stays black', () => {
  const white = PNG.sync.read(toOneBitPng(solid(16, 16, 255), 16, 16));
  const black = PNG.sync.read(toOneBitPng(solid(16, 16, 0), 16, 16));
  for (let i = 0; i < 256; i++) {
    assert.equal(white.data[i * 4], 255);
    assert.equal(black.data[i * 4], 0);
  }
});

test('transparent pixels are treated as white', () => {
  const png = PNG.sync.read(toOneBitPng(solid(8, 8, 0, 0), 8, 8));
  assert.equal(blackRatio(png), 0);
});

test('50% gray dithers to ~half black pixels', () => {
  const png = PNG.sync.read(toOneBitPng(solid(64, 64, 128), 64, 64));
  const r = blackRatio(png);
  assert.ok(r >= 0.4 && r <= 0.6, `black ratio ${r}`);
});

test('output is 1-bit grayscale PNG', () => {
  const buf = toOneBitPng(solid(64, 64, 128), 64, 64);
  const png = PNG.sync.read(buf);
  assert.equal(png.depth, 1);
  assert.equal(png.colorType, 0);
  assert.equal(png.width, 64);
  assert.equal(png.height, 64);
});
