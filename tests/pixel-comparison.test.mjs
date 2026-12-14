/* SPDX-License-Identifier: GPL-2.0-only */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from './pixel-fixture.mjs';

function image(width = 3, height = 2) {
  return {width, height, rgba: Uint8Array.from({length: width*height*4}, (_, i) => i % 256)};
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}
const file = (name = 'sample.png') => ({name, size: 8, arrayBuffer: async () => new ArrayBuffer(8)});

test('an exact match leaves both images intact and distinguishes their origins', async () => {
  const source = image(), returned = image(), png = image();
  source.rgba[0] = 250;
  const {display, $, comparePng, fire} = mount({png});
  display(source, returned);
  await comparePng(file());
  assert.equal($('check-summary').textContent, 'All 6 pixels match');
  assert.equal($('check-move').hidden, true);
  assert.equal($('check-spot').textContent, '(1, 1) · Match');
  assert.equal($('check-reference')['aria-pressed'], 'true');
  assert.match($('pixel-origin').textContent, /REFERENCE PNG/);
  fire('source-canvas', 'click', {clientX: 10, clientY: 10});
  assert.equal($('red').textContent, 250);
  assert.match($('pixel-origin').textContent, /BROWSER SOURCE/);
  fire('result-canvas', 'click', {clientX: 10, clientY: 10});
  assert.equal($('red').textContent, 0);
  assert.match($('pixel-origin').textContent, /NATIVE RETURNED/);
  for (const [id, pixels] of [['source', source], ['result', returned]]) {
    assert.deepEqual([...$(id+'-canvas').frame.data], [...pixels.rgba]);
    assert.equal($(id+'-marker').style.top, '25%');
  }
  fire('check-clear');
  assert.equal($('check-details').hidden, true);
  assert.equal($('check-orbit').hidden, true);
  assert.equal($('check-file').focused, true);
  assert.equal($('check-map').width, 1);
  assert.equal($('check-name').textContent, '');
  assert.equal($('current-0').textContent, '');
});

test('transparent RGB and alpha changes count, with indexed navigation in both directions', async () => {
  const current = image(), png = image();
  current.rgba[3] = png.rgba[3] = 0;
  png.rgba[0] = 255;
  png.rgba[1] = 0;
  png.rgba[23]++;
  const {display, $, comparePng, fire} = mount({png});
  display(current, null);
  await comparePng(file());
  assert.equal($('check-summary').textContent, 'Changed pixels · 2 / 6');
  assert.equal($('check-counts').textContent, '3 of 24 RGBA values differ · Largest change 255 / 255');
  assert.equal($('check-diff')['aria-pressed'], 'true');
  assert.equal($('delta-0').textContent, 255);
  assert.equal($('delta-1').textContent, 1);
  assert.equal($('delta-2').dataset.changed, 'false');
  assert.equal($('check-spot').textContent, '(0, 0) · Change 1 of 2');
  const map = $('check-map').frame.data;
  assert.deepEqual([...map.slice(0,4)], [...map.slice(-4)]);
  assert.notDeepEqual([...map.slice(0,4)], [...map.slice(4,8)]);
  fire('check-prev');
  assert.equal($('check-spot').textContent, '(2, 1) · Change 2 of 2');
  assert.equal($('delta-3').textContent, 1);
  fire('check-next');
  assert.equal($('check-spot').textContent, '(0, 0) · Change 1 of 2');
  const middle = () => fire('check-map', 'click', {clientX: 42, clientY: 41});
  middle();
  assert.equal($('check-spot').textContent, '(1, 1) · Match');
  fire('check-next');
  assert.equal($('check-spot').textContent, '(2, 1) · Change 2 of 2');
  middle();
  fire('check-prev');
  assert.equal($('check-spot').textContent, '(0, 0) · Change 1 of 2');
  fire('check-reference');
  assert.equal($('red').textContent, 255);
  fire('check-current');
  assert.equal($('red').textContent, 0);
});

