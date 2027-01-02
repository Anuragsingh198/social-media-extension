import {test,expect} from '@playwright/test';
import {studio} from './fixtures';

test('React resumes a protected completed project through the real FastAPI HTTP API',async({page})=>{
  const project=await studio(page,{pythonBackend:true});
  try {
    await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
    await expect(page.locator('#finalPreview')).toBeVisible();
    await page.locator('#btnRunAll').click();
    await expect(page.locator('#studioLog')).toContainText('Production complete.',{timeout:25000});
    await expect(page.locator('#mediaStatus')).toContainText('Complete · projects/');
    await expect(page.getByRole('progressbar',{name:'Narration',exact:true})).toHaveAttribute('aria-valuenow','1');
    expect(project.errors).toEqual([]);
  } catch(error){console.log('Synthetic workflow diagnostic',await project.debugState());throw error;} finally {await project.cleanup();}
});


test('backend and browser worker complete the workflow after the React panel closes',async({page})=>{
  const project=await studio(page,{pythonBackend:true});
  try {
    await page.locator('#btnRunAll').click();
    await expect(page.locator('#studioLog')).toContainText('Backend workflow started.');
    await page.close();
    await expect.poll(async()=>{const state=await project.readState();return state.logs.some((line:string)=>line.includes('Production complete.'));},{timeout:25000}).toBe(true);
    const state=await project.readState();
    expect(state.audio).toEqual(project.state.audio);expect(state.video).toEqual(project.state.video);
    expect(state.status).toBe('complete');expect(project.errors).toEqual([]);
  } finally {await project.cleanup();}
});


test('prompt history creates and restores versions through FastAPI without resetting media',async({page})=>{
  const project=await studio(page,{pythonBackend:true});
  try{
    await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
    await page.getByRole('tab',{name:'Prompt History',exact:true}).click();
    await page.getByRole('button',{name:'Load prompt history',exact:true}).click();
    await expect(page.getByLabel('Versioned prompt content')).toHaveValue('Saved project prompt');
    await page.getByLabel('Versioned prompt content').fill('Revised story template {{topic}}');
    await page.getByRole('button',{name:'Save as new version',exact:true}).click();
    await expect(page.getByRole('status').filter({hasText:'Prompt version saved.'})).toBeVisible();
    await expect(page.getByLabel('Saved prompt version').locator('option')).toHaveCount(2);
    await page.getByLabel('Saved prompt version').selectOption({index:0});
    await page.getByRole('button',{name:'Activate selected version',exact:true}).click();
    await expect(page.getByLabel('Versioned prompt content')).toHaveValue('Saved project prompt');
    await page.getByRole('tab',{name:'Studio',exact:true}).click();
    await page.getByText('Edit generation prompts',{exact:true}).click();
    await expect(page.locator('#storyPrompt')).toHaveValue('Saved project prompt');
    const state=await project.readState();expect(state.audio).toEqual(project.state.audio);expect(state.video).toEqual(project.state.video);expect(state.render).toEqual(project.state.render);expect(project.errors).toEqual([]);
  }finally{await project.cleanup();}
});


test('video length is available only during creation and persists for new shorts and custom projects',async({page})=>{
  const project=await studio(page,{pythonBackend:true});
  try{
    await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
    await expect(page.locator('#newProjectLength')).toBeHidden();
    for(const [preset,minutes,seconds] of [['short','',60],['custom','7.5',450]] as const){
      await page.locator('#projectSelect').selectOption('');
      await expect(page.locator('#newProjectLength')).toBeVisible();
      await page.locator('#videoLengthPreset').selectOption(preset);
      if(preset==='custom'){
        await page.locator('#videoLengthMinutes').fill('0');
        await page.locator('#studioTitle').fill('Custom video');await page.locator('#studioIdea').fill('Complete story');await page.locator('#projectPassword').fill('new-project-password');
        await page.locator('#btnCreateProject').click();await expect(page.locator('#accessStatus')).toContainText('0.5–180');
        await page.locator('#videoLengthMinutes').fill(minutes);
      }else await expect(page.locator('#studioRatio')).toHaveValue('9:16');
      await page.locator('#studioTitle').fill('New '+preset);await page.locator('#studioIdea').fill('Complete story');await page.locator('#projectPassword').fill('new-project-password');
      await page.locator('#btnCreateProject').click();
      await expect(page.locator('#accessStatus')).toContainText('Project created and unlocked.');
      await expect(page.locator('#newProjectLength')).toBeHidden();
      await expect(page.locator('#savedVideoLength')).toContainText(preset);
      const saved=await page.evaluate(async()=>{const id=(document.getElementById('projectSelect') as HTMLSelectElement).value;return JSON.parse(await (globalThis as any).Companion.text('projects/'+id+'/project-state.json'));});
      expect(saved.videoLength.targetSeconds).toBe(seconds);expect(saved.videoLength.preset).toBe(preset);
      await page.locator('#projectSelect').selectOption(project.id);
      await expect(page.locator('#studioTitle')).toHaveValue('Existing story');
      await expect(page.locator('#newProjectLength')).toBeHidden();
      await expect(page.locator('#savedVideoLength')).toBeEmpty();
    }
    const original=await project.readState();expect(original).not.toHaveProperty('videoLength');expect(original.audio).toEqual(project.state.audio);expect(original.video).toEqual(project.state.video);expect(project.errors).toEqual([]);
  }finally{await project.cleanup();}
});

