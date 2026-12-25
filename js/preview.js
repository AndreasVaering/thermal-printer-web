// The print preview: the printer's own drawing code (firmware lib/Preview,
// compiled to vendor/printer-preview.wasm by tools/wasm/build.sh) run in the
// browser. renderJob() takes a job as it would go over MQTT and returns the
// picture the printer would print, 384 dots wide.

import { localDay, minuteOfDay } from './lib.js';

let exportsP = null;

// The few WASI calls the module can make. Nothing it does reaches files or
// the network: it only draws into its own memory.
function wasiShim(getMemory) {
  const ENOSYS = 52;
  return new Proxy({
    fd_write(fd, iovs, count, written) {
      const view = new DataView(getMemory().buffer);
      let total = 0;
      for (let i = 0; i < count; i++) total += view.getUint32(iovs + i * 8 + 4, true);
      view.setUint32(written, total, true);
      return 0;
    },
    proc_exit(code) { throw new Error(`preview exited (${code})`); },
  }, { get: (target, name) => target[name] ?? (() => ENOSYS) });
}

// From a fetch() response (streamed) or the module's bytes.
export async function instantiatePreview(source) {
  let memory = null;
  const imports = { wasi_snapshot_preview1: wasiShim(() => memory) };
  const { instance } = source instanceof Promise && WebAssembly.instantiateStreaming
    ? await WebAssembly.instantiateStreaming(source, imports)
    : await WebAssembly.instantiate(source instanceof Promise ? await (await source).arrayBuffer() : source, imports);
  memory = instance.exports.memory;
  instance.exports._initialize();
  return instance.exports;
}

export function loadPreview(url = 'vendor/printer-preview.wasm') {
  if (!exportsP) {
    exportsP = instantiatePreview(fetch(url)).catch((err) => {
      console.warn('Print preview unavailable:', err);
      return null;
    });
  }
  return exportsP;
}

const encoder = new TextEncoder();

function withString(e, text, fn) {
  const bytes = encoder.encode(`${text}\0`);
  const ptr = e.tp_alloc(bytes.length);
  try {
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
    return fn(ptr, bytes.length - 1);
  } finally {
    e.tp_free(ptr);
  }
}

function cString(e, ptr) {
  const mem = new Uint8Array(e.memory.buffer);
  let end = ptr;
  while (mem[end] !== 0 && end - ptr < 512) end++;
  return new TextDecoder().decode(mem.subarray(ptr, end));
}

// -> { height, rows } (48 bytes a row, MSB = leftmost dot, 1 = black),
//    { nothing: true } for jobs that print nothing, or { refused: reason }.
export function renderJob(e, job, { date = new Date(), newsSources = '', morningParts = '' } = {}) {
  const mask = (fn, list) => (list ? withString(e, list, (p) => Math.max(0, fn(p))) : 0);
  const news = mask(e.tp_news_mask, newsSources);
  const parts = mask(e.tp_parts_mask, morningParts);
  const seed = Number.isInteger(job.seed) ? job.seed : 1;
  const height = withString(e, JSON.stringify(job), (p, n) =>
    e.tp_render(p, n, localDay(date), minuteOfDay(date), seed >>> 0, news, parts));
  if (height < 0) return { refused: cString(e, e.tp_why()) };
  if (height === 0) return { nothing: true };
  return { height, rows: new Uint8Array(e.memory.buffer, e.tp_rows(), height * 48).slice() };
}

// A user-made tool (tool/1 text) filled in with values (JSON text, "" for its
// defaults): same answers as renderJob.
export function renderTool(e, toolText, valuesText = '', { date = new Date(), newsSources = '', morningParts = '' } = {}) {
  const mask = (fn, list) => (list ? withString(e, list, (p) => Math.max(0, fn(p))) : 0);
  const news = mask(e.tp_news_mask, newsSources);
  const parts = mask(e.tp_parts_mask, morningParts);
  const height = withString(e, toolText, (tp, tn) => withString(e, valuesText, (vp, vn) =>
    e.tp_render_tool(tp, tn, vp, vn, localDay(date), minuteOfDay(date), 1, news, parts)));
  if (height < 0) return { refused: cString(e, e.tp_why()) };
  if (height === 0) return { nothing: true };
  return { height, rows: new Uint8Array(e.memory.buffer, e.tp_rows(), height * 48).slice() };
}

// '' if the printer would save this tool, else why (English).
export function checkTool(e, toolText) {
  return withString(e, toolText, (p, n) => (e.tp_check_tool(p, n) === 0 ? '' : cString(e, e.tp_why())));
}

// Draws a rendered job on a canvas, one canvas pixel per printer dot.
export function drawRows(canvas, { height, rows }, ink = [38, 38, 45], paper = [253, 253, 248]) {
  canvas.width = 384;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(384, height);
  const px = img.data;
  for (let y = 0; y < height; y++) {
    for (let bx = 0; bx < 48; bx++) {
      const byte = rows[y * 48 + bx];
      for (let bit = 0; bit < 8; bit++) {
        const i = (y * 384 + bx * 8 + bit) * 4;
        const c = byte & (0x80 >> bit) ? ink : paper;
        px[i] = c[0];
        px[i + 1] = c[1];
        px[i + 2] = c[2];
        px[i + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}