test('keyboard inspection clamps to corners and permits editing a coordinate', () => {
  const {display, $, fire} = mount();
  display(image(), null);
  const x = $('pixel-x');
  x.value = '';
  fire('pixel-x', 'input');
  assert.equal(x.value, '');
  fire('pixel-x', 'change');
  assert.equal(x.value, 1);
  let handled = 0;
  const press = key => fire('source-canvas', 'keydown', {key, preventDefault() { handled++; }});
  press('Home');
  press('ArrowLeft');
  press('ArrowUp');
  assert.equal(x.value, 0);
  assert.equal($('pixel-y').value, 0);
  press('ArrowRight');
  assert.equal(x.value, 1);
  press('End');
  press('ArrowDown');
  press('Tab');
  assert.equal(handled, 6);
  assert.equal(x.value, 2);
  assert.equal($('pixel-y').value, 1);
  $('zoom').value = '8';
  fire('zoom', 'change');
  assert.equal($('source-canvas').style.width, '24px');
  assert.equal($('source-marker').style.top, '75%');
});

test('failed reads, incompatible sizes and oversized files keep the last valid comparison', async () => {
  const options = {png: image()};
  const {display, $, comparePng} = mount(options);
  display(null, image());
  await comparePng(file());
  options.png = image(1, 1);
  await comparePng(file('other.png'));
  assert.match($('check-notice').textContent, /3 × 2 PNG.*1 × 1.*Previous comparison kept/);
  await comparePng({size: 1048577});
  assert.match($('check-notice').textContent, /1 MiB/);
  await comparePng({arrayBuffer: async () => { throw Error('Read failed.'); }});
  assert.match($('check-notice').textContent, /Read failed.*Previous comparison kept/);
  assert.equal($('check-name').textContent, 'Reference · sample.png');
  assert.equal($('check-summary').textContent, 'All 6 pixels match');
  display(image(1, 1), null);
  assert.equal($('check-details').hidden, true);
  await comparePng(file('retry.png'));
  assert.equal($('check-name').textContent, 'Reference · retry.png');
  assert.equal($('check-summary').textContent, 'The single pixel matches');
});

test('a superseded read cannot overwrite a newer PNG, cleared view or new image', async () => {
  const {display, $, comparePng, fire} = mount({png: image()});
  display(image(), null);
  for (const action of ['replace', 'clear', 'new image']) {
    const delayed = deferred();
    const old = comparePng({name:'late.png', arrayBuffer: () => delayed.promise});
    if (action === 'replace') await comparePng(file('kept.png'));
    else if (action === 'clear') fire('check-clear');
    else display(image(), null);
    delayed.resolve(new ArrayBuffer(8));
    await old;
    assert.equal($('check-name').textContent, action === 'replace' ? 'Reference · kept.png' : '');
    assert.equal($('check-details').hidden, action !== 'replace');
  }
});

test('Orbit retries after a read failure and a late browser decode is ignored', async () => {
  let ok = false, url;
  const started = deferred(), delayed = deferred();
  const {display, $, fire} = mount({
    fetch: async value => {url = value.href; return {ok, blob: file};},
    browserPng: () => {started.resolve(); return delayed.promise;}
  });
  display(null, image(128, 96));
  assert.equal($('check-orbit').hidden, false);
  await fire('check-orbit');
  assert.equal(url, 'https://fixture.test/examples/qoi/orbit.png');
  assert.match($('check-notice').textContent, /Retry.*Current image kept/);
  ok = true;
  const pending = fire('check-orbit');
  await started.promise;
  fire('check-clear');
  assert.equal($('check-orbit').focused, true);
  delayed.resolve(image(128, 96));
  await pending;
  assert.equal($('check-details').hidden, true);
  assert.equal($('check-notice').textContent, '');
});

test('independent pixel groups verify edge shapes, sparse changes and the full 256 × 256 bound', () => {
  const {comparePixels} = mount();
  for (const [w,h,stride] of [[1,1,1], [1,256,5], [256,1,17], [127,95,29], [256,256,1]]) {
    const a = image(w,h), b = image(w,h);
    for (let i=0; i<w*h; i+=stride) b.rgba[4*i + (i%4)] ^= 7;
    const original = b.rgba.slice();
    const expected = [];
    for (let i=0; i<w*h; i++) {
      if (a.rgba.slice(4*i,4*i+4).some((v,c) => v!==b.rgba[4*i+c])) expected.push(i);
    }
    const {changed,channels,peak} = comparePixels(a,b);
    assert.deepEqual([...changed], expected);
    assert.equal(channels, expected.length);
    assert.equal(peak, 7);
    assert.deepEqual(b.rgba, original);
    assert.deepEqual(a.rgba, image(w,h).rgba);
  }
});

