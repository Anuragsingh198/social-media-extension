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
