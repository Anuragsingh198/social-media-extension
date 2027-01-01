// Private standard-library encryption bridge; reuses the existing, tested backup primitives.
// No network access. Keys and plaintext travel only through this process's private pipes.
const readline=require('node:readline');
const {seal,open,cloudKey}=require('./backup-crypto');
readline.createInterface({input:process.stdin}).on('line',line=>{
  let request;
  try {
    request=JSON.parse(line);
    const [rawKey,data,aad]=request.args.map(value=>value && typeof value.key_base64==='string'?Buffer.from(value.key_base64,'base64'):value);
    if(!Buffer.isBuffer(rawKey) || rawKey.length!==32 || !Buffer.isBuffer(data) || data.length>9*1024*1024 ||
      typeof aad!=='string' || !aad.startsWith('flow-studio-r2-v1:')) throw new Error('Invalid cloud encryption request.');
    const key=cloudKey(rawKey);
    const output=request.action==='seal'?seal(key,data,aad):request.action==='open'?open(key,data,aad):null;
    if(!output) throw new Error('Invalid cloud encryption operation.');
    process.stdout.write(JSON.stringify({id:request.id,result:output.toString('base64')})+'\n');
  } catch {process.stdout.write(JSON.stringify({id:request?.id,error:'Cloud data authentication failed. Check the project password and backup integrity.',status:400})+'\n');}
});
