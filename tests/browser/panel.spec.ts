import {test,expect} from '@playwright/test';
import {studio} from './fixtures';

test('loads every legacy control in React and keeps startup free of project writes',async({page})=>{
  const h=await studio(page);await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
  await expect(page.locator('#mediaStatus')).toContainText('complete');
  await expect(page.getByRole('progressbar',{name:'Narration',exact:true})).toHaveAttribute('aria-valuenow','1');
  await expect.poll(()=>page.getByRole('progressbar',{name:'Narration',exact:true}).evaluate(el=>el.firstElementChild!.getBoundingClientRect().width/el.getBoundingClientRect().width)).toBeGreaterThan(0.99);
  await expect(page.locator('#finalPreview')).toBeVisible();
  expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
  const ids=await page.locator('[id]').evaluateAll(nodes=>nodes.map(n=>n.id));
  expect(new Set(ids).size).toBe(ids.length);
  const legacy=await (await page.request.get('/panel-legacy.html')).text();
  for(const [,id] of legacy.matchAll(/\bid="([^"]+)"/g)) expect(ids).toContain(id);
  await page.screenshot({path:'test-results/story-studio-react.png'});
});
test('unlocks an existing project and toggles password visibility',async({page})=>{
  const h=await studio(page,{locked:true});await expect(page.locator('#btnUnlockProject')).toBeVisible();
  await page.locator('#projectPassword').fill('existing-password');
  await page.locator('.toggle-password[data-for="projectPassword"]').click();
  await expect(page.locator('#projectPassword')).toHaveAttribute('type','text');
  await page.locator('#btnUnlockProject').click();
  await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
  await expect(page.locator('#projectPassword')).toHaveValue('');
  expect(h.actions).toContain('unlock');expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});
test('resumes a completed legacy project without regenerating saved audio or images',async({page})=>{
  const h=await studio(page);await expect(page.locator('#mediaStatus')).toContainText('complete');
  await page.locator('#btnRunAll').click();
  await expect(page.locator('#mediaStatus')).toContainText('Complete · projects/');
  await expect(page.locator('#studioLog')).toContainText('Production complete.');
  expect(h.actions).toContain('release');
  expect(h.actions.some(a=>['/v1/tts','/v1/claude','/v1/render'].includes(a))).toBe(false);
  expect(h.writes.some(file=>/\/(audio|images|videos)\//.test(file))).toBe(false);
  const saved=JSON.parse(h.files.get(h.prefix+'project-state.json')!.toString());
  expect(saved.audio).toEqual(h.state.audio);expect(saved.video).toEqual(h.state.video);expect(h.errors).toEqual([]);
});
test('keeps form values when React progress updates and navigation changes',async({page})=>{
  const h=await studio(page);await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
  await page.locator('#studioTitle').fill('Unsaved title');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('story-studio:workflow',{detail:{projectId:'legacy-project',status:'paused',busy:false,tasks:[{id:'chunk_001',kind:'audio',status:'done'}]}})));
  await page.getByRole('link',{name:'Assets',exact:true}).click();
  await expect(page.locator('#studioTitle')).toHaveValue('Unsaved title');
  expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});
test('shows finished video controls, previews saved images and retains recovery options',async({page})=>{
  const h=await studio(page);await expect(page.locator('#finalPreview')).toBeVisible();
  await page.locator('#btnPreviewFinal').click();await expect(page.locator('#finalDownload')).toHaveAttribute('href',/^blob:/);
  await page.locator('#visualReview summary').click();await expect(page.locator('#visualRows img')).toHaveAttribute('src',/^blob:/);
  await page.getByText('Recover an interrupted task',{exact:true}).click();
  await expect(page.locator('#recoveryAudio')).toBeVisible();await expect(page.locator('#recoveryImage')).toBeVisible();
  expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});
