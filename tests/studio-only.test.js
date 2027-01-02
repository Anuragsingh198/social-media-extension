const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=name=>fs.readFileSync(require.resolve('../'+name),'utf8');
test('the extension panel exposes only Story Studio',()=>{
  const panel=read('panel.html');
  assert.match(panel,/id="root"/);
  assert.match(panel,/src="ui\/story-studio.js"/);
  assert.doesNotMatch(panel,/Flow Queue|Start Queue|paneFlow|src="panel.js"|media-render.js/);
});
test('Studio requests individual Flow visuals and supports stopping them',()=>{
  const adapter=read('apps/extension/src/adapters/browser.js'),flow=read('content.js');
  assert.match(adapter,/type:'studioGenerateVisual'/);
  assert.match(flow,/msg.type==='studioGenerateVisual'/);
  assert.match(flow,/msg.type==='studioStopVisual'/);
  assert.match(adapter,/type:'studioStopVisual'/);
  assert.doesNotMatch(flow,/msg.type === 'start'|run\(msg.scenes/);
});