test('the comparison target stays named when the visible pane and lens change', async () => {
  const source = image(), returned = image(), png = image();
  source.rgba[0] = 250;
  const {display, $, fire, comparePng} = mount({png});
  display(source, returned);
  await comparePng(file());
  const labels = name => {
    assert.equal($('check-current').textContent, name);
    assert.equal($('check-image-label').textContent, name);
  };
  for (const side of ['source', 'result', 'source']) {
    fire('view-' + side);
    fire(side + '-canvas', 'keydown', {key:'Home', preventDefault() {}});
    assert.equal($('red').textContent, side === 'source' ? 250 : 0);
    assert.equal($('current-0').textContent, 0);
    assert.equal($('png-0').textContent, 0);
    labels('Returned');
  }
  fire('check-current');
  assert.match($('check-map')['aria-label'], /^Returned image/);
  assert.equal($('red').textContent, 0);
  display(source, null);
  await comparePng(file());
  labels('Source');
  display(null, {...returned, restored:true});
  await comparePng(file());
  labels('Reopened');
  fire('check-current');
  assert.match($('check-map')['aria-label'], /^Reopened image/);
});

test('integer clicks can reach every row and column in the comparison at display zoom', async () => {
  for (const [width,height] of [[256,256],[1,256],[256,1],[128,96]]) {
    const current = image(width,height), png = image(width,height);
    const x = Math.min(3,width-1), y = Math.min(7,height-1);
    const changed = (y*width+x)*4;
    png.rgba[changed] ^= 1;
    const {display, $, fire, comparePng} = mount({png});
    display(null,current);
    await comparePng(file());
    const map = $('check-map');
    const mask = map.frame;
    for (const zoom of [1,2,8]) {
      $('zoom').value = String(zoom);
      fire('zoom','change');
      assert.equal(map.frame,mask,'zoom must not replace the comparison pixels');
      const scale = parseFloat($('check-plane').style.width)/width;
      assert(Number.isInteger(scale) && scale >= zoom);
      assert.equal(parseFloat($('check-plane').style.height),height*scale);
      // Fractional origins are common in a centered or scrolled viewport.
      map.getBoundingClientRect = () => ({left:5.5,top:9.5,width:width*scale,height:height*scale});
      for (let i=0; i<Math.max(width,height); i++) {
        const a = Math.min(i,width-1), b = Math.min(i,height-1);
        fire('check-map','click',{clientX:6+a*scale,clientY:10+b*scale});
        assert.equal($('pixel-x').value,a);
        assert.equal($('pixel-y').value,b);
      }
    }
    for (const mode of ['diff','reference','current']) {
      fire('check-'+mode);
      fire('check-map','click',{clientX:6+x*8,clientY:10+y*8});
      assert.equal($('check-spot').textContent,'('+x+', '+y+') · Change 1 of 1');
      assert.equal($('delta-0').textContent,1);
      assert.equal($('red').textContent,(mode === 'reference' ? png : current).rgba[changed]);
    }
  }
});

test('the comparison marker scrolls into view with keyboard selection', async () => {
  const pixels = image(256,256);
  const {display, $, fire, comparePng} = mount({png:pixels});
  display(null, pixels);
  await comparePng(file());
  const stage = {
    clientWidth:180,clientHeight:190,clientLeft:1,clientTop:1,scrollLeft:0,scrollTop:0,
    getBoundingClientRect: () => ({left:0,top:0,right:182,bottom:192})
  };
  const marker = $('check-marker');
  marker.parentElement = {parentElement:stage};
  marker.getBoundingClientRect = () => {
    const left = 5 + parseFloat(marker.style.left)*20.48 - stage.scrollLeft;
    const top = 5 + parseFloat(marker.style.top)*20.48 - stage.scrollTop;
    return {left,top,width:12,height:12,right:left+12,bottom:top+12};
  };
  $('zoom').value = '8';
  fire('zoom','change');
  fire('check-map','keydown',{key:'End',preventDefault() {}});
  assert(stage.scrollLeft > 1800 && stage.scrollTop > 1800);
  fire('check-map','keydown',{key:'Home',preventDefault() {}});
  assert(stage.scrollLeft <= 0 && stage.scrollTop <= 0);
});
