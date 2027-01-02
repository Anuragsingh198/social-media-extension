import {test,expect} from '@playwright/test';
import fs from 'node:fs/promises';

test('Claude captures story Markdown from the completed response root despite stale streaming/history nodes',async({page})=>{
 await page.route('**/writer-fixture',route=>route.fulfill({contentType:'text/html',body:'<main><div class="font-claude-message" data-is-streaming="false"><p>Old answer</p></div><div data-is-streaming="true" hidden>Old stream</div><div contenteditable="true" id="prompt"></div><button id="send">Send</button></main>'}));
 await page.goto('/writer-fixture');
 const source=await fs.readFile('assistant.js','utf8'),code=source.slice(source.indexOf('  function claudeResponseRoot'),source.indexOf('  const editorText='));
 await page.addScriptTag({content:`let stopRequested=false,clock=1000; const OriginalDate=Date; globalThis.Date=class extends OriginalDate{static now(){return clock;}};const sleep=async ms=>{clock+=ms;};const isVisible=el=>!el.hidden;const report=()=>{};const removeCursor=()=>{};const typeInto=(el,text)=>{el.textContent=text;};const autoFindPrompt=()=>document.getElementById('prompt');const autoFindButton=()=>document.getElementById('send');const moveAndClick=async el=>el.click();const saved=[];const sendWorker=async msg=>{saved.push(msg);return {ok:true};};const chrome={storage:{local:{get:async()=>({})}}};${code};globalThis.writerTest={runTextTask,getLastMarkdown,saved};document.getElementById('send').onclick=()=>{const response=document.querySelector('.font-claude-message');response.innerHTML='<h1>A complete story</h1><p>The narrator tells a connected story.</p>';const misleading=document.createElement('article');misleading.textContent='Unrelated history panel';document.body.append(misleading);};`});
 const result=await page.evaluate(async()=>{const fixture=(globalThis as any).writerTest;const result=await fixture.runTextTask('claude','Write a story','story','project');return {result,saved:fixture.saved};});
 expect(result.result.ok).toBe(true);expect(result.result.resultText).toContain('# A complete story');expect(result.result.resultText).not.toContain('Unrelated history');expect(result.saved).toHaveLength(1);expect(result.saved[0].task).toBe('story');
});

test('an active writer stream cannot be completed by a stale outer finished marker',async({page})=>{
 await page.route('**/writer-stream',route=>route.fulfill({contentType:'text/html',body:'<main data-is-streaming="false"><div class="font-claude-message" data-is-streaming="true"><p>Long response still streaming</p></div><button aria-label="Stop" hidden></button></main>'}));await page.goto('/writer-stream');
 const source=await fs.readFile('assistant.js','utf8'),code=source.slice(source.indexOf('  function isStreaming'),source.indexOf('  async function runTextTask'));
 await page.addScriptTag({content:`const claudeResponseRoot=()=>document.querySelector('.font-claude-message');const isVisible=el=>!el.hidden;${code};globalThis.checkStream=isStreaming;`});
 expect(await page.evaluate(()=>(globalThis as any).checkStream('claude'))).toBe(true);
 await page.locator('.font-claude-message').evaluate(el=>el.setAttribute('data-is-streaming','false'));
 expect(await page.evaluate(()=>(globalThis as any).checkStream('claude'))).toBe(false);
});
