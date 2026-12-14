/* SPDX-License-Identifier: GPL-2.0-only */
import {encodePixels, decodeQoi, restorePixels, MAX_DIMENSION, MAX_FILE_BYTES} from './image-codec.mjs';

const $ = id => document.getElementById(id);
const number = value => Number(value).toLocaleString('en-US');
const STATE_LIMIT = 8 * 1024 * 1024;
let revision = 0, active = null, input = null, result = null, selection = {x:0,y:0};
const node = (tag,text,className) => {const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;};
function status(message,state='idle'){ $('status-text').textContent=message;$('status').dataset.state=state; }
function errorMessage(error){$('error').textContent=`${error.code ? error.code+': ' : ''}${error.message || error}`;$('error').hidden=false;}
function clearError(){$('error').hidden=true;$('error').textContent='';}
function imageView(which){
  $('comparison-desk').dataset.view=which;
  $('view-source').setAttribute('aria-pressed',String(which==='source'));
  $('view-result').setAttribute('aria-pressed',String(which==='result'));
}
function lifecycle(restored=false){
  const retained=!!result?.preserved;
  $('life-decode').textContent=retained?'Decoder worker closed':'Decode an image';
  $('life-retain').textContent=retained?'Pixel heap retained':'Retain its pixel heap';
  $('life-restore').textContent=restored?'Fresh read · native free complete':'Reopen in a fresh worker';
  $('life-decode').dataset.complete=String(retained);
  $('life-retain').dataset.complete=String(retained);
  $('life-restore').dataset.complete=String(restored);
}
function controls(){
  $('view-result').disabled=!result;
  $('run').disabled=!!active || !input || input.kind==='state';
  $('run').textContent=input?.kind==='png'?'Encode & verify pixels →':'Decode original instructions →';
  $('cancel').disabled=!active;
  $('download-qoi').disabled=!!active || !result?.qoi;
  $('download-png').disabled=!!active || !result;
  $('download-state').disabled=!!active || !result?.preserved;
  $('restore').disabled=!!active || !result?.preserved;
  for(const id of ['pixel-x','pixel-y'])$(id).disabled=!(result || input?.pixels);
}
function showCanvas(id,pixels){
  const canvas=$(id);canvas.width=pixels.width;canvas.height=pixels.height;
  const context=canvas.getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(pixels.rgba),pixels.width,pixels.height),0,0);
  canvas.hidden=false;$(id==='source-canvas'?'source-empty':'result-empty').hidden=true;
  const scale=Number($('zoom').value);canvas.style.width=`${pixels.width*scale}px`;canvas.style.height=`${pixels.height*scale}px`;
}
function hideCanvas(id){$(id).hidden=true;$(id).width=1;$(id).height=1;$(id==='source-canvas'?'source-empty':'result-empty').hidden=false;}
function clearOutput(){
  result=null;hideCanvas('result-canvas');
  if(input?.kind!=='png'){hideCanvas('source-canvas');$('source-caption').textContent='Awaiting successful compiled decode or validated state restoration.';}
  $('comparison').hidden=true;$('preserved-details').hidden=true;$('preserved-details').open=false;$('preserved-facts').hidden=true;$('restored-instance').textContent='Not restored';
  $('restore-brief').textContent='A successful decode preserves this image allocation.';$('preserve-status').textContent='A successful decode retains the native pixel allocation after its worker closes.';lifecycle();imageView('source');
  $('result-title').textContent='Returned pixels';$('view-result').textContent='Returned pixels';$('result-caption').textContent='Native output appears after execution.';$('result-format').textContent='RGBA / NATIVE';
  $('output-size').textContent='No output bytes yet';$('evidence-summary').replaceChildren();$('evidence-empty').hidden=false;
  $('evidence-details').hidden=true;$('stats').textContent='';$('bytes-details').hidden=true;$('byte-preview').textContent='';
  renderPixel();controls();
}
function resetInput(){
  active?.controller.abort();active=null;revision++;input=null;clearOutput();hideCanvas('source-canvas');clearError();
  $('source-name').textContent='NO IMAGE SELECTED';$('source-size').textContent='PNG / QOI · ≤256 × 256 · ≤1 MiB';
  $('source-title').textContent='Source image';$('view-source').textContent='Source';$('source-format').textContent='WAITING';$('source-caption').textContent='No image has been decoded.';
  selection={x:0,y:0};renderPixel();controls();
}
async function task(message,fn,{retain=false}={}){
  active?.controller.abort();
  const operation={ticket:++revision,controller:new AbortController(),retain,hadPreserved:!!result?.preserved};active=operation;clearError();if(!retain)clearOutput();status(message,'busy');controls();
  const current=()=>active===operation && revision===operation.ticket && !operation.controller.signal.aborted;
  try {await fn({signal:operation.controller.signal,current,ticket:operation.ticket});}
  catch(error){if(active===operation && revision===operation.ticket){if(!retain)clearOutput();errorMessage(error);status(retain?(operation.hadPreserved?'Restore refused. The prior image and saved state remain available.':'Restore refused. Choose another saved image.'):operation.controller.signal.aborted?'Stopped. No successful image or preserved state was retained.':'Image operation refused. Review the error before trying again.','error');}}
  finally{if(active===operation){active=null;controls();}}
}
function pngHeader(bytes){
  if(bytes.length<33 || bytes.length>MAX_FILE_BYTES)throw new Error('PNG input must contain a complete IHDR header and be at most 1 MiB.');
  const signature=[137,80,78,71,13,10,26,10];
  if(!signature.every((value,index)=>bytes[index]===value))throw new Error('Expected a PNG file signature.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(8)!==13 || String.fromCharCode(...bytes.subarray(12,16))!=='IHDR')throw new Error('PNG must begin with a 13-byte IHDR chunk.');
  const width=view.getUint32(16),height=view.getUint32(20);
  if(!width || !height || width>MAX_DIMENSION || height>MAX_DIMENSION)throw new Error(`PNG dimensions must be 1–${MAX_DIMENSION} pixels each; found ${width} × ${height}.`);
  return {width,height};
}
function qoiSignature(bytes){return bytes.length>=4 && bytes[0]===113 && bytes[1]===111 && bytes[2]===105 && bytes[3]===102;}
async function browserPng(bytes,ctx){
  // Bound IHDR dimensions before asking browser image APIs to allocate pixels.
  const shape=pngHeader(bytes),bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
  try{
    if(!ctx.current())return null;
    if(bitmap.width!==shape.width || bitmap.height!==shape.height)throw new Error('Browser PNG dimensions disagree with IHDR.');
    const canvas=document.createElement('canvas');canvas.width=shape.width;canvas.height=shape.height;
    const context=canvas.getContext('2d',{willReadFrequently:true});context.drawImage(bitmap,0,0);
    return {...shape,rgba:new Uint8Array(context.getImageData(0,0,shape.width,shape.height).data)};
  } finally{bitmap.close();}
}
function inputFacts(){
  $('view-source').textContent=input.kind==='png'?'PNG source':input.kind==='qoi'?'Decoded QOI':'Saved image';
  $('source-name').textContent=input.name;
  $('source-size').textContent=`${input.kind.toUpperCase()} · ${number(input.fileBytes)} file bytes${input.pixels?` · ${input.pixels.width} × ${input.pixels.height}`:''}`;
  $('source-format').textContent=input.kind==='png'?'PNG / BROWSER':input.kind==='qoi'?'QOI / COMPILED':'CHECKPOINT / NATIVE';
  $('journey-label').textContent=input.kind==='png'?'01 / PNG → COMPILED QOI ENCODE → FRESH DECODE':input.kind==='qoi'?'01 / QOI → ORIGINAL COMPILED DECODER':'01 / SAVED HEAP → FRESH WORKER → NATIVE FREE';
  $('journey-note').textContent=input.kind==='png'?'Compare native returned RGBA against the browser-imported source bytes.':input.kind==='qoi'?'QOI pixels come from original compiled decoder instructions.':'Saved region bytes are validated and read through the actual runtime.';
}
function equalBytes(left,right){if(left.length!==right.length)return false;for(let i=0;i<left.length;i++)if(left[i]!==right[i])return false;return true;}
function pixelShape(value){
  if(!Number.isInteger(value.width)||!Number.isInteger(value.height)||value.width<1||value.height<1||value.width>MAX_DIMENSION||value.height>MAX_DIMENSION||!(value.rgba instanceof Uint8Array)||value.rgba.length!==value.width*value.height*4)throw new Error('Native pixel result does not match the bounded image shape.');
}
function comparison(title,detail,state='success'){
  $('comparison').hidden=false;$('comparison').dataset.state=state;$('comparison-icon').textContent=state==='success'?'✓':'!';
  $('comparison-title').textContent=title;$('comparison-detail').textContent=detail;$('pixel-count').textContent=`${number(result.width*result.height)} pixels`;
}
function nativeEvidence(records){
  $('evidence-summary').replaceChildren();$('evidence-empty').hidden=records.length>0;
  for(const record of records){
    const el=node('div',undefined,'summary');el.append(node('strong',record.label));
    if(Number.isSafeInteger(record.stats?.instructions))el.append(node('span',`${number(record.stats.instructions)} original instructions`));
    el.append(node('span',`Instance ${record.instanceId}`));if(record.freed===true)el.append(node('span','Native free completed; restored owned regions retired.'));
    $('evidence-summary').append(el);
  }
  $('stats').textContent=JSON.stringify(records,null,2);$('evidence-details').hidden=!records.some(record=>record.stats);
}
function preservedFacts(preserved,restore){
  $('preserved-facts').hidden=!preserved;$('preserved-details').hidden=!preserved;lifecycle(!!restore?.freed);if(!preserved)return;
  $('restore-brief').textContent=restore?.freed?'Fresh allocation read and freed. The checkpoint can reopen it again.':'Decoder worker closed. Its pixel heap is retained.';
  const region=preserved.checkpoint.regions.find(value=>value.id===preserved.pixelRegionId);
  $('original-instance').textContent=preserved.checkpoint.originInstanceId;
  $('pixel-region').textContent=`${preserved.pixelRegionId} · ${number(region.capacity)} B · 0x${region.address.toString(16)}`;
  $('restored-instance').textContent=restore?.instanceId || 'Not restored';
  $('free-state').textContent=restore?.freed?'Native free completed; zero restored owned regions':'Pixel heap + descriptor saved; original worker closed';
  $('preserve-status').textContent=restore?.freed?'Fresh worker read the retained pixels and completed native free. The saved checkpoint can reopen them again.':'Decoder worker closed. The saved allocation is ready to reopen in a different worker.';
}
function publish(value,ctx){
  if(!ctx.current())return;
  pixelShape(value);result={...value,revision:ctx.ticket};showCanvas('result-canvas',value);
  if(input.kind==='png')$('source-caption').textContent=`${input.pixels.width} × ${input.pixels.height} · browser-imported RGBA · retained comparison source`;
  if(input.kind!=='png'){showCanvas('source-canvas',value);$('source-title').textContent=input.kind==='state'?'Reopened image':'Native decoded source';$('source-caption').textContent=input.kind==='state'?'Pixels read from the validated saved native allocation.':'Source QOI decoded by original compiled instructions; no browser QOI decoder.';}
  $('result-title').textContent=value.restored?'Restored pixels':'Returned pixels';$('view-result').textContent=value.restored?'Restored pixels':'Returned pixels';
  $('result-caption').textContent=`${value.width} × ${value.height} · ${number(value.rgba.length)} RGBA bytes · ${value.restored?'fresh worker read; native free complete':'decoder worker closed'}`;imageView('result');
  $('result-format').textContent=value.restored?'RGBA / RESTORED':'RGBA / NATIVE';
  $('output-size').textContent=value.qoi?`${number(value.qoi.length)} QOI bytes · ${number(value.rgba.length)} RGBA bytes`:`${number(value.rgba.length)} RGBA bytes · preserved input`;
  nativeEvidence(value.records || []);preservedFacts(value.preserved,value.restored);
  $('bytes-details').hidden=!value.qoi;
  if(value.qoi)$('byte-preview').textContent=Array.from(value.qoi.subarray(0,64),byte=>byte.toString(16).padStart(2,'0')).join(' ');
  selection={x:Math.floor(value.width/2),y:Math.floor(value.height/2)};renderPixel();controls();
}
async function runCodec(ctx){
  const frozen=input.kind==='png'?{...input,pixels:{...input.pixels,rgba:new Uint8Array(input.pixels.rgba)}}:{...input,bytes:new Uint8Array(input.bytes)};
  let qoi=frozen.bytes,encoded;
  if(frozen.kind==='png'){
    status('Executing original QOI encoder instructions…','busy');encoded=await encodePixels(frozen.pixels,{signal:ctx.signal});
    if(!ctx.current())return;qoi=encoded.qoi;status('Encoder ended. Decoding its bytes in a fresh native worker…','busy');
  }
  const decoded=await decodeQoi(qoi,{signal:ctx.signal,preserve:true});if(!ctx.current())return;
  pixelShape(decoded);
  if(encoded && (encoded.instanceId===decoded.instanceId || !equalBytes(frozen.pixels.rgba,decoded.rgba)))throw new Error('Fresh compiled decode did not reproduce every source RGBA byte. No successful output is available.');
  if(!decoded.preserved)throw new Error('The native decoder did not return a preserved image allocation.');
  const records=[...(encoded?[{label:'Compiled QOI encode',stats:encoded.stats,instanceId:encoded.instanceId}]:[]),{label:'Compiled QOI decode',stats:decoded.stats,instanceId:decoded.instanceId}];
  publish({...decoded,qoi:new Uint8Array(qoi),records},ctx);
  if(!ctx.current())return;
  comparison(encoded?'Every RGBA byte matches.':'QOI decoded in original instructions.',encoded?`${number(decoded.rgba.length)} bytes compared with browser-imported source. Encoder and decoder used separate worker identities.`:'Compiled decoder output. No independent pixel baseline for QOI-only input.');
  status(encoded?'Encode → fresh decode verified. Every source RGBA byte matches; native image state preserved.':'Compiled QOI decode completed. Pixel heap preserved; original worker closed.','success');
}
async function loadImage(file){
  resetInput();
  await task('Reading image bytes…',async ctx=>{
    if(file.size>MAX_FILE_BYTES)throw new Error('PNG/QOI files are limited to 1 MiB.');
    const bytes=new Uint8Array(await file.arrayBuffer());if(!ctx.current())return;
    if(qoiSignature(bytes)){
      input={kind:'qoi',bytes,name:file.name,fileBytes:bytes.length};inputFacts();status('QOI ready. Run the compiled decoder to view its actual pixels.');
      $('source-caption').textContent='QOI source bytes loaded; native decode has not run.';
    }else{
      const pixels=await browserPng(bytes,ctx);if(!ctx.current()||!pixels)return;
      input={kind:'png',pixels,name:file.name,fileBytes:bytes.length};inputFacts();showCanvas('source-canvas',pixels);
      $('source-caption').textContent=`${pixels.width} × ${pixels.height} · browser-imported RGBA · awaiting native encode/decode comparison`;
      status('PNG pixels ready. Run original encoder and fresh decoder to verify all RGBA bytes.');renderPixel();
    }
  });
}
async function reopenState(file){
  await task('Validating and reopening preserved image…',async ctx=>{
    if(file.size>STATE_LIMIT)throw new Error('Preserved image JSON is limited to 8 MiB.');
    const saved=JSON.parse(await file.text());if(!ctx.current())return;
    const restored=await restorePixels(saved,{signal:ctx.signal});if(!ctx.current())return;
    if(restored.freed!==true || restored.instanceId===saved.checkpoint?.originInstanceId)throw new Error('Restore did not establish a fresh instance and completed native free.');
    pixelShape(restored);
    clearOutput();input={kind:'state',name:file.name,fileBytes:file.size};inputFacts();
    publish({...restored,preserved:saved,restored,records:[{label:'Saved pixel allocation restored',instanceId:restored.instanceId,freed:restored.freed}]},ctx);
    comparison('Saved pixels reopened. Native allocation freed.','The matching module and checkpoint were validated by the runtime. This saved document is state, not authenticated image provenance.');
    status('Preserved image reopened in a fresh worker. Actual pixel bytes read; native free completed.','success');
  },{retain:true});
}
// Image comparison starts here. The optional PNG never replaces an image or its run result.
let checkTarget=null, reference=null, pendingCheck=null, inspectedSide='result', previewMode='reference';
function selectedPixels(){
  if(inspectedSide==='reference' && reference)return reference.png;
  if(inspectedSide==='source' && input?.pixels)return input.pixels;
  return result || input?.pixels;
}

function comparePixels(current,png){
  const {width,height,rgba}=current;
  if(width!==png.width || height!==png.height){
    throw new Error(`Choose a ${width} × ${height} PNG. This one is ${png.width} × ${png.height}.`);
  }
  // Compare the original arrays. Drawing a transparent pixel and reading it
  // back from a canvas can change its color channels.
  const changed=new Uint32Array(width*height), mask=new Uint8ClampedArray(rgba.length);
  let count=0,channels=0,peak=0;
  const same=[18,24,29,255],different=[241,191,121,255];
  for(let offset=0;offset<rgba.length;offset+=4){
    let mismatch=false;
    for(let c=offset;c<offset+4;c++){
      const delta=Math.abs(rgba[c]-png.rgba[c]);
      if(delta){mismatch=true;channels++;peak=Math.max(peak,delta);}
    }
    if(mismatch)changed[count++]=offset/4;
    mask.set(mismatch?different:same,offset);
  }
  return {png,changed:changed.subarray(0,count),mask,channels,peak};
}

function clearReference(){
  pendingCheck?.abort();
  pendingCheck=null;reference=null;
  $('check-clear').hidden=$('check-details').hidden=true;
  $('check-notice').textContent='';
  $('check-map').width=1;
  $('check-map').height=1;
  $('check-marker').hidden=true;
  for(const id of ['check-name','check-summary','check-counts','check-spot','check-legend'])$(id).textContent='';
  for(const row of ['current','png','delta']){
    for(let c=0;c<4;c++)$(row+'-'+c).textContent='';
  }
}

function bindImage(){
  const target=result || input?.pixels || null;
  if(checkTarget===target)return;
  clearReference();
  checkTarget=target;
  inspectedSide=result?'result':'source';
  $('pixel-check').hidden=!target;
  if(!target)return;
  const side=result?.restored?'Reopened':result?'Returned':'Source';
  $('check-current').textContent=$('check-image-label').textContent=side;
  const name=result?side+' image':'Browser source';
  $('check-orbit').hidden=target.width!==128 || target.height!==96;
  $('check-target').textContent=`${name} · ${target.width} × ${target.height} · Compare RGBA with a same-size PNG up to 1 MiB.`;
}

function sizePreview(){
  const {width,height}=checkTarget;
  // Keep small images legible and never compress multiple samples into a CSS pixel.
  const fit=Math.floor(Math.min(256/width,192/height));
  const scale=Math.max(1,fit,Number($('zoom').value));
  $('check-plane').style.width=width*scale+'px';
  $('check-plane').style.height=height*scale+'px';
  const label={current:$('check-current').textContent+' image',reference:'Reference PNG',diff:'Changed pixels'}[previewMode];
  $('check-map').setAttribute('aria-label',label+'. Use arrows to inspect a pixel.');
  const hint=previewMode==='diff'?'Amber marks any changed channel. Dark pixels match.':label+' · Checkerboard shows transparency.';
  $('check-legend').textContent=scale+'× · '+hint;
}

function drawReference(mode,candidate=reference){
  if(!candidate)return;
  const {png,mask}=candidate,{width,height}=checkTarget;
  const bytes=mode==='diff'?mask:mode==='reference'?png.rgba:checkTarget.rgba;
  const frame=new ImageData(new Uint8ClampedArray(bytes),width,height);
  const canvas=$('check-map'),context=canvas.getContext('2d');
  if(!context)throw new Error('Comparison preview is unavailable.');
  canvas.width=width;
  canvas.height=height;
  context.putImageData(frame,0,0);
  previewMode=mode;
  for(const key of ['current','reference','diff'])$('check-'+key).setAttribute('aria-pressed',String(key===mode));
  sizePreview();
}

async function comparePng(file){
  if(!checkTarget)return;
  pendingCheck?.abort();
  const request=new AbortController();
  pendingCheck=request;
  const current=()=>pendingCheck===request;
  const notice=$('check-notice');
  const name=file?file.name:'Orbit PNG';
  notice.textContent=`Reading ${name}…`;
  notice.dataset.state='busy';
  $('check-clear').hidden=false;
  try{
    if(!file){
      const response=await fetch(new URL('../examples/qoi/orbit.png',import.meta.url),{signal:request.signal});
      if(!response.ok)throw new Error('Orbit PNG could not load. Retry or choose a local PNG.');
      file=await response.blob();
    }
    if(!current())return;
    if(file.size>MAX_FILE_BYTES)throw new Error('Choose a reference PNG of 1 MiB or less.');
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(!current())return;
    const png=await browserPng(bytes,{current});
    if(!current())return;
    const next=comparePixels(checkTarget,png);
    const count=next.changed.length,total=png.width*png.height;
    const summary=count?`Changed pixels · ${number(count)} / ${number(total)}`:
      total===1?'The single pixel matches':`All ${number(total)} pixels match`;
    drawReference(count?'diff':'reference',next);
    reference=next;
    $('check-name').textContent='Reference · '+name;
    $('check-summary').textContent=summary;
    $('check-counts').textContent=`${number(next.channels)} of ${number(png.rgba.length)} RGBA values differ · Largest change ${next.peak} / 255`;
    $('check-move').hidden=!count;
    $('check-details').hidden=false;
    notice.dataset.state='complete';
    notice.textContent=`${name}. ${summary}. ${$('check-counts').textContent}.`;
    if(count)goToPixel(next.changed[0]);
    else inspectSide('reference');
  }catch(error){
    if(!current())return;
    notice.textContent=(error.message || 'Unable to read the PNG.')+
      (reference?' Previous comparison kept.':' Current image kept.');
    notice.dataset.state='failed';
    $('check-clear').hidden=!reference;
  }finally{
    if(current())pendingCheck=null;
  }
}

function goToPixel(index){
  inspectedSide=previewMode==='reference'?'reference':result?'result':'source';
  selection={x:index%checkTarget.width,y:Math.floor(index/checkTarget.width)};
  renderPixel();
}

// Row-major indices are sorted, so moving the cursor needs no second image scan.
function locateChange(){
  const pixel=selection.y*checkTarget.width+selection.x;
  const {changed}=reference;
  let lo=0,hi=changed.length;
  while(lo<hi){
    const mid=Math.floor((lo+hi)/2);
    if(changed[mid]<pixel)lo=mid+1;
    else hi=mid;
  }
  return {index:lo,atChange:changed[lo]===pixel};
}

function moveChange(step){
  if(!reference?.changed.length)return;
  const {index,atChange}=locateChange(),{changed}=reference;
  const next=step<0?index-1:index+Number(atChange);
  goToPixel(changed[(next+changed.length)%changed.length]);
}

function markPixel(id,pixels){
  const marker=$(id+'-marker');
  marker.hidden=!pixels || selection.x>=pixels.width || selection.y>=pixels.height;
  if(marker.hidden)return;
  marker.style.left=(100*(selection.x+.5)/pixels.width)+'%';
  marker.style.top=(100*(selection.y+.5)/pixels.height)+'%';
  const stage=marker.parentElement?.parentElement;
  if(!stage?.clientWidth)return;
  // Scroll just the zoomed canvas, without moving focus or the document.
  const point=marker.getBoundingClientRect(),frame=stage.getBoundingClientRect();
  const left=frame.left+stage.clientLeft,top=frame.top+stage.clientTop;
  if(point.left<left+4 || point.right>left+stage.clientWidth-4)
    stage.scrollLeft+=point.left+point.width/2-left-stage.clientWidth/2;
  if(point.top<top+4 || point.bottom>top+stage.clientHeight-4)
    stage.scrollTop+=point.top+point.height/2-top-stage.clientHeight/2;
}

function compareSelection(){
  if(!reference)return;
  const {index,atChange}=locateChange();
  const offset=4*(selection.y*checkTarget.width+selection.x);
  const where=atChange?`Change ${number(index+1)} of ${number(reference.changed.length)}`:'Match';
  $('check-spot').textContent=`(${selection.x}, ${selection.y}) · ${where}`;
  for(let c=0;c<4;c++){
    const a=checkTarget.rgba[offset+c],b=reference.png.rgba[offset+c];
    $('current-'+c).textContent=a;
    $('png-'+c).textContent=b;
    $('delta-'+c).textContent=Math.abs(a-b);
    $('delta-'+c).dataset.changed=String(a!==b);
  }
  markPixel('check',checkTarget);
}

function renderPixel(){
  bindImage();
  const pixels=selectedPixels();
  if(!pixels){
    markPixel('source',null);markPixel('result',null);
    $('pixel-origin').textContent='NO PIXELS YET';$('loupe').hidden=true;$('loupe-empty').hidden=false;for(const id of ['red','green','blue','alpha'])$(id).textContent='—';$('pixel-value').textContent='No pixel selected';$('pixel-swatch').style.background='transparent';return;}
  const origin=pixels===reference?.png?'Reference PNG':pixels===input?.pixels?'Browser source':
    result?.restored?'Restored native':'Native returned';
  $('pixel-origin').textContent=origin.toUpperCase()+' BYTES';
  selection.x=Math.max(0,Math.min(pixels.width-1,Math.trunc(selection.x)||0));selection.y=Math.max(0,Math.min(pixels.height-1,Math.trunc(selection.y)||0));
  $('pixel-x').value=selection.x;$('pixel-x').max=pixels.width-1;$('pixel-y').value=selection.y;$('pixel-y').max=pixels.height-1;
  markPixel('source',input?.pixels || result);
  markPixel('result',result);
  compareSelection();
  const offset=(selection.y*pixels.width+selection.x)*4,rgba=pixels.rgba.subarray(offset,offset+4);
  for(const [index,id]of ['red','green','blue','alpha'].entries())$(id).textContent=rgba[index];
  $('pixel-swatch').style.background=`rgba(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]/255})`;
  const coordinate=reference?$('check-spot').textContent:`(${selection.x}, ${selection.y})`;
  const hex=Array.from(rgba,b=>b.toString(16).padStart(2,'0')).join(' ');
  $('pixel-value').textContent=`${coordinate} · byte ${offset} · ${hex} · ${origin.toLowerCase()}`;
  const canvas=$('loupe'),context=canvas.getContext('2d');context.clearRect(0,0,180,180);
  const cell=20;
  for(let row=0;row<9;row++)for(let col=0;col<9;col++){
    context.fillStyle=(row+col)%2?'#e2e8d7':'#f5f7ee';context.fillRect(col*cell,row*cell,cell,cell);
    const x=selection.x+col-4,y=selection.y+row-4;
    if(x>=0&&x<pixels.width&&y>=0&&y<pixels.height){const at=(y*pixels.width+x)*4;context.fillStyle=`rgba(${pixels.rgba[at]},${pixels.rgba[at+1]},${pixels.rgba[at+2]},${pixels.rgba[at+3]/255})`;context.fillRect(col*cell,row*cell,cell,cell);}
  }
  context.strokeStyle='#fff';context.lineWidth=3;context.strokeRect(80.5,80.5,19,19);context.strokeStyle='#242b22';context.lineWidth=1;context.strokeRect(80.5,80.5,19,19);
  canvas.hidden=false;$('loupe-empty').hidden=true;canvas.setAttribute('aria-label',`Nine by nine ${origin.toLowerCase()} pixel neighborhood, centered at ${selection.x}, ${selection.y}. R ${rgba[0]}, G ${rgba[1]}, B ${rgba[2]}, alpha ${rgba[3]}.`);
}
function inspectSide(side){
  inspectedSide=side;
  renderPixel();
}
$('view-source').addEventListener('click',()=>{imageView('source');inspectSide('source');});
$('view-result').addEventListener('click',()=>{if(result){imageView('result');inspectSide('result');}});
for(const id of ['source-canvas','result-canvas','check-map']){
  const canvas=$(id);
  const side=()=>id==='source-canvas'?'source':id==='check-map' && previewMode==='reference'?'reference':'result';
  canvas.addEventListener('click',event=>{
    inspectedSide=side();
    const pixels=selectedPixels(),rect=canvas.getBoundingClientRect();
    if(!pixels || !rect.width || !rect.height)return;
    selection={x:Math.floor((event.clientX-rect.left)*pixels.width/rect.width),
               y:Math.floor((event.clientY-rect.top)*pixels.height/rect.height)};
    renderPixel();
  });
  canvas.addEventListener('keydown',event=>{
    const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!move && event.key!=='Home' && event.key!=='End')return;
    inspectedSide=side();
    const pixels=selectedPixels();
    if(!pixels)return;
    event.preventDefault();
    if(move){selection.x+=move[0];selection.y+=move[1];}
    else selection=event.key==='Home'?{x:0,y:0}:{x:pixels.width-1,y:pixels.height-1};
    renderPixel();
  });
}
for(const [id,key] of [['pixel-x','x'],['pixel-y','y']]){
  const field=$(id);
  field.addEventListener('input',()=>{
    if(field.value==='' || !field.validity.valid)return;
    selection[key]=Number(field.value);
    renderPixel();
  });
  field.addEventListener('change',()=>{
    if(field.value!=='')selection[key]=Number(field.value);
    renderPixel();
  });
}
$('zoom').addEventListener('change',()=>{
  if(input?.pixels || result)showCanvas('source-canvas',input?.pixels || result);
  if(result)showCanvas('result-canvas',result);
  if(reference)sizePreview();
  renderPixel();
});
$('check-orbit').addEventListener('click',()=>comparePng());
$('check-file').addEventListener('change',event=>{
  const file=event.target.files[0];
  event.target.value='';
  if(file)void comparePng(file);
});
$('check-clear').addEventListener('click',()=>{
  clearReference();
  inspectSide(result?'result':'source');
  $($('check-orbit').hidden?'check-file':'check-orbit').focus();
});
for(const mode of ['current','reference','diff']){
  $('check-'+mode).addEventListener('click',()=>{
    drawReference(mode);
    inspectSide(mode==='reference'?'reference':'result');
  });
}
$('check-prev').addEventListener('click',()=>moveChange(-1));
$('check-next').addEventListener('click',()=>moveChange(1));
// End of the isolated pixel view.
$('image-file').addEventListener('change',event=>{const file=event.target.files[0];if(file)void loadImage(file);event.target.value='';});
$('state-file').addEventListener('change',event=>{const file=event.target.files[0];if(file)void reopenState(file);event.target.value='';});
$('run').addEventListener('click',()=>{if(input && !active)void task('Running original compiled codec…',runCodec);});
$('example').addEventListener('click',()=>{
  resetInput();void task('Loading original Orbit QOI artwork…',async ctx=>{
    const response=await fetch(new URL('../examples/qoi/orbit.qoi',import.meta.url),{signal:ctx.signal});if(!response.ok)throw new Error(`Example could not load (${response.status}).`);
    const length=Number(response.headers.get('Content-Length'));if(length>MAX_FILE_BYTES)throw new Error('Example exceeds the input size bound.');
    const bytes=new Uint8Array(await response.arrayBuffer());if(!ctx.current())return;if(bytes.length>MAX_FILE_BYTES)throw new Error('Example exceeds 1 MiB.');
    input={kind:'qoi',name:'Orbit · original artwork',bytes,fileBytes:bytes.length};inputFacts();await runCodec(ctx);
  });
});
$('restore').addEventListener('click',()=>{
  if(active || !result?.preserved)return;
  const saved=structuredClone(result.preserved),expected=new Uint8Array(result.rgba),qoi=result.qoi?new Uint8Array(result.qoi):undefined,records=result.records || [];
  void task('Restoring actual native image allocation in a fresh worker…',async ctx=>{
    const restored=await restorePixels(saved,{signal:ctx.signal});if(!ctx.current())return;
    if(restored.freed!==true || restored.instanceId===saved.checkpoint.originInstanceId || !equalBytes(expected,restored.rgba))throw new Error('Restored pixels or fresh-instance/native-free evidence did not match the preserved image.');
    publish({...restored,qoi,preserved:saved,restored,records:[...records,{label:'Fresh heap restoration and native free',instanceId:restored.instanceId,freed:true}]},ctx);
    comparison('Restored pixels match. Native allocation freed.',`${number(expected.length)} RGBA bytes compared with the prior native output. Fresh instance identity; original free instructions retired restored regions.`);
    status('Fresh restore verified every pixel byte. Native image heap freed and worker closed.','success');
  },{retain:true});
});
$('cancel').addEventListener('click',()=>{
  if(!active)return;const retained=active.retain,hadPreserved=active.hadPreserved;active.controller.abort();active=null;revision++;if(!retained)clearOutput();clearError();status(retained?(hadPreserved?'Restore stopped. The prior image and saved state remain available.':'Restore stopped. Choose a saved image to continue.'):'Stopped. Late results are discarded; no successful image state is available.','error');controls();
});
function download(name,bytes,type){const url=URL.createObjectURL(new Blob([bytes],{type})),link=node('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function basename(){return (input?.name || 'capsulith-image').replace(/\.[^.]+$/,'').replace(/[^A-Za-z0-9_-]+/g,'-').slice(0,60) || 'capsulith-image';}
$('download-qoi').addEventListener('click',()=>{if(result?.qoi && !active)download(`${basename()}.qoi`,result.qoi,'application/octet-stream');});
$('download-state').addEventListener('click',()=>{if(result?.preserved && !active){const json=JSON.stringify(result.preserved,null,2);if(new TextEncoder().encode(json).length>STATE_LIMIT){errorMessage(new Error('Preserved JSON exceeds 8 MiB.'));return;}download(`${basename()}.image.json`,json,'application/json');}});
$('download-png').addEventListener('click',async()=>{
  if(!result || active)return;const frozen=result,ticket=revision;
  const canvas=document.createElement('canvas');canvas.width=frozen.width;canvas.height=frozen.height;canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(frozen.rgba),frozen.width,frozen.height),0,0);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(revision!==ticket || result!==frozen || active)return;
  if(!blob){errorMessage(new Error('Browser PNG export failed.'));return;}download(`${basename()}.png`,blob,'image/png');
});
window.addEventListener('pagehide',()=>{active?.controller.abort();active=null;revision++;});
controls();

// Source-bearing image bundles and the static public demo have no function server.
if(document.body.dataset.imagePortable==='true'){
  document.querySelector('.brand').setAttribute('href','./image.html');
  const sourceLink=document.querySelector('nav a[href="./index.html"]');
  sourceLink.textContent='Source ↗';sourceLink.href='https://github.com/nazeeh111/Capsulith';sourceLink.target='_blank';sourceLink.rel='noopener';
  for(const link of document.querySelectorAll('a[href="./objects.html"]')){
    link.href='https://nazeeh111.github.io/Capsulith/studio/objects.html';link.target='_blank';link.rel='noopener';
    if(link.closest('nav'))link.textContent='Objects ↗';
  }
}
