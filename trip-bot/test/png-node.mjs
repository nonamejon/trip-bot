// The same drawing library as the Worker (src/png.js), loaded from Node for the tests and previews.
import fs from 'node:fs';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
const here = new URL('..', import.meta.url);
let ready, fonts;
export async function nodePng(svg, width = 1000) {
  await (ready ||= initWasm(fs.readFileSync(new URL('node_modules/@resvg/resvg-wasm/index_bg.wasm', here))));
  fonts ||= ['Regular', 'SemiBold', 'Bold'].map((n) => new Uint8Array(fs.readFileSync(new URL(`assets/fonts/Inter-${n}.otf`, here))));
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' } });
  const img = r.render(), png = img.asPng();
  img.free(); r.free();
  return png;
}
