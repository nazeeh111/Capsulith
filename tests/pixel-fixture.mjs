/* SPDX-License-Identifier: GPL-2.0-only */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

// Exercise the workbench's visual controller with ordinary image fixtures.
// The display test has no application bootstrap, worker or processing step.
const read = name => readFileSync(new URL('../studio/' + name, import.meta.url), 'utf8');
const script = read('image.mjs');
const html = read('image.html');
function section(text, start, end) {
  const a = text.indexOf(start), b = text.indexOf(end, a);
  assert(a >= 0 && b > a, 'Missing workbench section ' + start);
  return text.slice(a, b);
}

export const viewScript = [
  'const MAX_FILE_BYTES=1048576;',
  "let input=null, result=null, selection={x:0,y:0};",
  section(script, 'const number =', '\n'),
  section(script, 'function imageView(', 'function lifecycle('),
  section(script, 'function showCanvas(', 'function hideCanvas('),
  section(script, '// Image comparison starts here.', '// End of the isolated pixel view.'),
  `
  function display(source, returned) {
    input=source ? {pixels:source} : null;
    result=returned;
    const current=returned || source;
    selection=current ? {x:Math.floor(current.width/2), y:Math.floor(current.height/2)} : {x:0,y:0};
    if(current)showCanvas('source-canvas',source || returned);
    if(returned)showCanvas('result-canvas',returned);
    $('view-result').disabled=!returned;
    $('pixel-x').disabled=$('pixel-y').disabled=!current;
    renderPixel();
  }
  globalThis.viewer={display,comparePng,comparePixels};
  `
].join('\n');

export const fixturePage = section(html, '<!doctype html>', '  <script type="module"') + `
  <script type="module" src="./fixture.mjs"></script></head>
  <body><main><h1>Orbit <span>/ PNG display test</span></h1>
    <p>Archived images only. No processing run.</p>
    <div class="workbench">
  ` + section(html, '<section class="views"', '<div id="comparison"') + `
    </section></div></main></body></html>`;

// The unit harness fails on missing controls and captures the data actually
// sent to each canvas. The browser test exercises the real DOM and layout.
export function mount(options = {}) {
  const elements = new Map();
  class Frame {
    constructor(data, width, height) {
      Object.assign(this, {data, width, height});
    }
  }
  const $ = id => {
    assert(html.includes('id="' + id + '"'), 'Missing #' + id);
    if (!elements.has(id)) elements.set(id, {
      id, value: '2', dataset: {}, style: {}, validity: {valid: true}, events: {},
      setAttribute(key, value) { this[key] = value; },
      addEventListener(key, fn) { this.events[key] = fn; },
      focus() { this.focused = true; },
      getBoundingClientRect() { return {left: 0, top: 0, width: 120, height: 80}; },
      getContext() {
        if (options.context) return options.context(this);
        return {
          clearRect() {}, fillRect() {}, strokeRect() {},
          putImageData: frame => { this.frame = frame; }
        };
      }
    });
    return elements.get(id);
  };
  const scope = {
    $, AbortController, URL, ImageData: options.ImageData || Frame, fetch: options.fetch,
    browserPng: options.browserPng || (async () => options.png)
  };
  const url = JSON.stringify('https://fixture.test/studio/image.mjs');
  runInNewContext(viewScript.replaceAll('import.meta.url', url), scope);
  const fire = (id, key = 'click', event = {}) => $(id).events[key](event);
  return {...scope.viewer, $, fire};
}
