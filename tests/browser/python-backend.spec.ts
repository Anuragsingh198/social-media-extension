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
  } finally {await project.cleanup();}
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