test('fits a narrow side panel without horizontal overflow',async({page})=>{
  await page.setViewportSize({width:320,height:850});const h=await studio(page);
  await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(h.errors).toEqual([]);
});
test('stop interrupts a pending audio task and preserves completed media',async({page})=>{
  const h=await studio(page,{pendingAudio:true});await expect(page.locator('#mediaStatus')).toContainText('complete');
  await page.locator('#btnRunAll').click();await expect(page.locator('#studioLog')).toContainText('Generating audio chunk_002.');
  await page.locator('#btnStop').click();
  await expect(page.locator('#mediaStatus')).toContainText('Checkpoint saved and project unlocked');
  const saved=JSON.parse(h.files.get(h.prefix+'project-state.json')!.toString());
  expect(saved.status).toBe('stopped');expect(saved.audio.chunk_001).toEqual(h.state.audio.chunk_001);
  expect(saved.video).toEqual(h.state.video);expect(h.actions).toContain('release');expect(h.errors).toEqual([]);
});
test('prompts, voice settings, file inputs and cloud controls remain available',async({page})=>{
  const h=await studio(page);await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
  await page.getByText('Voice and generation settings',{exact:true}).click();
  await expect(page.locator('#voiceSettings')).toHaveValue('{"stability":0.5}');
  await page.locator('#voiceLabel').fill('Selected voice');await page.locator('#btnSaveSettings').click();
  await expect(page.locator('#studioLog')).toContainText('Voice settings are locked after audio generation begins');
  await page.getByText('Edit generation prompts',{exact:true}).click();
  await page.locator('#storyPrompt').fill('Preserved custom prompt {{topic}}');
  await page.locator('#scenePrompt').fill('Scene prompt {{story}}');
  await page.locator('#visualPrompt').fill('Visual prompt {{chunk}} {{scenes}} {{mode}} {{seconds}}');
  await page.locator('#btnSavePrompts').click();
  await expect(page.locator('#studioLog')).toContainText('Master prompts saved');
  expect(h.files.get(h.prefix+'prompts/story-generation.md')!.toString()).toBe('Preserved custom prompt {{topic}}');
  await expect(page.getByText('Google Drive and project sharing',{exact:true})).toHaveCount(0);
  await expect(page.locator('#btnExecutionStatus')).toBeVisible();
  expect(h.errors).toEqual([]);
});


test('cloud controls report missing backend configuration without altering existing projects',async({page})=>{
  const h=await studio(page);
  await page.locator('#cloud summary').click();
  await page.locator('#btnCloudStatus').click();
  await expect(page.locator('#cloudStatus')).toContainText('MONGODB_URI');
  await expect(page.locator('#btnCloudLink')).toBeVisible();
  await expect(page.locator('#btnCloudRestore')).toBeVisible();
  await expect(page.locator('#btnCloudRefresh')).toBeVisible();
  await page.locator('#cloudPassword').fill('synthetic-cloud-password');
  await page.locator('.toggle-password[data-for="cloudPassword"]').click();
  await expect(page.locator('#cloudPassword')).toHaveAttribute('type','text');
  expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});


test('guide and storage tabs preserve the mounted production form and preview files safely',async({page})=>{
  const h=await studio(page);
  await page.locator('#studioIdea').fill('Keep this draft while reading help');
  await page.getByRole('tab',{name:'How to Use',exact:true}).click();
  await expect(page.getByText('Story, scenes and narration',{exact:true})).toBeVisible();
  await page.getByRole('tab',{name:'Local Storage',exact:true}).click();
  await page.getByRole('button',{name:'Refresh storage',exact:true}).click();
  await page.getByLabel('Search files').fill('story.md');
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByRole('button',{name:'Preview',exact:true}).click();
  await expect(page.locator('pre')).toContainText('# Story');
  await page.getByRole('tab',{name:'Studio',exact:true}).click();
  await expect(page.locator('#studioIdea')).toHaveValue('Keep this draft while reading help');
  expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});
