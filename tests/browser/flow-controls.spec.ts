import {test,expect} from '@playwright/test';
import fs from 'node:fs/promises';

const expected='Vertical cinematic realistic video. Meera, a sixty-year-old mother, closes a watch box and puts it in a drawer. No dialogue. Exact saved scene context.';
async function editor(page:any,prompt=expected){
  await page.route('**/project/test-project/edit/test-clip',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><header><button aria-label="Download media"><svg aria-hidden="true"></svg></button></header><main><video src="blob:https://flow.google.com/changed-preview"></video><video hidden src="blob:https://flow.google.com/old-preview"></video><aside id="history"><p></p></aside><div contenteditable="true" id="composer"></div></main>'}));
  await page.goto('/project/test-project/edit/test-clip');
  await page.locator('#history p').evaluate((el:any,text:string)=>{el.textContent=text;},prompt);
  const source=await fs.readFile('content.js','utf8');
  const helpers=source.slice(source.indexOf('  function flowEditPath'),source.indexOf('  function flowMatchingLink'));
  await page.addScriptTag({content:`const isVisible=el=>!!(el.getBoundingClientRect().width&&el.getBoundingClientRect().height)&&getComputedStyle(el).visibility!=='hidden'; const promptComparable=text=>String(text||'').replace(/[\\u200B\\uFEFF\\s]/g,'').normalize('NFC'); ${helpers}; globalThis.testFlowControls={flowEditorMatches,flowDownloadButton};`});
}
test('selected editor uses its icon despite changed video URLs and hidden previews',async({page})=>{
  await editor(page);
  const result=await page.evaluate((prompt:string)=>{const c=(globalThis as any).testFlowControls;return {matches:c.flowEditorMatches({prompt,url:'blob:https://flow.google.com/gallery-source'}),icon:c.flowDownloadButton(document)?.getAttribute('aria-label')};},expected);
  expect(result).toEqual({matches:true,icon:'Download media'});
});
test('a prompt left in the composer cannot validate the wrong selected video',async({page})=>{
  await editor(page,'A different old scene and a different generated clip.');
  await page.locator('#composer').fill(expected);
  expect(await page.evaluate((prompt:string)=>(globalThis as any).testFlowControls.flowEditorMatches({prompt}),expected)).toBe(false);
});
test('a saved asset identity rejects another editor even when the prompt is identical',async({page})=>{
  await editor(page);
  expect(await page.evaluate((prompt:string)=>(globalThis as any).testFlowControls.flowEditorMatches({prompt,editPath:'/project/test-project/edit/another-clip'}),expected)).toBe(false);
});

test('video saving clicks the editor icon and Original size without fetching the preview URL',async({page})=>{
  await editor(page);
  const source=await fs.readFile('content.js','utf8');
  const blocked=source.slice(source.indexOf('  function flowBlockedCount'),source.indexOf('  // Dynamically waits'));
  const native=source.slice(source.indexOf('  function flowMatchingLink'),source.indexOf('  async function selectMediaMode'));
  await page.addScriptTag({content:`${blocked} const sleep=async()=>{}; let stopRequested=false; const report=()=>{}; const srcOf=el=>el.currentSrc||el.src||''; globalThis.downloadClicks=[]; const moveAndClick=async el=>{globalThis.downloadClicks.push(el.getAttribute('aria-label')||el.textContent);el.click();}; const sendWorker=async msg=>msg.type==='beginFlowDownload'?{ok:true,alreadyStarted:false}:msg.type==='collectFlowDownload'?{ok:true,localPath:'projects/test/videos/shot.mp4'}:{ok:true}; ${native} globalThis.saveTestVideo=saveVisual; globalThis.fetch=async()=>{throw new Error('Preview fetching must not be used for this video');}; document.querySelector('button[aria-label="Download media"]').onclick=()=>{const menu=document.createElement('div');menu.innerHTML='<button role="menuitem">1080p Upscaled</button><button role="menuitem">720p Original size</button>';document.body.append(menu);};`});
  const result=await page.evaluate(async(prompt:string)=>(globalThis as any).saveTestVideo('blob:https://flow.google.com/gallery-preview','video','videos/shot','test',undefined,prompt),expected);
  expect(result).toBe('projects/test/videos/shot.mp4');
  expect(await page.evaluate(()=>(globalThis as any).downloadClicks)).toEqual(['Download media','720p Original size']);
});

test('a proven editor asset path remains usable when Flow collapses history text',async({page})=>{
  await editor(page,'Collapsed preview…');
  expect(await page.evaluate((prompt:string)=>(globalThis as any).testFlowControls.flowEditorMatches({prompt,editPath:'/project/test-project/edit/test-clip'}),expected)).toBe(true);
});

test('download recovery locates a saved gallery link after the video element and blob URL change',async({page})=>{
 await page.route('**/project/test-project/gallery',route=>route.fulfill({contentType:'text/html',body:'<a href="/project/test-project/edit/exact"><video src="blob:https://flow.google.com/changed"></video><p>Saved clip</p></a><a href="/project/test-project/edit/other"><video></video></a>'}));
 await page.goto('/project/test-project/gallery');
 const source=await fs.readFile('content.js','utf8');
 const code=source.slice(source.indexOf('  function flowEditPath'),source.indexOf('  async function nativeFlowDownload'));
 await page.addScriptTag({content:`const isVisible=()=>true;const srcOf=el=>el.currentSrc||el.src;const promptComparable=s=>String(s||'').replace(/\\s+/g,'');${code};globalThis.matchLink=flowMatchingLink;`});
 const path=await page.evaluate(()=>(globalThis as any).matchLink({editPath:'/project/test-project/edit/exact',url:'blob:old',prompt:'saved prompt'},null)?.getAttribute('href'));
 expect(path).toBe('/project/test-project/edit/exact');
});

test('ambiguous equal prompts never select a different gallery asset',async({page})=>{
 await page.route('**/project/test-project/gallery',route=>route.fulfill({contentType:'text/html',body:`<a href="/project/test-project/edit/one"><p>${expected}</p></a><a href="/project/test-project/edit/two"><p>${expected}</p></a>`}));
 await page.goto('/project/test-project/gallery');
 const source=await fs.readFile('content.js','utf8'),code=source.slice(source.indexOf('  function flowEditPath'),source.indexOf('  async function nativeFlowDownload'));
 await page.addScriptTag({content:`const isVisible=()=>true;const srcOf=el=>el.currentSrc||el.src;const promptComparable=s=>String(s||'').replace(/\\s+/g,'');${code};globalThis.matchLink=flowMatchingLink;`});
 expect(await page.evaluate((prompt:string)=>!!(globalThis as any).matchLink({prompt},null),expected)).toBe(false);
});
