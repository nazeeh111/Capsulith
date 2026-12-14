/* SPDX-License-Identifier: GPL-2.0-only */
// Render only the display controls and two archived PNGs. Every request is
// answered in memory, including local-file comparison and the Orbit shortcut.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright-core');

const read = file => fs.readFileSync(path.join(__dirname, '..', file));
const origin = 'https://fixture.test';
const fixture = `
function $(id) { return document.getElementById(id); }
async function browserPng(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}),
    {colorSpaceConversion:'none',premultiplyAlpha:'none'});
  const {width,height} = bitmap, canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap,0,0);
  bitmap.close();
  return {width,height,rgba:context.getImageData(0,0,width,height).data};
}
async function load(url) { return browserPng(await (await fetch(url)).arrayBuffer()); }
display(await load('../examples/qoi/orbit.png'),await load('./recorded.png'));
$('source-caption').textContent='Bundled Orbit PNG';
$('result-caption').textContent='Archived returned PNG';
$('source-format').textContent=$('result-format').textContent='128 × 96';
$('journey-note').textContent='Bundled Orbit PNG alongside the archived return.';
$('journey-label').textContent='DISPLAY FIXTURES';
$('run').hidden=true;
document.querySelector('.reopen-pixels').hidden=true;
`;

async function exampleFile(page, tiny) {
  const data = await page.evaluate(async small => {
    const canvas = document.createElement('canvas');
    canvas.width = small ? 1 : 128;
    canvas.height = small ? 1 : 96;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(document.querySelector('#result-canvas'),0,0);
    const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
    pixels.data[0] ^= 1;
    pixels.data[pixels.data.length-3] ^= 1;
    ctx.putImageData(pixels,0,0);
    return canvas.toDataURL().split(',')[1];
  }, tiny);
  return {name:tiny?'one.png':'corners.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')};
}

async function audit(page, width, step) {
  const report = await page.evaluate(async () => {
    const {violations} = await axe.run(document, {runOnly: {
      type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']
    }});
    return {
      overflow:document.documentElement.scrollWidth - innerWidth,
      violations:violations.map(v => [v.id,v.nodes.map(n => [n.target,n.failureSummary])])
    };
  });
  assert.deepEqual(report,{overflow:0, violations:[]}, JSON.stringify({width,step,report}, null, 2));
  await page.locator('#pixel-check').screenshot({path:`artifacts/${width}-${step}.png`});
}

async function exercise(page, width) {
  await page.setViewportSize({width,height:800});
  await page.goto(origin+'/studio/image.html');
  await page.locator('#pixel-check').waitFor();
  await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});
  const el = id => page.locator('#'+id);
  const waitForText = (id, value) => el(id).filter({hasText:value}).waitFor();
  await el('check-orbit').press('Enter');
  await waitForText('check-summary', 'All 12,288 pixels match');
  assert.equal(await el('check-spot').textContent(), '(64, 48) · Match');
  for (const side of ['current','png']) {
    const values = await page.locator(`td[id^="${side}-"]`).allTextContents();
    assert.deepEqual(values,['126','135','250','255']);
  }
  await audit(page,width,'match');
  await el('pixel-x').fill('');
  assert.equal(await el('pixel-x').inputValue(),'');
  await el('pixel-x').fill('64');
  await el('pixel-y').fill('48');
  await el('check-file').setInputFiles(await exampleFile(page,false));
  await waitForText('check-summary', 'Changed pixels · 2 / 12,288');
  assert.equal(await el('check-spot').textContent(), '(0, 0) · Change 1 of 2');
  assert.equal(await el('delta-0').textContent(), '1');
  await el('check-next').press('Enter');
  assert.equal(await el('check-spot').textContent(), '(127, 95) · Change 2 of 2');
  assert.equal(await el('delta-1').textContent(), '1');
  await el('check-next').press('Enter');
  assert.equal(await el('check-spot').textContent(), '(0, 0) · Change 1 of 2');
  await el('check-prev').click();
  await audit(page,width,'changes');
  await el('check-file').setInputFiles(await exampleFile(page,true));
  await waitForText('check-notice', 'Previous comparison kept');
  assert.equal(await el('check-name').textContent(), 'Reference · corners.png');
  await el('check-reference').click();
  await el('check-map').press('Home');
  await el('check-map').press('ArrowRight');
  assert.equal(await el('check-spot').textContent(), '(1, 0) · Match');
  await waitForText('pixel-origin','REFERENCE PNG');
  await el('zoom').selectOption('8');
  for (const side of ['source','result']) {
    if (width <= 760) await el('view-'+side).click();
    const canvas = el(side+'-canvas');
    await canvas.press('Home');
    await canvas.press('End');
    await waitForText('pixel-origin',side==='source'?'BROWSER SOURCE':'NATIVE RETURNED');
    assert(await canvas.evaluate(node => {
      const stage = node.closest('.image-stage');
      const marker = stage.querySelector('.pixel-marker').getBoundingClientRect();
      const frame = stage.getBoundingClientRect();
      return document.activeElement===node && getComputedStyle(stage).outlineStyle!=='none'
        && marker.left>=frame.left && marker.top>=frame.top
        && marker.bottom<=frame.bottom && marker.right<=frame.right;
    }), `Selected corner and keyboard focus must be visible at ${width}px`);
  }
  await el('check-clear').click();
  assert(await el('check-details').isHidden());
  assert(await page.locator('#check-orbit:focus').count());
  console.log(width, 'match, two changes, retry, keyboard, 8× zoom, focus and axe passed');
}

