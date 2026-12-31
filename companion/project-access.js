// Project passwords never leave the companion. Sessions and leases live in memory.
const crypto=require('node:crypto'), fs=require('node:fs/promises'), path=require('node:path');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);
const validId=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const failure=(message,status=400)=>Object.assign(new Error(message),{status});
const random=()=>crypto.randomBytes(32).toString('base64url');
// Browser panels can be background-throttled while Flow or Claude is active.
const LEASE_MS=30*60*1000;
async function derive(password,salt) {
  if(typeof password!=='string' || password.length<12 || password.length>1024) throw failure('Use a project password of 12–1024 characters.');
  const key=await scrypt(password,Buffer.from(salt,'base64'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  return {key,verifier:crypto.createHmac('sha256',key).update('flow-studio-project-verifier-v1').digest('base64')};
}
function createAccess(root) {
  const sessions=new Map(),leases=new Map(),reservations=new Set(), failures=new Map();
  const file=id=>{if(!validId(id)) throw failure('Invalid project ID.');return path.join(root,'config','project-access',id+'.json');};
  async function record(id) {try{return JSON.parse(await fs.readFile(file(id),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  async function save(id,data) {
    const dest=file(id);await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
    await fs.writeFile(dest,JSON.stringify(data),{mode:0o600,flag:'wx'});
  }
  async function importRecord(id,rec) {
    if(rec.version!==1 || !/^[A-Za-z0-9+/]{22}==$/.test(rec.salt) || !/^[A-Za-z0-9+/]{43}=$/.test(rec.verifier))
      throw failure('Invalid project access record.');
    await save(id,rec);
  }
  function issue(id,key) {
    const token=random();sessions.set(token,{id,key,expires:Date.now()+12*3600000});return token;
  }
  async function create(id,password,existing=false) {
    if(await record(id)) throw failure('Project already has a password.',409);
    let exists=false;try {exists=(await fs.stat(path.join(root,'projects',id))).isDirectory();} catch(e){if(e.code!=='ENOENT')throw e;}
    if(exists!==existing) throw failure(existing?'Project not found.':'Project already exists.',409);
    const salt=crypto.randomBytes(16).toString('base64'), {key,verifier}=await derive(password,salt);
    await save(id,{version:1,salt,verifier});return {session:issue(id,key)};
  }
  async function unlock(id,password) {
    const rec=await record(id);if(!rec) throw failure('This legacy project has no password.',404);
    const f=failures.get(id);if(f && f.count>=5 && Date.now()-f.at<60000) throw failure('Too many attempts. Try again in a minute.',429);
    const {key,verifier}=await derive(password,rec.salt);
    const a=Buffer.from(verifier),b=Buffer.from(rec.verifier);
    if(a.length!==b.length || !crypto.timingSafeEqual(a,b)) {
      failures.set(id,{count:f && Date.now()-f.at<60000?f.count+1:1,at:Date.now()});throw failure('Incorrect project password.',403);
    }
    failures.delete(id);return {session:issue(id,key)};
  }
  async function authorize(id,token) {
    const rec=await record(id);
    if(!rec) return null; // Existing projects remain accessible with the device pairing token.
    const session=sessions.get(token);
    if(!session || session.id!==id || session.expires<Date.now()) throw failure('Unlock this project with its password.',403);
    return session.key;
  }
  function active(id) {
    const lease=leases.get(id);
    if(lease && lease.expires<=Date.now()) return null;
    return lease || null;
  }
  function acquire(id,owner) {
    if(active(id) || reservations.has(id)) throw failure('This project is already running in another session.',409);
    const token=random();leases.set(id,{token,owner:String(owner || 'Chrome').slice(0,80),expires:Date.now()+LEASE_MS});return token;
  }
  function checkWrite(id,token) {
    const lease=active(id);
    if(reservations.has(id)) throw failure('Project is syncing or being reserved. Try again after it finishes.',409);
    if(lease && lease.token!==token) throw failure('Project is running in another session.',409);
    if(!lease && token) throw failure('Project lease expired. Pause and resume to acquire a new lease.',409);
    if(lease && lease.token===token) lease.expires=Date.now()+LEASE_MS;
  }
  function renew(id,token) {
    const lease=active(id);if(!lease || lease.token!==token) throw failure('Project lease expired.',409);
    lease.expires=Date.now()+LEASE_MS;
  }
  function release(id,token) {
    const lease=leases.get(id);if(lease && lease.token===token) leases.delete(id);
  }
  function beginRelease(id,token) {
    const lease=leases.get(id);
    if(!lease || !token || lease.token!==token) throw failure('Project lease belongs to another session or was replaced.',409);
    // A matching expired owner may clean up its own lock. A newer lease always wins.
  }
  function lock(id,token) {
    const session=sessions.get(token);
    if(session?.id===id) sessions.delete(token);
  }
  return {record,create,unlock,authorize,acquire,checkWrite,renew,release,beginRelease,active,lock,reservations,derive,importRecord,
    sessionKey:(id,token)=>{const s=sessions.get(token);return s?.id===id && s.expires>Date.now()?s.key:null;}};
}
module.exports={createAccess,derive,validId,failure};
