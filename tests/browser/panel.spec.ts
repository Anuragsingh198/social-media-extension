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

test('cloud project context shows saved sections and scripts without changing the production draft',async({page})=>{
 const h=await studio(page);
 await page.locator('#studioIdea').fill('Preserve my unsaved description');
 const headers={'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'X-Flow-Studio-Protocol','X-Flow-Studio-Protocol':'4'};
 const metadata={state:{...h.state,topic:'Saved cloud story description'},documents:{scenePlan:{style:'Warm',characters:[{name:'Meera'}],chunks:[{id:'chunk_001'}]},'assets/scene-refinements.json':{tasks:{}}},prompts:{prompts:{'story-generation.md':{active:'version-1',versions:[{id:'version-1',content:'Stored story master'}]}}}};
 await page.route('**/v1/storage/inspect',async route=>{expect(route.request().postDataJSON()).toEqual({project:h.id,location:'cloud'});await route.fulfill({headers,json:{project:h.id,revision:7,metadataSource:'MongoDB encrypted project context and immutable prompt versions',metadata,files:[{path:'story.md',bytes:20,tasks:[],sync:'synced'},{path:'scenes.md',bytes:20,tasks:[],sync:'synced'}]}});});
 await page.route('**/v1/storage/cloud-file',async route=>{const body=route.request().postDataJSON();expect(body.project).toBe(h.id);expect(body.revision).toBe(7);await route.fulfill({headers,body:body.path==='story.md'?'# Saved cloud story\nNarration from the cloud.':'# Stored scenes\nScene 1.'});});
 await page.getByRole('tab',{name:'Project Context',exact:true}).click();
 await page.getByRole('button',{name:'Load cloud context',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Loaded cloud revision 7'})).toBeVisible();
 await expect(page.getByText('Saved cloud story description',{exact:true})).toBeVisible();
 await page.getByLabel('Context section').selectOption('Story and scenes');
 await page.getByRole('button',{name:'View stored story.md',exact:true}).click();
 await expect(page.getByRole('article')).toContainText('Narration from the cloud.');
 await page.getByLabel('Context section').selectOption('Master prompts');
 await expect(page.locator('pre')).toContainText('Stored story master');
 await page.getByLabel('Context section').selectOption('Workflow');
 await expect(page.getByText('audio/chunk_001.wav',{exact:true})).toBeVisible();
 await page.getByLabel('Context section').selectOption('Full context');
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download context JSON',exact:true}).click();
 expect((await download).suggestedFilename()).toBe(h.id+'-cloud-context.json');
 await page.getByRole('tab',{name:'Studio',exact:true}).click();
 await expect(page.locator('#studioIdea')).toHaveValue('Preserve my unsaved description');
 expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});

test('Project Context edits future settings and prompts, and previews images and clips',async({page})=>{
 const h=await studio(page),headers={'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'X-Flow-Studio-Protocol','X-Flow-Studio-Protocol':'4'};
 const saved=structuredClone(h.state),registry:any={prompts:{'story-generation.md':{active:'v1',versions:[{id:'v1',version:1,content:'Story {{topic}}',created:'2027-01-02',source:'default'}]}},bindings:{}};
 let revision=7,expected='settings-v1',changes:any;
 await page.route('**/v1/health',route=>route.fulfill({headers,json:{ok:true,ffmpeg:true,promptVersions:true}}));
 await page.route('**/v1/storage/inspect',route=>route.fulfill({headers,json:{project:h.id,revision,metadataSource:'MongoDB',metadata:{state:saved,prompts:registry},files:[{path:'images/scene_001.png',type:'image/png',bytes:70,tasks:[]},{path:'videos/scene_002.mp4',type:'video/mp4',bytes:100,tasks:[]}]}}));
 await page.route('**/v1/settings/load',route=>route.fulfill({headers,json:{settings:saved.settings,expected,locks:{voiceId:'Narration already saved.',ratio:'Visuals already planned.'}}}));
 await page.route('**/v1/settings/save',async route=>{const request=route.request().postDataJSON();expect(request.expected).toBe(expected);expect(request.cloudRequired).toBe(true);changes=request.changes;expect(changes).toEqual({retryChecks:3});saved.settings.retryChecks=3;expected='settings-v2';revision++;await route.fulfill({headers,json:{settings:saved.settings,expected,locks:{voiceId:'Narration already saved.',ratio:'Visuals already planned.'}}});});
 await page.route('**/v1/prompts/list',route=>route.fulfill({headers,json:{source:'mongodb',revision,registry}}));
 await page.route('**/v1/prompts/edit',async route=>{const request=route.request().postDataJSON();expect(request.expected).toBe('v1');expect(request.cloudRequired).toBe(true);const version={id:'v2',version:2,content:request.content,created:'2027-01-03',source:'edit'};registry.prompts['story-generation.md'].active='v2';registry.prompts['story-generation.md'].versions.push(version);revision++;await route.fulfill({headers,json:{result:version}});});
 await page.route('**/v1/storage/cloud-file',async route=>{const body=route.request().postDataJSON();expect(body.revision).toBe(revision);await route.fulfill({headers,body:body.path.endsWith('.png')?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'):Buffer.from('test-video-preview')});});
 await page.getByRole('tab',{name:'Project Context',exact:true}).click();await page.getByRole('button',{name:'Load cloud context',exact:true}).click();
 await page.getByLabel('Context section').selectOption('Settings');await page.getByRole('button',{name:'Load settings editor',exact:true}).click();
 await expect(page.getByLabel('ElevenLabs voice ID',{exact:true})).toBeDisabled();await expect(page.getByRole('region',{name:'Edit project settings'}).getByLabel('Aspect ratio',{exact:true})).toBeDisabled();
 await page.getByLabel('Connection retries',{exact:true}).fill('3');await page.getByRole('button',{name:'Save settings to cloud',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Settings saved and cloud synchronization confirmed'})).toBeVisible();expect(changes).toEqual({retryChecks:3});
 await page.getByLabel('Context section').selectOption('Master prompts');await page.getByRole('button',{name:'Load prompt history',exact:true}).click();
 await page.getByLabel('Versioned prompt content').fill('Future story template {{topic}}');await page.getByRole('button',{name:'Save as new version',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Prompt version saved.'})).toBeVisible();
 await page.getByLabel('Context section').selectOption('Assets');await page.getByRole('button',{name:'Preview scene_001.png',exact:true}).click();
 await expect(page.getByRole('img',{name:'images/scene_001.png',exact:true})).toBeVisible();
 await page.screenshot({path:test.info().outputPath('cloud-media-preview.png'),fullPage:true});
 await page.getByRole('button',{name:'Preview scene_002.mp4',exact:true}).click();await expect(page.getByRole('region',{name:'Media gallery'}).locator('video[controls]')).toBeVisible();await expect(page.getByRole('region',{name:'Media gallery'}).locator('video[controls]')).toHaveAttribute('src',/^blob:/);
 expect(saved.audio).toEqual(h.state.audio);expect(saved.video).toEqual(h.state.video);expect(h.writes).toEqual([]);expect(h.errors).toEqual([]);
});
