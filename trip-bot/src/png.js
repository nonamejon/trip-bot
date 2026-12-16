// SVG to PNG inside the Worker (resvg, compiled to WebAssembly) with the bot's own fonts (assets/fonts, made by
// scripts/fonts.py). Loaded only when a picture is drawn; the tests draw with the same library from Node.
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm';
import regular from '../assets/fonts/Inter-Regular.otf';
import semibold from '../assets/fonts/Inter-SemiBold.otf';
import bold from '../assets/fonts/Inter-Bold.otf';

let ready;
export async function toPng(svg, width = 1000) {
  await (ready ||= initWasm(wasm));
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: width },
    font: { fontBuffers: [regular, semibold, bold].map((b) => new Uint8Array(b)), loadSystemFonts: false, defaultFontFamily: 'Inter' } });
  const img = r.render(), png = img.asPng();
  img.free(); r.free();
  return png;
}