test('scene recovery saves settings in FastAPI and exposes the versioned master without changing media',async({page})=>{
 const project=await studio(page,{pythonBackend:true});
 try{
  await page.getByRole('tab',{name:'Scene Recovery',exact:true}).click();
  await page.getByRole('button',{name:'Load scene history',exact:true}).click();
  await expect(page.getByLabel('Scene task',{exact:true})).toContainText('scene_001_shot_001 · done');
  await page.getByLabel('Automatically repair format errors').check();
  await page.getByLabel('Maximum Claude repair attempts per scene').fill('3');
  await page.getByRole('button',{name:'Save repair settings',exact:true}).click();
  await expect.poll(async()=>(await project.readState()).settings.promptRefinement).toEqual({autoEnabled:true,maxAttempts:3,continueIndependent:true});
  await expect(page.getByRole('button',{name:'Queue Claude format repair',exact:true})).toBeDisabled();
  await page.getByRole('tab',{name:'Prompt History',exact:true}).click();
  await page.getByRole('button',{name:'Load prompt history',exact:true}).click();
  await page.getByLabel('Generation template').selectOption('scene-prompt-refinement.md');
  await expect(page.getByLabel('Versioned prompt content')).toContainText('FORMAT');
  const state=await project.readState();expect(state.audio).toEqual(project.state.audio);expect(state.video).toEqual(project.state.video);expect(project.errors).toEqual([]);
 }finally{await project.cleanup();}
});

test('a fresh browser story response automatically advances through saved scenes and final completion',async({page})=>{
 const project=await studio(page,{pythonBackend:true,generateStory:true});
 try{
  await page.locator('#btnRunAll').click();
  await expect(page.locator('#studioLog')).toContainText('Production complete.',{timeout:25000});
  const state=await project.readState();expect(state.operations.story).toBe('done');expect(state.operations.scenes).toBe('done');
  expect(state.audio).toEqual(project.state.audio);expect(state.video).toEqual(project.state.video);expect(state.status).toBe('complete');expect(project.errors).toEqual([]);
 }finally{await project.cleanup();}
});

test('profiles register through the real backend and preserve media while routing is configured',async({page})=>{
 const project=await studio(page,{pythonBackend:true});
 try{
  await page.getByRole('tab',{name:'Profiles',exact:true}).click();await page.getByRole('button',{name:'Register / refresh this profile',exact:true}).click();
  await expect(page.getByLabel('Profile name',{exact:true})).toBeVisible();
  await page.getByLabel('Profile name',{exact:true}).fill('Narration Chrome');
  await page.getByLabel('ElevenLabs',{exact:true}).check();await page.getByRole('button',{name:'Save profile preferences',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Profile preferences saved.'})).toBeVisible();
  await page.getByLabel('Coordinate profiles for this project').check();await page.getByRole('button',{name:'Save project routing',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Profile preferences saved.'})).toBeVisible();
  const data=await page.evaluate(async()=> (globalThis as any).Companion.post('/v1/profiles/list',{project:'legacy-project'}));
  expect(data.routing.enabled).toBe(true);expect(data.profiles[0].name).toBe('Narration Chrome');expect(data.profiles[0].authorized).toBe(true);expect(JSON.stringify(data)).not.toContain('profileProof');
  const state=await project.readState();expect(state.audio).toEqual(project.state.audio);expect(state.video).toEqual(project.state.video);expect(project.errors).toEqual([]);
 }finally{await project.cleanup();}
});