async function syntheticComparison(page, width, height) {
  const x = Math.min(3, width-1), y = Math.min(7, height-1);
  await page.evaluate(async ({width,height,x,y}) => {
    const make = () => ({width,height,rgba:Uint8Array.from({length:4*width*height}, (_, i) => i%4===3 ? 255 : 0)});
    const source=make(), returned=make(), png=make();
    source.rgba[0]=250;
    png.rgba[4*(y*width+x)]=1;
    viewer.display(source,returned);
    const canvas=document.createElement('canvas');
    canvas.width=width;
    canvas.height=height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(png.rgba),width,height),0,0);
    const blob=await new Promise(resolve => canvas.toBlob(resolve));
    await viewer.comparePng(new File([blob],'single-change.png',{type:'image/png'}));
  }, {width,height,x,y});
  const el = id => page.locator('#'+id);
  assert.equal(await el('check-summary').textContent(), 'Changed pixels · 1 / '+(width*height).toLocaleString('en-US'));
  await el('zoom').selectOption('8');
  const map=el('check-map');
  const size=await map.boundingBox();
  assert.equal(size.width,8*width);
  assert.equal(size.height,8*height);

  async function pick(a,b) {
    // Pan within the preview. Use a real integer pointer coordinate at 1× DPR.
    const point=await map.evaluate((node,[a,b]) => {
      const stage=node.closest('.check-preview');
      stage.scrollIntoView({block:'center'});
      const frame=stage.getBoundingClientRect();
      const center=() => {
        const rect=node.getBoundingClientRect();
        return [rect.left+(a+.5)*rect.width/node.width,rect.top+(b+.5)*rect.height/node.height];
      };
      const [cx,cy]=center();
      stage.scrollLeft+=cx-frame.left-stage.clientWidth/2;
      stage.scrollTop+=cy-frame.top-stage.clientHeight/2;
      const [left,top]=center().map(Math.floor);
      return {left,top,visible:document.elementFromPoint(left,top)===node};
    }, [a,b]);
    assert(point.visible,JSON.stringify({width,height,a,b,point}));
    await page.mouse.click(point.left,point.top);
    assert.equal(await el('pixel-x').inputValue(),String(a));
    assert.equal(await el('pixel-y').inputValue(),String(b));
  }
  for (const mode of ['diff','reference']) {
    await el('check-'+mode).click();
    await pick(0,0);
    await pick(width-1,height-1);
    await pick(x,y);
    assert.equal(await el('check-spot').textContent(),'('+x+', '+y+') · Change 1 of 1');
    assert.equal(await el('current-0').textContent(),'0');
    assert.equal(await el('png-0').textContent(),'1');
    assert.equal(await el('red').textContent(),mode==='reference'?'1':'0');
    for (const key of ['End','Home']) {
      await map.press(key);
      assert(await map.evaluate(node => {
        const stage=node.closest('.check-preview');
        const frame=stage.getBoundingClientRect();
        const mark=stage.querySelector('.pixel-marker').getBoundingClientRect();
        return document.activeElement===node && getComputedStyle(stage).outlineStyle!=='none'
          && mark.left>=frame.left && mark.top>=frame.top
          && mark.right<=frame.left+stage.clientLeft+stage.clientWidth
          && mark.bottom<=frame.top+stage.clientTop+stage.clientHeight;
      }), 'Zoomed comparison focus and cursor must both be visible');
    }
  }
  for (const side of ['source','result','source']) {
    await el('view-'+side).click();
    await el(side+'-canvas').press('Home');
    assert.equal(await el('red').textContent(),side==='source'?'250':'0');
    assert.equal(await el('current-0').textContent(),'0');
    assert.equal(await el('png-0').textContent(),'0');
    assert.equal(await el('check-current').textContent(),'Returned');
    assert.equal(await el('check-image-label').textContent(),'Returned');
  }
  await el('check-current').click();
  assert.match(await map.getAttribute('aria-label'),/^Returned image/);
  assert.equal(await el('red').textContent(),'0');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth-innerWidth),0);
}

async function main() {
  const {viewScript,fixturePage} = await import('./pixel-fixture.mjs');
  const files = new Map([
    ['/studio/image.html',['text/html',fixturePage]],
    ['/studio/fixture.mjs',['text/javascript',viewScript+'\n'+fixture]],
    ['/studio/image.css',['text/css',read('studio/image.css')]],
    ['/studio/favicon.svg',['image/svg+xml',read('studio/favicon.svg')]],
    ['/studio/recorded.png',['image/png',read('docs/presentation/orbit-decoded.png')]],
    ['/examples/qoi/orbit.png',['image/png',read('examples/qoi/orbit.png')]]
  ]);
  const browser = await chromium.launch({executablePath:process.env.CHROME || '/usr/bin/google-chrome'});
  const issues = [];
  try {
    const page = await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const response = url.origin===origin && files.get(url.pathname);
      if (!response) {
        issues.push(url.href);
        return route.abort();
      }
      return route.fulfill({contentType:response[0],body:response[1]});
    });
    page.on('pageerror',error => issues.push(error.message));
    for (const width of [320,390,768,1440]) {
      await exercise(page,width);
      if (width<=390) {
        for (const [w,h] of [[256,256],[1,256],[256,1]]) {
          await syntheticComparison(page,w,h);
          if (w===256 && h===256) await audit(page,width,'zoomed-square');
        }
      }
    }
    assert.deepEqual(issues,[]);
  } finally {
    await browser.close();
  }
}
main().catch(error => {console.error(error);process.exitCode=1;});
