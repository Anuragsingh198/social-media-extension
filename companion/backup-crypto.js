// Shared encrypted-backup primitives. Keep the derivation context compatible with existing R2 objects.
const crypto=require('node:crypto');
const {failure}=require('./project-access');
function seal(key,bytes,aad) {
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
}
function open(key,bytes,aad) {
  if(bytes.length<28) throw failure('Invalid encrypted backup.');
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]);
}
const cloudKey=key=>Buffer.from(crypto.hkdfSync('sha256',key,Buffer.alloc(0),Buffer.from('flow-studio-drive-v1'),32));
module.exports={seal,open,cloudKey};
