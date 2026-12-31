// Chrome sometimes omits the referrer for blob downloads.
globalThis.matchAudioDownload = function matchAudioDownload(items, started, allowUnattributed=false) {
  const fromEleven=url=>typeof url==='string' && /^(?:blob:)?https:\/\/(?:[a-z0-9-]+\.)*elevenlabs\.io(?:\/|$)/i.test(url);
  const candidates=items.filter(d=>{
    const time=Date.parse(d.startTime || '');
    return Number.isFinite(time) && time>=started-500 && d.exists!==false &&
      (d.mime?.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|webm)$/i.test(d.filename || ''));
  });
  const attributed=candidates.filter(d=>fromEleven(d.referrer) || fromEleven(d.url) || fromEleven(d.finalUrl));
  const pool=attributed.length?attributed:(allowUnattributed?candidates:[]);
  return {item:pool.length===1?pool[0]:null,ambiguous:pool.length>1,count:candidates.length};
};
