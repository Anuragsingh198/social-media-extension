const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {seal,open,cloudKey}=require('../companion/backup-crypto');
test('Shared backup encryption authenticates both data and context',()=>{
  const key=cloudKey(crypto.randomBytes(32)),bytes=Buffer.from('private project');
  const encrypted=seal(key,bytes,'blob:one');
  assert.deepEqual(open(key,encrypted,'blob:one'),bytes);
  assert.throws(()=>open(key,encrypted,'blob:two'));
  encrypted[15]^=1;assert.throws(()=>open(key,encrypted,'blob:one'));
});
